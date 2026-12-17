// One log line per runner queue event, through logLine (stderr, $DATA/server.log). `config.log.dispatch` false writes none.
// Lines are `runner <event> key=value ...`. The env of a runner is never logged; argv entries that may hold a secret are written as ***.
import { logLine } from '../server/perf.ts';
import { getRunnersConfig } from './runners-config.ts';

export type LogKind = 'fast' | 'slow' | 'signal' | 'start';
type Base = { type: string; runnerId: string };
type Val = string | number | boolean | string[] | undefined;

const SAFE = /^[A-Za-z0-9_.:/@+,=-]+$/;
const show = (v: Exclude<Val, undefined>) => (typeof v === 'string' ? (SAFE.test(v) ? v : JSON.stringify(v)) : Array.isArray(v) ? JSON.stringify(v) : String(v));

function line(event: string, f: Record<string, Val>) {
  if (!getRunnersConfig().log.dispatch) return;
  logLine(`runner ${event} ${Object.entries(f).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${show(v as Exclude<Val, undefined>)}`).join(' ')}`);
}

// argv for the log: an entry that is an env.pass name, or the value of `--x=NAME`, an entry that starts with a redact prefix (`--token`, `--token=abc`) and the entry after a bare prefix flag become ***.
export function redactArgv(argv: string[], pass: string[] = [], prefixes: string[] = getRunnersConfig().log.redactArgPrefixes): string[] {
  let hide = false;
  return argv.map((a) => {
    if (hide) { hide = false; return '***'; }
    if (prefixes.some((p) => a.startsWith(p))) { hide = prefixes.includes(a); return '***'; }
    if (pass.includes(a) || pass.includes(a.slice(a.indexOf('=') + 1))) return '***';
    return a;
  });
}

const head = (e: Base) => ({ type: e.type, runner: e.runnerId });
export const logEnqueue = (e: Base & { item?: string; kind: LogKind; queued: number }) => line('enqueue', { ...head(e), item: e.item, kind: e.kind, queued: e.queued });
export const logSkipDuplicate = (e: Base & { kind: LogKind }) => line('skip-duplicate', { ...head(e), kind: e.kind });
export const logDrop = (e: Base & { kind: LogKind }) => line('drop', { ...head(e), kind: e.kind });
export const logTick = (e: { type: string; tickS: number | undefined }) => line('tick', { type: e.type, tick_s: e.tickS ?? 'default' });
export const logDispatch = (e: Base & { kind: LogKind; waitMs: number; argv?: string[]; pass?: string[] }) => line('dispatch', { ...head(e), kind: e.kind, wait_ms: Math.round(e.waitMs), argv: e.argv && redactArgv(e.argv, e.pass) });
export const logExit = (e: Base & { kind: LogKind; code: number | null; durationMs: number; error?: string }) => line('exit', { ...head(e), kind: e.kind, code: e.code ?? 'none', duration_ms: Math.round(e.durationMs), error: e.error?.slice(0, 300) });
export const logTimeout = (e: Base & { kind: LogKind; afterMs: number }) => line('timeout', { ...head(e), kind: e.kind, after_ms: Math.round(e.afterMs) });
export const logCancel = (e: Base & { ok: boolean; durationMs: number }) => line('cancel', { ...head(e), ok: e.ok, duration_ms: Math.round(e.durationMs) });
export const logSignal = (e: Base & { waitMs: number; pid?: number }) => line('signal', { ...head(e), kind: 'signal', wait_ms: Math.round(e.waitMs), pid: e.pid });
export const logStart = (e: Base & { pid?: number; mode: string }) => line('start', { ...head(e), pid: e.pid, mode: e.mode });
export const logReattach = (e: Base & { pid: number }) => line('reattach', { ...head(e), pid: e.pid });
