// Squads: how the arbiter and its agents of a workspace run (the role pool, the logists, the cost ceiling).
// Stored in $XDG_DATA_HOME/jarvis/squads.json, read at every call, never cached. The file is plain data (no
// secrets, unlike connections.json) and is auto-created from templates/squads/squads.example.json at boot
// (src/agents/squads-config.ts). Every API write validates first: a must-have fault is refused to the caller
// with its plain message, never written. Pure Node: no SDK and no import of agents.ts.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { loginCatalog, readStore as readConnectionsStore, type Efforts } from './connections.ts';
import { migrateSquads, squadsProblems } from './squads-config.ts';
import { ARBITER_MODEL } from './agents-types.ts';

export type Base = 'searcher' | 'coder' | 'vision' | 'planner' | 'reviewer';
// tools is the role's allow-list of built-in session tools (Read, Bash, ...): the SDK `tools` option of every
// session spawned under the role, which shrinks its prompt. Absent = the full default set (never an empty
// array: the tolerant read normalizes one away, same meaning).
export type Role = { id: string; label?: string; description: string; connection?: string; model: string; effort?: Efforts; base?: Base; prompt?: string; disabled?: boolean; skills?: string[]; tools?: string[] };
// How the session lives (task 6): default reuses the live session until the idle TTL stops it, fresh starts a
// new session on every message (the counsel template), alwaysOn never stops for idling.
export type LogistMode = 'default' | 'fresh' | 'alwaysOn';
// rules is the arbiter-facing law of the entry (what to send it, lifecycle limits): rendered into the arbiter's
// roster only, it never reaches the logist's own session (prompt is that session's system prompt).
// tools names MCP servers from the store catalog (logistMcp); agentTools is the built-in allow-list of session
// tools (Read, Bash, ...), the exact sibling of role.tools: the SDK `tools` option of the logist's sessions.
// Absent = the full default set (an empty array normalizes away, same meaning).
export type Logist = { id: string; label?: string; description: string; connection?: string; model: string; effort?: Efforts; scope?: 'workspace' | 'server'; mode?: LogistMode; tools?: string[]; agentTools?: string[]; prompt?: string; rules?: string; disabled?: boolean };
// A workspace may override the disabled flag of one squad member (a role or logist) for itself alone:
// 'on' forces the member enabled, 'off' forces it disabled, no entry follows the squad's flag.
export type MemberOverride = 'on' | 'off';
// The enabled state of a squad member for one workspace: the workspace's override wins over the squad's
// disabled flag, no override follows the flag (absent = enabled). Checked live at every refusal point.
export const memberEnabled = (m: { id: string; disabled?: boolean }, overrides?: Record<string, MemberOverride>): boolean =>
  overrides?.[m.id] === 'on' ? true : overrides?.[m.id] === 'off' ? false : !m.disabled;
export type SquadArbiter = { connection?: string; model: string; effort?: Efforts };
export type SquadLimits = { maxTurns?: number; maxBudgetUsd?: number };
// The squad reset block is timing ONLY: the soft and hard bounds live on the connection model entry (plan 3.3).
export type SquadReset = { saveTimeoutMs?: number };
// skills: the squad's allow-set for the SDK `skills` session option. Absent = default-all: every
// catalog skill (repo plugin, store plugins, user skills folder). Present = the explicit set.
// skillsDisabled: the central off-switch (the Skills tab), subtracted from the default-all set;
// a role's own skills set is the fine-grained exception that wins over it.
export type Squad = { id: string; name: string; costCeilingUsd?: number; arbiter?: SquadArbiter; limits?: SquadLimits; reset?: SquadReset; skills?: string[]; skillsDisabled?: string[]; roles: Role[]; logists?: Logist[] };
export type McpServer = { command: string; args?: string[] };
// contextPrompts is store-level (shared by every squad): one context text per connection id, appended server-side
// to the system prompt of every role or logist session on that connection (never the arbiter's).
export type SquadsStore = { version: 1; defaultSquadId?: string; plugins?: string[]; logistIdleTtlMinutes?: number; maxLiveLogists?: number; agentIdleTtlMinutes?: number; mcpServers?: Record<string, McpServer>; contextPrompts?: Record<string, string>; squads: Squad[] };
// The catalog is store-level (shared by every squad), but it travels in the squad create/update body:
// the Tools tab of the edit dialog is the only writer, and the save button sends one body.
export type SquadInput = Partial<Omit<Squad, 'id'>> & { mcpServers?: Record<string, McpServer> };

