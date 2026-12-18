// Run logs: every run of a job (one runnerId from the moment Jarvis starts watching it until the row reaches a
// terminal state or is unwatched) keeps a text log under <stateDir>/<runner source name>/runs/<runId>.log plus
// index.json (newest first, temp file and rename). Writes are append-only and synchronous (small batches); a write
// error never throws into the runner loop: one warning per source per hour, then silence.
// A source named like a daemon state folder (16 hex chars, the runnerId folders of <stateDir>) gets no logs at all.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRunnersConfig } from './runners-config.ts';
import { keepLogsOf } from './runner-settings.ts';
import { logLine } from '../server/perf.ts';

export type RunEntry = { runId: string; job: string; ws?: string; startedAt: number; endedAt?: number; state?: string; bytes?: number };
export type RunCtx = { source: string; runnerId: string; job: string; ws: string };

export const MAX_RUN_BYTES = 256 * 1024;
export const MAX_RUNS_BYTES = 5 * 1024 * 1024;
export const RUN_ID_RE = /^[a-z0-9._-]{1,80}$/;
const DAEMON_ID_RE = /^[0-9a-f]{16}$/;
const MAX_TICK_BYTES = 64 * 1024; // one tick's buffered stdout, a safety net over the caps of runProcess
const DROP_MARK = '(older lines dropped, 256 KB limit)';

const stamp = (at: number) => new Date(at).toTimeString().slice(0, 8); // HH:MM:SS, local time
const dirOf = (source: string) => join(getRunnersConfig().paths.stateDir, source, 'runs');
const fileOf = (source: string, runId: string) => join(dirOf(source), `${runId}.log`);
const sizeOf = (source: string, runId: string) => { try { return statSync(fileOf(source, runId)).size; } catch { return 0; } };

// ---- redaction: every line goes through this before it is written ----
// The values of the runner's own environment (at least 6 characters) and the common secret shapes.
const SECRET_SHAPES: [RegExp, string][] = [
  [/(token|secret|password|passwd|api[_-]?key|authorization)(["']?\s*[:=]\s*["']?)([^\s"',]+)/gi, '$1$2••••'],
  [/Bearer\s+\S+/gi, 'Bearer ••••'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '••••'],
  [/sk-[A-Za-z0-9_-]{20,}/g, '••••'],
  [/xox[abpr]-[A-Za-z0-9-]{10,}/g, '••••'],
];
export function redactLine(text: string, secrets: readonly string[] = []): string {
  let s = String(text);
  for (const v of secrets) if (typeof v === 'string' && v.length >= 6) s = s.split(v).join('••••');
  for (const [re, out] of SECRET_SHAPES) s = s.replace(re, out);
  return s;
}

// Run id: <jobId>-<startMs>, sanitised to [a-z0-9._-], at most 80 characters.
export const runIdOf = (job: string, startMs: number) => `${String(job).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}-${startMs}`.slice(0, 80);

// ---- the current runs of this server life (runnerId -> run) ----
type Live = { ctx: RunCtx; runId: string; startedAt: number; secrets: string[]; tick: number; settings: boolean; argv: string; out: string; err: string[]; errBuf: string; tail: number };
const live = new Map<string, Live>();
const secretsOf = new Map<string, string[]>();
const warnedAt = new Map<string, number>();
const offWarned = new Set<string>();

function logsOn(source: string): boolean {
  if (!DAEMON_ID_RE.test(source)) return true;
  if (!offWarned.has(source)) { offWarned.add(source); logLine(`runner runs: the source name ${JSON.stringify(source)} looks like a daemon state folder: its runs get no logs`); }
  return false;
}
function warn(source: string, e: unknown) {
  if (Date.now() - (warnedAt.get(source) ?? 0) < 3600_000) return;
  warnedAt.set(source, Date.now());
  logLine(`runner runs: writing the logs of ${source} failed: ${(e as Error).message}`);
}

