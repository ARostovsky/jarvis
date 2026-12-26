// The `jobs` panel source: runs approved runner sources, validates their output (an untrusted boundary), keeps the watch list in the panel's rows.
// No LLM, no agent, no import of agents.ts: the panel API is injected. Runner sources are read-only processes started with argv, never a shell.
import { resolve } from 'node:path';
import { formats } from '../formats.ts';
import { type Fields, type Row, type RowResult, type State, type CancelResult, type RunResult, buildArgv, buildEnv, checkRunnerIdOf, clean, isObj, MAX_ROWS, parseOutput, ROW_FIELDS, runCancel, runnerIdOf, runRunner, STATES, TERMINAL } from './runner-process.ts';
import { capStderr, daemonsOfType, daemonUp, killDaemon, readPid, readStatus, removePid, runningDaemons, spawnDaemon, statusStamp } from './runner-daemon.ts';
import { logExit, logReattach, logSignal, logStart, redactArgv } from './runner-log.ts';
import * as runs from './runner-runs.ts';
import { type RunnerQueue, runnerQueue } from './runner-queue.ts';
import { applyRunnerSettings, globalEnabledOf, pollSOverrideOf, pollSProblem } from './runner-settings.ts';
import { getRunnersConfig } from './runners-config.ts';
import { idOk, limits, loadRunnerSource, type RunnerLoaded, type RunnerManifest, type Locations, type Registry } from './runner-sources.ts';

// Panel API (contract 1), declared structurally so this module does not depend on src/panels/panels.ts.
export type Panel = { panelId: string; kind: string; title: string; data: unknown; badge?: { text: string; level: 'active' | 'ok' | 'warn' | 'error' } };
export type PanelStatus = { panelId: string; at: number; ok: boolean; error?: string; detail?: unknown };
export type PanelsApi = {
  setPanel(p: Panel, logData?: unknown): void; removePanel(id: string): void; setPanelStatus(s: PanelStatus): void;
  onPanelAction(id: string, h: (action: string, args: any) => unknown | Promise<unknown>): void;
  panels(): Panel[];
};

export type Change = { id: string; source: string; runnerId?: string; label?: string; from: State; to: State; detail?: string; step?: string; error?: string; link?: string };
export type RunnerSourceStatus = { source: string; at: number; ok: boolean; error?: string; errorKind?: string; outdated?: string; busy?: boolean; backlog?: number; roundMs?: number };

// ---- the poller ----
// A runner source is active in a workspace only when it is not turned off everywhere ("Disabled everywhere") and the
// workspace enables it (`ws` is its runnerSources list; empty or undefined = all approved). The approval check is
// separate: useRunner() refuses a not approved or changed source the same way as before.
export const activeIn = (name: string, ws?: string[]): boolean => globalEnabledOf(name) && (!ws || ws.includes(name));
// The effective poll period of a row: the row's own override, then the runner source override, then the manifest
// (a batch runner source paces its sweep with its batchPollS, not its pollS).
export const effectivePollS = (r: { source: string; pollSOverride?: number }, m: { pollS: number; batch?: boolean; batchPollS?: number }): number => r.pollSOverride ?? pollSOverrideOf(r.source) ?? (m.batch ? m.batchPollS ?? m.pollS : m.pollS);

// Delay after `failures` failed polls in a row: 1x, 2x, 4x of pollS, at most limits.backoffMaxS (or pollS when that is longer).
export const backoffMs = (pollS: number, failures: number) => Math.min(pollS * 1000 * [1, 2, 4][Math.min(failures, 2)], Math.max(getRunnersConfig().limits.backoffMaxS * 1000, pollS * 1000));

type Entry = { source: string; label?: string };
type PState = { nextFast: number; failures: number; nextSlow: number[]; slowFailures: number; busy: boolean; roundMs?: number; down?: number; downNoticed?: boolean; changedNoticed?: boolean; outdated?: string; last?: RunnerSourceStatus; slowLast?: RunnerSourceStatus };

export type JobsOpts = {
  panels: PanelsApi; registry: Registry;
  allowed?: () => string[] | undefined;                      // runner sources enabled for this workspace; undefined = all approved
  onChanges?: (changes: Change[]) => void;                   // one call per poll part (a source's round, or a fresh bind served while one runs), already filtered by each runner source's `notify`
  onNotice?: (n: { kind: 'changed' | 'unreachable'; source: string; text: string }) => void;
  always?: (source: string, id: string) => boolean;          // ids someone must hear about at the end whatever the runner source's `notify` says (a pipeline watch step)
  onCancel?: (c: { source: string; id: string; runnerId: string } & CancelResult) => void; // every cancel that ran, to be logged (event runner_cancel_requested)
  now?: () => number; timers?: boolean; unreachableMs?: number;
  ws?: string;                                               // the workspace id: part of every runnerId
  queue?: RunnerQueue;                                       // the request queue of the runner types (default: the server-wide one)
};