export const squadsFile = () => join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis', 'squads.json');

// Tolerant parse of the entries: the file is validated at boot and at every write, this only keeps a hand edit from crashing a read.
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const one = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => (allowed as readonly string[]).includes(v as string) ? v as T : undefined;
const EFFORTS: readonly Efforts[] = ['low', 'medium', 'high'];
const LOGIST_MODES: readonly LogistMode[] = ['default', 'fresh', 'alwaysOn'];
const BASES: readonly Base[] = ['searcher', 'coder', 'vision', 'planner', 'reviewer'];
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
// An optional string-array field: trimmed non-empty strings only; not an array = unset.
const wordsOf = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x: unknown): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : undefined);

const roleOf = (r: any): Role => ({
  id: r.id, description: str(r.description), model: str(r.model),
  ...(str(r.label) ? { label: str(r.label) } : {}), ...(str(r.connection) ? { connection: str(r.connection) } : {}),
  ...(one(r.effort, EFFORTS) ? { effort: one(r.effort, EFFORTS) } : {}), ...(one(r.base, BASES) ? { base: one(r.base, BASES) } : {}),
  ...(str(r.prompt) ? { prompt: str(r.prompt) } : {}), ...(r.disabled === true ? { disabled: true } : {}),
  ...(wordsOf(r.skills) !== undefined ? { skills: wordsOf(r.skills) } : {}),
  ...(wordsOf(r.tools)?.length ? { tools: wordsOf(r.tools) } : {}),
});
const logistOf = (g: any): Logist => ({
  id: g.id, description: str(g.description), model: str(g.model),
  ...(str(g.label) ? { label: str(g.label) } : {}), ...(str(g.connection) ? { connection: str(g.connection) } : {}),
  ...(one(g.effort, EFFORTS) ? { effort: one(g.effort, EFFORTS) } : {}), ...(one(g.scope, ['workspace', 'server'] as const) ? { scope: one(g.scope, ['workspace', 'server'] as const) } : {}),
  ...(one(g.mode, LOGIST_MODES) ? { mode: one(g.mode, LOGIST_MODES) } : {}), ...(Array.isArray(g.tools) ? { tools: g.tools.filter((t: unknown): t is string => typeof t === 'string') } : {}),
  ...(wordsOf(g.agentTools)?.length ? { agentTools: wordsOf(g.agentTools) } : {}),
  ...(str(g.prompt) ? { prompt: str(g.prompt) } : {}), ...(str(g.rules) ? { rules: str(g.rules) } : {}), ...(g.disabled === true ? { disabled: true } : {}),
});
const arbiterOf = (a: any): SquadArbiter | undefined =>
  isObj(a) ? { model: str(a.model), ...(str(a.connection) ? { connection: str(a.connection) } : {}), ...(one(a.effort, EFFORTS) ? { effort: one(a.effort, EFFORTS) } : {}) } : undefined;
const limitsOf = (v: unknown): SquadLimits | undefined =>
  isObj(v) ? { ...(num(v.maxTurns) !== undefined ? { maxTurns: num(v.maxTurns) } : {}), ...(num(v.maxBudgetUsd) !== undefined ? { maxBudgetUsd: num(v.maxBudgetUsd) } : {}) } : undefined;
const resetOf = (v: unknown): SquadReset | undefined => (isObj(v) && num(v.saveTimeoutMs) !== undefined ? { saveTimeoutMs: num(v.saveTimeoutMs) } : undefined);
const mcpOf = (v: unknown): Record<string, McpServer> => {
  const out: Record<string, McpServer> = {};
  if (isObj(v)) for (const [k, e] of Object.entries(v)) if (isObj(e) && str(e.command)) out[k] = { command: str(e.command), ...(Array.isArray(e.args) ? { args: e.args.filter((x: unknown): x is string => typeof x === 'string') } : {}) };
  return out;
};
const promptsOf = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (isObj(v)) for (const [k, e] of Object.entries(v)) if (typeof e === 'string' && e.trim()) out[k] = e.trim();
  return out;
};
const squadOf = (q: any): Squad => {
  const arbiter = arbiterOf(q.arbiter), limits = limitsOf(q.limits), reset = resetOf(q.reset);
  const logists = (Array.isArray(q.logists) ? q.logists : []).filter(isObj).map(logistOf);
  return {
    id: q.id, name: str(q.name) || q.id,
    ...(num(q.costCeilingUsd) !== undefined ? { costCeilingUsd: num(q.costCeilingUsd) } : {}),
    ...(arbiter ? { arbiter } : {}), ...(limits ? { limits } : {}), ...(reset ? { reset } : {}),
    ...(wordsOf(q.skills) !== undefined ? { skills: wordsOf(q.skills) } : {}),
    ...(wordsOf(q.skillsDisabled) !== undefined ? { skillsDisabled: wordsOf(q.skillsDisabled) } : {}),
    roles: (Array.isArray(q.roles) ? q.roles : []).filter(isObj).map(roleOf), ...(logists.length ? { logists } : {}),
  };
};

