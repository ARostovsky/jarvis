// Metric sources at run time. No SDK, no panel code: the panel is built on top of the sink (see the state of each source).
//  - The hub is one per server. It polls each approved metric source once per interval, however many workspaces allow it,
//    because a script may keep state (rates between two polls) that two pollers would corrupt.
//  - A sink is one per workspace. It takes the hub's results for the sources the workspace allows, keeps the last good values
//    and the state of each source, and writes the workspace's sample log.
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { backoffMs, buildEnv, runProcess } from '../jobs/jobs.ts';
import type { MetricManifest } from './metric-manifest.ts';
import type { Registry } from '../jobs/job-sources.ts';
import { parseMetrics, type Metric } from './metrics-output.ts';
import { appendSample, latest, pruneFile, PRUNE_EVERY_MS, readSamples, RETENTION_MS, series, toSample, type Sample } from './metrics-store.ts';

export const on = () => process.env.JARVIS_METRICS !== '0';
export const STALE_AFTER = 3; // a source is stale when it has had no good poll for this many intervals

// What one poll of a source answered. `unavailable`: the source could not be run at all (files changed, no longer approved); not a failure of the script.
export type PollResult = { source: string; at: number; pollS: number } & (
  | { ok: true; metrics: Metric[]; warnings: string[]; checked?: string }
  | { ok: false; error: string; unavailable?: boolean }
);

// argv of one run: relative entries that are files in the folder become absolute (the same rule as for job sources).
export function metricArgv(folder: string, m: Pick<MetricManifest, 'command' | 'args'>): string[] {
  const file = (e: string) => (!isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile() ? join(folder, e) : e);
  return [...m.command, ...m.args].map(file);
}

// Runs a folder once and validates the answer. Never throws.
export async function runMetricSource(folder: string, m: MetricManifest): Promise<{ ok: true; metrics: Metric[]; warnings: string[]; checked?: string } | { ok: false; error: string }> {
  const ran = await runProcess(metricArgv(folder, m), { cwd: m.cwd === null ? folder : resolve(folder, m.cwd), env: buildEnv(m), timeoutMs: m.timeoutS * 1000 });
  if (!ran.ok) return ran;
  const p = parseMetrics(ran.stdout);
  return p.ok ? p : { ok: false, error: p.error };
}

export type Subscriber = { allowed: () => string[] | undefined; onResult: (r: PollResult) => void };
export type HubOpts = { registry: Registry; now?: () => number; timers?: boolean; run?: typeof runMetricSource };
type SourceState = { next: number; failures: number; busy: boolean; running?: Promise<void>; last?: PollResult & { ok: true } };

export function createMetricsHub(o: HubOpts) {
  const now = o.now ?? Date.now, run = o.run ?? runMetricSource;
  const subs = new Set<Subscriber>(), st = new Map<string, SourceState>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = (n: string): SourceState => st.get(n) ?? (st.set(n, { next: 0, failures: 0, busy: false }), st.get(n)!);
  const allows = (s: Subscriber, name: string) => { const a = s.allowed(); return !a || a.includes(name); };
  const deliver = (r: PollResult) => { for (const s of subs) if (allows(s, r.source)) try { s.onResult(r); } catch {} };

  // Approved (or changed since approval, so the sink can say so) metric sources that at least one subscriber allows.
  const wanted = () => (on() ? o.registry.list().filter((i) => i.manifest?.kind === 'metrics' && (i.state === 'approved' || i.state === 'changed') && [...subs].some((s) => allows(s, i.name))) : []);

  async function pollSource(name: string, pollS: number) {
    const s = state(name), t0 = now(), base = { source: name, pollS };
    s.busy = true;
    const result = async (): Promise<PollResult> => {
      let loaded;
      try {
        loaded = o.registry.use(name);
        if (loaded.manifest.kind !== 'metrics') throw new Error(`${name} is not a metric source`);
      } catch (e) { return { ...base, at: now(), ok: false, unavailable: true, error: (e as Error).message }; }
      try { return { ...base, at: now(), ...(await run(loaded.folder, loaded.manifest as MetricManifest)) }; } catch (e) { return { ...base, at: now(), ok: false, error: (e as Error).message.slice(0, 300) }; }
    };
    const r = await result();
    s.busy = false;
    if (r.ok) { s.failures = 0; s.next = t0 + pollS * 1000; s.last = r; } else s.next = now() + backoffMs(pollS, s.failures++);
    deliver(r);
  }

  // Polls every wanted source that is due, once each, and forgets the state of sources nobody wants any more.
  async function tick() {
    const list = wanted(), names = new Set(list.map((i) => i.name));
    for (const n of st.keys()) if (!names.has(n)) st.delete(n);
    const t = now();
    // A poll that is already running is awaited, not started twice.
    await Promise.all(list.map((i) => { const s = state(i.name); return s.busy ? s.running : s.next <= t ? (s.running = pollSource(i.name, i.manifest!.pollS)) : undefined; }));
  }
  function arm() {
    if (!o.timers || timer || !subs.size) return;
    const next = Math.min(5000, ...[...st.values()].map((s) => s.next - now()));
    timer = setTimeout(async () => { timer = undefined; try { await tick(); } catch {} arm(); }, Math.max(50, next));
    timer.unref();
  }
  // A sink joins: its sources are polled now when they have not been polled yet; a source that has a good result already replays it, so the sink need not wait a full interval.
  function subscribe(s: Subscriber) {
    subs.add(s);
    for (const [name, x] of st) if (x.last && allows(s, name)) try { s.onResult(x.last); } catch {}
    void tick().catch(() => {}).then(arm);
    return () => { subs.delete(s); if (!subs.size && timer) { clearTimeout(timer); timer = undefined; } };
  }
  // The allowed sources of a sink changed: poll the newly wanted ones now.
  const resync = () => tick().then(arm, () => {});
  const stop = () => { subs.clear(); if (timer) clearTimeout(timer); timer = undefined; };
  return { subscribe, tick, resync, wanted, stop, polling: () => [...st.keys()] };
}
export type MetricsHub = ReturnType<typeof createMetricsHub>;

