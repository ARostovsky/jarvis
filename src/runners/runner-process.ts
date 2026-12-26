// Process half of runners: argv and env, one process at a time, output validation (an untrusted boundary), cancel.
// Runner sources are read-only processes started with argv, never a shell.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { RunnerManifest } from './runner-sources.ts';
import { sizeText } from './runner-sources.ts';
import { logCancel, logExit, logTimeout } from './runner-log.ts';
import type { RunnerQueue } from './runner-queue.ts';
import { getRunnersConfig } from './runners-config.ts';

export const STATES = ['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown'] as const;
export type State = (typeof STATES)[number];
export const TERMINAL = new Set<string>(['done', 'failed', 'stopped']);
export type Row = {
  id: string; source: string; runnerId?: string; label?: string; state: State; detail?: string; step?: string;
  progress?: { done: number; total?: number }; startedAt?: string; finishedAt?: string; link?: string;
  costUsd?: number; error?: string; stale?: string; pending?: boolean; changedAt?: string;
  asOf?: Record<string, string>; // ISO fetch time of each slow field
  pollSOverride?: number; // the tick of this runner set in the Runners dialog (seconds), kept in the row so it survives a restart
  srcLabel?: string; // the label the runner source itself polled, kept when watchLabel replaces `label`
  watchLabel?: string; // the label given to watch_runners; it wins over the runner source's and survives a restart with the row
  parent?: string; // the key `source:id` of the row this one is drawn under (an external id watched for a pipeline item)
  agent?: string; // a pipeline item row: the step agent working on it
  fields?: Fields; // free key/value cells the runner source printed (shown as pipeline columns)
  check?: string; // a pipeline check row: the check's name. Polled for good, never notifies; `parent` is its item
  every?: number; // a check row: seconds between its polls, at least the runner source's pollS
};
export type Fields = Record<string, string | number | boolean>;

export const MAX_ROWS = 200;
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'NO_PROXY'];
export const ROW_FIELDS = ['label', 'detail', 'step', 'progress', 'startedAt', 'finishedAt', 'link', 'costUsd', 'error', 'fields'] as const;
export const MAX_FIELDS = 20, FIELD_KEY = /^[a-z][a-z0-9_]{0,23}$/;
export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- argv and env (the same code runs the server's polls and `jarvis runner-check`) ----

// Base set + manifest `pass` + `set` (with {id} filled) + JARVIS_RUNNER_SCHEMA. No other server env reaches the runner source.
export function buildEnv(m: Pick<RunnerManifest, 'env'>, id?: string, src: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined && (BASE_ENV.includes(k) || k.startsWith('LC_'))) env[k] = v;
  for (const k of m.env.pass) if (src[k] !== undefined) env[k] = src[k]!;
  for (const [k, v] of Object.entries(m.env.set)) env[k] = id === undefined ? v : v.replaceAll('{id}', id);
  env.JARVIS_RUNNER_SCHEMA = '1';
  return env;
}

// The argv of one call: relative entries that are files in the runner source folder become absolute; {id} is replaced by the item id;
// a slow run appends `--fields <keys>`. A batch runner gets the whole entry {ids} replaced by every id of the sweep, one argv entry each.
export function buildArgv(folder: string, m: RunnerManifest, ids: string[], fields?: string[]): string[] {
  const file = (e: string) => !isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile() ? join(folder, e) : e;
  // file() sees the template entry only, so an id can never turn into a path of the runner source folder.
  const arg = (a: string): string[] => { const f = file(a); return m.batch && f === BATCH_IDS ? ids : [f.replaceAll('{id}', ids[0] ?? '')]; };
  const argv = [...m.command.map(file), ...m.args.flatMap(arg)];
  return fields?.length ? [...argv, '--fields', fields.join(',')] : argv;
}

// The {ids} argv token of a batch runner. It also keys a batch sweep in the queue (via.runnerOf): braces are not
// allowed in item ids, so it can never collide with a real runnerId, and the raw output of a sweep reaches no row's log.
export const BATCH_IDS = '{ids}';

// Calls to run: one per id (a runner serves one item); a batch runner takes every id of the sweep in one call.
export const callsFor = (m: RunnerManifest, ids: string[]): string[][] => m.batch ? (ids.length ? [ids] : []) : ids.map((i) => [i]);

// ---- one process ----
// The runner id: stable for one workspace, runner source and item id (the same after a restart); safe as a folder name whatever the item id holds.
const hash16 = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
export const runnerIdOf = (ws: string, source: string, itemId: string) => hash16(ws, source, itemId);
// A pipeline check row is its own runner: the same item id may be a check of several items and also a plain watched row.
export const checkRunnerIdOf = (ws: string, source: string, itemId: string, parent: string, check: string) => hash16(ws, source, itemId, parent, check);