// Internal: ok is false when the file is missing or unparseable. Callers that must not act on a broken file
// (pruneLogists) check it; readStore keeps its tolerant empty-store contract for everyone else.
export function parseStore(): { ok: boolean; store: SquadsStore } {
  try {
    const j = migrateSquads(JSON.parse(readFileSync(squadsFile(), 'utf8')));
    const mcp = mcpOf(j.mcpServers);
    const prompts = promptsOf(j.contextPrompts);
    return {
      ok: true,
      store: {
        version: 1,
        ...(str(j.defaultSquadId) ? { defaultSquadId: str(j.defaultSquadId) } : {}),
        ...(Array.isArray(j.plugins) ? { plugins: j.plugins.filter((x: unknown): x is string => typeof x === 'string') } : {}),
        ...(num(j.logistIdleTtlMinutes) !== undefined ? { logistIdleTtlMinutes: num(j.logistIdleTtlMinutes) } : {}),
        ...(Number.isInteger(j.maxLiveLogists) ? { maxLiveLogists: j.maxLiveLogists } : {}),
        ...(num(j.agentIdleTtlMinutes) !== undefined ? { agentIdleTtlMinutes: num(j.agentIdleTtlMinutes) } : {}),
        ...(Object.keys(mcp).length ? { mcpServers: mcp } : {}),
        ...(Object.keys(prompts).length ? { contextPrompts: prompts } : {}),
        squads: (Array.isArray(j.squads) ? j.squads : []).filter((q: any) => q && typeof q.id === 'string').map(squadOf),
      },
    };
  } catch { return { ok: false, store: { version: 1, squads: [] } }; }
}

export function readStore(): SquadsStore {
  return parseStore().store;
}

// The context text of one connection (contextPrompts): the server appends it to the system prompt of every role
// or logist session running on that connection, never the arbiter's. No connection or none for it: ''.
export const contextPromptFor = (s: SquadsStore, connectionId?: string): string => (connectionId && s.contextPrompts?.[connectionId]) || '';

// The one writer of the contextPrompts map (the Connections dialog's Context prompt section, riding the
// connection create and update routes). The text is trimmed; empty text deletes the key (the dialog's
// Reset), so a key never outlives an emptied field or a deleted connection's cleanup. A text over the
// schema bound is refused before the write; checked() still refuses a key whose connection does not exist.
export function setContextPrompt(connectionId: string, text: string) {
  const s = readStore();
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) {
    if (!s.contextPrompts?.[connectionId]) return; // no key: nothing to delete, no write
    delete s.contextPrompts[connectionId];
    if (!Object.keys(s.contextPrompts).length) delete s.contextPrompts;
  } else {
    if (t.length > 4000) throw new Error('context prompt is longer than 4000 characters');
    (s.contextPrompts ??= {})[connectionId] = t;
  }
  writeStore(checked(s));
}

// Temp file + rename, so a reader never sees half a file. Plain data: no secret mode, unlike connections.json.
function writeStore(s: SquadsStore) {
  const file = squadsFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  renameSync(tmp, file);
}

// Every API write validates first: a must-have fault (schema or cross-field rule) is refused with its plain message.
// The login catalog travels with it, so a squad write is checked against the live catalog a no-connection role must fit.
function checked(s: SquadsStore): SquadsStore {
  const fatal = squadsProblems(s, readConnectionsStore().connections, loginCatalog()).filter((p) => p.mustHave);
  if (fatal.length) throw new Error(fatal[0].message);
  return s;
}

// The whole store is public (no secrets in it); the squad dialog and the API read it as-is.
export const listSquads = () => readStore();

