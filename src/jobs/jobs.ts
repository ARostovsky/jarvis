// The `jobs` panel source: runs approved job sources, validates their output (an untrusted boundary), keeps the watch list in the panel's rows.
// No LLM, no agent, no import of agents.ts: the panel API is injected. Job sources are read-only processes started with argv, never a shell.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { formats } from '../formats.ts';
import { idOk, limits, loadJobSource, type JobLoaded, type JobManifest, type Locations, type Registry } from './job-sources.ts';

// Panel API (contract 1), declared structurally so this module does not depend on src/panels/panels.ts.
export type Panel = { panelId: string; kind: string; title: string; data: unknown; badge?: { text: string; level: 'active' | 'ok' | 'warn' | 'error' } };
export type PanelStatus = { panelId: string; at: number; ok: boolean; error?: string; detail?: unknown };
export type PanelsApi = {
  setPanel(p: Panel, logData?: unknown): void; removePanel(id: string): void; setPanelStatus(s: PanelStatus): void;
  onPanelAction(id: string, h: (action: string, args: any) => unknown | Promise<unknown>): void;
  panels(): Panel[];
};

export const STATES = ['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown'] as const;
export type State = (typeof STATES)[number];
export const TERMINAL = new Set<string>(['done', 'failed', 'stopped']);
export type Row = {
  id: string; source: string; label?: string; state: State; detail?: string; step?: string;
  progress?: { done: number; total?: number }; startedAt?: string; finishedAt?: string; link?: string;
  costUsd?: number; error?: string; stale?: string; pending?: boolean; changedAt?: string;
  asOf?: Record<string, string>; // ISO fetch time of each slow field
  srcLabel?: string; // the label the job source itself polled, kept when watchLabel replaces `label`
  watchLabel?: string; // the label given to watch_jobs; it wins over the job source's and survives a restart with the row
  parent?: string; // the key `source:id` of the row this one is drawn under (an external id watched for a pipeline item)
  agent?: string; // a pipeline item row: the step agent working on it
  fields?: Fields; // free key/value cells the job source printed (shown as pipeline columns)
  check?: string; // a pipeline check row: the check's name. Polled for good, never notifies; `parent` is its item
  every?: number; // a check row: seconds between its polls, at least the job source's pollS
};
export type Fields = Record<string, string | number | boolean>;
export type Change = { id: string; source: string; label?: string; from: State; to: State; detail?: string; step?: string; error?: string; link?: string };
export type JobSourceStatus = { source: string; at: number; ok: boolean; error?: string; errorKind?: string; outdated?: string };

const MAX_ROWS = 200, MAX_OUT = 2 * 1024 * 1024;
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'NO_PROXY'];
const ROW_FIELDS = ['label', 'detail', 'step', 'progress', 'startedAt', 'finishedAt', 'link', 'costUsd', 'error', 'fields'] as const;
export const MAX_FIELDS = 20, FIELD_KEY = /^[a-z][a-z0-9_]{0,23}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- argv and env (the same code runs the server's polls and `jarvis job-source-check`) ----

// Base set + manifest `pass` + `set` (with {id} filled) + JARVIS_STATUS_SCHEMA. No other server env reaches the job source.
export function buildEnv(m: Pick<JobManifest, 'env'>, id?: string, src: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined && (BASE_ENV.includes(k) || k.startsWith('LC_'))) env[k] = v;
  for (const k of m.env.pass) if (src[k] !== undefined) env[k] = src[k]!;
  for (const [k, v] of Object.entries(m.env.set)) env[k] = id === undefined ? v : v.replaceAll('{id}', id);
  env.JARVIS_STATUS_SCHEMA = '1';
  return env;
}

// The argv of one call: relative entries that are files in the job source folder become absolute; {ids} expands to one entry per id;
// a slow run appends `--fields <keys>`.
export function buildArgv(folder: string, m: JobManifest, ids: string[], fields?: string[]): string[] {
  const file = (e: string) => !isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile() ? join(folder, e) : e;
  // file() sees the template entry only, so an id can never turn into a path of the job source folder.
  const argv = [...m.command.map(file), ...m.args.flatMap((a) => (a === '{ids}' ? ids : [file(a).replaceAll('{id}', ids[0] ?? '')]))];
  return fields?.length ? [...argv, '--fields', fields.join(',')] : argv;
}

