// Boot validation of squads.json ($XDG_DATA_HOME/jarvis/squads.json): load, validate, init.
// A missing file is auto-created from templates/squads/squads.example.json (the canonical squad, atomic copy);
// a present but unparseable or must-have-invalid file stops the boot. The server calls `initSquadsConfig` before
// it listens and exits 1 on a non-empty `fatal`; `created` tells it to log the one create line.
// Messages come from the shared builder (src/runners/runner-schema.ts validateAgainst), the runners.json pattern.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fieldMessage, validateAgainst, type Problem } from '../runners/runner-schema.ts';
import { readConnectionsConfig } from './connections-config.ts';
import { LOGIN_ID, loginCatalog, writeLoginCatalog, readStore as readConnectionsStore, type Connection, type ModelEntry } from './connections.ts';
import { skillsCatalog } from './skills.ts';

export const SQUADS_FILE = 'squads.json';
// The same data folder src/runners/runners-config.ts has, read at call time so a test can set XDG_DATA_HOME first.
export const squadsConfigFile = () => join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis', SQUADS_FILE);
const EXAMPLE = new URL('../../templates/squads/squads.example.json', import.meta.url);

// What the cross-field rules need to know about a connection.
export type ConnectionLike = Pick<Connection, 'id' | 'models'>;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown) => { const t = JSON.stringify(v) ?? 'undefined'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };

// All problems of a parsed squads.json: the schema faults plus the cross-field rules of the plan (section 6).
// `mustHave` marks what stops the boot; the rules are fatal because a squad that names a missing connection, model
// or catalog entry cannot run its roles or logists. Pure, no file access: the caller passes the parsed connections
// and the login model catalog; an empty login list is lenient (the pre-catalog behavior, the state of a fresh unit
// test home and of a hand-emptied record until the next boot seed).
export function squadsProblems(raw: unknown, connections: ConnectionLike[], login: ModelEntry[] = []): Problem[] {
  const problems = validateAgainst('squads', raw, SQUADS_FILE);
  const cross: Problem[] = [];
  const add = (path: (string | number)[], why: string, allowed?: string) => cross.push({ path, mustHave: true, message: fieldMessage('squads', SQUADS_FILE, path, why, allowed) });
  const squads = isObj(raw) && Array.isArray(raw.squads) ? raw.squads : [];
  const conn = (id: unknown) => connections.find((c) => c.id === id);
  const catalog = isObj(raw) && isObj(raw.mcpServers) ? Object.keys(raw.mcpServers) : [];

  // A contextPrompts key names the connection its text is appended to: the connection must exist, like a role's
  // own. The reserved LOGIN_ID is the one exception: it names the built-in Anthropic login, which never sits in
  // connections.json.
  if (isObj(raw) && isObj(raw.contextPrompts)) for (const id of Object.keys(raw.contextPrompts))
    if (id !== LOGIN_ID && !conn(id)) add(['contextPrompts', id], `names ${show(id)} which is not in connections.json`, 'the id of a connection in connections.json, or "@login" for the built-in Anthropic login');

  // A role, logist or arbiter that names a connection: the connection must exist and serve the model it names.
  // Without a connection the model must be in the login's catalog, which the boot seed keeps non-empty.
  const checkModel = (path: (string | number)[], owner: Record<string, any>) => {
    const cid = typeof owner.connection === 'string' ? owner.connection.trim() : '';
    if (!cid) {
      const model = login.find((m) => m.id === owner.model);
      if (!login.length) return; // no catalog record: the login as before, any model name
      if (!model) add([...path, 'model'], `is ${show(owner.model)} which the Anthropic login does not serve`, `one of the login model ids: ${login.map((m) => m.id).join(', ')}`);
      else if (owner.base === 'vision' && !model.capabilities.vision)
        add([...path, 'model'], `is ${show(owner.model)} of the Anthropic login which cannot see images, but the role has base "vision"`, 'a model that sees images for a role with base "vision"');
      return;
    }
    const c = conn(cid);
    if (!c) { add([...path, 'connection'], `names ${show(cid)} which is not in connections.json`); return; }
    const model = c.models.find((m) => m.id === owner.model);
    if (!model) add([...path, 'model'], `is ${show(owner.model)} which connection ${show(cid)} does not serve`, `one of the models of connection "${cid}"`);
    else if (owner.base === 'vision' && !model.capabilities.vision)
      add([...path, 'model'], `is ${show(owner.model)} which cannot see images, but the role has base "vision"`, 'a model that sees images for a role with base "vision"');
  };

  // The default squad must exist; an empty value counts as not set (the first squad is the default then).
  const def = isObj(raw) && typeof raw.defaultSquadId === 'string' ? raw.defaultSquadId.trim() : '';
  if (def && !squads.some((q: any) => isObj(q) && q.id === def)) add(['defaultSquadId'], `names ${show(def)} which is not one of the squads`);

  squads.forEach((q: any, si: number) => {
    if (!isObj(q)) return;
    if (squads.some((o: any, j: number) => j < si && isObj(o) && o.id === q.id && typeof q.id === 'string'))
      add(['squads', si, 'id'], `repeats the id of an earlier squad`, 'an id no other squad uses');
    if (isObj(q.arbiter)) checkModel(['squads', si, 'arbiter'], q.arbiter);
    // Roles and logists of one squad share one address space: the arbiter names both by id.
    const seen: { kind: string; index: number; id: unknown }[] = [];
    const members: [string, any[]][] = [['roles', Array.isArray(q.roles) ? q.roles : []], ['logists', Array.isArray(q.logists) ? q.logists : []]];
    for (const [kind, list] of members) for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!isObj(m)) continue;
      checkModel(['squads', si, kind, i], m);
      if (kind === 'logists' && Array.isArray(m.tools)) m.tools.forEach((t: unknown, ti: number) => {
        if (typeof t === 'string' && t.trim() && !catalog.includes(t.trim()))
          add(['squads', si, 'logists', i, 'tools', ti], `names ${show(t.trim())} which is not in the MCP server catalog`);
      });
      const prev = seen.find((x) => x.id === m.id);
      if (prev) add(['squads', si, kind, i, 'id'], `is ${show(m.id)}, already used by ${prev.kind} item ${prev.index + 1} of this squad`, 'an id no other role or logist of this squad uses');
      else seen.push({ kind: kind === 'roles' ? 'role' : 'logist', index: i, id: m.id });
    }
  });
  return [...problems, ...cross];
}