export function createJobs(o: JobsOpts) {
  const now = o.now ?? Date.now;
  const ws = o.ws ?? '', queue = o.queue ?? runnerQueue();
  if (!o.queue) applyRunnerSettings(queue); // the stored queue tick overrides of the server-wide queue
  const rid = (source: string, id: string) => runnerIdOf(ws, source, id);
  // One run log context per row (the log of a run lives under the runner source name, keyed by the runnerId).
  const rctx = (r: { source: string; id: string; runnerId?: string }): runs.RunCtx => ({ source: r.source, runnerId: r.runnerId ?? rid(r.source, r.id), job: r.id, ws });
  const via = (source: string) => ({
    queue, runnerOf: (id: string) => rid(source, id), use: () => o.registry.use(source) as RunnerLoaded,
    onOutput: (runnerId: string, stream: 'stdout' | 'stderr', text: string) => {
      const r = [...rows.values()].find((x) => (x.runnerId ?? rid(x.source, x.id)) === runnerId);
      if (r) runs.runOut({ source, runnerId, job: r.id, ws }, stream, text);
    },
  });
  const on = () => getRunnersConfig().enabled;
  const rows = new Map<string, Row>();        // key runner source\0id
  const st = new Map<string, PState>();
  const nextCheck = new Map<string, number>(); // rkey of a check row -> when it is polled next (not persisted)
  const key = (p: string, id: string) => `${p}\0${id}`;
  // A check row (a periodic check of a pipeline item) is its own row per item and check, so one id can be a check of several items and also a plain watched row.
  const rkey = (r: Row) => (r.check ? `${r.source}\0${r.id}\0${r.parent}\0${r.check}` : key(r.source, r.id));
  let timer: ReturnType<typeof setTimeout> | undefined, started = false, lastJson = '';
  const secretsDone = new Map<string, string>(); // runner source -> approved hash whose env secrets the run logs already know: a re-approval refreshes them
  const state = (p: string): PState => st.get(p) ?? (st.set(p, { nextFast: 0, failures: 0, nextSlow: [], slowFailures: 0, busy: false }), st.get(p)!);

  const everything = () => [...rows.values()];
  // Watch list from the panel's last data.rows (the panel event is the only persisted record). Rows of `@` sources belong to pipelines and are rebuilt from their events.
  function load() {
    rows.clear();
    const p = o.panels.panels().find((x) => x.panelId === 'jobs');
    const list = isObj(p?.data) && Array.isArray(p.data.rows) ? p.data.rows : [];
    const ok: Row[] = [];
    for (const r0 of list) { const r = r0; if (isObj(r) && typeof r.id === 'string' && typeof r.source === 'string' && !r.source.startsWith('@') && !r.check && (STATES as readonly string[]).includes(r.state as string)) ok.push({ ...(r as unknown as Row), runnerId: rid(r.source as string, r.id as string) }); }
    for (const r of ok) if (r.pollSOverride !== undefined && pollSProblem(r.pollSOverride)) delete r.pollSOverride; // a bad stored tick is dropped
    // Over the cap, finished rows go (oldest first); an unfinished row is never cut.
    let drop = ok.length - MAX_ROWS;
    for (const r of ok) { if (drop > 0 && TERMINAL.has(r.state)) { drop--; continue; } rows.set(key(r.source, r.id), r); }
    lastJson = JSON.stringify(list); // what the panel holds now: the next publish writes only when the rows differ from it (also the pipeline rows)
  }

  function badge(): Panel['badge'] {
    const all = everything().filter((r) => !r.parent); // a run watched for a pipeline item shows in that pipeline's panel, not here
    const n = (f: (r: Row) => boolean) => all.filter(f).length;
    const failed = n((r) => r.state === 'failed'), stale = n((r) => !!r.stale), waiting = n((r) => r.state === 'waiting'), active = n((r) => r.state === 'running' || r.state === 'queued');
    if (failed) return { text: `✕${failed}`, level: 'error' };
    if (stale) return { text: '⚠', level: 'warn' };
    if (waiting) return { text: `◐${waiting}`, level: 'warn' };
    if (active) return { text: `▶${active}`, level: 'active' };
    return undefined; // all finished: no badge, a tab must not say "all fine"
  }
  // setPanel only when the rows really changed; time passing is no change.
  function publish() {
    const list = everything();
    if (!list.length) { if (lastJson !== '[]') { lastJson = '[]'; o.panels.removePanel('jobs'); } return; }
    const json = JSON.stringify(list);
    if (json === lastJson) return;
    lastJson = json;
    o.panels.setPanel({ panelId: 'jobs', kind: 'jobs', title: 'Jobs', data: { rows: list }, badge: badge() }, { rows: list.filter((r) => !r.check) }); // check rows are not logged: load() drops them and the pipelines rebuild them from their events
  }
  function status() {
    // busy, backlog (queue entries waiting) and roundMs (the last round's duration) say whether a source keeps up with its pollS; an outdated manifest is a panel note, never an arbiter turn.
    const detail = [...st.entries()].filter(([p]) => [...rows.values()].some((r) => r.source === p)).map(([p, s]) => s.last && { ...(s.outdated ? { ...s.last, outdated: s.outdated } : s.last), busy: s.busy, backlog: queue.size(p), roundMs: s.roundMs }).filter(Boolean) as RunnerSourceStatus[];
    const bad = detail.find((d) => !d.ok);
    o.panels.setPanelStatus({ panelId: 'jobs', at: now(), ok: !bad, error: bad?.error, detail });
  }

  // Finished rows are not polled again; a check row is polled for good (its state may flip back).
  const polled = (r: Row, p: string) => r.source === p && (!!r.check || !TERMINAL.has(r.state));
  // A check row and a row with its own tick keep their own due time; the others run with the round of the runner source.
  const own = (r: Row) => !!r.check || r.pollSOverride !== undefined;
  const gap = (r: Row, m: { pollS: number }) => Math.max(effectivePollS(r, m), r.every ?? 0) * 1000;
  const pollIds = (p: string) => [...new Set([...rows.values()].filter((r) => polled(r, p)).map((r) => r.id))];
  const sources = () => [...new Set([...rows.values()].map((r) => r.source))];
  // Runner sources with a row to poll: a runner source with only finished rows needs no run, no hash, no timer.
  const pollable = () => sources().filter((p) => pollIds(p).length);
  const allowedNow = (p: string) => activeIn(p, o.allowed?.());

  // Marks every row of a runner source that cannot run (disabled, changed, not approved).
  function markStale(p: string, why: string | undefined) {
    for (const r of rows.values()) if (r.source === p) { if (why) r.stale = why; else delete r.stale; }
  }

  // ---- daemon supervisor ----
  // One entry per daemon runner of this workspace. Spawns, signals and restarts go through the queue of the type; the status file is read every tick (a file read, never queued).
  type D = { runnerId: string; source: string; itemId: string; argv: string[]; policy: 'kill_on_stop' | 'survive'; pid?: number; init: boolean; failures: number; nextStart: number; upSince?: number; startQueued?: boolean; signalAt?: number; stampAtSignal?: string; stale?: string };
  const daemons = new Map<string, D>();
  const bg = new Set<Promise<unknown>>();
  const later = (pr: Promise<unknown>) => { const w = pr.catch(() => {}).finally(() => bg.delete(w)); bg.add(w); };

  // Kills one daemon (whatever the restart policy) and drops its waiting queue entries.
  function stopRunner(runnerId: string) {
    queue.removeRunner(runnerId);
    const d = daemons.get(runnerId);
    daemons.delete(runnerId);
    const pid = d?.pid ?? readPid(runnerId);
    if (pid === undefined) return;
    later(killDaemon(runnerId, pid)); // the record in the state folder verifies the pid: no registry needed
  }
  // Also the daemons of this workspace that no supervisor entry knows yet (a `survive` daemon of the last server life): found by the records in the state folder.
  const stopType = (p: string) => { for (const id of new Set([...[...daemons.values()].filter((d) => d.source === p).map((d) => d.runnerId), ...daemonsOfType(p, ws)])) stopRunner(id); };

  async function startNow(d: D) {
    d.startQueued = false;
    if (daemons.get(d.runnerId) !== d || !on()) return;
    const row = [...rows.values()].find((x) => (x.runnerId ?? rid(x.source, x.id)) === d.runnerId);
    if (!row || TERMINAL.has(row.state)) return;
    let loaded: RunnerLoaded;
    try { if (!allowedNow(d.source)) throw new Error(`runner source ${d.source} is not enabled for this workspace`); loaded = useRunner(d.source); } catch { stopType(d.source); return; } // the hash pin, checked before every spawn
    const m = loaded.manifest;
    if (runningDaemons.size >= getRunnersConfig().limits.maxDaemons) return; // over the cap the runner waits: the next tick asks again
    d.argv = buildArgv(loaded.folder, m, [d.itemId]);
    const old = readPid(d.runnerId);
    if (old !== undefined && daemonUp(d.runnerId, old)) { await killDaemon(d.runnerId, old); if (daemons.get(d.runnerId) !== d) return; } // a leftover of a crashed server under kill_on_stop
    const res = spawnDaemon({ runnerId: d.runnerId, itemId: d.itemId, type: d.source, ws, argv: d.argv, cwd: m.cwd === null ? loaded.folder : resolve(loaded.folder, m.cwd), env: buildEnv(m, d.itemId) });
    if (!res.ok) {
      d.nextStart = now() + backoffMs(effectivePollS({ source: d.source }, m), d.failures++);
      d.stale = `daemon did not start: ${res.error}`;
      logExit({ type: d.source, runnerId: d.runnerId, kind: 'start', code: null, durationMs: 0, error: res.error });
      return;
    }
    d.pid = res.pid; d.upSince = now(); d.stale = undefined; d.signalAt = undefined;
    runningDaemons.add(d.runnerId);
    logStart({ type: d.source, runnerId: d.runnerId, pid: res.pid, mode: 'daemon' });
  }
  function sendSignal(d: D) {
    if (daemons.get(d.runnerId) !== d || d.pid === undefined || !daemonUp(d.runnerId, d.pid)) return; // the pid may have died since the queue entry was made
    try { process.kill(d.pid, 'SIGUSR1'); } catch { return; }
    if (d.signalAt === undefined) { d.signalAt = now(); d.stampAtSignal = statusStamp(d.runnerId); }
    logSignal({ type: d.source, runnerId: d.runnerId, waitMs: 0, pid: d.pid });
  }
  // The daemon of this server's last life: re-attached under `survive` when the pid is alive and is the process spawn recorded (same start time); never adopted otherwise.
  function adopt(d: D) {
    const pid = readPid(d.runnerId);
    if (pid === undefined) return;
    if (d.policy === 'survive' && daemonUp(d.runnerId, pid)) { d.pid = pid; d.upSince = now(); runningDaemons.add(d.runnerId); logReattach({ type: d.source, runnerId: d.runnerId, pid }); }
    else if (!daemonUp(d.runnerId, pid)) removePid(d.runnerId); // dead pid file or a foreign process: not ours
  }
  // One tick of one daemon runner: re-attach or start it, notice an exit, queue the signal. Returns nothing; startNow and sendSignal run on a queue turn.
  function supervise(r: Row, loaded: RunnerLoaded) {
    const m = loaded.manifest, runnerId = r.runnerId ?? rid(r.source, r.id), t = now();
    let d = daemons.get(runnerId);
    if (!d) daemons.set(runnerId, d = { runnerId, source: r.source, itemId: r.id, argv: [], policy: m.restartPolicy ?? 'kill_on_stop', init: false, failures: 0, nextStart: 0 });
    d.argv = buildArgv(loaded.folder, m, [r.id]); d.policy = m.restartPolicy ?? 'kill_on_stop';
    if (!d.init) { d.init = true; adopt(d); }
    if (d.pid !== undefined && !daemonUp(runnerId, d.pid)) {
      const up = d.upSince === undefined ? 0 : t - d.upSince;
      logExit({ type: d.source, runnerId, kind: 'start', code: null, durationMs: up });
      removePid(runnerId); runningDaemons.delete(runnerId); d.pid = undefined; d.upSince = undefined;
      if (up >= 4 * effectivePollS({ source: d.source }, m) * 1000) d.failures = 0; // it ran long enough: the backoff starts again at 1x
      d.nextStart = t + backoffMs(effectivePollS({ source: d.source }, m), d.failures++);
      d.stale = 'daemon is not running, it is restarted';
    }
    if (d.pid !== undefined) { capStderr(runnerId); runs.daemonTail(rctx(r)); } // the daemon keeps writing: the log is cut on every tick, the run log tails it
    const q = { type: r.source, runnerId, item: r.id, argv: d.argv, pass: m.env.pass, tickS: m.queueTickS };
    if (d.pid === undefined) {
      if (!d.startQueued && t >= d.nextStart) { d.startQueued = true; queue.enqueue({ ...q, kind: 'start', run: () => startNow(d!), drop: () => { d!.startQueued = false; } }); }
      return;
    }
    const stamp = statusStamp(runnerId), limit = Math.max(m.timeoutS, 3 * effectivePollS({ source: d.source }, m)) * 1000;
    if (d.signalAt !== undefined && stamp !== d.stampAtSignal) d.signalAt = undefined; // the daemon wrote since the signal
    // A daemon installs its SIGUSR1 handler before its first status write, so it gets no signal (the default action ends it) until a status file exists.
    if (stamp === undefined) d.stale = d.upSince !== undefined && t - d.upSince > limit ? `no status written within ${Math.round(limit / 1000)}s after the start` : undefined;
    else d.stale = d.signalAt !== undefined && t - d.signalAt > limit ? `no status update within ${Math.round(limit / 1000)}s after a signal` : undefined;
    if (stamp === undefined) return;
    queue.enqueue({ ...q, kind: 'signal', run: () => sendSignal(d!) });
  }
  // The status files of the due rows become their answers (one validated status object per runner, like a oneshot output).
  function daemonRound(p: string, loaded: RunnerLoaded, targets: Row[]): RunResult {
    const res: RunResult = { ok: true, rows: new Map(), failed: new Map(), warnings: [], skipped: new Set() };
    for (const r of targets) {
      supervise(r, loaded);
      const text = readStatus(r.runnerId ?? rid(p, r.id));
      if (text === undefined) continue;
      if (typeof text === 'object') { res.ok = false; res.failed.set(r.id, { error: text.error }); continue; }
      const parsed = parseOutput(text, [r.id], 'fast', loaded.manifest);
      if (!parsed.ok) { res.ok = false; res.failed.set(r.id, { error: parsed.error, errorKind: parsed.errorKind }); continue; }
      const got = parsed.rows.get(r.id);
      if (got) res.rows.set(rkey(r), got);
    }
    return res;
  }
  // stop: server shutdown, restart_policy decides. dispose: the workspace goes, every daemon is killed.
  async function shutdown(all: boolean) {
    started = false; if (timer) clearTimeout(timer); timer = undefined;
    const ds = [...daemons.values()];
    daemons.clear();
    for (const d of ds) queue.removeRunner(d.runnerId);
    await Promise.all(ds.map((d) => (all || d.policy === 'kill_on_stop' ? killDaemon(d.runnerId, d.pid) : void runningDaemons.delete(d.runnerId)))); // survive: pid file stays for the next start
    await Promise.all([...bg]);
  }

  // The row update of one call's answer: one row of `targets` gets its new state and fields, its state change is logged and appended to `changes`. Nothing else: the caller publishes.
  function rowUpdate(p: string, m: RunnerManifest, changes: Change[], target: Row, got: any, at: string) {
    // Another answer of the same race (a cancel's fresh poll against the round's stale one) may have replaced the row object already: apply to the row as it is now, not to the captured one.
    const r = rows.get(rkey(target));
    if (!r || !got) return; // the row went (unwatched) or the source printed none for the id
    const id = r.id;
    const next: Row = { id, source: p, runnerId: r.runnerId ?? rid(p, id), state: got.state };
    if (r.parent) next.parent = r.parent;
    if (r.pollSOverride !== undefined) next.pollSOverride = r.pollSOverride;
    if (r.check) { next.check = r.check; if (r.every) next.every = r.every; }
    for (const f of ROW_FIELDS) if (got[f] !== undefined) (next as any)[f] = got[f];
    if (got.label !== undefined) next.srcLabel = got.label;
    else if (r.srcLabel !== undefined && m.slow.some((sf) => sf.field === 'label')) next.srcLabel = r.srcLabel; // a slow label survives the fast run, which does not return one
    // The watch label wins over the source's label.
    if (r.watchLabel) next.label = next.watchLabel = r.watchLabel;
    // Slow values and their fetch times survive a fast run.
    for (const sf of m.slow) if (r.asOf?.[sf.field] && (r as any)[sf.field] !== undefined) { (next as any)[sf.field] = (r as any)[sf.field]; (next.asOf ??= {})[sf.field] = r.asOf[sf.field]; }
    next.changedAt = r.changedAt ?? at;
    if (r.state !== next.state) {
      runs.runState(rctx(r), r.state, next.state);
      next.changedAt = at;
      const c: Change = { id, source: p, runnerId: next.runnerId, label: next.label, from: r.state, to: next.state, detail: next.detail, step: next.step, error: next.error, link: next.link };
      const n = m.notify, must = TERMINAL.has(next.state) && o.always?.(p, id);
      if (r.check) { /* display only: a check never reaches the arbiter */ }
      else if (r.pending) { if (must) changes.push(c); } // the first state of a new watch is no change, unless someone must hear that it is final
      else if (n === 'any' || (n === 'terminal' && TERMINAL.has(next.state)) || (n === 'failed' && next.state === 'failed') || must) changes.push(c);
    }
    rows.set(rkey(r), next);
    if (TERMINAL.has(next.state)) runs.runEnd(rctx(r), next.state); // the run is over: the log closes and the retention runs
    if (m.mode === 'daemon' && TERMINAL.has(next.state)) stopRunner(next.runnerId!); // a finished runner needs no daemon
  }
  // The per-call handler of a fast run: the run log line, the own due time of the row, the row update, then the panel. Called the moment the call settles, so no row waits for another.
  const onRowOf = (p: string, m: RunnerManifest, changes: Change[], targets: Row[]) => (x: RowResult) => {
    const t = now(), at = new Date(t).toISOString();
    for (const r of targets) if (r.id === x.id) {
      if (x.skipped) runs.runTickDone(rctx(r), { ok: true, pollS: effectivePollS(r, m), timeoutS: m.timeoutS, skipped: true });
      else runs.runTickDone(rctx(r), { ok: !x.error, state: x.got?.state, error: x.error, pollS: effectivePollS(r, m), timeoutS: m.timeoutS });
      if (own(r)) nextCheck.set(rkey(r), t + gap(r, m)); // whether or not the run answered for it
      rowUpdate(p, m, changes, r, x.got, at);
    }
    publish();
  };
  // The end of one poll part (a source's round, or a fresh bind served while a round runs): the panel, the status, then one batched onChanges call with this part's changes.
  function flushPart(p: string, changes: Change[]) {
    publish(); status();
    if (changes.length) try { o.onChanges?.(changes); } catch (e) { console.warn(`runners ${ws}: onChanges for ${changes.length} changes of ${p}: ${String(e)}`); }
  }
  // What the run logs must never show: the env values of this exact approval (the {id} forms of env.set per job id included).
  function ensureSecrets(p: string, loaded: RunnerLoaded) {
    const m = loaded.manifest;
    if (secretsDone.get(p) !== loaded.sha256) { // a re-approval refreshes them
      secretsDone.set(p, loaded.sha256);
      const vals = Object.values(buildEnv(m)).filter((v): v is string => typeof v === 'string' && v.length >= 6);
      for (const v of Object.values(m.env.set)) if (v.includes('{id}')) for (const id of pollIds(p)) { const s = v.replaceAll('{id}', id); if (s.length >= 6 && !vals.includes(s)) vals.push(s); } // buildEnv fills {id} per job: that runtime value must be masked too
      runs.runSecrets(p, vals);
    }
  }
  // One source's round part: the poll, then its own flush. A source never waits for another source's round.
  async function pollOne(p: string, force?: boolean) {
    const changes: Change[] = [];
    try { await pollOnce(p, changes, force); } catch (e) {
      const s = state(p), error = (e as Error).message;
      s.last = { source: p, at: now(), ok: false, error };
      s.nextFast = now() + backoffMs(getRunnersConfig().defaults.pollS, s.failures++);
    }
    flushPart(p, changes);
  }
  // A fresh bind while the source's round runs: its calls go through the queue at once, each row applies as its own call resolves, and its changes flush on their own. No round bookkeeping (nextFast, backoff, the slow cadence stay with the round).
  async function pollFresh(p: string, ids: string[]) {
    const s = state(p), changes: Change[] = [];
    try {
      let loaded: RunnerLoaded;
      try {
        if (!allowedNow(p)) throw new Error(`runner source ${p} is not enabled for this workspace`);
        loaded = useRunner(p);
      } catch (e) { // the same gate as a round: a disabled, changed or unapproved source gets no fresh poll either
        const msg = (e as Error).message;
        markStale(p, msg);
        stopType(p); // a daemon of a changed, disabled or unapproved type is killed whatever its restart policy
        s.last = { source: p, at: now(), ok: false, error: msg };
        return;
      }
      const m = loaded.manifest;
      ensureSecrets(p, loaded);
      const targets = [...rows.values()].filter((r) => polled(r, p) && ids.includes(r.id)); // finished rows are never polled again, also not on a fresh bind
      if (m.mode === 'daemon') { // status files, no calls: the rows apply at once, and a fresh daemon starts through the queue like in a round
        const fast = daemonRound(p, loaded, targets);
        const at = new Date(now()).toISOString();
        for (const r of targets) rowUpdate(p, m, changes, r, fast.rows.get(rkey(r)), at);
        for (const r of targets) { const cur = rows.get(rkey(r)), d = daemons.get(cur?.runnerId ?? ''); if (cur && d?.stale) cur.stale = d.stale; }
        s.last = { source: p, at: now(), ok: fast.ok, error: [...fast.failed.values()][0]?.error };
        publish();
        return;
      }
      const freshIds = [...new Set(targets.map((r) => r.id))];
      for (const r of targets) runs.runTick(rctx(r), redactArgv(buildArgv(loaded.folder, m, m.batch ? freshIds : [r.id]), m.env.pass).join(' ')); // the log line "tick N: <argv>"
      const fast = await runRunner(loaded.folder, m, freshIds, 'fast', via(p), onRowOf(p, m, changes, targets));
      const first = [...fast.failed.values()][0];
      s.last = { source: p, at: now(), ok: fast.ok, error: first?.error, errorKind: first?.errorKind };
    } catch (e) {
      s.last = { source: p, at: now(), ok: false, error: (e as Error).message };
    } finally { flushPart(p, changes); }
  }
  function useRunner(name: string): RunnerLoaded {
    return o.registry.use(name) as RunnerLoaded;
  }
  async function pollOnce(p: string, changes: Change[], force?: boolean) {
    const s = state(p);
    if (s.busy) return;
    s.busy = true;
    const t0 = now();
    try {
      let loaded;
      try {
        if (!allowedNow(p)) throw new Error(`runner source ${p} is not enabled for this workspace`);
        loaded = useRunner(p);
        if (s.changedNoticed) s.changedNoticed = false;
        markStale(p, undefined);
      } catch (e) {
        const msg = (e as Error).message;
        markStale(p, msg);
        stopType(p); // a daemon of a changed, disabled or unapproved type is killed whatever its restart policy
        s.last = { source: p, at: now(), ok: false, error: msg };
        s.nextFast = now() + backoffMs(getRunnersConfig().defaults.pollS, s.failures++);
        if (/files changed/.test(msg) && !s.changedNoticed) { s.changedNoticed = true; o.onNotice?.({ kind: 'changed', source: p, text: `runner source ${p}: files changed since approval; its jobs are stale until the user approves again` }); }
        return;
      }
      const m = loaded.manifest;
      ensureSecrets(p, loaded);
      s.outdated = m.schema < formats().manifest.current ? `manifest is format version ${m.schema}, Jarvis writes ${formats().manifest.current}: the runner source still runs; migrate it by hand (docs/FORMAT-CHANGES.md), it is not rewritten` : undefined;
      const wake = (t: number) => Math.min(t + effectivePollS({ source: p }, m) * 1000, ...[...rows.values()].filter((r) => polled(r, p)).map((r) => (own(r) ? nextCheck.get(rkey(r)) ?? t : t + effectivePollS(r, m) * 1000)));
      const targets = [...rows.values()].filter((r) => polled(r, p) && (!own(r) || force || (nextCheck.get(rkey(r)) ?? 0) <= t0));
      const ids = [...new Set(targets.map((r) => r.id))], all = pollIds(p); // slow fields run once per source, so they get every polled id, not only the check rows due now
      if (!ids.length) { s.nextFast = wake(t0); return; }
      const daemon = m.mode === 'daemon';
      if (!daemon) for (const r of targets) runs.runTick(rctx(r), redactArgv(buildArgv(loaded.folder, m, m.batch ? ids : [r.id]), m.env.pass).join(' ')); // the log line "tick N: <argv>" (a batch sweep logs the argv of the whole sweep)
      const fast = daemon ? daemonRound(p, loaded, targets) : await runRunner(loaded.folder, m, ids, 'fast', via(p), onRowOf(p, m, changes, targets));
      const t = now();
      s.roundMs = t - t0;
      if (s.roundMs > effectivePollS({ source: p }, m) * 1000) console.warn(`runners ${ws}: the poll round of ${p} took ${Math.round(s.roundMs / 1000)}s, over its pollS of ${effectivePollS({ source: p }, m)}s (${queue.size(p)} entries waiting in its queue)`); // stderr goes to server.log
      if (daemon) { // the daemon answers came from status files, synchronously: they apply here, a row per its own file
        const at = new Date(t).toISOString();
        for (const r of targets) rowUpdate(p, m, changes, r, fast.rows.get(rkey(r)), at);
        for (const r of targets) { const cur = rows.get(rkey(r)), d = daemons.get(cur?.runnerId ?? ''); if (cur && d?.stale) cur.stale = d.stale; }
        publish();
      }
      if (fast.ok) { s.failures = 0; s.nextFast = wake(t); s.down = undefined; s.downNoticed = false; }
      else {
        s.failures++; s.nextFast = t + backoffMs(effectivePollS({ source: p }, m), s.failures - 1);
        s.down ??= t;
        if (!s.downNoticed && t - s.down >= (o.unreachableMs ?? getRunnersConfig().limits.unreachableNoticeMin * 60_000) && [...rows.values()].some((r) => r.source === p && !r.check && !TERMINAL.has(r.state))) {
          s.downNoticed = true; o.onNotice?.({ kind: 'unreachable', source: p, text: `runner source ${p} has been unreachable for ${Math.round((t - s.down) / 60000)} min while its jobs run` });
        }
      }
      const first = [...fast.failed.values()][0];
      s.last = { source: p, at: t, ok: fast.ok, error: first?.error, errorKind: first?.errorKind };

      if (fast.ok || fast.rows.size) await slowRun(p, loaded, all);
    } finally { s.busy = false; s.roundMs = now() - t0; }
  }

  // `ids` (all polled rows) were taken before the fast run, so rows that just finished still get their slow values.
  async function slowRun(p: string, loaded: RunnerLoaded, ids: string[]) {
    const m = loaded.manifest, s = state(p);
    if (!m.slow.length) return;
    const t = now();
    const dueFields = m.slow.filter((_, i) => (s.nextSlow[i] ?? 0) <= t);
    if (!dueFields.length) return;
    if (!ids.length) return;
    // Fields due now share one run, with the keys of the fields that are due. Its output is not part of the run log.
    const sub: RunnerManifest = { ...m, slow: dueFields };
    const res = await runRunner(loaded.folder, sub, ids, 'slow', { ...via(p), onOutput: undefined });
    const at = new Date(now()).toISOString();
    for (const [id, got] of res.rows) for (const r of [...rows.values()].filter((x) => x.id === id && x.source === p)) {
      for (const f of dueFields) if (got[f.field] !== undefined) {
        if (f.field === 'label') { r.srcLabel = got.label; if (r.watchLabel) continue; } // the watch label stays on top
        (r as any)[f.field] = got[f.field]; (r.asOf ??= {})[f.field] = at;
      }
    }
    m.slow.forEach((f, i) => { if (dueFields.includes(f)) s.nextSlow[i] = now() + (res.ok ? f.everyS * 1000 : Math.min(f.everyS * 1000, backoffMs(effectivePollS({ source: p }, m), ++s.slowFailures))); });
    if (res.ok) { s.slowFailures = 0; if (s.last?.error?.startsWith('slow run: ')) s.last = { source: p, at: now(), ok: true }; }
    else {
      const f = [...res.failed.values()][0];
      s.last = { source: p, at: now(), ok: false, error: `slow run: ${f?.error ?? 'failed'}`, errorKind: f?.errorKind };
    }
  }

  async function round(ps: string[], force?: boolean) {
    if (!on()) return;
    await Promise.all(ps.map((p) => pollOne(p, force)));
  }

  // Runs every runner source whose next poll is due at `t`. Called by the timer; tests call it with a fake clock.
  const tick = async (t = now()) => { if (!on()) return; await round(pollable().filter((p) => (state(p).nextFast <= t))); };
  function arm() {
    if (!started || o.timers === false || timer || !on()) return;
    const due = pollable();
    if (!due.length) return;
    const next = Math.min(...due.map((p) => state(p).nextFast), now() + 5000);
    timer = setTimeout(async () => { timer = undefined; try { await tick(); } catch {} finally { arm(); } }, Math.max(50, Math.min(next - now(), 5000)));
    timer.unref();
  }

  function addRows(source: string, ids: string[], given: Record<string, string> = {}, parent?: string) {
    for (const id of ids) {
      const l = clean(given[id], 200);
      const old = rows.get(key(source, id));
      if (old) {
        if (l) old.label = old.watchLabel = l;
        if (parent) { old.parent = parent; if (TERMINAL.has(old.state)) { old.state = 'unknown'; old.pending = true; delete old.stale; runs.runStart({ source, runnerId: rid(source, id), job: id, ws }); } } // a pipeline asks again: the old final status must not answer for the new wait, and the old run is over
        continue;
      }
      rows.set(key(source, id), { id, source, runnerId: rid(source, id), state: 'unknown', pending: true, ...(l ? { label: l, watchLabel: l } : {}), ...(parent ? { parent } : {}) });
      runs.runStart({ source, runnerId: rid(source, id), job: id, ws });
    }
  }

  load();
  if (on()) {
    o.panels.onPanelAction('jobs', async (action: string, args: any) => {
      if (action === 'unwatch') {
        const ids = Array.isArray(args?.ids) ? args.ids : [args?.id];
        const source = typeof args?.source === 'string' ? args.source : undefined;
        return { removed: ids.reduce((n: number, id: unknown) => n + unwatch(String(id ?? ''), source).removed, 0) };
      }
      if (action === 'clear') return clear({ keepCurrent: args?.keepCurrent !== false, ids: Array.isArray(args?.ids) ? args.ids : undefined });
      // Check now acks at once: the reply frees the client's spinner whatever the round costs, however slow the
      // runner source, also on a panel whose rows render nothing (a restored pipeline watch is polled but never
      // shown). The forced round still starts now, and its flush sends panel_status, changed rows or not, so the
      // UI hears it landed. refresh() stays the awaited form: the way tests drive one full forced round.
      if (action === 'refresh') { void refresh().catch((e) => console.warn(`runners ${ws}: refresh: ${String(e)}`)); return { rows: rows.size }; }
      throw Object.assign(new Error(`unknown jobs action "${action}"`), { status: 400 });
    });
  }

  // A removed row takes its waiting queue entries with it, unless another row of this workspace still needs the same id.
  const forget = (r: Row) => { runs.runEnd(rctx(r), 'unwatched'); if (![...rows.values()].some((x) => x.source === r.source && x.id === r.id)) queue.removeRunner(rid(r.source, r.id)); stopRunner(r.runnerId ?? rid(r.source, r.id)); };
  // A row an item of a pipeline waits on, not final yet, cannot be dropped: the item would never hear of its end.
  const held = (r: Row) => !TERMINAL.has(r.state) && !!o.always?.(r.source, r.id); // a final row was told already: removing it hangs nothing
  const refuse = (r: Row) => new Error(`${r.source} ${r.id} is waited on by a pipeline item: stop the pipeline or move the item on first`);
  function unwatch(id: string, source?: string) {
    const gone = [...rows.values()].filter((r) => r.id === id && !r.check && (!source || r.source === source));
    const h = gone.find(held);
    if (h) throw refuse(h);
    for (const r of gone) { rows.delete(key(r.source, r.id)); forget(r); }
    publish(); status();
    return { removed: gone.length };
  }
  // Drops the given ids; with keepCurrent drops every finished row (done, failed, stopped) and keeps queued, running, waiting and unknown ones.
  function clear(a: { ids?: string[]; keepCurrent?: boolean } = {}) {
    const ids = new Set(a.ids ?? []);
    let n = 0;
    const h = [...rows.values()].find((r) => ids.has(r.id) && !r.check && held(r));
    if (h) throw refuse(h);
    for (const [k, r] of [...rows]) if (!r.check && (ids.has(r.id) || (a.keepCurrent && TERMINAL.has(r.state)))) { rows.delete(k); forget(r); n++; } // a check row belongs to its pipeline item: only the pipeline drops it
    publish(); status();
    return { removed: n };
  }
  // Throws a one-line Error when jobs are off or the runner source is disabled here, not approved, changed or invalid. Runs nothing.
  function check(source: string) {
    if (!on()) throw new Error('runners are turned off (enabled is false in runners.json)');
    if (!allowedNow(source)) throw new Error(`runner source ${source} is not enabled for this workspace`);
    return useRunner(source);
  }
  // Adds ids to the watch list, without polling. Throws a one-line Error when the runner source or an id is refused.
  // While the source's round runs, the ids get their calls enqueued at once (pollFresh): first data does not wait for the round's end.
  function enlist(source: string, ids: string[], labels?: Record<string, string>, parent?: string) {
    return addWatch(source, ids, labels, parent).fresh;
  }
  function addWatch(source: string, ids: string[], labels?: Record<string, string>, parent?: string): { fresh: number; serve: Promise<void> | undefined } {
    const m = check(source).manifest;
    if (!Array.isArray(ids) || !ids.length) throw new Error('no ids given');
    const bad = ids.filter((i) => !idOk(m, i));
    if (bad.length) throw new Error(`id not accepted by runner source ${source}: ${JSON.stringify(String(bad[0]).slice(0, 60))}`);
    const fresh = [...new Set(ids)].filter((i) => !rows.has(key(source, i)));
    // Finished rows are no longer polled, so they do not count against the limit.
    const live = (i: string) => { const r = rows.get(key(source, i)); return !r || TERMINAL.has(r.state); };
    if (pollIds(source).length + [...new Set(ids)].filter(live).length > m.maxIds) throw new Error(`runner source ${source} allows at most ${m.maxIds} ids per workspace`);
    addRows(source, [...new Set(ids)], labels, parent);
    const s = state(source); s.nextSlow = [];
    let serve: Promise<void> | undefined;
    if (s.busy) serve = pollFresh(source, [...new Set(ids)]); // the round in progress would clobber a zeroed due time at its end: the fresh ids get their own calls instead
    else s.nextFast = 0; // the next round, at once, polls them
    publish();
    started = true;
    return { fresh: fresh.length, serve };
  }
  // A periodic check of a pipeline item: a display-only row under `parent`, polled for good. The same id may be a check of several items. Throws a one-line Error when the runner source or the id is refused or maxIds would be exceeded. Polls nothing.
  function enlistCheck(source: string, id: string, parent: string, name: string, everyS?: number) {
    const m = check(source).manifest;
    if (!idOk(m, id)) throw new Error(`id not accepted by runner source ${source}: ${JSON.stringify(String(id).slice(0, 60))}`);
    const k = `${source}\0${id}\0${parent}\0${name}`;
    if (rows.has(k)) return false;
    const ids = pollIds(source);
    if (!ids.includes(id) && ids.length + 1 > m.maxIds) throw new Error(`runner source ${source} allows at most ${m.maxIds} ids per workspace`);
    rows.set(k, { id, source, runnerId: checkRunnerIdOf(ws, source, id, parent, name), state: 'unknown', pending: true, parent, check: name, ...(everyS && { every: everyS }) });
    const s = state(source); s.nextSlow = [];
    if (s.busy) void pollFresh(source, [id]); // the round in progress would clobber a zeroed due time at its end
    else s.nextFast = 0;
    publish();
    started = true;
    return true;
  }
  // Drops the check rows of an item (or one check of it). Returns how many went.
  function unwatchParent(parent: string, check?: string) {
    const gone = [...rows].filter(([, r]) => r.check && r.parent === parent && (!check || r.check === check));
    for (const [k, r] of gone) { rows.delete(k); nextCheck.delete(`${r.source}\0${r.id}\0${r.parent}\0${r.check}`); forget(r); }
    if (gone.length) publish();
    return gone.length;
  }
  const poll = async (source: string) => { await round([source]); arm(); };
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
  // The row of a runner of this workspace; undefined for a runnerId of another source or another workspace.
  const runnerRow = (runnerId: string, source?: string) => [...rows.values()].find((r) => r.runnerId === runnerId && (!source || r.source === source));
  // Cancels one runner's job with the cancel command of its runner source: only on an explicit request (a tool call or a click), never in a poll. Bypasses the queue.
  // Refused (nothing runs) when the runnerId is not one of this workspace under that source, for a source without `cancel`, for a row that already ended, and like watch for a disabled, unapproved or changed one. The outcome goes to onCancel, then the source is polled.
  async function cancel(source: string, runnerId: string): Promise<CancelResult> {
    let l;
    try { l = check(source); } catch (e) { throw fail(409, (e as Error).message); }
    const m = l.manifest, row = runnerRow(runnerId, source);
    if (!row || row.check) throw fail(404, `runner ${JSON.stringify(String(runnerId).slice(0, 40))} is not a runner of runner source ${source} in this workspace`);
    if (!m.cancel) throw fail(400, `runner source ${source} cannot cancel jobs (no cancel in its manifest)`);
    if (!idOk(m, row.id)) throw fail(400, `id not accepted by runner source ${source}: ${JSON.stringify(String(row.id).slice(0, 60))}`);
    if (TERMINAL.has(row.state)) throw fail(400, `job ${JSON.stringify(String(row.id).slice(0, 40))} already ended (${row.state}): cancel needs a job that still runs`); // else the run log would invent a run that never ends
    runs.runCancel({ source, runnerId, job: row.id, ws });
    const r = await runCancel(l.folder, m, row.id, runnerId);
    o.onCancel?.({ source, id: row.id, runnerId, ...r });
    if (state(source).busy) void pollFresh(source, [row.id]); // a poll already running may have read the state before the cancel: the row is asked again at once, not at the round's end
    else await poll(source);
    return r;
  }
  // The runners of this workspace for the Runners dialog (pipeline check rows are not listed: their tick comes from the pipeline spec).
  function runners() {
    const infos = new Map(o.registry.list().map((i) => [i.name, i]));
    return [...rows.values()].filter((r) => !r.check).map((r) => {
      const runnerId = r.runnerId ?? rid(r.source, r.id), m = infos.get(r.source)?.manifest;
      return { runnerId, source: r.source, id: r.id, mode: m?.mode ?? null, pid: daemons.get(runnerId)?.pid ?? null, state: r.state, queued: queue.waiting(runnerId), pollS: (m && effectivePollS(r, m)) || null, pollSOverride: r.pollSOverride ?? null };
    });
  }
  // Sets (or with null removes) the tick of one runner and applies it now: the next due time is recomputed, a daemon is not restarted. Throws an Error with a `status` (404 unknown, 400 bad value or pipeline check row, 409 runner source not approved).
  function setPollS(runnerId: string, pollS: number | null) {
    const r = runnerRow(runnerId);
    if (!r) throw fail(404, `no runner ${JSON.stringify(String(runnerId).slice(0, 40))} in this workspace`);
    if (r.check) throw fail(400, `runner ${runnerId} is a pipeline check: its interval comes from the pipeline spec and cannot be changed here`);
    if (o.registry.list().find((i) => i.name === r.source)?.state !== 'approved') throw fail(409, `runner source ${r.source} is not approved`);
    if (pollS !== null) { const p = pollSProblem(pollS); if (p) throw fail(400, p); }
    const k = rkey(r);
    if (pollS === null) { delete r.pollSOverride; nextCheck.delete(k); } else { r.pollSOverride = pollS; nextCheck.set(k, now() + pollS * 1000); }
    const s = state(r.source); if (pollS !== null) s.nextFast = Math.min(s.nextFast, now() + pollS * 1000); // the round wakes for the new due time
    publish();
    arm();
    return { runnerId, source: r.source, id: r.id, pollS };
  }
  // A change of the runner source's poll override ("Poll every") recomputes the due times the same way: the next round
  // comes at once, the due times of the rows without their own tick are dropped and rescheduled, a daemon is not restarted.
  function retime(p: string) {
    for (const r of rows.values()) if (r.source === p && r.pollSOverride === undefined) nextCheck.delete(rkey(r));
    const s = state(p);
    if (s.busy) void pollFresh(p, pollIds(p)); // the round in progress would clobber a zeroed due time at its end
    else s.nextFast = 0;
    arm();
  }
  // Adds ids to the watch list and polls now: a full round when the source is idle, only the new ids while one runs.
  async function watch(source: string, ids: string[], labels?: Record<string, string>, parent?: string) {
    const { fresh, serve } = addWatch(source, ids, labels, parent);
    await (serve ?? poll(source));
    return { added: fresh, rows: [...rows.values()].filter((r) => r.source === source && ids.includes(r.id)) };
  }
  const refresh = async () => { await round(sources(), true); return { rows: rows.size }; };

  return {
    watch, enlist, enlistCheck, unwatchParent, poll, check, clear, unwatch, refresh, tick, load, cancel, runners, setPollS, retime,
    has: (source: string, id: string) => rows.has(key(source, id)),
    // The live row of an id (a watched run), and the check row of one item and check. Read-only, for a payload join: the pipeline panel shows these values.
    row: (source: string, id: string) => rows.get(key(source, id)),
    checkRow: (source: string, id: string, parent: string, check: string) => rows.get(`${source}\0${id}\0${parent}\0${check}`),
    // True when a poll has a row to run for (a finished row needs none; a check row always does).
    hasWork: () => pollable().length > 0,
    // Publishes the panel again after the pipelines changed their rows.
    republish() { if (on()) publish(); },
    // Resolves when the first round is done (daemons are started or re-attached by then, unless the queue holds their start back).
    start(): Promise<void> { started = true; if (!on()) return Promise.resolve(); for (const p of pollable()) state(p).nextFast = 0; return round(pollable()).catch(() => {}).finally(arm); },
    // Server shutdown: timers stop; kill_on_stop daemons are killed (SIGTERM, SIGKILL after limits.killGraceS), survive daemons keep running.
    stop: () => shutdown(false),
    // The workspace goes away: every daemon is killed whatever its policy.
    dispose: () => shutdown(true),
    // runners_status: from server memory, runs nothing.
    jobs: () => ({ rows: [...rows.values()], status: [...st.values()].map((s) => s.last).filter(Boolean) as RunnerSourceStatus[] }),
  };
}
export type Jobs = ReturnType<typeof createJobs>;
