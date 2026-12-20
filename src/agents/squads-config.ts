// Boot validation of squads.json ($XDG_DATA_HOME/jarvis/squads.json): load, validate, init.
// A missing file is auto-created from templates/squads/squads.example.json (the canonical squad, atomic copy);
// a present but unparseable or must-have-invalid file stops the boot. The server calls `initSquadsConfig` before
// it listens and exits 1 on a non-empty `fatal`; `created` tells it to log the one create line.
// Messages come from the shared builder (src/runners/runner-schema.ts validateAgainst), the runners.json pattern.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fieldMessage, validateAgainst, type Problem } from '../runners/runner-schema.ts';
import { readStore as readConnectionsStore, type Connection } from './connections.ts';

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
// or catalog entry cannot run its roles or logists. Pure, no file access: the caller passes the parsed connections.
export function squadsProblems(raw: unknown, connections: ConnectionLike[]): Problem[] {
  const problems = validateAgainst('squads', raw, SQUADS_FILE);
  const cross: Problem[] = [];
  const add = (path: (string | number)[], why: string, allowed?: string) => cross.push({ path, mustHave: true, message: fieldMessage('squads', SQUADS_FILE, path, why, allowed) });
  const squads = isObj(raw) && Array.isArray(raw.squads) ? raw.squads : [];
  const conn = (id: unknown) => connections.find((c) => c.id === id);
  const catalog = isObj(raw) && isObj(raw.mcpServers) ? Object.keys(raw.mcpServers) : [];

  // A role, logist or arbiter that names a connection: the connection must exist and serve the model it names.
  const checkModel = (path: (string | number)[], owner: Record<string, any>) => {
    const cid = typeof owner.connection === 'string' ? owner.connection.trim() : '';
    if (!cid) return; // no connection: the built-in Anthropic login, any model name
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
      if (prev) add(['squads', si, kind, i, 'id'], `is already used by ${prev.kind} item ${prev.index + 1} of this squad`, 'an id no other role or logist of this squad uses');
      else seen.push({ kind: kind === 'roles' ? 'role' : 'logist', index: i, id: m.id });
    }
  });
  return [...problems, ...cross];
}

export type SquadsBoot = { fatal: string[]; warnings: string[]; created: boolean };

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

// Reads the file, creating it from the example when missing. Anything broken comes back as `fatal` (must-have: the
// server must not start) or `warnings` (optional faults). Never exits and never logs: the caller prints and decides.
export function readSquadsConfig(file = squadsConfigFile(), connections: ConnectionLike[] = readConnectionsStore().connections): SquadsBoot {
  let created = false;
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, readFileSync(EXAMPLE));
    renameSync(tmp, file);
    created = true;
  }
  let raw: unknown;
  try { raw = migrateSquads(JSON.parse(readFileSync(file, 'utf8'))); } catch (e) {
    return { fatal: [`${SQUADS_FILE}: ${file} is not valid JSON (${(e as Error).message}). Fix the file or delete it to get the example squad back. Jarvis does not start.`], warnings: [], created };
  }
  const problems = squadsProblems(raw, connections);
  // Every boot fatal ends the same way; the schema builder appends the suffix already, the cross rules do not.
  const fatal = (p: Problem) => (p.message.endsWith('Jarvis does not start.') ? p.message : `${p.message} Jarvis does not start.`);
  return { fatal: problems.filter((p) => p.mustHave).map(fatal), warnings: problems.filter((p) => !p.mustHave).map((p) => p.message), created };
}

// The boot init: the must-have problems that stop the boot, the warnings to print, and whether the file was just
// created from the example (one log line). Call before the server listens.
export const initSquadsConfig = (): SquadsBoot => readSquadsConfig();
