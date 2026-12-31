// Metric collectors at run time. No SDK, no panel code: the panel is built on top of the sink (see the state of each collector).
//  - The hub is one per server. It polls each approved metric collector once per interval, however many workspaces allow it,
//    because a script may keep state (rates between two polls) that two pollers would corrupt.
//  - A sink is one per workspace. It takes the hub's results for the collectors the workspace allows and keeps the last good values
//    and the state of each collector. The sample history is shared: all sinks on one log file use one History, so a new workspace shows the full history at once.
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { backoffMs } from '../runners/runners.ts';
import { buildEnv, runProcess } from '../runners/runner-process.ts';
import type { MetricManifest } from './metric-collector-manifest.ts';
import type { Registry, SourceInfo } from '../runners/runner-sources.ts';
import { metricCollectorsOn as on } from './metric-collectors-wiring.ts';
import { getCollectorConfig, retentionMs } from './metric-collectors-config.ts';
import { parseMetrics, type Metric, type MetricState } from './metric-collector-output.ts';
import { globalRunOf, showModeOf } from './metric-collector-settings.ts';
import { appendSample, downsample, latest, metricsOfSample, pruneFile, PRUNE_EVERY_MS, readSamples, terminateLog, series, seriesAll, thin, toSample, type Sample } from './metric-collector-store.ts';

export const RELIST_MS = 60_000; // how long the hub trusts its list of collector folders (listing hashes every folder)
export const STALE_AFTER = 3; // a collector is stale when it has had no good poll for this many intervals

// A collector is active in a workspace per its Runs choice: Everywhere overrides the workspace list, Nowhere turns it
// off everywhere, Per workspace (the absent override, the normal state) follows the existing `metricCollectors` list
// (unset or empty = all approved). Checked live, so a settings change acts at once.
export const activeIn = (name: string, ws?: string[]): boolean => {
  const run = globalRunOf(name);
  return run === 'everywhere' ? true : run === 'nowhere' ? false : !ws || ws.includes(name);
};

// What one poll of a collector answered. `unavailable`: the collector could not be run at all (files changed, no longer approved); not a failure of the script.
export type PollResult = { source: string; at: number; pollS: number; seq: number } & (
  | { ok: true; metrics: Metric[]; warnings: string[]; checked?: string }
  | { ok: false; error: string; unavailable?: boolean }
);

// argv of one run: relative entries that are files in the folder become absolute (the same rule as for runner sources).
export function metricArgv(folder: string, m: Pick<MetricManifest, 'command' | 'args'>): string[] {
  const file = (e: string) => (!isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile() ? join(folder, e) : e);
  return [...m.command, ...m.args].map(file);
}

// The first relative command or args entry that is a file in the folder: the name shown on the card.
export const scriptOf = (folder: string, m: Pick<MetricManifest, 'command' | 'args'>): string | undefined =>
  [...m.command, ...m.args].find((e) => !isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile());

// Runs a folder once and validates the answer. Never throws.
export async function runMetricCollector(folder: string, m: MetricManifest): Promise<{ ok: true; metrics: Metric[]; warnings: string[]; checked?: string } | { ok: false; error: string }> {
  // Python must never write __pycache__ into the folder it polls: a bytecode cache would count as a folder change and void the approval.
  const env = { ...buildEnv(m), PYTHONDONTWRITEBYTECODE: '1' };
  const ran = await runProcess(metricArgv(folder, m), { cwd: m.cwd === null ? folder : resolve(folder, m.cwd), env, timeoutMs: m.timeoutS * 1000 });
  if (!ran.ok) return ran;
  const p = parseMetrics(ran.stdout);
  return p.ok ? p : { ok: false, error: p.error };
}

export type Subscriber = { allowed: () => string[] | undefined; onResult: (r: PollResult) => void; onTick?: () => void };
export type HubNotice = { kind: 'changed'; source: string; text: string };
export type HubOpts = { registry: Registry<MetricManifest>; now?: () => number; mono?: () => number; timers?: boolean; run?: typeof runMetricCollector; onNotice?: (n: HubNotice) => void };
type SourceState = { pollS: number; next: number; failures: number; busy: boolean; running?: Promise<void>; last?: PollResult & { ok: true }; fail?: PollResult & { ok: false } }; // fail: the last poll, when it failed

