// The idle-TTL sweep of the regular agents: pure selection over an injected clock, like the logist registry in
// logists.ts. An agent left idle holds a live claude subprocess with open TLS connections, worth nothing once
// the prompt-cache window (1 h) has passed, so a periodic sweep stops it. Stopping is safe: stopAgent keeps the
// session id, the next send resumes the transcript, and tidy frees only clean worktrees.
import type { Status } from './agents-types.ts';

export const DEFAULT_IDLE_TTL_MINUTES = 90; // above the 1 h prompt-cache window, so nothing is lost

// The knob, agentIdleTtlMinutes in the squads store ($DATA/squads.json, read live at each sweep, so a change
// needs no restart): minutes an agent may sit idle before the sweep stops it. 0 disables the sweep; an absent
// value or anything outside 0 and 1-10080 falls back to the default.
export function agentIdleTtlMinutes(raw: number | undefined): number {
  return raw === 0 || (raw !== undefined && raw >= 1 && raw <= 10080) ? raw : DEFAULT_IDLE_TTL_MINUTES;
}

// What the sweep decides on, one per agent. `idleSinceMs` is when the agent last became idle or error
// (in memory only, from boot for restored agents): undefined means this process never saw it go idle, so the
// age is unknown and it is never swept.
export type IdleCandidate = {
  id: string;
  status: Status;
  idleSinceMs?: number;
  arbiter?: boolean;
  logist?: boolean; // a logist has its own idle TTL (the squad file), never this one
  pipelineManaged?: boolean; // parked in a pipeline pool or reusable: pipelines.managed(), never stopped here
  liveChildren?: boolean; // stopping a parent drops the reports its live children still owe it
};

// A stop is synchronous (process kill, tidy git ops), so one tick with a big backlog lagged the event loop:
// at most this many stopAgent calls per sweep tick, oldest idle first, the rest at the next tick. A constant,
// not a knob: the backlog drains over a few ticks either way.
export const MAX_STOPS_PER_TICK = 20;

// The ids to stop, oldest idle first (a stable tiebreak by id): idle or error agents past the TTL, excluding
// the arbiter, logists, pipeline-managed agents and parents of live children, capped at MAX_STOPS_PER_TICK.
// A TTL of 0 (the knob off) selects nothing.
export function idleToStop(cands: IdleCandidate[], ttlMinutes: number, now: number): string[] {
  if (!ttlMinutes) return [];
  return cands
    .filter((c) =>
      !c.arbiter && !c.logist && !c.pipelineManaged && !c.liveChildren &&
      (c.status === 'idle' || c.status === 'error') && c.idleSinceMs !== undefined &&
      now - c.idleSinceMs >= ttlMinutes * 60_000)
    .sort((a, b) => (a.idleSinceMs! - b.idleSinceMs!) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_STOPS_PER_TICK)
    .map((c) => c.id);
}