export type Ran = { ok: true; stdout: string } | { ok: false; error: string };
export type Ended = { code: number | null; durationMs: number; error?: string; timedOut?: boolean };
// Spawns one process (the queue and `maxProcesses` are the caller's business). `onEnd` gets exit code and duration, for the log.
export function runProcess(argv: string[], o: { cwd: string; env: Record<string, string>; timeoutMs: number; onEnd?: (e: Ended) => void; onOutput?: (stream: 'stdout' | 'stderr', text: string) => void }): Promise<Ran> {
  return new Promise<Ran>((done) => {
    const t0 = Date.now();
    let out = '', err = '', over = false, timedOut = false, finished = false, timer: ReturnType<typeof setTimeout> | undefined;
    const fin = (r: Ran, code: number | null = null) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      o.onEnd?.({ code, durationMs: Date.now() - t0, ...(!r.ok && { error: r.error }), ...(timedOut && { timedOut }) });
      done(r);
    };
    let child;
    try {
      if (!statSync(o.cwd).isDirectory()) throw new Error(`cwd ${o.cwd} is not a folder`);
      child = spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (e) { return fin({ ok: false, error: (e as Error).message }); }
    const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
    timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    child.stdout.on('data', (d) => { out += d; o.onOutput?.('stdout', String(d)); if (out.length > getRunnersConfig().limits.maxOutputBytes) { over = true; kill(); } });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); o.onOutput?.('stderr', String(d)); });
    child.on('error', (e) => fin({ ok: false, error: e.message.slice(0, 300) }));
    child.on('close', (code, sig) => {
      const line = err.split('\n').map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 300);
      if (timedOut) return fin({ ok: false, error: `timed out after ${o.timeoutMs / 1000}s` }, code);
      if (over) return fin({ ok: false, error: `output larger than ${sizeText(getRunnersConfig().limits.maxOutputBytes)}` }, code);
      if (code !== 0) return fin({ ok: false, error: line ?? `exit ${code ?? sig}` }, code);
      fin({ ok: true, stdout: out }, code);
    });
  });
}

// ---- output validation (schema v1) ----
export const clean = (v: unknown, cap: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, cap);
  return s || undefined;
};
const iso = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : undefined);
const link = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > 500 || /[\u0000- \u007f]/.test(v)) return undefined;
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' ? v : undefined; } catch { return undefined; }
};
// `fields`: flat object, at most MAX_FIELDS keys; a bad key or value is dropped on its own, with a warning. Text only, so the UI can show it with textContent.
function fieldsOf(v: unknown, warn: (w: string) => void): Fields | undefined {
  if (!isObj(v)) { warn('bad fields (not an object) dropped'); return undefined; }
  const out: Fields = {};
  for (const [k, x] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_FIELDS) { warn(`more than ${MAX_FIELDS} fields, the rest are dropped`); break; }
    if (!FIELD_KEY.test(k)) { warn(`fields key "${k.slice(0, 30)}" dropped (must start with a lowercase letter, then lowercase letters, digits or underscores, up to 24 characters)`); continue; }
    if (typeof x === 'number' ? Number.isFinite(x) : typeof x === 'boolean') Object.defineProperty(out, k, { value: x, enumerable: true, writable: true, configurable: true });
    else if (typeof x === 'string') { if (x.length > 200) warn(`fields.${k} is longer than 200 characters and was dropped`); else Object.defineProperty(out, k, { value: x.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), enumerable: true, writable: true, configurable: true }); }
    else warn(`fields.${k} dropped (only text, finite numbers and true/false)`);
  }
  return Object.keys(out).length ? out : undefined;
}
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

export type Parsed = { ok: true; checked: string; rows: Map<string, Partial<Row> & { id: string; state?: State }>; warnings: string[] } | { ok: false; error: string; errorKind?: string };

