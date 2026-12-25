// The squad's role pool at spawn time: the role list for the spawn_agent tool description, and what a
// spawn resolves to (model and effort stay on the Role).
// Leaf: no import of agents.ts. The squad file is re-read by squads.ts at every call, nothing is cached here.
import type { EffortLevel } from '@anthropic-ai/claude-agent-sdk';
import { loginModelEntry, resolveConnection, type Connection, type Efforts, type EffortMap, type ModelEntry } from './connections.ts';
import { memberEnabled, type MemberOverride, type Role, type Squad } from './squads.ts';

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

// The model entry a role's model resolves to: its connection's entry, or under no connection the login
// catalog's entry for the id (an unresolvable connection id has no login fallback either, like resetEntry).
export const roleModelEntry = (r: Role): ModelEntry | undefined =>
  resolveConnection(r.connection)?.models.find((m) => m.id === r.model) ?? (r.connection ? undefined : loginModelEntry(r.model));

// One line per role for the spawn_agent tool description: "id (label): description", a vision marker when its
// model sees images (a role of base vision without a model entry counts as seeing them), and its effort.
// A role disabled for the workspace (the squad flag or its override, memberEnabled) is omitted.
export function roleLines(squad: Squad | undefined, overrides?: Record<string, MemberOverride>): string[] {
  return (squad?.roles ?? []).filter((r) => memberEnabled(r, overrides)).map((r) => {
    const sees = r.base === 'vision' || roleModelEntry(r)?.capabilities.vision;
    return `- ${r.id}${r.label ? ` (${r.label})` : ''}: ${r.description}${sees ? ' [sees images]' : ''}${r.effort ? ` (effort ${r.effort})` : ''}`;
  });
}

export type SpawnChoice = { ok: true; role?: Role; effort?: Efforts; note?: string } | { ok: false; error: string };

// What a spawn may use. `role` names a squad role; `effort` (a tool call's or a pipeline step's) overrides the role's own.
// Any spawner, lead or arbiter, picks any role: neither its own role nor its own effort restricts the choice,
// and the effort is never clamped (the role's own, or what the spawner passes). A role disabled for the
// workspace (the squad flag or its override) is refused with a plain message. `note` stays the loud channel
// for an adjustment the machinery may make in the future; resolveSpawn itself never adjusts anything.
export function resolveSpawn(squad: Squad | undefined, roleId: string | undefined, effort: Efforts | undefined, overrides?: Record<string, MemberOverride>): SpawnChoice {
  const roles = squad?.roles ?? [];
  const wanted = roleId === undefined ? undefined : roles.find((r) => r.id === roleId);
  if (roleId !== undefined && !wanted) {
    const lines = roleLines(squad, overrides);
    return { ok: false, error: `unknown role "${roleId}".${lines.length ? ` Roles of your squad:\n${lines.join('\n')}` : ' The squad of this workspace defines no roles.'}` };
  }
  if (wanted && !memberEnabled(wanted, overrides)) return { ok: false, error: `role "${roleId}" is disabled for this workspace: pick a role from the list, or ask the user to enable it in Squads or the Members tab of Workspace setup` };
  const eff = effort ?? wanted?.effort;
  return { ok: true, ...(wanted ? { role: wanted } : {}), ...(eff ? { effort: eff } : {}) };
}

// The effort word a session sends: the connection's effort map may translate it into the word its gateway knows.
// Under no connection (the Anthropic login) the login record's map applies the same way.
// The map value is plain data (Qwen maps high to max, a gateway may want any word), so the cast only satisfies the SDK's enum.
export const effortFor = (c: Connection | undefined, effort?: Efforts, loginMap?: EffortMap): EffortLevel | undefined =>
  (effort ? (((c ? c.effortMap?.[effort] : loginMap?.[effort]) ?? effort) as EffortLevel) : undefined);