// Calls to run for a mode: {ids} one call with every id, {id} one call per id.
export const callsFor = (m: JobManifest, ids: string[]): string[][] => (m.mode === 'ids' ? [ids] : ids.map((i) => [i]));

// ---- one process ----
let running = 0;
const waiters: (() => void)[] = [];
// At most 4 job source processes at once, across all workspaces.
async function slot<T>(f: () => Promise<T>): Promise<T> {
  while (running >= 4) await new Promise<void>((r) => waiters.push(r));
  running++;
  try { return await f(); } finally { running--; waiters.shift()?.(); }
}

export type Ran = { ok: true; stdout: string } | { ok: false; error: string };
export function runProcess(argv: string[], o: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<Ran> {
  return slot(() => new Promise<Ran>((done) => {
    let out = '', err = '', over = false, timedOut = false, finished = false, timer: ReturnType<typeof setTimeout> | undefined;
    const fin = (r: Ran) => { if (!finished) { finished = true; clearTimeout(timer); done(r); } };
    let child;
    try {
      if (!statSync(o.cwd).isDirectory()) throw new Error(`cwd ${o.cwd} is not a folder`);
      child = spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (e) { return fin({ ok: false, error: (e as Error).message }); }
    const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
    timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    child.stdout.on('data', (d) => { out += d; if (out.length > MAX_OUT) { over = true; kill(); } });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => fin({ ok: false, error: e.message.slice(0, 300) }));
    child.on('close', (code, sig) => {
      const line = err.split('\n').map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 300);
      if (timedOut) return fin({ ok: false, error: `timed out after ${o.timeoutMs / 1000}s` });
      if (over) return fin({ ok: false, error: 'output larger than 2 MB' });
      if (code !== 0) return fin({ ok: false, error: line ?? `exit ${code ?? sig}` });
      fin({ ok: true, stdout: out });
    });
  }));
}

// ---- output validation (schema v1) ----
const clean = (v: unknown, cap: number): string | undefined => {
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
    if (!FIELD_KEY.test(k)) { warn(`fields key "${k.slice(0, 30)}" dropped (must match ${FIELD_KEY.source})`); continue; }
    if (typeof x === 'number' ? Number.isFinite(x) : typeof x === 'boolean') Object.defineProperty(out, k, { value: x, enumerable: true, writable: true, configurable: true });
    else if (typeof x === 'string') { if (x.length > 200) warn(`fields.${k} is longer than 200 characters and was dropped`); else Object.defineProperty(out, k, { value: x.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), enumerable: true, writable: true, configurable: true }); }
    else warn(`fields.${k} dropped (only text, finite numbers and true/false)`);
  }
  return Object.keys(out).length ? out : undefined;
}
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

export type Parsed = { ok: true; checked: string; rows: Map<string, Partial<Row> & { id: string; state?: State }>; warnings: string[] } | { ok: false; error: string; errorKind?: string };

// `asked` are the ids of this call. mode 'fast' drops the manifest's slow fields; mode 'slow' keeps only id and the asked `fields` (row field names).
export function parseOutput(stdout: string, asked: string[], mode: 'fast' | 'slow', m: JobManifest, fields: string[] = []): Parsed {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { ok: false, error: 'output is not a JSON object' }; }
  if (!isObj(j)) return { ok: false, error: 'output is not a JSON object' };
  if (typeof j.schema !== 'number' || !Number.isInteger(j.schema) || j.schema < 1) return { ok: false, error: 'output has no schema number' };
  if (j.schema > 1) return { ok: false, error: `job source speaks schema ${j.schema}, Jarvis knows 1` };
  if (typeof j.error === 'string' && j.error) return { ok: false, error: clean(j.error, 300) ?? 'job source error', errorKind: ['auth', 'network', 'other'].includes(j.errorKind as string) ? (j.errorKind as string) : undefined };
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