export function createMetricCollectorsHub(o: HubOpts) {
  const now = o.now ?? Date.now, run = o.run ?? runMetricCollector;
  const mono = o.mono ?? (o.now ? o.now : () => performance.now()); // schedule on a clock that never steps back; `at` stays wall time
  let seq = 0;
  const subs = new Set<Subscriber>(), st = new Map<string, SourceState>(), scripts = new Map<string, string>(), labels = new Map<string, string>();
  let active: Set<string> | undefined; // names wanted at the last tick; undefined before the first tick
  const changedNoticed = new Set<string>(); // collectors whose 'files changed' flip was noticed: one notice per flip, until a good poll says the collector is back
  let timer: ReturnType<typeof setTimeout> | undefined, timerAt = 0, listed: SourceInfo<MetricManifest>[] | undefined, listedAt = 0, dirty = false;
  // The folders, listed again only on rescan (a collector was approved or rejected) and after RELIST_MS; a poll checks the hash again itself (registry.use).
  const listing = () => { if (!listed || dirty || mono() - listedAt >= RELIST_MS) { listed = o.registry.list(); listedAt = mono(); dirty = false; } return listed; };
  const state = (n: string): SourceState => st.get(n) ?? (st.set(n, { pollS: 60, next: 0, failures: 0, busy: false }), st.get(n)!);
  const allows = (s: Subscriber, name: string) => activeIn(name, s.allowed());
  const deliver = (r: PollResult) => { for (const s of subs) if (allows(s, r.source)) try { s.onResult(r); } catch {} };

  // Approved (or changed since approval, so the sink can say so) metric collectors that at least one subscriber allows.
  // A collector whose manifest broke after approval stays wanted (the poll then fails as unavailable, with the reason), so it shows as stale, not gone.
  const isCollector = (i: SourceInfo<MetricManifest>) => !!i.manifest || (i.state === 'invalid' && !!o.registry.approvals()[i.name]);
  const wanted = () => (on() && subs.size ? listing().filter((i) => isCollector(i) && i.state !== 'unapproved' && [...subs].some((s) => allows(s, i.name))) : []);

  async function pollSource(name: string, pollS: number) {
    const s = state(name), t0 = mono(), base = { source: name, pollS, seq: ++seq };
    s.busy = true; s.pollS = pollS;
    const result = async (): Promise<PollResult> => {
      let loaded;
      try { loaded = o.registry.use(name); } catch (e) {
        const error = (e as Error).message;
        // The pin check flipped the collector to 'changed' (an out-of-band edit): the notice fires once per flip, not per poll, and a good poll clears it.
        if (/files changed/.test(error) && !changedNoticed.has(name)) { changedNoticed.add(name); o.onNotice?.({ kind: 'changed', source: name, text: `metric collector ${name}: files changed since approval; it reads as stale until the user approves again` }); }
        return { ...base, at: now(), ok: false, unavailable: true, error };
      }
      try { return { ...base, at: now(), ...(await run(loaded.folder, loaded.manifest)) }; } catch (e) { return { ...base, at: now(), ok: false, error: (e as Error).message.slice(0, 300) }; }
    };
    const r = await result();
    s.busy = false;
    if (r.ok) { changedNoticed.delete(name); s.failures = 0; s.next = t0 + pollS * 1000; s.last = r; s.fail = undefined; } else { s.next = mono() + backoffMs(pollS, s.failures++); s.fail = r; }
    if (!r.ok && r.unavailable) dirty = true; // the folder may be gone or changed: list the folders again before the next look
    deliver(r);
  }

  // Polls every wanted collector that is due, once each, and forgets the state of collectors nobody wants any more (unless a poll of them is still running).
  async function tick(again = false) {
    const list = wanted(), names = new Set(list.map((i) => i.name));
    for (const [n, x] of st) if (!names.has(n) && !x.busy) st.delete(n); // a poll in flight keeps its entry, so a re-enabled collector cannot start a second run
    active = names;
    for (const i of list) { const sc = i.manifest ? scriptOf(i.folder, i.manifest) : undefined; if (sc) scripts.set(i.name, sc); else scripts.delete(i.name); if (i.manifest?.label) labels.set(i.name, i.manifest.label); else labels.delete(i.name); }
    const t = mono();
    // A pollS edited through the dialog (PATCH rewrites the manifest, then rescans) must not wait out the old interval.
    // A shorter interval retimes the next poll into the new one; a longer one keeps the pending slot until it fires
    // (simpler and no poll is added or skipped: the new cadence starts from the next poll on).
    const retime = (i: SourceInfo<MetricManifest>) => {
      const p = i.manifest?.pollS;
      if (p === undefined) return;
      const s = state(i.name);
      if (p === s.pollS || s.busy) return; // a busy poll writes s.next with its own interval when it ends: retime after it, below, not before
      s.pollS = p;
      s.next = Math.min(s.next, t + p * 1000);
    };
    list.forEach(retime);
    // A poll that is already running is awaited, not started twice. At most limits.maxConcurrent collector programs run at once: each worker runs one poll at a time.
    const due = list.filter((i) => { const s = state(i.name); return !s.busy && s.next <= t; });
    let next = 0;
    const startDue = async () => { while (next < due.length) { const i = due[next++]; const s = state(i.name); s.running = pollSource(i.name, i.manifest?.pollS ?? s.pollS); await s.running; } };
    const cap = Math.max(1, Math.min(getCollectorConfig().limits.maxConcurrent, due.length));
    await Promise.all([...list.filter((i) => state(i.name).busy).map((i) => state(i.name).running!), ...Array.from({ length: cap }, startDue)]);
    list.forEach(retime); // a poll that was mid-flight when the edit landed finished on the old interval: retime it now, not at its old slot
    if (dirty && !again) return tick(true); // a collector turned out to be unavailable: the list is stale, so look again once with a fresh one
    for (const s of subs) try { s.onTick?.(); } catch {} // the set of wanted collectors may have changed
  }
  // One timer, at the earliest due poll or the next relist. None while the hub has no subscriber or no collector folder exists: then a new collector arrives by rescan.
  // A timer that is set for later than that (the hub idled for a minute, a collector was just approved) is set again.
  function arm() {
    if (!o.timers || !subs.size || !on() || !listing().some(isCollector)) return;
    const at = mono() + Math.max(50, Math.min(listedAt + RELIST_MS - mono(), ...[...st.values()].map((s) => s.next - mono())));
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(async () => { timer = undefined; try { await tick(); } catch {} arm(); }, at - mono());
    timer.unref();
  }
  // What the hub already knows of the collectors a sink allows: the last good result, then the failure after it. Without the
  // failure a sink that joins during the backoff would not know the collector at all until the next poll. A result the sink has seen changes nothing.
  const replay = (s: Subscriber) => { for (const [name, x] of st) if (allows(s, name)) for (const r of [x.last, x.fail]) if (r) try { s.onResult(r); } catch {} };
  // A sink joins: its collectors are polled now when they have not been polled yet; a collector that was polled already replays its result, so the sink need not wait a full interval.
  function subscribe(s: Subscriber) {
    subs.add(s);
    replay(s);
    void tick().catch(() => {}).then(arm);
    return () => { subs.delete(s); if (!subs.size && timer) { clearTimeout(timer); timer = undefined; } };
  }
  // The allowed collectors of a sink changed: replay what is known of them, poll the newly wanted ones now.
  const resync = () => { subs.forEach(replay); return tick().then(arm, () => {}); };
  // A collector was approved or rejected: list the folders again.
  const rescan = () => { dirty = true; return resync(); };
  // One out-of-schedule poll of one collector (the dialog's Sync now): due at once, under the same busy-guard
  // and backoff as the scheduled polls, ahead of the due queue. A poll already in flight is awaited, never
  // started twice. The caller waits for this collector's own poll only: the other due collectors are left to
  // the tick, which the caller does not wait for (they can hold the answer for the length of every due
  // collector's script otherwise, tens of seconds). shortcut: the asked poll runs outside the maxConcurrent
  // cap; one extra user-asked program is benign.
  const pollNow = (name: string) => {
    const s = state(name);
    s.next = 0;
    if (s.busy) return s.running!;
    s.running = pollSource(name, listing().find((i) => i.name === name)?.manifest?.pollS ?? s.pollS);
    void tick().catch(() => {}).then(arm); // the other due collectors and the re-arm run on their own
    return s.running;
  };
  const stop = () => { subs.clear(); if (timer) clearTimeout(timer); timer = undefined; };
  // `known`: the collectors wanted at the last tick (undefined before the first one); `script`: the file shown on the card; `label`: the display label of the card title.
  return { subscribe, tick, resync, rescan, pollNow, armed: () => !!timer, dueIn: () => (timer ? timerAt - mono() : undefined), wanted, stop, polling: () => [...st.keys()], known: () => active,
    // Whether a poll of the name has ever completed, good or failed. Without it a missing sample means nobody wants
    // the collector (or its first poll has not finished yet), not that it went stale.
    polled: (name: string) => { const s = st.get(name); return !!s?.last || (s?.failures ?? 0) > 0; },
    count: () => (listed ?? o.registry.list()).filter((i) => isCollector(i) && i.state !== 'unapproved').length, // the approved collectors that exist, whatever any workspace enables. Reads the cached listing, never listing(): a relist here would consume the dirty flag and the tick's own fresh look after an unavailable poll would never run.
    script: (name: string) => scripts.get(name), label: (name: string) => labels.get(name), last: (name: string) => st.get(name)?.last };
}
export type MetricCollectorsHub = ReturnType<typeof createMetricCollectorsHub>;