// ---- index.json ----
function readIndex(source: string): RunEntry[] {
  try {
    const raw = JSON.parse(readFileSync(join(dirOf(source), 'index.json'), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((e: unknown): e is RunEntry => { const o = e as Record<string, unknown>; return typeof o?.runId === 'string' && RUN_ID_RE.test(o.runId) && typeof o?.job === 'string' && typeof o?.startedAt === 'number'; });
  } catch { return []; }
}
function writeIndex(source: string, list: RunEntry[]) {
  const p = join(dirOf(source), 'index.json'), tmp = `${p}.${process.pid}.tmp`;
  mkdirSync(dirOf(source), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`);
  renameSync(tmp, p);
}

// ---- writes ----
// Cuts the file to its newest half on a line boundary and puts the marker line first. Returns the new size.
function cut(source: string, runId: string): number {
  const f = fileOf(source, runId), buf = readFileSync(f);
  let start = Math.max(0, buf.length - Math.floor(MAX_RUN_BYTES / 2));
  const nl = buf.indexOf(10, start);
  if (nl >= 0 && nl + 1 < buf.length) start = nl + 1; // land on a line boundary
  truncateSync(f, 0);
  writeFileSync(f, DROP_MARK + '\n', { flag: 'a' });
  writeFileSync(f, buf.subarray(start), { flag: 'a' });
  return statSync(f).size;
}
function append(l: Live, text: string, at = Date.now()): void {
  try {
    const f = fileOf(l.ctx.source, l.runId);
    mkdirSync(dirOf(l.ctx.source), { recursive: true });
    let size = existsSync(f) ? statSync(f).size : 0;
    const line = Buffer.from(`${stamp(at)} ${redactLine(text, l.secrets)}\n`);
    if (size + line.length > MAX_RUN_BYTES) size = cut(l.ctx.source, l.runId);
    writeFileSync(f, line, { flag: 'a' });
  } catch (e) { warn(l.ctx.source, e); }
}

const mkLive = (ctx: RunCtx, runId: string, startedAt: number): Live => ({ ctx, runId, startedAt, secrets: secretsOf.get(ctx.source) ?? [], tick: 0, settings: false, argv: '', out: '', err: [], errBuf: '', tail: 0 });

// The current run of a runnerId: from this server's memory, or the open run of the index (a leftover the start
// sweep did not close, for example after a write error), or a fresh one (with a start line). Undefined when the
// source gets no logs.
function ensure(ctx: RunCtx): Live | undefined {
  if (!logsOn(ctx.source)) return undefined;
  let l = live.get(ctx.runnerId);
  if (l) return l;
  const open = readIndex(ctx.source).find((x) => x.job === ctx.job && (x.ws ?? '') === ctx.ws && x.endedAt === undefined);
  if (open && existsSync(fileOf(ctx.source, open.runId))) l = mkLive(ctx, open.runId, open.startedAt);
  else {
    const at = Date.now();
    l = mkLive(ctx, runIdOf(ctx.job, at), at);
    append(l, `job started, runner ${ctx.source}, job ${ctx.job}`, at);
    try { writeIndex(ctx.source, [{ runId: l.runId, job: ctx.job, ws: ctx.ws, startedAt: at, bytes: 0 }, ...readIndex(ctx.source)]); } catch (e) { warn(ctx.source, e); }
  }
  live.set(ctx.runnerId, l);
  return l;
}

// The environment values to mask in the lines of this source (the values buildEnv() passes, at least 6 characters).
export function runSecrets(source: string, secrets: string[]) {
  secretsOf.set(source, secrets);
  for (const l of live.values()) if (l.ctx.source === source) l.secrets = secrets;
}

// A new watch: always a new run, whatever the memory or the index holds.
export function runStart(ctx: RunCtx, at = Date.now()): void {
  if (!logsOn(ctx.source)) return;
  live.delete(ctx.runnerId);
  const l = mkLive(ctx, runIdOf(ctx.job, at), at);
  live.set(ctx.runnerId, l);
  append(l, `job started, runner ${ctx.source}, job ${ctx.job}`, at);
  try { writeIndex(ctx.source, [{ runId: l.runId, job: ctx.job, ws: ctx.ws, startedAt: at, bytes: 0 }, ...readIndex(ctx.source)]); } catch (e) { warn(ctx.source, e); }
}

// ---- one oneshot tick: argv first, then the buffered answer, then the outcome ----
export function runTick(ctx: RunCtx, argv: string): void { const l = ensure(ctx); if (l) l.argv = argv; }

export function runOut(ctx: RunCtx, stream: 'stdout' | 'stderr', text: string): void {
  const l = ensure(ctx);
  if (!l) return;
  if (stream === 'stdout') { l.out = (l.out + text).slice(-MAX_TICK_BYTES); return; }
  l.errBuf += text;
  const lines = l.errBuf.split('\n');
  l.errBuf = lines.pop() ?? '';
  for (const s of lines) if (s.trim()) l.err.push(s.trim().slice(0, 300));
  if (l.err.length > 200) l.err.splice(0, l.err.length - 200);
}

// The answer of one tick for one job: the JSON row of that id, pretty, at most 40 lines.
function prettyOut(text: string, job: string): string[] {
  const t = text.trim();
  if (!t) return [];
  let body = t;
  try {
    const j: unknown = JSON.parse(t);
    const row = Array.isArray((j as Record<string, unknown>)?.rows) ? ((j as { rows: Record<string, unknown>[] }).rows.find((r) => r?.id === job) ?? j) : j;
    body = JSON.stringify(row, null, 2);
  } catch { /* not JSON: the raw lines */ }
  const lines = body.replace(/\n$/, '').split('\n');
  return lines.length > 40 ? [...lines.slice(0, 40), '(answer cut at 40 lines)'] : lines;
}

export function runTickDone(ctx: RunCtx, o: { ok: boolean; state?: string; error?: string; pollS?: number; timeoutS?: number; skipped?: boolean }, at = Date.now()): void {
  const l = ensure(ctx);
  if (!l) return;
  l.tick++;
  if (l.errBuf.trim()) { l.err.push(l.errBuf.trim().slice(0, 300)); l.errBuf = ''; } // a process may end without a newline
  if (!l.settings && o.pollS != null && o.timeoutS != null) { l.settings = true; append(l, `poll every ${o.pollS} s, timeout ${o.timeoutS} s`, at); }
  if (l.argv) append(l, `tick ${l.tick}: ${l.argv}`, at);
  for (const s of prettyOut(l.out, ctx.job)) append(l, s, at);
  for (const s of l.err) append(l, s, at);
  append(l, o.skipped ? 'tick skipped: the request was dropped, the next poll asks again' : o.ok ? `tick ok, state ${o.state ?? 'unknown'}` : `tick failed: ${o.error ?? 'failed'}`, at);
  l.argv = ''; l.out = ''; l.err = [];
}

// ---- the shared lines (oneshot and daemon) ----
export function runState(ctx: RunCtx, from: string, to: string, at = Date.now()): void { const l = ensure(ctx); if (l) append(l, `state changed from ${from} to ${to}`, at); }
export function runCancel(ctx: RunCtx, at = Date.now()): void { const l = ensure(ctx); if (l) append(l, 'cancel requested by you', at); }

export function runEnd(ctx: RunCtx, state: string, at = Date.now()): void {
  const l = live.get(ctx.runnerId);
  live.delete(ctx.runnerId);
  if (!logsOn(ctx.source)) return;
  const list = readIndex(ctx.source);
  const e = (l && list.find((x) => x.runId === l.runId)) ?? list.find((x) => x.job === ctx.job && (x.ws ?? '') === ctx.ws && x.endedAt === undefined);
  if (!e) return;
  append(l ?? mkLive(ctx, e.runId, e.startedAt), `job ended: ${state}`, at); // the live run carries the secrets of the source
  e.endedAt = at;
  e.state = state;
  e.bytes = sizeOf(ctx.source, e.runId);
  try { writeIndex(ctx.source, list); } catch (err) { warn(ctx.source, err); }
  prune(ctx.source);
}

// A daemon's stderr.log, tailed into the current run: capLog may cut the file, a smaller size resets the offset.
export function daemonTail(ctx: RunCtx): void {
  const l = ensure(ctx);
  if (!l) return;
  try {
    const f = join(getRunnersConfig().paths.stateDir, ctx.runnerId, 'stderr.log');
    const size = statSync(f).size;
    if (size < l.tail) l.tail = 0;
    if (size === l.tail) return;
    const text = readFileSync(f).subarray(l.tail).toString('utf8');
    l.tail = size;
    const lines = text.split('\n');
    if (text.endsWith('\n')) lines.pop();
    for (const s of lines) if (s.trim()) append(l, s.trim().slice(0, 300));
  } catch { /* no stderr log yet */ }
}

// ---- retention: at most keepLogsOf ended runs, the folder at most MAX_RUNS_BYTES ----
export function prune(source: string): void {
  if (!logsOn(source)) return;
  try {
    const list = readIndex(source);
    if (!list.length) return;
    for (const e of list) e.bytes = sizeOf(source, e.runId);
    const ended = list.filter((e) => e.endedAt !== undefined); // the list is newest first, so its tail is the oldest
    let over = ended.length - keepLogsOf(source), sum = list.reduce((n, e) => n + (e.bytes ?? 0), 0);
    for (let i = ended.length - 1; i >= 0 && (over > 0 || sum > MAX_RUNS_BYTES); i--) {
      const e = ended[i];
      rmSync(fileOf(source, e.runId), { force: true });
      list.splice(list.indexOf(e), 1);
      sum -= e.bytes ?? 0;
      over--;
    }
    writeIndex(source, list);
  } catch (e) { warn(source, e); }
}

// A run left open by a server crash has no writer any more. Close it as ended-unknown: the Logs tab shows no
// "running since" row that never ends, and the retention below counts it like any ended run. The log file stays;
// a job that still runs after the restart continues in a fresh run.
function closeOpen(source: string): void {
  try {
    const list = readIndex(source);
    const open = list.filter((e) => e.endedAt === undefined);
    if (!open.length) return;
    const at = Date.now();
    for (const e of open) {
      e.endedAt = at;
      e.state = 'unknown';
      e.bytes = sizeOf(source, e.runId);
      append(mkLive({ source, runnerId: e.runId, job: e.job, ws: e.ws ?? '' }, e.runId, e.startedAt), 'job ended: unknown (the server stopped while it ran)', at);
    }
    writeIndex(source, list);
  } catch (e) { warn(source, e); }
}

// At server start: close the runs a crash left open, then prune every source that has a runs folder.
export function pruneAllRuns(): void {
  try {
    for (const d of readdirSync(getRunnersConfig().paths.stateDir, { withFileTypes: true })) if (d.isDirectory() && existsSync(join(dirOf(d.name)))) { closeOpen(d.name); prune(d.name); }
  } catch { /* no state dir yet */ }
}

// ---- reads ----
export function runsOf(source: string, ws?: string): { keepLogs: number; runs: RunEntry[] } {
  const list = readIndex(source).map((e) => (e.endedAt === undefined ? { ...e, bytes: sizeOf(source, e.runId) } : e));
  return { keepLogs: keepLogsOf(source), runs: ws ? list.filter((e) => (e.ws ?? '') === ws) : list };
}

// The log text from byte offset `from` (default: the last 256 KB). `run` must match RUN_ID_RE and be in the index.
export function runLog(source: string, runId: string, from?: number): { text: string; size: number; live: boolean } | undefined {
  if (!logsOn(source) || !RUN_ID_RE.test(runId)) return undefined;
  const e = readIndex(source).find((x) => x.runId === runId);
  if (!e) return undefined;
  let buf: Buffer;
  try { buf = readFileSync(fileOf(source, runId)); } catch { return { text: '', size: 0, live: e.endedAt === undefined }; }
  let start = from === undefined ? Math.max(0, buf.length - MAX_RUN_BYTES) : Math.max(0, Math.min(from, buf.length));
  if (start > 0 && start < buf.length && buf[start - 1] !== 10) { const nl = buf.indexOf(10, start); if (nl >= 0) start = nl + 1; } // a mid-line offset (the default window) starts at the next line; a boundary offset stays
  return { text: buf.subarray(start).toString('utf8'), size: buf.length, live: e.endedAt === undefined };
}
