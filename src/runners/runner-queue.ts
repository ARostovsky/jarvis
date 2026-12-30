// The request queue of runner types: one queue per type (= runner source name), shared by every runner of that type on the server, so a backend is not flooded.
// One entry is dispatched per tick: the first at once, the next ones every tick; a drained queue restarts the clock, so a lone arrival is never kept waiting. An entry waits at most once per runner and kind. Fast and slow runs (oneshot spawns) are also capped by limits.maxProcesses.
import { logDispatch, logDrop, logEnqueue, logSkipDuplicate, logTick } from './runner-log.ts';
import { getRunnersConfig, queueTickS } from './runners-config.ts';

export type Kind = 'fast' | 'slow' | 'signal' | 'start';
export type QueueEntry = {
  type: string; runnerId: string; kind: Kind;
  run: () => unknown;          // called on dispatch; a returned promise keeps a fast or slow entry counted as an active process until it settles
  drop?: () => void;           // called when the entry is removed unrun (removeRunner)
  item?: string;               // the item id, for the log
  argv?: string[]; pass?: string[]; // for the dispatch log: the argv (redacted there) and the manifest env.pass names
  tickS?: number;              // the manifest queue tick of the type, remembered for the next dispatch
};
export type Clock = { now(): number; setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
export type Requested<T> = { ran: true; value: T } | { ran: false };
type Waiting = QueueEntry & { at: number };
type TypeState = { list: Waiting[]; last?: number; timer?: unknown; manifestTickS?: number; override?: number };

const realClock: Clock = { now: () => Date.now(), setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; }, clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
const counted = (k: Kind) => k === 'fast' || k === 'slow';
// A capped queue entry retries at this pace: a process that settles pumps at once, but a cap freed or raised
// another way (a config edit, a settle of a type whose tick has not come) is only seen by a retry.
const CAPPED_RETRY_MS = 1000;

export function createRunnerQueue(o: { clock?: Clock; tickS?: (type: string, manifestTickS?: number) => number; maxActive?: () => number } = {}) {
  const clock = o.clock ?? realClock;
  const tickOf = o.tickS ?? ((type, m) => queueTickS(type, m ?? getRunnersConfig().defaults.queueTickS));
  const maxActive = o.maxActive ?? (() => getRunnersConfig().limits.maxProcesses);
  const types = new Map<string, TypeState>();
  let active = 0;
  const state = (type: string) => types.get(type) ?? (types.set(type, { list: [] }), types.get(type)!);
  const tickMs = (type: string, s: TypeState) => (s.override ?? tickOf(type, s.manifestTickS)) * 1000;

  function arm(type: string, s: TypeState) {
    if (s.timer !== undefined) clock.clearTimeout(s.timer);
    s.timer = undefined;
    // The queue is empty: the tick clock restarts, so an entry arriving now dispatches at once instead of waiting out the tick of a dispatch long past.
    if (!s.list.length) { s.last = undefined; return; }
    const due = s.last === undefined ? 0 : s.last + tickMs(type, s);
    s.timer = clock.setTimeout(() => { s.timer = undefined; pump(type, s); }, Math.max(0, due - clock.now()));
  }
  function pump(type: string, s: TypeState) {
    const t = clock.now();
    if (s.list.length && (s.last === undefined || t >= s.last + tickMs(type, s))) {
      const e = s.list[0];
      if (counted(e.kind) && active >= maxActive()) {
        // The cap is full: arm a retry instead of waiting for a settle, which may be a long process away.
        if (s.timer !== undefined) clock.clearTimeout(s.timer);
        s.timer = clock.setTimeout(() => { s.timer = undefined; pump(type, s); }, CAPPED_RETRY_MS);
        return;
      }
      s.list.shift();
      s.last = t;
      logDispatch({ type, runnerId: e.runnerId, kind: e.kind, waitMs: t - e.at, argv: e.argv, pass: e.pass });
      let r: unknown;
      try { r = e.run(); } catch { /* the entry reports its own errors */ }
      if (counted(e.kind) && r && typeof (r as Promise<unknown>).then === 'function') {
        active++;
        const done = () => { active--; for (const [n, x] of types) pump(n, x); };
        (r as Promise<unknown>).then(done, done);
      }
    }
    arm(type, s);
  }

  // False when the runner already waits with this kind (nothing is added, `skip-duplicate` is logged).
  function enqueue(e: QueueEntry): boolean {
    const s = state(e.type);
    if (e.tickS !== undefined) s.manifestTickS = e.tickS;
    if (s.list.some((x) => x.runnerId === e.runnerId && x.kind === e.kind)) { logSkipDuplicate(e); return false; }
    s.list.push({ ...e, at: clock.now() });
    logEnqueue({ ...e, queued: s.list.length });
    pump(e.type, s);
    return true;
  }
  // Runs `fn` on dispatch; resolves with its value, or `{ran:false}` when the runner already waits or the entry was removed.
  function request<T>(e: Omit<QueueEntry, 'run' | 'drop'>, fn: () => Promise<T>): Promise<Requested<T>> {
    return new Promise((resolve, reject) => {
      const p = () => fn().then((value) => resolve({ ran: true, value }), reject);
      if (!enqueue({ ...e, run: p, drop: () => resolve({ ran: false }) })) resolve({ ran: false });
    });
  }
  // Drops every waiting entry of a runner (its row went, the type was disabled).
  function removeRunner(runnerId: string) {
    for (const [type, s] of types) {
      const gone = s.list.filter((x) => x.runnerId === runnerId);
      if (!gone.length) continue;
      s.list = s.list.filter((x) => x.runnerId !== runnerId);
      for (const e of gone) { logDrop({ type, runnerId, kind: e.kind }); e.drop?.(); }
      arm(type, s);
    }
  }
  // Sets (or with undefined clears) the tick override of a type in seconds; the waiting entries keep their order and the timer is re-armed.
  function setTick(type: string, tickS: number | undefined) {
    const s = state(type);
    s.override = tickS;
    logTick({ type, tickS });
    pump(type, s);
  }
  return {
    enqueue, request, removeRunner, setTick,
    // True when the runner has an entry waiting (any kind, or the given one).
    waiting: (runnerId: string, kind?: Kind) => [...types.values()].some((s) => s.list.some((x) => x.runnerId === runnerId && (!kind || x.kind === kind))),
    size: (type: string) => types.get(type)?.list.length ?? 0,
    // Seconds one dispatch takes in this type now.
    tickS: (type: string) => tickMs(type, state(type)) / 1000,
  };
}
export type RunnerQueue = ReturnType<typeof createRunnerQueue>;

let shared: RunnerQueue | undefined;
// The server-wide queue.
export const runnerQueue = (): RunnerQueue => shared ??= createRunnerQueue();