export type SquadsBoot = { fatal: string[]; warnings: string[]; created: boolean; seeded: string[] };

// Read migration (task 6): a logist written before the mode field carries the boolean alwaysOn instead. True
// maps to mode "alwaysOn", absent or false to "default", and the old field is dropped, so a file rewritten by
// the next write carries mode only. Mutates in place: the caller passes a fresh JSON.parse result, never a
// shared object. Applied before validation, so an old file still boots and every read sees the new field.
export function migrateSquads(raw: unknown): Record<string, any> {
  if (!isObj(raw) || !Array.isArray(raw.squads)) return raw as Record<string, any>;
  for (const q of raw.squads) {
    if (!isObj(q) || !Array.isArray(q.logists)) continue;
    for (const g of q.logists) {
      if (!isObj(g)) continue;
      if (g.mode === undefined) g.mode = g.alwaysOn === true ? 'alwaysOn' : 'default';
      delete g.alwaysOn;
    }
  }
  return raw;
}

// The boot seed of the login model catalog (the auto-adopt migration): while the catalog record is empty, it
// adopts haiku, sonnet and opus plus every model string the just-parsed squads name under no connection, in
// file order, deduped, all capabilities true. The seed is what makes the login a strict catalog in practice:
// existing installs keep every model they name, fresh ones get the triple. An absent or hand-emptied record
// stays lenient (nothing is enforced) until this runs. Skipped when connections.json has a must-have fault:
// the boot dies there anyway, and a broken file must not be rewritten under the user.
function seedLoginCatalog(raw: Record<string, any>): string[] {
  if (loginCatalog().length || readConnectionsConfig().fatal.length) return [];
  const ids = new Set<string>(['haiku', 'sonnet', 'opus']);
  const squads = Array.isArray(raw.squads) ? raw.squads : [];
  for (const q of squads) {
    if (!isObj(q)) continue;
    for (const m of [q.arbiter, ...(Array.isArray(q.roles) ? q.roles : []), ...(Array.isArray(q.logists) ? q.logists : [])])
      if (isObj(m) && !m.connection && typeof m.model === 'string' && m.model.trim()) ids.add(m.model.trim());
  }
  const models: ModelEntry[] = [...ids].map((id) => ({ id, capabilities: { vision: true, websearch: true } }));
  try { writeLoginCatalog(models); } catch (e) { throw new Error(`the login catalog seed failed: ${(e as Error).message}`); }
  return [...ids];
}