// `asked` are the ids of this call. mode 'fast' drops the manifest's slow fields; mode 'slow' keeps only id and the asked `fields` (row field names).
export function parseOutput(stdout: string, asked: string[], mode: 'fast' | 'slow', m: RunnerManifest, fields: string[] = []): Parsed {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { ok: false, error: 'output is not a JSON object' }; }
  if (!isObj(j)) return { ok: false, error: 'output is not a JSON object' };
  if (typeof j.schema !== 'number' || !Number.isInteger(j.schema) || j.schema < 1) return { ok: false, error: 'output has no schema number' };
  if (j.schema > 1) return { ok: false, error: `runner source speaks schema ${j.schema}, Jarvis knows 1` };
  if (typeof j.error === 'string' && j.error) return { ok: false, error: clean(j.error, 300) ?? 'runner source error', errorKind: ['auth', 'network', 'other'].includes(j.errorKind as string) ? (j.errorKind as string) : undefined };
  if (!Array.isArray(j.rows)) return { ok: false, error: 'output has no rows list' };
  const warnings: string[] = [], rows = new Map<string, any>(), ask = new Set(asked);
  const slow = new Set(m.slow.map((s) => s.field));
  const keep = (f: string) => (mode === 'slow' ? fields.includes(f) : !slow.has(f));
  const warn = (w: string) => { if (!warnings.includes(w)) warnings.push(w); };
  if (j.rows.length > MAX_ROWS) warn(`more than ${MAX_ROWS} rows, the rest are dropped`);
  for (const raw of j.rows.slice(0, MAX_ROWS)) {
    if (!isObj(raw) || typeof raw.id !== 'string') { warn('a row without a string id was dropped'); continue; }
    if (!ask.has(raw.id)) { warn(`row with id "${raw.id.slice(0, 40)}" was not asked for and was dropped`); continue; }
    if (rows.has(raw.id)) { warn(`duplicate row for id "${raw.id.slice(0, 40)}" dropped`); continue; }
    const r: any = { id: raw.id };
    const put = (f: string, v: unknown) => {
      if (v === undefined || v === null) return;
      if (!keep(f)) return warn(`field "${f}" is not part of ${mode === 'slow' ? 'this slow run' : 'the fast run'} and was dropped`);
      r[f] = v;
    };
    for (const k of Object.keys(raw)) if (k !== 'id' && k !== 'state' && !(ROW_FIELDS as readonly string[]).includes(k)) warn(`unknown field "${k}" ignored`);
    if (mode === 'fast') {
      if (typeof raw.state === 'string' && (STATES as readonly string[]).includes(raw.state)) r.state = raw.state;
      else { r.state = 'unknown'; warn(`row has an unknown or missing state, shown as "unknown"`); }
    }
    put('label', clean(raw.label, 200)); put('detail', clean(raw.detail, 300)); put('step', clean(raw.step, 200)); put('error', clean(raw.error, 300));
    put('startedAt', iso(raw.startedAt)); put('finishedAt', iso(raw.finishedAt));
    if (raw.link != null) { const l = link(raw.link); if (l) put('link', l); else warn('a bad link (not http or https) was dropped'); }
    if (raw.costUsd != null) { const c = count(raw.costUsd); if (c !== undefined) put('costUsd', c); else warn('a bad costUsd was dropped'); }
    if (raw.fields != null) { const f = fieldsOf(raw.fields, warn); if (f) put('fields', f); }
    if (isObj(raw.progress)) {
      const done = count(raw.progress.done), total = count(raw.progress.total);
      if (done !== undefined && (raw.progress.total == null || total !== undefined)) put('progress', total === undefined ? { done } : { done, total });
      else warn('a bad progress was dropped');
    }
    rows.set(raw.id, r);
  }
  return { ok: true, checked: iso(j.checked) ?? new Date().toISOString(), rows, warnings };
}