// One validated run of a job source for `ids`: all calls ({id} mode: one per id), in the fast or slow mode.
export type RunResult = { ok: boolean; rows: Map<string, any>; failed: Map<string, { error: string; errorKind?: string }>; warnings: string[] };
export async function runJobSource(folder: string, m: JobManifest, ids: string[], mode: 'fast' | 'slow'): Promise<RunResult> {
  const fields = mode === 'slow' ? m.slow.map((s) => s.key) : undefined;
  const rowFields = mode === 'slow' ? m.slow.map((s) => s.field) : [];
  const cwd = m.cwd === null ? folder : resolve(folder, m.cwd);
  const res: RunResult = { ok: true, rows: new Map(), failed: new Map(), warnings: [] };
  await Promise.all(callsFor(m, ids).map(async (chunk) => {
    const ran = await runProcess(buildArgv(folder, m, chunk, fields), { cwd, env: buildEnv(m, m.mode === 'id' ? chunk[0] : undefined), timeoutMs: m.timeoutS * 1000 });
    const p: Parsed = ran.ok ? parseOutput(ran.stdout, chunk, mode, m, rowFields) : { ok: false, error: ran.error };
    if (!p.ok) { res.ok = false; for (const id of chunk) res.failed.set(id, { error: p.error, errorKind: p.errorKind }); return; }
    for (const [id, r] of p.rows) res.rows.set(id, r);
    for (const w of p.warnings) if (!res.warnings.includes(w)) res.warnings.push(w);
  }));
  return res;
}

// ---- cancel (optional, never part of a poll) ----
export type CancelResult = { ok: boolean; state?: string; error?: string };
// The argv of a cancel call: the manifest's cancel command and args, built like a status call with one id.
export const cancelArgv = (folder: string, m: JobManifest & { cancel: NonNullable<JobManifest['cancel']> }, id: string) => buildArgv(folder, { ...m, command: m.cancel.command, args: m.cancel.args }, [id]);
// Cancel output: one JSON object {schema: 1, id, ok, state?, error?}. Anything else is a failure.
export function parseCancel(stdout: string, id: string): CancelResult {
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return { ok: false, error: 'cancel output is not a JSON object' }; }
  if (!isObj(j) || j.schema !== 1) return { ok: false, error: 'cancel output is not a schema 1 JSON object' };
  if (j.id !== id) return { ok: false, error: 'cancel output is for another id' };
  if (typeof j.ok !== 'boolean') return { ok: false, error: 'cancel output has no ok true or false' };
  const state = clean(j.state, 40), error = clean(j.error, 300);
  return { ok: j.ok, ...(state && { state }), ...(error && { error }), ...(!j.ok && !error && { error: 'the job source could not cancel the job' }) };
}
export async function runCancel(folder: string, m: JobManifest, id: string): Promise<CancelResult> {
  if (!m.cancel) return { ok: false, error: `job source ${m.name} cannot cancel jobs` };
  const ran = await runProcess(cancelArgv(folder, m as Parameters<typeof cancelArgv>[1], id), { cwd: m.cwd === null ? folder : resolve(folder, m.cwd), env: buildEnv(m, id), timeoutMs: m.timeoutS * 1000 });
  return ran.ok ? parseCancel(ran.stdout, id) : { ok: false, error: ran.error };
}

// ---- the poller ----
// Delay after `failures` failed polls in a row: 1x, 2x, 4x of pollS, at most 5 minutes (or pollS when that is longer).
export const backoffMs = (pollS: number, failures: number) => Math.min(pollS * 1000 * [1, 2, 4][Math.min(failures, 2)], Math.max(300_000, pollS * 1000));

type Entry = { source: string; label?: string };
type PState = { nextFast: number; failures: number; nextSlow: number[]; slowFailures: number; busy: boolean; repoll?: boolean; down?: number; downNoticed?: boolean; changedNoticed?: boolean; outdated?: string; last?: JobSourceStatus; slowLast?: JobSourceStatus };

export type JobsOpts = {
  panels: PanelsApi; registry: Registry;
  allowed?: () => string[] | undefined;                      // job sources enabled for this workspace; undefined = all approved
  onChanges?: (changes: Change[]) => void;                   // one call per poll round, already filtered by each job source's `notify`
  onNotice?: (n: { kind: 'changed' | 'unreachable'; source: string; text: string }) => void;
  always?: (source: string, id: string) => boolean;          // ids someone must hear about at the end whatever the job source's `notify` says (a pipeline watch step)
  onCancel?: (c: { source: string; id: string } & CancelResult) => void; // every cancel that ran, to be logged (event job_cancel_requested)
  now?: () => number; timers?: boolean; unreachableMs?: number;
};