// ---- the sink of one workspace ----
export type SourceState_ = 'ok' | 'stale' | 'failed';
export type SourceView = {
  name: string; state: SourceState_; at?: number; err?: string; failAt?: number;
  metrics: Metric[]; warnings: string[]; pollS: number;
  restored?: boolean; // the values come from the sample log: not polled since the start (labels and flags survive when the log line has them)
};
// The part of the panels seam the sink uses (src/panels/panels.ts; no import, so this module knows no panel code).
// The verdict of a collector: the worst state of its metrics (bad over warn over ok; a metric without a state counts as ok). Pool autoscale (src/pipeline) reads it through a wiring dep; this module imports no pipeline code.
export const worstState = (metrics: { state?: MetricState }[]): MetricState => metrics.some((m) => m.state === 'bad') ? 'bad' : metrics.some((m) => m.state === 'warn') ? 'warn' : 'ok';
export type PanelsLike = {
  setPanel: (p: { panelId: string; kind: string; title: string; data: unknown; badge?: { text: string; level: 'active' | 'ok' | 'warn' | 'error' } }, logData: unknown) => void;
  removePanel: (id: string, o?: { persist?: boolean }) => void;
  setPanelStatus: (s: { panelId: string; at: number; ok: boolean; error?: string; detail?: unknown }) => void;
};
export const PANEL_ID = 'metrics';
export type SinkOpts = {
  hub: MetricCollectorsHub; file: string; allowed?: () => string[] | undefined; now?: () => number;
  onChange?: (views: SourceView[]) => void; // after a result or a state change
  panels?: PanelsLike;                      // the Metrics panel: set, never logged (rebuilt from the sample log at start), removed when no collector is shown
  timers?: boolean;                         // a 5 s timer that re-evaluates the states against the clock
};
type Rec = { good?: PollResult & { ok: true }; fail?: { at: number; error: string; unavailable?: boolean }; restored?: Sample; pollS: number };