// The squad of a workspace: its own id, else the default squad, else the first squad.
// An unknown id (hand edit, restored archive) counts as no choice, same as connections today.
export function resolveSquad(id?: string | null): Squad | undefined {
  const s = readStore();
  return s.squads.find((q) => q.id === id) ?? s.squads.find((q) => q.id === s.defaultSquadId) ?? s.squads[0];
}

const squadFields = (q: SquadInput) => {
  const arbiter = q.arbiter ? arbiterOf(q.arbiter) : undefined;
  const limits = q.limits ? limitsOf(q.limits) : undefined;
  const reset = q.reset ? resetOf(q.reset) : undefined;
  const logists = Array.isArray(q.logists) ? q.logists.filter(isObj).map(logistOf) : undefined;
  const skills = wordsOf(q.skills);
  const skillsDisabled = wordsOf(q.skillsDisabled);
  return {
    name: str(q.name), roles: Array.isArray(q.roles) ? q.roles.filter(isObj).map(roleOf) : [],
    ...(num(q.costCeilingUsd) !== undefined ? { costCeilingUsd: num(q.costCeilingUsd) } : {}),
    ...(arbiter ? { arbiter } : {}), ...(limits ? { limits } : {}), ...(reset ? { reset } : {}), ...(skills !== undefined ? { skills } : {}),
    ...(skillsDisabled !== undefined ? { skillsDisabled } : {}),
    ...(logists ? { logists } : {}),
  };
};

// A catalog write that drops a server cascades: the name leaves the tools list of every logist of
// every squad, not only the edited one's, or the checked write would refuse the dangling reference
// ("names X which is not in the MCP server catalog") and the save could never land.
const pruneLogistTools = (s: SquadsStore) => {
  const names = new Set(Object.keys(s.mcpServers ?? {}));
  for (const q of s.squads) for (const g of q.logists ?? []) {
    const kept = (g.tools ?? []).filter((t) => names.has(t));
    if (kept.length) g.tools = kept; else delete g.tools;
  }
};

export function createSquad(q: SquadInput): Squad {
  const s = readStore();
  if (!str(q.name)) throw new Error('name is empty');
  const fields = squadFields(q);
  if (!fields.roles.length) throw new Error('roles is empty: a squad needs at least one role');
  const sq: Squad = { id: `s-${randomBytes(4).toString('hex')}`, ...fields };
  s.squads.push(sq);
  if (q.mcpServers !== undefined) { s.mcpServers = mcpOf(q.mcpServers); pruneLogistTools(s); } // the catalog body rides along on the create too
  writeStore(checked(s));
  return sq;
}

// Replaces the squad's fields (the dialog sends the whole squad body).
export function updateSquad(id: string, q: SquadInput): Squad {
  const s = readStore(), sq = s.squads.find((x) => x.id === id);
  if (!sq) throw new Error(`no squad ${id}`);
  if (!str(q.name)) throw new Error('name is empty');
  const fields = squadFields(q);
  if (!fields.roles.length) throw new Error('roles is empty: a squad needs at least one role');
  // The dialog sends the whole squad body: an optional field left out is cleared, not kept.
  for (const k of ['costCeilingUsd', 'arbiter', 'limits', 'reset', 'skills', 'skillsDisabled', 'logists'] as const) if (!(k in fields)) delete sq[k];
  Object.assign(sq, fields);
  // The catalog is store-level and shared, so a body without it leaves the catalog alone (unlike the
  // squad's own optional fields); an empty object clears it, and a server it drops is pruned from
  // every logist of every squad (pruneLogistTools), so the checked write below never sees a dangling name.
  if (q.mcpServers !== undefined) { s.mcpServers = mcpOf(q.mcpServers); pruneLogistTools(s); }
  writeStore(checked(s));
  return sq;
}

// Refused while a live workspace names the squad (the caller passes the workspace names) and for the last squad
// (every workspace needs one). Deleting the default clears the mark: the first squad is the default then.
export function deleteSquad(id: string, workspaces: string[] = []) {
  const s = readStore();
  const sq = s.squads.find((q) => q.id === id);
  if (!sq) throw new Error(`no squad ${id}`);
  if (workspaces.length) throw new Error(`Cannot delete squad ${sq.name}. Used by workspaces:\n${workspaces.map((w) => `- ${w}`).join('\n')}\nSwitch them to another squad first.`);
  if (s.squads.length === 1) throw new Error('Cannot delete the last squad. Every workspace needs one.');
  s.squads = s.squads.filter((q) => q.id !== id);
  if (s.defaultSquadId === id) delete s.defaultSquadId;
  writeStore(s);
}

