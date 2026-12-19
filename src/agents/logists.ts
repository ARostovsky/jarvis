// Logists (plan 3.5): the lifecycle of the long-lived named agents of the squads, as pure logic over an
// injected clock and injected spawn/stop hooks. The registry is keyed by (squad, logist id, workspace, scope):
// a workspace-scope logist has one entry per workspace of its squad, a server-scope logist one entry for the
// whole squad, owned by the first workspace that used it. A stopped entry survives with its worktree; a later
// send respawns through the same entry (no new agent entry, no new worktree per cycle). No import of
// agents.ts: the wiring into spawnAgent, send_to_agent and stop_agent is T8's.
import type { Logist } from './squads.ts';

export type LogistScope = 'workspace' | 'server';

// The registry record. agentId is the agent entry id, stable across stop and respawn: the stopped agent entry
// and its worktree are reused, only the SDK session is fresh (plan 3.5 respawn semantics).
export type LogistEntry = {
  squadId: string;
  logistId: string;
  workspaceId: string; // the owner workspace; for a server-scope logist the first workspace that used it
  scope: LogistScope;
  agentId: string;
  worktree?: string; // a server-scope logist has none: its state is its MCP server, not a folder
  live: boolean; // false = stopped: the SDK session is gone, the entry and the worktree stay
  lastWriteMs: number; // the clock of the spawn or the last write; the idle TTL measures from here
  turnInFlight: boolean; // a logist with a turn in flight is never TTL-stopped
  alwaysOn: boolean; // skips the idle TTL
};

// What the spawn hook gets. agentId set means respawn: reuse that agent entry and its worktree, fresh session.
export type SpawnContext = { squadId: string; logistId: string; workspaceId: string; scope: LogistScope; alwaysOn: boolean; agentId?: string; worktree?: string };
export type SpawnResult = { id: string; worktree?: string };

export type SendDecision =
  | { kind: 'spawn' | 'respawn' | 'reuse'; agentId: string; entry: LogistEntry }
  | { kind: 'refused'; message: string };

export type StopDecision =
  | { kind: 'stopped'; entry: LogistEntry }
  | { kind: 'none'; message: string };

export type Logists = {
  // The squad-file knobs (logistIdleTtlMinutes, maxLiveLogists), writable so the wiring can follow file edits;
  // the next sweep or spawn decision reads them.
  ttlMinutes: number;
  maxLive: number;
  // The send decision for a logist of the workspace's squad: reuses the live session, respawns the stopped
  // entry (same agent entry and worktree) or spawns fresh; over the cap it is refused with a plain message
  // that lists the live logists with their workspaces.
  resolveSend(squadId: string, logist: Logist, workspaceId: string): SendDecision;
  // The stop decision. Any workspace of the squad may stop a shared server-scope logist by naming it
  // (stop_agent grant). Nothing live under the key gives kind "none" and the caller falls back to its own
  // unknown path.
  requestStop(squadId: string, logist: Logist, workspaceId: string): StopDecision;
  // The alwaysOn logists of the squad spawn when their workspace opens. Call it per workspace at server start
  // too: a server-scope logist of the squad spawns only for the first caller, that workspace owns it.
  openWorkspace(squadId: string, logists: Logist[], workspaceId: string): SendDecision[];
  // Stops every idle logist (no turn in flight, no write for ttlMinutes, not alwaysOn); returns what it stopped.
  sweep(): LogistEntry[];
  noteWrite(agentId: string, workspaceId?: string): void; // any write to the session resets its idle clock
  beginTurn(agentId: string, workspaceId?: string): void;
  endTurn(agentId: string, workspaceId?: string): void;
  // The workspace filter disambiguates same-squad workspace-scope entries: their agent ids are the logist ids,
  // which every workspace of the squad shares by design. The pump passes its own workspace.
  byAgent(agentId: string, workspaceId?: string): LogistEntry | undefined;
  // Every entry, live and stopped: the wiring reconciles the registry on a squad switch or an archived owner.
  entries(): LogistEntry[];
  // Removes the entry from the registry (a squad switch, a respawn that reparents the agent id, an archived
  // owner): a live entry is stopped through the hook first, and a stop that throws (its owner is gone) still
  // removes it, so the cap slot frees whatever happened.
  release(entry: LogistEntry): void;
  // Restore after a server restart: register the saved live session of the owner workspace's registry. No cap
  // check: a restore is not a spawn.
  adopt(squadId: string, logist: Logist, workspaceId: string, agentId: string, worktree?: string): LogistEntry;
};