// The samples of every collector, one per log file and shared by all sinks on it (a collector is polled once, so its history is not per workspace).
// In memory only what the panel needs (see thin); the log file holds the 24 h.
class History {
  bySource = new Map<string, Sample[]>(); lastPrune = 0; refs = 0;
  private seen = new Map<string, number>(); // newest hub seq recorded per collector: the same poll reaches every sink, it is stored once
  file: string;
  constructor(file: string) { this.file = file; }
  add = (s: Sample) => { const a = this.bySource.get(s.source) ?? []; a.push(s); this.bySource.set(s.source, thin(a)); };
  record(r: PollResult & { ok: true }) {
    if (r.seq <= (this.seen.get(r.source) ?? 0)) return;
    this.seen.set(r.source, r.seq);
    if (r.at === this.bySource.get(r.source)?.at(-1)?.at) return; // equal, not older: a wall clock that steps back still records. `seen` is lost when the last sink stops, and the hub replays its last result to the next one: the same poll again
    const s = toSample(r.source, r.at, r.metrics);
    try { appendSample(this.file, s); } catch {} // a full disk must not stop the panel
    this.add(s);
  }
  async prune(now: number) {
    this.lastPrune = now;
    const cutoff = now - retentionMs(), kept = await pruneFile(this.file, cutoff);
    if (kept) { this.bySource = new Map(); kept.forEach(this.add); } else for (const [n, a] of this.bySource) this.bySource.set(n, a.filter((s) => s.at >= cutoff));
  }
}
const histories = new Map<string, History>();