// ---- the sink of one workspace ----
export type SourceState_ = 'ok' | 'stale' | 'failed';
export type SourceView = {
  name: string; state: SourceState_; at?: number; err?: string;
  metrics: Metric[]; warnings: string[]; pollS: number;
  restored?: boolean; // the values come from the sample log: not polled since the start, labels are the ids
};
export type SinkOpts = {
  hub: MetricsHub; file: string; allowed?: () => string[] | undefined; now?: () => number;
  onChange?: (views: SourceView[]) => void; // after a result or a state change
};
type Rec = { good?: PollResult & { ok: true }; fail?: { at: number; error: string; unavailable?: boolean }; restored?: { at: number; v: Sample['v'] }; pollS: number };

export function createMetrics(o: SinkOpts) {
  const now = o.now ?? Date.now;
  let samples: Sample[] = [], unsub: (() => void) | undefined, lastPrune = 0, lastSig = '';
  const recs = new Map<string, Rec>();
  const rec = (n: string): Rec => recs.get(n) ?? (recs.set(n, { pollS: 60 }), recs.get(n)!);

  function viewOf(name: string, r: Rec): SourceView {
    const t = now(), at = r.good?.at ?? r.restored?.at;
    const base = { name, at, pollS: r.pollS, metrics: r.good?.metrics ?? Object.entries(r.restored?.v ?? {}).map(([id, value]) => ({ id, label: id, value })), warnings: r.good?.warnings ?? [], ...(!r.good && r.restored && { restored: true }) };
    // Last poll failed (the script ran and failed): failed. Could not run it at all, or no good poll for STALE_AFTER intervals: stale, with the reason.
    if (r.fail && !r.fail.unavailable) return { ...base, state: 'failed', err: r.fail.error };
    if (r.fail?.unavailable) return { ...base, state: 'stale', err: r.fail.error };
    if (!r.good || t - r.good.at > STALE_AFTER * r.pollS * 1000) return { ...base, state: 'stale' };
    return { ...base, state: 'ok' };
  }
  const views = () => [...recs].filter(([n]) => { const a = o.allowed?.(); return !a || a.includes(n); }).map(([n, r]) => viewOf(n, r)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const emit = (force = false) => {
    const v = views(), sig = JSON.stringify(v.map((x) => [x.name, x.state, x.err, x.at, x.warnings]));
    if (force || sig !== lastSig) { lastSig = sig; o.onChange?.(v); }
  };

  function onResult(r: PollResult) {
    const x = rec(r.source);
    x.pollS = r.pollS;
    if (r.ok) {
      if (x.good && r.at <= x.good.at) return; // a replay of a result this sink has seen
      x.good = r; x.fail = undefined; x.restored = undefined;
      const s = toSample(r.source, r.at, r.metrics);
      try { appendSample(o.file, s); } catch {} // a full disk must not stop the panel
      samples.push(s);
    } else x.fail = { at: r.at, error: r.error, unavailable: r.unavailable };
    emit();
  }

  const prune = () => {
    lastPrune = now();
    const kept = pruneFile(o.file, now() - RETENTION_MS);
    samples = (kept ?? samples).filter((s) => s.at >= now() - RETENTION_MS);
  };
  // Reads the log (24 h), prunes it and joins the hub. The newest sample of each source is the restored value until the first poll answers.
  function start() {
    if (unsub) return;
    samples = readSamples(o.file);
    prune();
    for (const n of new Set(samples.map((s) => s.source))) { const l = latest(samples, n)!; rec(n).restored = { at: l.at, v: l.v }; }
    unsub = o.hub.subscribe({ allowed: () => o.allowed?.(), onResult });
    emit(true);
  }
  function stop() { unsub?.(); unsub = undefined; }
  // Re-evaluates the states against the clock (a source goes stale with no result at all) and prunes once an hour. Called by the owner's timer; true when something changed.
  function tick() {
    if (now() - lastPrune >= PRUNE_EVERY_MS) prune();
    const before = lastSig;
    emit();
    return lastSig !== before;
  }
  return {
    start, stop, tick, views, resync: () => o.hub.resync(),
    // [at, value] pairs of one metric over the retained window, numbers only, oldest first.
    hist: (source: string, id: string) => series(samples, source, id),
    samples: () => samples,
  };
}
export type Metrics = ReturnType<typeof createMetrics>;
