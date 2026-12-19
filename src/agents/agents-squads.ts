// Squad plumbing of a workspace (plan 3.4, decision 18 leaf): the in-workspace setSquad method and the
// server-facing setWorkspaceSquad. Leaf: no import of agents.ts; everything closure-bound arrives in the ctx.
import { listSquads, type Squad } from './squads.ts';
import { resolveConnection } from './connections.ts';
import type { WorkspaceMeta } from './agents-types.ts';

export type SquadCtx = {
  meta: WorkspaceMeta;
  emit: (type: string, data: object, persist?: object | null) => void;
  saveRegistry: () => void;
  squadOf: () => Squad | undefined;
  restartSessions: (why: string) => Promise<void>;
};

// Sets (or with undefined clears) this workspace's squad. The squad carries the arbiter's connection, model and effort, the role
// pool and the limits, so a change restarts every session without the earlier conversation (restartSessions); the
// `squad` event is what restore() rebuilds the assignment from, the registry only saves it for the next boot.
export const squadSetter = ({ meta, emit, saveRegistry, squadOf, restartSessions }: SquadCtx) => async function setSquad(squadId?: string) {
  if (squadId && !listSquads().squads.some((s) => s.id === squadId)) throw new Error(`no squad ${squadId}`);
  if ((squadId || undefined) === meta.squadId) return;
  if (squadId) meta.squadId = squadId; else delete meta.squadId;
  emit('squad', { squadId: squadId ?? null });
  saveRegistry();
  const s = squadOf(), c = resolveConnection(s?.arbiter?.connection); // the arbiter's connection comes from the squad (plan 3.4)
  await restartSessions(`Squad is now ${s ? `"${s.name}"` : `unset, the squad file's default`}; the arbiter runs on ${c ? c.name : 'the Anthropic login'}. All agents were stopped and start new sessions, without their earlier conversation.`);
};

// A workspace as setWorkspaceSquad needs it: structurally compatible with the Workspace of agents.ts, which the
// leaf cannot import (acyclic); only setSquad is called.
export type SquadWorkspace = { setSquad: (squadId?: string) => Promise<void> };

// undefined = the squad file's default. Sessions restart without their earlier conversation (see restartSessions), the
// note names the squad; the UI's confirm-and-restart flow (CHANGE AND RESTART) sits in front of this in server.ts.
export const initWorkspaceSquads = (workspaces: Map<string, SquadWorkspace>) => ({
  setWorkspaceSquad: async (id: string, squadId?: string) => {
    const w = workspaces.get(id);
    if (!w) throw new Error(`no workspace ${id}`);
    await w.setSquad(squadId);
  },
});