export function createMetricCollectors(o: SinkOpts) {
  const now = o.now ?? Date.now;
  let h: History | undefined, unsub: (() => void) | undefined, lastSig = '', timer: ReturnType<typeof setInterval> | undefined, run = 0;
  const recs = new Map<string, Rec>();
  const bySource = { get: (n: string) => h?.bySource.get(n) };
  const all = () => [...(h?.bySource.values() ?? [])].flat();
  const rec = (n: string): Rec => recs.get(n) ?? (recs.set(n, { pollS: 60 }), recs.get(n)!);

  function viewOf(name: string, r: Rec): SourceView {
    const t = now(), at = r.good?.at ?? r.restored?.at;
    // The show mode the user set in the Metric collectors dialog is applied where the output becomes panel data:
    // "always" forces a metric on the card, "off" hides it until the user shows it (the collector's own words lose).
    const modes = showModeOf(name);
    const out: Metric[] = r.good?.metrics ?? metricsOfSample(r.restored);
    const base = { name, at, pollS: r.pollS, warnings: r.good?.warnings ?? [], ...(!r.good && r.restored && { restored: true }),
      metrics: out.map((m) => {
        const mode = modes[m.id];
        if (!mode) return m;
        const c = { ...m };
        if (mode === 'always') { c.always = true; delete c.default; } else { c.default = false; c.always = false; }
        return c;
      }) };
    // Last poll failed (the script ran and failed): failed, with the time of the failing poll. Could not run it at all, or no good poll for STALE_AFTER intervals: stale, with the reason.
    if (r.fail && !r.fail.unavailable) return { ...base, state: 'failed', err: r.fail.error, failAt: r.fail.at };
    if (r.fail?.unavailable) return { ...base, state: 'stale', err: r.fail.error, failAt: r.fail.at };
    if (!r.good || t - r.good.at > STALE_AFTER * r.pollS * 1000) return { ...base, state: 'stale' };
    return { ...base, state: 'ok' };
  }
  // Only collectors that are still approved here and not turned off everywhere and allowed for this workspace; before the hub's first tick the restored ones show (stale).
  const views = () => {
    const a = o.allowed?.(), known = o.hub.known();
    return [...recs].filter(([n]) => activeIn(n, a) && (!known || known.has(n))).map(([n, r]) => viewOf(n, r)).sort((x, y) => (x.name < y.name ? -1 : 1));
  };
  // Panel data: the collectors with their metrics and a history (at most 60 points) for each metric that has numbers.
  function publish(v: SourceView[]) {
    const p = o.panels;
    if (!p) return;
    // With the feature on and no collector shown, the panel is still published with an empty sources list, so the UI can
    // say which of the two it is: "no collectors yet" (nothing approved) or "none enabled here" (total > 0). Off means no panel at all.
    if (!on()) return p.removePanel(PANEL_ID, { persist: false });
    const t = now();
    const sources = v.map((x) => { const hs = seriesAll(bySource.get(x.name) ?? []); return {
      name: x.name, script: o.hub.script(x.name), ...(o.hub.label(x.name) && { label: o.hub.label(x.name) }), state: x.state, at: x.at, ...(x.err && { err: x.err }), ...(x.failAt && { failAt: x.failAt }),
      metrics: x.metrics.map((m) => { const h = downsample(hs.get(m.id) ?? [], t); return { ...m, ...(typeof m.value === 'number' || h.length ? { hist: h } : {}) }; }),
    }; });
    const failed = v.filter((x) => x.state === 'failed').length, stale = v.filter((x) => x.state === 'stale').length;
    p.setPanel({ panelId: PANEL_ID, kind: 'metrics', title: 'Metrics', data: { sources, total: o.hub.count() }, badge: failed ? { text: `✕${failed}`, level: 'error' } : stale ? { text: '⚠', level: 'warn' } : undefined }, null);
    p.setPanelStatus({ panelId: PANEL_ID, at: t, ok: !failed, error: v.find((x) => x.state === 'failed')?.err, detail: v.filter((x) => x.warnings.length).map((x) => ({ source: x.name, warnings: x.warnings })) });
  }
  const emit = (force = false) => {
    const v = views(), sig = JSON.stringify(v.map((x) => [x.name, o.hub.label(x.name), x.state, x.err, x.failAt, x.at, x.warnings]));
    if (force || sig !== lastSig) { lastSig = sig; publish(v); o.onChange?.(v); }
  };

  function onResult(r: PollResult) {
    const x = rec(r.source);
    x.pollS = r.pollS;
    if (r.ok) {
      if (x.good && r.seq <= x.good.seq) return; // a replay of a result this sink has seen
      x.good = r; x.fail = undefined; x.restored = undefined;
      h?.record(r);
    } else x.fail = { at: r.at, error: r.error, unavailable: r.unavailable };
    emit();
  }

  // Joins the shared history of the log file (the first sink reads the 24 h and prunes it) and the hub. The newest sample of each collector is the restored value until the first poll answers.
  // Async: the log read and prune are async (the file can be over 100 MB), so they never stall the event loop.
  // The history is held in a local across the awaits and the start carries an epoch: a stop() (or a second
  // start()) during the read cancels the suspended one, so a sink never subscribes after it was stopped.
  async function start() {
    const mine = ++run;
    if (unsub) return;
    let hist = histories.get(o.file);
    if (!hist) {
      hist = new History(o.file); histories.set(o.file, hist);
      (await readSamples(o.file)).forEach(hist.add);
      await hist.prune(now());
      terminateLog(o.file);
    }
    if (mine !== run) return; // stopped or started again while the log was being read
    h = hist;
    h.refs++;
    for (const [n, a] of h.bySource) { const l = latest(a, n); if (l) rec(n).restored = l; }
    unsub = o.hub.subscribe({ allowed: () => o.allowed?.(), onResult, onTick: () => emit() });
    if (o.timers) (timer = setInterval(tick, 5000)).unref();
    emit(true);
  }
  function stop() {
    run++; // a start() still reading the log gives up when it resumes
    unsub?.(); unsub = undefined; if (timer) clearInterval(timer); timer = undefined;
    if (h && !--h.refs) histories.delete(h.file);
    h = undefined;
  }
  // Re-evaluates the states against the clock (a collector goes stale with no result at all) and prunes once an hour. Called by the owner's timer; true when something changed.
  async function tick() {
    if (h && now() - h.lastPrune >= PRUNE_EVERY_MS) await h.prune(now());
    const before = lastSig;
    emit();
    return lastSig !== before;
  }
  return {
    start, stop, tick, views, resync: () => (emit(true), o.hub.resync()), // forced: a show mode change alters only the metrics, which the change sig does not carry
    // [at, value] pairs of one metric over the retained window, numbers only, oldest first.
    hist: (source: string, id: string) => series(bySource.get(source) ?? [], source, id),
    samples: all,
  };
}
export type MetricCollectors = ReturnType<typeof createMetricCollectors>;