// Reads the file, creating it from the example when missing. Anything broken comes back as `fatal` (must-have: the
// server must not start) or `warnings` (optional faults). Never exits and never logs: the caller prints and decides.
// `connections` defaults to the connections store read AFTER the seed, so the squads validation sees the login
// catalog this boot just wrote.
export function readSquadsConfig(file = squadsConfigFile(), connections?: ConnectionLike[]): SquadsBoot {
  let created = false;
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, readFileSync(EXAMPLE));
    renameSync(tmp, file);
    created = true;
  }
  let raw: Record<string, any>;
  try { raw = migrateSquads(JSON.parse(readFileSync(file, 'utf8'))); } catch (e) {
    return { fatal: [`${SQUADS_FILE}: ${file} is not valid JSON (${(e as Error).message}). Fix the file or delete it to get the example squad back. Jarvis does not start.`], warnings: [], created, seeded: [] };
  }
  let seeded: string[] = [];
  try { seeded = seedLoginCatalog(raw); } catch (e) {
    return { fatal: [`${(e as Error).message} Jarvis does not start.`], warnings: [], created, seeded: [] };
  }
  const problems = squadsProblems(raw, connections ?? readConnectionsStore().connections, loginCatalog());
  // Skill names rot when a CLI update renames a built-in or a plugin drops a skill: warn on every name
  // the catalog does not know, non-fatal (the SDK allow-list simply never matches it, the skill stays off).
  const skillNames = (q: any) => isObj(q) ? [...(Array.isArray(q.skills) ? q.skills : []), ...(Array.isArray(q.skillsDisabled) ? q.skillsDisabled : []), ...((Array.isArray(q.roles) ? q.roles : []).flatMap((r: any) => isObj(r) && Array.isArray(r.skills) ? r.skills : []))] : [];
  const known = new Set(skillsCatalog(Array.isArray(raw.plugins) ? raw.plugins : []).map((s) => s.name));
  const rot = [...new Set((Array.isArray(raw.squads) ? raw.squads : []).flatMap(skillNames).filter((n: unknown): n is string => typeof n === 'string' && !!String(n).trim()).map((n) => n.trim()))].filter((n) => !known.has(n));
  const warnings = [...problems.filter((p) => !p.mustHave).map((p) => p.message), ...rot.map((n) => `${SQUADS_FILE}: the skill "${n}" is not in the catalog (not a skill of the store's plugins or the user skills folder); no session loads it. It may be a stale name from an older plugin or CLI.`)];
  // Every boot fatal ends the same way; the schema builder appends the suffix already, the cross rules do not.
  const fatal = (p: Problem) => (p.message.endsWith('Jarvis does not start.') ? p.message : `${p.message} Jarvis does not start.`);
  return { fatal: problems.filter((p) => p.mustHave).map(fatal), warnings, created, seeded };
}

// The boot init: the must-have problems that stop the boot, the warnings to print, and whether the file was just
// created from the example (one log line). Call before the server listens.
export const initSquadsConfig = (): SquadsBoot => readSquadsConfig();
