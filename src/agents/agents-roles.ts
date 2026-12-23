// The squad's role pool at spawn time: the role list for the spawn_agent tool description, and what a
// spawn resolves to (model and effort stay on the Role; the clamp rules of plan section 6 live here).
// Leaf: no import of agents.ts. The squad file is re-read by squads.ts at every call, nothing is cached here.
import type { EffortLevel } from '@anthropic-ai/claude-agent-sdk';
import { loginModelEntry, resolveConnection, type Connection, type Efforts, type EffortMap, type ModelEntry } from './connections.ts';
import type { Role, Squad } from './squads.ts';

// A lead cannot spawn a role above its own base rank; a role without a base has no rank and may be spawned by anyone.
export const BASE_RANK: Record<string, number> = { searcher: 0, coder: 1, vision: 1, planner: 2, reviewer: 3 };

// The full system prompt a role gives a spawned agent: its own prompt when set (nothing is appended to it), else
// the hint of its base. Empty when the role has neither.
export const rolePromptOf = (r: Role | undefined): string => r?.prompt || (r?.base !== undefined ? BASE_HINT[r.base] ?? '' : '');

// The one-line hint a role's base gives the spawned agent's system prompt when the role has no prompt of its own (plan 3.4).
export const BASE_HINT: Record<string, string> = {
  searcher: 'Your role kind is searcher: quick lookups and light checks, keep each task small.',
  coder: 'Your role kind is coder: you write and edit code.',
  vision: 'Your role kind is vision: you read screenshots and other images.',
  planner: 'Your role kind is planner: you plan and split work into steps, you do not do them yourself.',
  reviewer: 'Your role kind is reviewer: you read and judge work, you do not write the code yourself.',
};
export const EFFORT_RANK: Record<Efforts, number> = { low: 0, medium: 1, high: 2 };
const rank = (r?: Role) => (r?.base === undefined ? undefined : BASE_RANK[r.base]);

// The model entry a role's model resolves to: its connection's entry, or under no connection the login
// catalog's entry for the id (an unresolvable connection id has no login fallback either, like resetEntry).
export const roleModelEntry = (r: Role): ModelEntry | undefined =>
  resolveConnection(r.connection)?.models.find((m) => m.id === r.model) ?? (r.connection ? undefined : loginModelEntry(r.model));

// One line per role for the spawn_agent tool description: "id (label): description", a vision marker when its
// model sees images (a role of base vision without a model entry counts as seeing them), and its effort.
export function roleLines(squad: Squad | undefined): string[] {
  return (squad?.roles ?? []).map((r) => {
    const sees = r.base === 'vision' || roleModelEntry(r)?.capabilities.vision;
    return `- ${r.id}${r.label ? ` (${r.label})` : ''}: ${r.description}${sees ? ' [sees images]' : ''}${r.effort ? ` (effort ${r.effort})` : ''}`;
  });
}

export type SpawnChoice = { ok: true; role?: Role; effort?: Efforts; note?: string } | { ok: false; error: string };

// What a spawn may use. `role` names a squad role; `effort` (a tool call's or a pipeline step's) overrides the role's own.
// `parentRole`/`parentEffort` are the spawning lead's: a lead cannot spawn above its base rank (the spawn then
// runs under the lead's own role, and the result says so), and its sub-agents' effort is capped at the lead's own
// effort and at squad.leadMaxEffort (default medium). The arbiter and a lead whose role has no base (or no role
// at all, a restored agent) spawn any role.
export function resolveSpawn(squad: Squad | undefined, roleId: string | undefined, effort: Efforts | undefined, parentRole?: string, parentEffort?: Efforts): SpawnChoice {
  const roles = squad?.roles ?? [];
  const wanted = roleId === undefined ? undefined : roles.find((r) => r.id === roleId);
  if (roleId !== undefined && !wanted) {
    const lines = roleLines(squad);
    return { ok: false, error: `unknown role "${roleId}".${lines.length ? ` Roles of your squad:\n${lines.join('\n')}` : ' The squad of this workspace defines no roles.'}` };
  }
  const leadRole = parentRole === undefined ? undefined : roles.find((r) => r.id === parentRole);
  let role = wanted, note: string | undefined;
  if (wanted && leadRole && rank(leadRole) !== undefined && rank(wanted) !== undefined && rank(wanted)! > rank(leadRole)!) {
    role = leadRole;
    note = `role "${wanted.id}" is above your base rank: spawned under your own role "${leadRole.id}" instead`;
  }
  let eff = effort ?? role?.effort;
  if (parentRole !== undefined && eff) {
    const caps = [squad?.leadMaxEffort ?? 'medium', ...(parentEffort ? [parentEffort] : [])];
    const cap = caps.reduce((lo, e) => (EFFORT_RANK[e] < EFFORT_RANK[lo] ? e : lo));
    if (EFFORT_RANK[eff] > EFFORT_RANK[cap]) {
      eff = cap;
      const why = cap === parentEffort ? `your own effort ${parentEffort}` : `the squad's leadMaxEffort ${cap}`;
      note = note ? `${note}; effort lowered to ${eff} (${why})` : `effort lowered to ${eff} (${why})`;
    }
  }
  return { ok: true, ...(role ? { role } : {}), ...(eff ? { effort: eff } : {}), ...(note ? { note } : {}) };
}

// The effort word a session sends: the connection's effort map may translate it into the word its gateway knows.
// Under no connection (the Anthropic login) the login record's map applies the same way.
// The map value is plain data (Qwen maps high to max, a gateway may want any word), so the cast only satisfies the SDK's enum.
export const effortFor = (c: Connection | undefined, effort?: Efforts, loginMap?: EffortMap): EffortLevel | undefined =>
  (effort ? (((c ? c.effortMap?.[effort] : loginMap?.[effort]) ?? effort) as EffortLevel) : undefined);
