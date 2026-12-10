// Lightweight latency logging to stderr (server.log): slow git/exec calls, slow HTTP requests and event-loop stalls. Thresholds are env-tunable (tests force them low); lines carry ids, commands and durations, never message contents.
import { monitorEventLoopDelay } from 'node:perf_hooks';

const ms = (key: string, def: number) => { const n = Number(process.env[key]); return process.env[key] !== undefined && Number.isFinite(n) && n >= 0 ? n : def; };
export const slowExecMs = () => ms('JARVIS_SLOW_EXEC_MS', 500);
export const slowRequestMs = () => ms('JARVIS_SLOW_REQUEST_MS', 500);
export const lagMs = () => ms('JARVIS_LAG_MS', 250);

export const logLine = (msg: string) => console.warn(`${new Date().toISOString()} ${msg}`);

// True at most once per `everyMs` for a key: keeps a stall that repeats from flooding the log.
const lastAt = new Map<string, number>();
export function allow(key: string, everyMs: number, now = Date.now()): boolean {
  const t = lastAt.get(key);
  if (t !== undefined && now - t < everyMs) return false;
  lastAt.set(key, now);
  if (lastAt.size > 500) for (const [k, v] of lastAt) if (now - v >= everyMs) lastAt.delete(k);
  return true;
}

// Logs one line when `took` is over the threshold. `ctx` is a workspace id, agent id or cwd name.
export function logSlow(what: string, ctx: string | undefined, took: number, ok: boolean, limit = slowExecMs()) {
  if (took >= limit && allow(`slow ${what} ${ctx}`, 1000)) logLine(`slow ${what}${ctx ? ` ${ctx}` : ''} ${Math.round(took)}ms ${ok ? 'ok' : 'fail'}`);
}

// Runs fn and logs it when it takes long. The result and any rejection pass through unchanged.
export async function timed<T>(what: string, ctx: string | undefined, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  let ok = false;
  try { const r = await fn(); ok = true; return r; } finally { logSlow(what, ctx, performance.now() - t0, ok); }
}

// Event-loop delay histogram sampled every second: a line (at most one per 10 s) when the worst delay of the last second is over the threshold.
export function startLagMonitor(): () => void {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  const t = setInterval(() => {
    const max = h.max / 1e6, p99 = h.percentile(99) / 1e6;
    h.reset();
    if (max >= lagMs() && allow('lag', 10_000)) logLine(`event loop lag max ${Math.round(max)}ms p99 ${Math.round(p99)}ms`);
  }, 1000);
  t.unref();
  return () => { clearInterval(t); h.disable(); };
}