export function createJobs(o: JobsOpts) {
  const now = o.now ?? Date.now;
  const on = () => process.env.JARVIS_JOBS !== '0';
  const rows = new Map<string, Row>();        // key job source\0id
  const st = new Map<string, PState>();
  const nextCheck = new Map<string, number>(); // rkey of a check row -> when it is polled next (not persisted)
  const key = (p: string, id: string) => `${p}\0${id}`;
  // A check row (a periodic check of a pipeline item) is its own row per item and check, so one id can be a check of several items and also a plain watched row.
  const rkey = (r: Row) => (r.check ? `${r.source}\0${r.id}\0${r.parent}\0${r.check}` : key(r.source, r.id));
  let timer: ReturnType<typeof setTimeout> | undefined, started = false, lastJson = '';
  const state = (p: string): PState => st.get(p) ?? (st.set(p, { nextFast: 0, failures: 0, nextSlow: [], slowFailures: 0, busy: false }), st.get(p)!);

  const everything = () => [...rows.values()];
  // Watch list from the panel's last data.rows (the panel event is the only persisted record). Rows of `@` sources belong to pipelines and are rebuilt from their events.
  function load() {
    rows.clear();
    const p = o.panels.panels().find((x) => x.panelId === 'jobs');
    const list = isObj(p?.data) && Array.isArray(p.data.rows) ? p.data.rows : [];
    const ok: Row[] = [];
    for (const r0 of list) { const r = isObj(r0) && r0.source === undefined && typeof r0.provider === 'string' ? { ...r0, source: r0.provider } : r0; if (isObj(r) && typeof r.id === 'string' && typeof r.source === 'string' && !r.source.startsWith('@') && !r.check && (STATES as readonly string[]).includes(r.state as string)) ok.push(r as unknown as Row); }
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
    const detail = [...st.entries()].filter(([p]) => [...rows.values()].some((r) => r.source === p)).map(([, s]) => s.last && (s.outdated ? { ...s.last, outdated: s.outdated } : s.last)).filter(Boolean) as JobSourceStatus[]; // an outdated manifest is a panel note, never an arbiter turn
    const bad = detail.find((d) => !d.ok);
    o.panels.setPanelStatus({ panelId: 'jobs', at: now(), ok: !bad, error: bad?.error, detail });
  }

  // Finished rows are not polled again; a check row is polled for good (its state may flip back).
  const polled = (r: Row, p: string) => r.source === p && (!!r.check || !TERMINAL.has(r.state));
  const pollIds = (p: string) => [...new Set([...rows.values()].filter((r) => polled(r, p)).map((r) => r.id))];
  const sources = () => [...new Set([...rows.values()].map((r) => r.source))];
  // Job sources with a row to poll: a job source with only finished rows needs no run, no hash, no timer.
  const pollable = () => sources().filter((p) => pollIds(p).length);
  const allowedNow = (p: string) => { const a = o.allowed?.(); return !a || a.includes(p); };

  // Marks every row of a job source that cannot run (disabled, changed, not approved).
  function markStale(p: string, why: string | undefined) {
    for (const r of rows.values()) if (r.source === p) { if (why) r.stale = why; else delete r.stale; }
  }

  // One round for a source: fast run, then the slow run when due. Appends state changes to `changes`.
  async function pollOne(p: string, changes: Change[], force?: boolean) {
    await pollOnce(p, changes, force);
    // A watch() during the poll asked for a poll that sees its new rows.
    for (const s = state(p); s.repoll && !s.busy;) { s.repoll = false; await pollOnce(p, changes); }
  }
  // The registry also holds metric sources; a job source name that is one is refused with a clear reason.
  function useJob(name: string): JobLoaded {
    const l = o.registry.use(name);
    if (l.manifest.kind !== 'jobs') throw new Error(`${name} is a metric source, not a job source`);
    return l as JobLoaded;
  }
  async function pollOnce(p: string, changes: Change[], force?: boolean) {
    const s = state(p);
    if (s.busy) return;
    s.busy = true;
    try {
      let loaded;
      try {
        if (!allowedNow(p)) throw new Error('job source is disabled for this workspace');
        loaded = useJob(p);
        if (s.changedNoticed) s.changedNoticed = false;
        markStale(p, undefined);
      } catch (e) {
        const msg = (e as Error).message;
        markStale(p, msg);
        s.last = { source: p, at: now(), ok: false, error: msg };
        s.nextFast = now() + backoffMs(60, s.failures++);
        if (/files changed/.test(msg) && !s.changedNoticed) { s.changedNoticed = true; o.onNotice?.({ kind: 'changed', source: p, text: `job source ${p}: files changed since approval; its jobs are stale until the user approves again` }); }
        return;
      }
      // A check row is polled at most every max(pollS, its every): its job source runs for it only then (a refresh polls it now).
      const m = loaded.manifest, t0 = now();
      s.outdated = m.schema < formats().manifest.current ? `manifest is format version ${m.schema}, Jarvis writes ${formats().manifest.current}: the job source still runs; migrate it by hand (docs/FORMAT-CHANGES.md), it is not rewritten` : undefined;
      const gap = (r: Row) => Math.max(m.pollS, r.every ?? 0) * 1000;
      const wake = (t: number) => Math.min(t + m.pollS * 1000, ...[...rows.values()].filter((r) => polled(r, p)).map((r) => (r.check ? nextCheck.get(rkey(r)) ?? t : t + m.pollS * 1000)));
      const targets = [...rows.values()].filter((r) => polled(r, p) && (!r.check || force || (nextCheck.get(rkey(r)) ?? 0) <= t0));
      const ids = [...new Set(targets.map((r) => r.id))], all = pollIds(p); // slow fields run once per source, so they get every polled id, not only the check rows due now
      if (!ids.length) { s.nextFast = wake(t0); return; }
      const fast = await runJobSource(loaded.folder, m, ids, 'fast');
      const t = now(), at = new Date(t).toISOString();
      for (const r of targets) if (r.check) nextCheck.set(rkey(r), t + gap(r)); // whether or not the run answered for it
      for (const r of targets) {
        const id = r.id, got = fast.rows.get(id);
        if (rows.get(rkey(r)) !== r || !got) continue;
        const next: Row = { id, source: p, state: got.state };
        if (r.parent) next.parent = r.parent;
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
          next.changedAt = at;
          const c: Change = { id, source: p, label: next.label, from: r.state, to: next.state, detail: next.detail, step: next.step, error: next.error, link: next.link };
          const n = m.notify, must = TERMINAL.has(next.state) && o.always?.(p, id);
          if (r.check) { /* display only: a check never reaches the arbiter */ }
          else if (r.pending) { if (must) changes.push(c); } // the first state of a new watch is no change, unless someone must hear that it is final
          else if (n === 'any' || (n === 'terminal' && TERMINAL.has(next.state)) || (n === 'failed' && next.state === 'failed') || must) changes.push(c);
        }
        rows.set(rkey(r), next);
      }
      if (fast.ok) { s.failures = 0; s.nextFast = wake(t); s.down = undefined; s.downNoticed = false; }
      else {
        s.failures++; s.nextFast = t + backoffMs(m.pollS, s.failures - 1);
        s.down ??= t;
        if (!s.downNoticed && t - s.down >= (o.unreachableMs ?? 30 * 60_000) && [...rows.values()].some((r) => r.source === p && !r.check && !TERMINAL.has(r.state))) {
          s.downNoticed = true; o.onNotice?.({ kind: 'unreachable', source: p, text: `job source ${p} has been unreachable for ${Math.round((t - s.down) / 60000)} min while its jobs run` });
        }
      }
      const first = [...fast.failed.values()][0];
      s.last = { source: p, at: t, ok: fast.ok, error: first?.error, errorKind: first?.errorKind };

      if (fast.ok || fast.rows.size) await slowRun(p, loaded, all);
    } finally { s.busy = false; }
  }

  // `ids` (all polled rows) were taken before the fast run, so rows that just finished still get their slow values.
  async function slowRun(p: string, loaded: JobLoaded, ids: string[]) {
    const m = loaded.manifest, s = state(p);
    if (!m.slow.length) return;
    const t = now();
    const dueFields = m.slow.filter((_, i) => (s.nextSlow[i] ?? 0) <= t);
    if (!dueFields.length) return;
    if (!ids.length) return;
    // Fields due now share one run, with the keys of the fields that are due.
    const sub: JobManifest = { ...m, slow: dueFields };
    const res = await runJobSource(loaded.folder, sub, ids, 'slow');
    const at = new Date(now()).toISOString();
    for (const [id, got] of res.rows) for (const r of [...rows.values()].filter((x) => x.id === id && x.source === p)) {
      for (const f of dueFields) if (got[f.field] !== undefined) {
        if (f.field === 'label') { r.srcLabel = got.label; if (r.watchLabel) continue; } // the watch label stays on top
        (r as any)[f.field] = got[f.field]; (r.asOf ??= {})[f.field] = at;
      }
    }
    m.slow.forEach((f, i) => { if (dueFields.includes(f)) s.nextSlow[i] = now() + (res.ok ? f.everyS * 1000 : Math.min(f.everyS * 1000, backoffMs(m.pollS, ++s.slowFailures))); });
    if (res.ok) { s.slowFailures = 0; if (s.last?.error?.startsWith('slow run: ')) s.last = { source: p, at: now(), ok: true }; }
    else {
      const f = [...res.failed.values()][0];
      s.last = { source: p, at: now(), ok: false, error: `slow run: ${f?.error ?? 'failed'}`, errorKind: f?.errorKind };
    }
  }

  async function round(ps: string[], force?: boolean) {
    if (!on()) return;
    const changes: Change[] = [];
    await Promise.all(ps.map((p) => pollOne(p, changes, force).catch((e) => {
      const s = state(p), error = (e as Error).message;
      s.last = { source: p, at: now(), ok: false, error };
      s.nextFast = now() + backoffMs(60, s.failures++);
    })));
    publish(); status();
    if (changes.length) o.onChanges?.(changes);
  }

  // Runs every job source whose next poll is due at `t`. Called by the timer; tests call it with a fake clock.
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
        if (parent) { old.parent = parent; if (TERMINAL.has(old.state)) { old.state = 'unknown'; old.pending = true; delete old.stale; } } // a pipeline asks again: the old final status must not answer for the new wait
        continue;
      }
      rows.set(key(source, id), { id, source, state: 'unknown', pending: true, ...(l ? { label: l, watchLabel: l } : {}), ...(parent ? { parent } : {}) });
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
      if (action === 'refresh') return refresh();
      throw Object.assign(new Error(`unknown jobs action "${action}"`), { status: 400 });
    });
  }

  // A row an item of a pipeline waits on, not final yet, cannot be dropped: the item would never hear of its end.
  const held = (r: Row) => !TERMINAL.has(r.state) && !!o.always?.(r.source, r.id); // a final row was told already: removing it hangs nothing
  const refuse = (r: Row) => new Error(`${r.source} ${r.id} is waited on by a pipeline item: stop the pipeline or move the item on first`);
  function unwatch(id: string, source?: string) {
    const gone = [...rows.values()].filter((r) => r.id === id && !r.check && (!source || r.source === source));
    const h = gone.find(held);
    if (h) throw refuse(h);
    for (const r of gone) rows.delete(key(r.source, r.id));
    publish(); status();
    return { removed: gone.length };
  }
  // Drops the given ids; with keepCurrent drops every finished row (done, failed, stopped) and keeps queued, running, waiting and unknown ones.
  function clear(a: { ids?: string[]; keepCurrent?: boolean } = {}) {
    const ids = new Set(a.ids ?? []);
    let n = 0;
    const h = [...rows.values()].find((r) => ids.has(r.id) && !r.check && held(r));
    if (h) throw refuse(h);
    for (const [k, r] of [...rows]) if (!r.check && (ids.has(r.id) || (a.keepCurrent && TERMINAL.has(r.state)))) { rows.delete(k); n++; } // a check row belongs to its pipeline item: only the pipeline drops it
    publish(); status();
    return { removed: n };
  }
  // Throws a one-line Error when jobs are off or the job source is disabled here, not approved, changed or invalid. Runs nothing.
  function check(source: string) {
    if (!on()) throw new Error('jobs are turned off (JARVIS_JOBS=0)');
    if (!allowedNow(source)) throw new Error(`job source ${source} is not enabled for this workspace`);
    return useJob(source);
  }
  // Adds ids to the watch list, without polling. Throws a one-line Error when the job source or an id is refused.
  function enlist(source: string, ids: string[], labels?: Record<string, string>, parent?: string) {
    const m = check(source).manifest;
    if (!Array.isArray(ids) || !ids.length) throw new Error('no ids given');
    const bad = ids.filter((i) => !idOk(m, i));
    if (bad.length) throw new Error(`id not accepted by job source ${source}: ${JSON.stringify(String(bad[0]).slice(0, 60))}`);
    const fresh = [...new Set(ids)].filter((i) => !rows.has(key(source, i)));
    // Finished rows are no longer polled, so they do not count against the limit.
    const live = (i: string) => { const r = rows.get(key(source, i)); return !r || TERMINAL.has(r.state); };
    if (pollIds(source).length + [...new Set(ids)].filter(live).length > m.maxIds) throw new Error(`job source ${source} allows at most ${m.maxIds} ids per workspace`);
    addRows(source, [...new Set(ids)], labels, parent);
    const s = state(source); s.nextSlow = []; s.nextFast = 0; if (s.busy) s.repoll = true;
    publish();
    started = true;
    return fresh.length;
  }
  // A periodic check of a pipeline item: a display-only row under `parent`, polled for good. The same id may be a check of several items. Throws a one-line Error when the job source or the id is refused or maxIds would be exceeded. Polls nothing.
  function enlistCheck(source: string, id: string, parent: string, name: string, everyS?: number) {
    const m = check(source).manifest;
    if (!idOk(m, id)) throw new Error(`id not accepted by job source ${source}: ${JSON.stringify(String(id).slice(0, 60))}`);
    const k = `${source}\0${id}\0${parent}\0${name}`;
    if (rows.has(k)) return false;
    const ids = pollIds(source);
    if (!ids.includes(id) && ids.length + 1 > m.maxIds) throw new Error(`job source ${source} allows at most ${m.maxIds} ids per workspace`);
    rows.set(k, { id, source, state: 'unknown', pending: true, parent, check: name, ...(everyS && { every: everyS }) });
    const s = state(source); s.nextSlow = []; s.nextFast = 0; if (s.busy) s.repoll = true;
    publish();
    started = true;
    return true;
  }
  // Drops the check rows of an item (or one check of it). Returns how many went.
  function unwatchParent(parent: string, check?: string) {
    const gone = [...rows].filter(([, r]) => r.check && r.parent === parent && (!check || r.check === check));
    for (const [k, r] of gone) { rows.delete(k); nextCheck.delete(`${r.source}\0${r.id}\0${r.parent}\0${r.check}`); }
    if (gone.length) publish();
    return gone.length;
  }
  const poll = async (source: string) => { await round([source]); arm(); };
  // Cancels one job with the job source's cancel command: only on an explicit request (a tool call or a click), never in a poll.
  // Refused (nothing runs) like watch, and for a job source without `cancel`. The outcome goes to onCancel, then the source is polled.
  async function cancel(source: string, id: string): Promise<CancelResult> {
    const l = check(source), m = l.manifest;
    if (!m.cancel) throw new Error(`job source ${source} cannot cancel jobs (no cancel in its manifest)`);
    if (!idOk(m, id)) throw new Error(`id not accepted by job source ${source}: ${JSON.stringify(String(id).slice(0, 60))}`);
    const r = await runCancel(l.folder, m, id);
    o.onCancel?.({ source, id, ...r });
    const s = state(source); if (s.busy) s.repoll = true; // a poll already running may have read the state before the cancel
    await poll(source);
    return r;
  }
  // Adds ids to the watch list and polls now.
  async function watch(source: string, ids: string[], labels?: Record<string, string>, parent?: string) {
    const added = enlist(source, ids, labels, parent);
    await poll(source);
    return { added, rows: [...rows.values()].filter((r) => r.source === source && ids.includes(r.id)) };
  }
  const refresh = async () => { await round(sources(), true); return { rows: rows.size }; };

  return {
    watch, enlist, enlistCheck, unwatchParent, poll, check, clear, unwatch, refresh, tick, load, cancel,
    has: (source: string, id: string) => rows.has(key(source, id)),
    // True when a poll has a row to run for (a finished row needs none; a check row always does).
    hasWork: () => pollable().length > 0,
    // Publishes the panel again after the pipelines changed their rows.
    republish() { if (on()) publish(); },
    start() { started = true; if (on()) { for (const p of pollable()) state(p).nextFast = 0; void round(pollable()).catch(() => {}).finally(arm); } },
    stop() { started = false; if (timer) clearTimeout(timer); timer = undefined; },
    // jobs_status: from server memory, runs nothing.
    jobs: () => ({ rows: [...rows.values()], status: [...st.values()].map((s) => s.last).filter(Boolean) as JobSourceStatus[] }),
  };
}
export type Jobs = ReturnType<typeof createJobs>;