export function setDefaultSquad(id: string) {
  const s = readStore();
  if (!s.squads.some((q) => q.id === id)) throw new Error(`no squad ${id}`);
  s.defaultSquadId = id;
  writeStore(s);
}

// The squads that name this connection, one line each with their arbiter, roles and logists: what the delete guard shows.
export function connectionReferrers(connectionId: string): string[] {
  return readStore().squads.flatMap((q) => {
    const names = [
      ...(q.arbiter?.connection === connectionId ? ['arbiter'] : []),
      ...q.roles.filter((r) => r.connection === connectionId).map((r) => `role ${r.id}`),
      ...(q.logists ?? []).filter((g) => g.connection === connectionId).map((g) => `logist ${g.id}`),
    ];
    return names.length ? [`${q.name}: ${names.join(', ')}`] : [];
  });
}

// A connection delete is refused while any squad role or logist names it. The caller runs this before
// deleteConnection (src/agents/connections.ts), whose own guard counts workspaces.
export function guardConnectionDelete(connectionId: string) {
  const refs = connectionReferrers(connectionId);
  if (refs.length) throw new Error(`${refs.length === 1 ? '1 squad uses' : `${refs.length} squads use`} this connection:\n${refs.map((r) => `- ${r}`).join('\n')}\nPoint them to another connection first.`);
}

// The squads whose no-connection arbiter, roles or logists name this model of the Anthropic login: what the
// login REMOVE guard shows. Only explicit names count: the implicit ARBITER_MODEL default of a squad without
// an arbiter block is guarded by the catalog refusal at spawn and send time, not here.
export function loginModelReferrers(modelId: string): string[] {
  return readStore().squads.flatMap((q) => {
    const names = [
      ...(q.arbiter && !q.arbiter.connection && q.arbiter.model === modelId ? ['arbiter'] : []),
      ...q.roles.filter((r) => !r.connection && r.model === modelId).map((r) => `role ${r.id}`),
      ...(q.logists ?? []).filter((g) => !g.connection && g.model === modelId).map((g) => `logist ${g.id}`),
    ];
    return names.length ? [`${q.name}: ${names.join(', ')}`] : [];
  });
}

// A login model swap, run after the catalog write (the new ids validate against it): every no-connection
// arbiter, role and logist naming a swapped id is rewritten to the new one, in a single validated write.
export function swapLoginModels(swaps: { from: string; to: string }[]) {
  if (!swaps.length) return;
  const s = readStore();
  const toOf = new Map(swaps.map((x) => [x.from, x.to]));
  for (const q of s.squads) {
    if (q.arbiter && !q.arbiter.connection && toOf.has(q.arbiter.model)) q.arbiter.model = toOf.get(q.arbiter.model)!;
    for (const r of q.roles) if (!r.connection && toOf.has(r.model)) r.model = toOf.get(r.model)!;
    for (const g of q.logists ?? []) if (!g.connection && toOf.has(g.model)) g.model = toOf.get(g.model)!;
  }
  writeStore(checked(s));
}

// The model changes of a squads file edit: what a re-lift must restart. A role or logist whose model id
// changed (matched by id, so a renamed role re-lifts nothing), and the arbiter block when its effective
// model, its own or ARBITER_MODEL, changed. Effort, prompt or description edits re-lift nothing.
export type ModelChange = { id: string; from: string; to: string };
export type SquadModelChanges = { roles: ModelChange[]; logists: ModelChange[]; arbiter?: { from: string; to: string } };

export function squadModelChanges(before: Squad | undefined, after: Squad): SquadModelChanges | undefined {
  if (!before) return undefined;
  const old = <T extends { id: string; model: string }>(list: T[] | undefined, id: string) => list?.find((x) => x.id === id);
  const roles = after.roles.flatMap((r) => { const b = old(before.roles, r.id); return b && b.model !== r.model ? [{ id: r.id, from: b.model, to: r.model }] : []; });
  const logists = (after.logists ?? []).flatMap((g) => { const b = old(before.logists, g.id); return b && b.model !== g.model ? [{ id: g.id, from: b.model, to: g.model }] : []; });
  const eff = (s: Squad) => s.arbiter?.model ?? ARBITER_MODEL;
  const arbiter = eff(before) !== eff(after) ? { from: eff(before), to: eff(after) } : undefined;
  return roles.length || logists.length || arbiter ? { roles, logists, ...(arbiter ? { arbiter } : {}) } : undefined;
}
