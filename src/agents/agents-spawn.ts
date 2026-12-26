// Role-based spawn (plan 3.4/3.11, decision 18 leaf): the spawn_agent tool with its role list, and the role
// resolution of spawnAgent. Leaf: no import of agents.ts; everything closure-bound arrives in the ctx.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { type Efforts } from './connections.ts';
import type { MemberOverride, Role, Squad } from './squads.ts';
import { roleLines, roleModelEntry, rolePromptOf, resolveSpawn } from './agents-roles.ts';
import { EFFORTS, type Agent } from './agents-types.ts';
import type { ItemWorkdir } from './agents-worktree.ts';

export type SpawnSpec = { role?: string; model?: string; effort?: Efforts; connectionId?: string; lead?: boolean; stepPrompt?: string; memoryTask?: string };

// The brief size the prompts call the norm ("under about 1 KB"): over it the spawn result warns, the same
// leading-text-block pattern as the NOTE.
export const BRIEF_NORM_BYTES = 1024;

// spawnAgent's role resolution: the role of the squad through resolveSpawn, so an unknown id and a role
// disabled for the workspace (the squad flag or the Squad tab's override) are refused exactly like spawn_agent
// refuses them; the step prompt comes from the role: its own prompt when set, else the hint of its base
// (spec.stepPrompt wins).
export function spawnRoleParts(squad: Squad | undefined, spec: SpawnSpec, overrides?: Record<string, MemberOverride>): { role: Role | undefined; stepPrompt: string | undefined } {
  const choice = resolveSpawn(squad, spec.role, undefined, overrides);
  if (!choice.ok) throw new Error(choice.error);
  const stepPrompt = spec.stepPrompt ?? (rolePromptOf(choice.role) || undefined);
  return { role: choice.role, stepPrompt };
}

export type SpawnToolCtx = {
  squadOf: () => Squad | undefined;
  overridesOf: () => Record<string, MemberOverride> | undefined; // the workspace's per-member overrides, re-read at each spawn
  owner: string;
  spawnAgent: (name: string, task: string, repo?: string, parentId?: string, spec?: SpawnSpec, workdir?: ItemWorkdir) => Promise<Agent>;
  ok: (v: unknown) => { content: { type: 'text'; text: string }[] };
};

export const spawnAgentTool = ({ squadOf, overridesOf, owner, spawnAgent, ok }: SpawnToolCtx) => {
  // The role list lives only here, per 3.11: the prompts carry the rules and point at it. A role disabled
  // for this workspace is left out of the list (resolveSpawn still refuses it by id).
  const squad = squadOf(), ids = (squad?.roles ?? []).map((r) => r.id);
  const lines = roleLines(squad, overridesOf());
  const sees = (squad?.roles ?? []).some((r) => r.base === 'vision' || roleModelEntry(r)?.capabilities.vision);
  return tool('spawn_agent', `Start a new coding agent session. It runs in its own git worktree when repo is a git repo. You are notified automatically when it finishes a turn. Pick the role whose description fits the task.${lines.length ? `\nRoles of your squad:\n${lines.join('\n')}` : ''}${lines.length && !sees ? '\nNo role of your squad sees images.' : ''}`, {
    name: z.string().describe('short name for this agent, e.g. "tests" or "backend"'),
    task: z.string().describe('full self-contained instructions; the agent sees nothing else'),
    repo: z.string().optional().describe('absolute path of the repository to work on'),
    role: (ids.length ? z.enum(ids as [string, ...string[]]) : z.string()).optional().describe('squad role from the list above; without it the agent runs on the workspace\'s own connection choice, else the squad arbiter\'s connection and model'),
    lead: z.boolean().optional().describe('default false: the agent has no spawn_agent and works alone. true for multi-part or scattered work the agent should split into sub-agents; the default once the work needs more than two agents.'),
    effort: z.enum(EFFORTS).optional().describe('reasoning effort, an override of the role\'s own'),
    memoryTask: z.string().min(1).optional().describe('task memory slug (lowercase letters, digits and dashes, at most 40 chars): agents spawned with the same slug share one task memory folder; sub-agents inherit it'),
  }, async ({ name, task, repo, role, effort, lead, memoryTask }) => {
    const choice = resolveSpawn(squadOf(), role, effort, overridesOf());
    if (!choice.ok) throw new Error(choice.error);
    const a = await spawnAgent(name, task, repo, owner, { role: choice.role?.id, effort: choice.effort, lead, memoryTask });
    const briefBytes = Buffer.byteLength(task, 'utf8');
    const body = { id: a.id, cwd: a.cwd, role: a.role, model: a.model, effort: a.effort, briefBytes, ...(choice.note && { note: choice.note }) };
    // Leading text blocks, impossible to miss: a brief over the norm warns (the arbiter prompt's brief
    // paragraph carries the same rule), a spawn adjustment is a NOTE. No spawn path sets a note today
    // (every other adjustment is a refusal); if one is ever added, it must surface here.
    const leadBlocks = [
      ...(briefBytes > BRIEF_NORM_BYTES ? [{ type: 'text' as const, text: `WARNING: the brief is ${briefBytes} bytes, over the ~1 KB norm: carry pointers (paths, shas, acceptance criteria), not code quotes, diffs or fact sheets.` }] : []),
      ...(choice.note ? [{ type: 'text' as const, text: `NOTE: ${choice.note}` }] : []),
    ];
    return leadBlocks.length ? { content: [...leadBlocks, ...ok(body).content] } : ok(body);
  });
};