// One validated run of a runner source for `ids`: one call per id (a runner serves one item), in the fast or slow mode;
// a batch runner source takes every id in one call, one output parsed into one row per id.
// With `via` each call waits its turn in the queue of the type and is logged; without it (`jarvis runner-check`) the process starts at once.
export type RunResult = { ok: boolean; rows: Map<string, any>; failed: Map<string, { error: string; errorKind?: string }>; warnings: string[]; skipped: Set<string> };
// One call's answer, delivered the moment that call settles: `got` is its validated row (undefined when the source printed none for the id), `error` a failed call, `skipped` a queue entry that was dropped unrun.
export type RowResult = { id: string; got?: any; error?: string; errorKind?: string; skipped?: boolean };
// `use` is the hash pin: it throws when the runner source changed or is no longer allowed; it runs when the turn comes, right before the spawn.
// `onOutput` streams the raw output chunks of each call to the run log (the caps of runProcess stay as they are).
// `onRow` is called once per id as its own call resolves, so no row waits for the whole run; the RunResult still accumulates everything.
export type Via = { queue: RunnerQueue; runnerOf: (id: string) => string; use?: () => { folder: string; manifest: RunnerManifest }; onOutput?: (runnerId: string, stream: 'stdout' | 'stderr', text: string) => void };
export async function runRunner(folder: string, m: RunnerManifest, ids: string[], mode: 'fast' | 'slow', via?: Via, onRow?: (r: RowResult) => void): Promise<RunResult> {
  const fields = mode === 'slow' ? m.slow.map((s) => s.key) : undefined;
  const rowFields = mode === 'slow' ? m.slow.map((s) => s.field) : [];
  const cwd = m.cwd === null ? folder : resolve(folder, m.cwd);
  const res: RunResult = { ok: true, rows: new Map(), failed: new Map(), warnings: [], skipped: new Set() };
  await Promise.all(callsFor(m, ids).map(async (chunk) => {
    // A batch call has no single id: the queue entry keys the sweep (BATCH_IDS), the env gets no id and the output is parsed for every id of the chunk.
    const id = m.batch ? BATCH_IDS : chunk[0], argv = buildArgv(folder, m, chunk, fields), runnerId = via?.runnerOf(id) ?? '';
    const spawnIt = async (): Promise<Ran> => {
      let f = folder, mm = m;
      if (via?.use) { // the pin is checked now, not when the request was made: the files may have changed while it waited
        try { const l = via.use(); f = l.folder; mm = mode === 'slow' ? { ...l.manifest, slow: m.slow } : l.manifest; } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 300) }; }
      }
      return runProcess(f === folder && mm === m ? argv : buildArgv(f, mm, chunk, fields), { cwd: mm.cwd === null ? f : resolve(f, mm.cwd), env: buildEnv(mm, m.batch ? undefined : id), timeoutMs: mm.timeoutS * 1000, onOutput: via?.onOutput ? (stream, text) => via.onOutput!(runnerId, stream, text) : undefined, onEnd: !via ? undefined : (e) => {
        if (e.timedOut) logTimeout({ type: m.name, runnerId, kind: mode, afterMs: e.durationMs });
        logExit({ type: m.name, runnerId, kind: mode, code: e.code, durationMs: e.durationMs, error: e.error });
      } });
    };
    // Not run (the runner already waits, or its row went): no row and no failure, the next poll asks again.
    const got = via ? await via.queue.request({ type: m.name, runnerId, kind: mode, item: id, argv, pass: m.env.pass, tickS: m.queueTickS }, spawnIt) : { ran: true as const, value: await spawnIt() };
    if (!got.ran) { for (const i of chunk) { res.skipped.add(i); onRow?.({ id: i, skipped: true }); } return; }
    const ran = got.value;
    const p: Parsed = ran.ok ? parseOutput(ran.stdout, chunk, mode, m, rowFields) : { ok: false, error: ran.error };
    if (!p.ok) { res.ok = false; for (const i of chunk) { res.failed.set(i, { error: p.error, errorKind: p.errorKind }); onRow?.({ id: i, error: p.error, errorKind: p.errorKind }); } return; }
    for (const [i, r] of p.rows) res.rows.set(i, r);
    for (const i of chunk) onRow?.({ id: i, got: p.rows.get(i) });
    for (const w of p.warnings) if (!res.warnings.includes(w)) res.warnings.push(w);
  }));
  return res;
}

// ---- cancel (optional, never part of a poll) ----
export type CancelResult = { ok: boolean; state?: string; error?: string };
// The argv of a cancel call: the manifest's cancel command and args, built like a status call with one id.
export const cancelArgv = (folder: string, m: RunnerManifest & { cancel: NonNullable<RunnerManifest['cancel']> }, id: string) => buildArgv(folder, { ...m, command: m.cancel.command, args: m.cancel.args }, [id]);
// Cancel output: one JSON object {schema: 1, id, ok, state?, error?}. Anything else is a failure.
export function parseCancel(stdout: string, id: string): CancelResult {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { ok: false, error: 'cancel output is not a JSON object' }; }
  if (!isObj(j) || j.schema !== 1) return { ok: false, error: 'cancel output is not a schema 1 JSON object' };
  if (j.id !== id) return { ok: false, error: 'cancel output is for another id' };
  if (typeof j.ok !== 'boolean') return { ok: false, error: 'cancel output has no ok true or false' };
  const state = clean(j.state, 40), error = clean(j.error, 300);
  return { ok: j.ok, ...(state && { state }), ...(error && { error }), ...(!j.ok && !error && { error: 'the runner source could not cancel the job' }) };
}
// A cancel bypasses the queue (it is an explicit request); `runnerId` is only for the log line.
export async function runCancel(folder: string, m: RunnerManifest, id: string, runnerId = ''): Promise<CancelResult> {
  if (!m.cancel) return { ok: false, error: `runner source ${m.name} cannot cancel jobs` };
  const t0 = Date.now();
  const ran = await runProcess(cancelArgv(folder, m as Parameters<typeof cancelArgv>[1], id), { cwd: m.cwd === null ? folder : resolve(folder, m.cwd), env: buildEnv(m, id), timeoutMs: m.timeoutS * 1000 });
  const r: CancelResult = ran.ok ? parseCancel(ran.stdout, id) : { ok: false, error: ran.error };
  logCancel({ type: m.name, runnerId, ok: r.ok, durationMs: Date.now() - t0 });
  return r;
}