// ---- jarvis job-source-check ----
export type CheckReport = { ok: boolean; text: string };
// Validates a folder and runs it exactly as the server would (argv, env, cwd, timeout), fast and (with slow_fields) slow. No approval, no location rules.
export async function jobSourceCheck(folder: string, ids: string[], loc?: Locations): Promise<CheckReport> {
  const out: string[] = [];
  let ok = true;
  let l;
  try { l = loadJobSource(folder, { loc }); } catch (e) { return { ok: false, text: `FAIL ${(e as Error).message}` }; }
  const m = l.manifest;
  if (m.kind !== 'jobs') return { ok: false, text: `FAIL ${m.name} is a metric source (kind "metrics"), not a job source` };
  out.push(`job source ${m.name} (${m.description})`, `format version ${m.schema} (current ${formats().manifest.current})`, `folder ${l.folder}`, `hash ${l.sha256}`, `files ${l.files.map((f) => `${f.path} ${f.size}B`).join(', ')}`);
  const warnings = [...l.warnings];
  const badIds = ids.filter((i) => !idOk(m, i));
  if (!ids.length) { ok = false; out.push('FAIL give at least one id'); }
  if (badIds.length) { ok = false; out.push(`FAIL id not accepted by idPattern: ${badIds.map((i) => JSON.stringify(i)).join(', ')}`); }
  if (ids.length > m.maxIds) { ok = false; out.push(`FAIL ${ids.length} ids, maxIds is ${m.maxIds}`); }
  if (ok) {
    const merged = new Map<string, any>();
    for (const mode of m.slow.length ? (['fast', 'slow'] as const) : (['fast'] as const)) {
      const res = await runJobSource(l.folder, m, ids, mode);
      out.push(`${mode} run: ${res.ok ? 'ok' : 'FAILED'}${mode === 'slow' ? ` (--fields ${m.slow.map((s) => s.key).join(',')})` : ''}`);
      if (!res.ok) { ok = false; for (const [id, f] of res.failed) out.push(`  ${id}: ${f.error}${f.errorKind ? ` [${f.errorKind}]` : ''}`); if (m.needs.length) out.push(`  needs: ${m.needs.join('; ')}`); }
      for (const [id, r] of res.rows) merged.set(id, { ...merged.get(id), ...r });
      warnings.push(...res.warnings);
      for (const id of ids) if (res.ok && !res.rows.has(id) && mode === 'fast') warnings.push(`no row for asked id "${id}"`);
    }
    out.push('rows', ...[...merged.values()].map((r) => `  ${JSON.stringify(r)}`));
  }
  // The cancel command is never run here: only its argv is shown.
  if (m.cancel) out.push(`cancel (not run): ${JSON.stringify(cancelArgv(l.folder, m as Parameters<typeof cancelArgv>[1], ids[0] ?? '{id}'))}`);
  if (warnings.length) out.push('warnings', ...[...new Set(warnings)].map((w) => `  ${w}`));
  out.push(ok ? 'OK' : 'FAIL');
  return { ok, text: out.join('\n') };
}