export function createLogists(opts: {
  ttlMinutes?: number; // default 30 (squads schema logistIdleTtlMinutes)
  maxLive?: number; // default 8 (squads schema maxLiveLogists)
  now?: () => number;
  spawn: (logist: Logist, ctx: SpawnContext) => SpawnResult;
  stop: (entry: LogistEntry) => void;
}): Logists {
  const entries = new Map<string, LogistEntry>();
  const now = opts.now ?? (() => Date.now());
  const scopeOf = (g: Logist): LogistScope => g.scope ?? 'workspace';
  // A server-scope entry is keyed without the workspace: one per (squad, logist id), whoever owns it.
  const key = (squadId: string, logistId: string, workspaceId?: string) => JSON.stringify([squadId, logistId, workspaceId]);
  const find = (squadId: string, logistId: string, scope: LogistScope, workspaceId: string): LogistEntry | undefined =>
    scope === 'server'
      ? [...entries.values()].find((e) => e.squadId === squadId && e.logistId === logistId && e.scope === 'server')
      : entries.get(key(squadId, logistId, workspaceId));
  const live = () => [...entries.values()].filter((e) => e.live);
  const capMessage = (logistId: string) =>
    `The live-logist cap (${L.maxLive}) is reached, ${logistId} cannot start.\n` +
    `Live logists:\n${live().map((e) => `- ${e.logistId} (workspace ${e.workspaceId})`).join('\n')}\n` +
    'Stop one of them, then try again; stop_agent stops a shared server-scope logist from any workspace of the squad, a workspace-scope one only from its own workspace.';
  const doStop = (e: LogistEntry) => {
    e.live = false;
    e.turnInFlight = false;
    opts.stop(e);
  };

  function resolveSend(squadId: string, logist: Logist, workspaceId: string): SendDecision {
    const scope = scopeOf(logist);
    const found = find(squadId, logist.id, scope, workspaceId);
    if (found?.live) {
      found.lastWriteMs = now(); // the send is a write: the idle clock starts over
      return { kind: 'reuse', agentId: found.agentId, entry: found };
    }
    if (live().length >= L.maxLive) return { kind: 'refused', message: capMessage(logist.id) };
    // A respawn hands the stopped entry to the hook: same agent entry and worktree, only the session is fresh.
    const ctx: SpawnContext = found
      ? {
          squadId, logistId: logist.id, workspaceId: found.workspaceId, scope, alwaysOn: !!logist.alwaysOn,
          agentId: found.agentId, ...(found.worktree ? { worktree: found.worktree } : {}),
        }
      : { squadId, logistId: logist.id, workspaceId, scope, alwaysOn: !!logist.alwaysOn };
    const made = opts.spawn(logist, ctx); // may throw: nothing is recorded then, the cap slot stays free
    if (found) {
      found.agentId = made.id;
      if (made.worktree) found.worktree = made.worktree;
      found.live = true;
      found.turnInFlight = false;
      found.alwaysOn = !!logist.alwaysOn;
      found.lastWriteMs = now();
      return { kind: 'respawn', agentId: found.agentId, entry: found };
    }
    const entry: LogistEntry = {
      squadId, logistId: logist.id, workspaceId: ctx.workspaceId, scope, agentId: made.id,
      live: true, lastWriteMs: now(), turnInFlight: false, alwaysOn: !!logist.alwaysOn,
      ...(made.worktree ? { worktree: made.worktree } : {}),
    };
    entries.set(key(squadId, logist.id, scope === 'server' ? undefined : ctx.workspaceId), entry);
    return { kind: 'spawn', agentId: entry.agentId, entry };
  }

  function requestStop(squadId: string, logist: Logist, workspaceId: string): StopDecision {
    const found = find(squadId, logist.id, scopeOf(logist), workspaceId);
    if (!found?.live) return { kind: 'none', message: `${logist.id} is not a live logist, there is nothing to stop.` };
    // Any workspace of the squad may stop it, owner or not; only a server-scope entry can carry another
    // workspace, workspace-scope entries are keyed per workspace.
    doStop(found);
    return { kind: 'stopped', entry: found };
  }

  function openWorkspace(squadId: string, logists: Logist[], workspaceId: string): SendDecision[] {
    return logists.filter((g) => g.alwaysOn).map((g) => resolveSend(squadId, g, workspaceId));
  }

  function sweep(): LogistEntry[] {
    const out: LogistEntry[] = [];
    for (const e of live()) {
      if (e.alwaysOn || e.turnInFlight) continue;
      if (now() - e.lastWriteMs < L.ttlMinutes * 60_000) continue;
      // A stop that cannot run (the owner workspace is gone, the agent entry was deleted) must not kill the
      // caller: the entry is dead either way, remove it so its cap slot frees.
      try {
        doStop(e);
        out.push(e);
      } catch {
        e.live = false;
        e.turnInFlight = false;
        entries.delete(key(e.squadId, e.logistId, e.scope === 'server' ? undefined : e.workspaceId));
      }
    }
    return out;
  }

  const byAgent = (agentId: string, workspaceId?: string) => [...entries.values()].find((e) => e.agentId === agentId && (workspaceId === undefined || e.workspaceId === workspaceId));
  const noteWrite = (agentId: string, workspaceId?: string) => { const e = byAgent(agentId, workspaceId); if (e) e.lastWriteMs = now(); };
  const beginTurn = (agentId: string, workspaceId?: string) => { const e = byAgent(agentId, workspaceId); if (e) e.turnInFlight = true; };
  const endTurn = (agentId: string, workspaceId?: string) => { const e = byAgent(agentId, workspaceId); if (e) e.turnInFlight = false; };

  function release(entry: LogistEntry) {
    if (entry.live) {
      entry.live = false;
      entry.turnInFlight = false;
      try { opts.stop(entry); } catch {} // its owner may be gone: the entry goes anyway
    }
    entries.delete(key(entry.squadId, entry.logistId, entry.scope === 'server' ? undefined : entry.workspaceId));
  }

  function adopt(squadId: string, logist: Logist, workspaceId: string, agentId: string, worktree?: string): LogistEntry {
    const scope = scopeOf(logist);
    const found = find(squadId, logist.id, scope, workspaceId);
    if (found) {
      Object.assign(found, { agentId, live: true, turnInFlight: false, lastWriteMs: now(), alwaysOn: !!logist.alwaysOn, ...(worktree ? { worktree } : {}) });
      return found;
    }
    const entry: LogistEntry = {
      squadId, logistId: logist.id, workspaceId, scope, agentId, live: true, lastWriteMs: now(),
      turnInFlight: false, alwaysOn: !!logist.alwaysOn, ...(worktree ? { worktree } : {}),
    };
    entries.set(key(squadId, logist.id, scope === 'server' ? undefined : workspaceId), entry);
    return entry;
  }

  const L: Logists = {
    ttlMinutes: opts.ttlMinutes ?? 30,
    maxLive: opts.maxLive ?? 8,
    resolveSend, requestStop, openWorkspace, sweep, noteWrite, beginTurn, endTurn, byAgent, adopt, entries: () => [...entries.values()], release,
  };
  return L;
}
