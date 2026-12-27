// Connections: how agents reach an LLM. Built-in "Anthropic login" (no connection) or a gateway (LiteLLM and similar)
// with a base URL, a key and the list of models it serves. Stored in $XDG_CONFIG_HOME/jarvis/connections.json
// (mode 0600, secrets belong to config, not data), read at every call, never cached.
// The API key never leaves this module except in the env of a session and the test request.
// Pure Node: no SDK and no import of agents.ts.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { debugRequest, debugResponse } from '../server/debug-log.ts';
import { connectionsProblems } from './connections-config.ts';

export type Efforts = 'low' | 'medium' | 'high';
export type EffortMap = Partial<Record<Efforts, string>>;
export type Harness = 'claude-code' | 'pi' | 'junie' | 'codex';
export type ModelEntry = {
  id: string; // the model name exactly as the gateway knows it; passed to options.model as-is
  label?: string; // shown in the UI instead of the id; absent or blank = the id itself (the default)
  capabilities: { vision: boolean; websearch: boolean };
  contextWindow?: number; // tokens; without it the session-reported window is used
  reset?: { softPercent?: number; hardPercent?: number }; // percents of the context window, defaults 50 and 75, soft below hard
  pricing?: { inputUsdPerMtok?: number; outputUsdPerMtok?: number; cacheReadUsdPerMtok?: number }; // absent = cost $0
  thinking?: boolean; // false sends `thinking: {"type":"disabled"}` with the session options; absent = the SDK default (the model thinks when it wants)
};
export type Connection = { id: string; name: string; baseUrl: string; apiKey: string; harness: Harness; models: ModelEntry[]; effortMap?: EffortMap };
// Settings of the built-in Anthropic login (the '' key): the editable part of a row that is not a stored
// connection. The model catalog (the ids a role under no connection may name) and the effort map live here;
// id, name, endpoint, key and harness never do.
export type LoginSettings = { effortMap?: EffortMap; models?: ModelEntry[] };
export type Store = { version: 1; claudePath?: string; login?: LoginSettings; connections: Connection[] };
export type PublicConnection = Omit<Connection, 'apiKey'> & { hasKey: boolean; keyTail?: string };
export type ConnectionInput = Partial<Omit<Connection, 'id'>>;

// Adding a real harness later = flip the table and add an adapter, no schema change. Stubs are refused at save.
export const HARNESS: Record<Harness, { label: string; available: boolean }> = {
  'claude-code': { label: 'Claude Code', available: true },
  pi: { label: 'Pi', available: false },
  junie: { label: 'Junie', available: false },
  codex: { label: 'Codex', available: false },
};

export const connectionsFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'jarvis', 'connections.json');

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const effortMapOf = (v: unknown): EffortMap | undefined =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => ['low', 'medium', 'high'].includes(k) && str(x))
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)])) as EffortMap
    : undefined;
// One entry for both lists. `login` defaults the capabilities of a pre-capabilities entry the way each side
// behaved before the field existed: a login model may back a base-vision role (vision true), a gateway's
// modelsOf guessed nothing (vision false); websearch was never withheld, so it defaults true on both sides.
const capsOf = (m: any, login: boolean): ModelEntry['capabilities'] =>
  m?.capabilities && typeof m.capabilities === 'object'
    ? { vision: !!m.capabilities.vision, websearch: m.capabilities.websearch !== false }
    : { vision: login, websearch: true };
const modelsOf = (v: unknown, login = false): ModelEntry[] =>
  (Array.isArray(v) ? v.filter((m: any) => m && typeof m.id === 'string') : []).map((m: any) => ({
    id: str(m.id), ...(str(m.label) ? { label: str(m.label) } : {}), capabilities: capsOf(m, login),
    ...(Number.isInteger(m.contextWindow) ? { contextWindow: m.contextWindow } : {}),
    ...(m.thinking === false ? { thinking: false } : {}), // only the off state is stored: true is the default and normalizes away
    ...(m.reset && typeof m.reset === 'object' ? { reset: { ...(Number.isInteger(m.reset.softPercent) ? { softPercent: m.reset.softPercent } : {}), ...(Number.isInteger(m.reset.hardPercent) ? { hardPercent: m.reset.hardPercent } : {}) } } : {}),
    ...(m.pricing && typeof m.pricing === 'object' ? { pricing: { ...(typeof m.pricing.inputUsdPerMtok === 'number' ? { inputUsdPerMtok: m.pricing.inputUsdPerMtok } : {}), ...(typeof m.pricing.outputUsdPerMtok === 'number' ? { outputUsdPerMtok: m.pricing.outputUsdPerMtok } : {}), ...(typeof m.pricing.cacheReadUsdPerMtok === 'number' ? { cacheReadUsdPerMtok: m.pricing.cacheReadUsdPerMtok } : {}) } } : {}),
  }));

// Tolerant parse of the login record: the effort map and the model catalog; anything else in the file is dropped.
const loginOf = (v: unknown): LoginSettings | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const em = effortMapOf((v as any).effortMap);
  const models = modelsOf((v as any).models, true);
  const login: LoginSettings = { ...(em && Object.keys(em).length ? { effortMap: em } : {}), ...(models.length ? { models } : {}) };
  return login.effortMap || login.models ? login : undefined;
};

// Tolerant parse of one entry: the file is validated at boot and at every write, this only keeps a hand edit from crashing a read.
const entryOf = (c: any): Connection => ({
  id: c.id, name: str(c.name) || c.id, baseUrl: typeof c.baseUrl === 'string' ? c.baseUrl : '', apiKey: typeof c.apiKey === 'string' ? c.apiKey : '',
  harness: HARNESS[c.harness as Harness] ? c.harness : 'claude-code', models: modelsOf(c.models), ...(effortMapOf(c.effortMap) ? { effortMap: effortMapOf(c.effortMap) } : {}),
});

export function readStore(): Store {
  try {
    const j = JSON.parse(readFileSync(connectionsFile(), 'utf8'));
    const connections: Connection[] = (Array.isArray(j.connections) ? j.connections : []).filter((c: any) => c && typeof c.id === 'string' && typeof c.baseUrl === 'string').map(entryOf);
    const login = loginOf(j.login);
    return { version: 1, ...(str(j.claudePath) ? { claudePath: str(j.claudePath) } : {}), ...(login ? { login } : {}), connections };
  } catch { return { version: 1, connections: [] }; }
}

// Temp file + rename, mode 0600 from the first byte; the directory is created private.
function writeStore(s: Store) {
  const file = connectionsFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// Every API write validates first: a must-have fault is refused to the caller with its plain message, never written.
function checked(s: Store): Store {
  const fatal = connectionsProblems(s).filter((p) => p.mustHave);
  if (fatal.length) throw new Error(fatal[0].message);
  return s;
}

// The proxy root: no trailing slash and no pasted /v1 (Claude Code adds /v1/messages itself). Only http(s) is accepted.
export function normalizeBaseUrl(v: unknown): string {
  let u = str(v);
  if (!/^https?:\/\/[^\s/]+/i.test(u)) throw new Error('base URL must start with http:// or https://');
  let url: URL;
  try { url = new URL(u); } catch { throw new Error('base URL is not a valid URL'); }
  if (url.username || url.password) throw new Error('base URL must not contain a user name or password: use the API key field');
  u = u.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
  return u;
}

export const publicView = (c: Connection): PublicConnection => {
  const { apiKey, ...rest } = c;
  return { ...rest, hasKey: !!apiKey, ...(apiKey.length >= 12 ? { keyTail: apiKey.slice(-4) } : {}) };
};

// The login record travels with the list (no secrets in it); the dialog reads it into the same pane grammar.
export const listConnections = () => { const s = readStore(); return { connections: s.connections.map((c) => publicView(c)), ...(s.login ? { login: s.login } : {}) }; };

const harnessOf = (v: unknown): Harness => {
  if (v === undefined || v === '') return 'claude-code'; // the schema default
  const h = HARNESS[v as Harness];
  if (!h) throw new Error(`harness ${String(v)} is not one of: Claude Code, Pi, Junie, Codex`);
  if (!h.available) throw new Error(`${h.label} is not supported yet: only Claude Code runs for now`);
  return v as Harness;
};

export function createConnection(i: ConnectionInput): PublicConnection {
  const s = readStore();
  if (!str(i.name)) throw new Error('name is empty');
  if (!str(i.apiKey)) throw new Error('API key is empty');
  const c: Connection = {
    id: `c-${randomBytes(4).toString('hex')}`, name: str(i.name), baseUrl: normalizeBaseUrl(i.baseUrl), apiKey: str(i.apiKey),
    harness: harnessOf(i.harness), models: modelsOf(i.models), ...(effortMapOf(i.effortMap) ? { effortMap: effortMapOf(i.effortMap) } : {}),
  };
  s.connections.push(c);
  writeStore(checked(s));
  return publicView(c);
}

// An empty or missing apiKey keeps the stored one; other fields are replaced.
export function updateConnection(id: string, i: ConnectionInput): PublicConnection {
  const s = readStore(), c = s.connections.find((x) => x.id === id);
  if (!c) throw new Error(`no connection ${id}`);
  if (!str(i.name)) throw new Error('name is empty');
  if (!c.apiKey && !str(i.apiKey)) throw new Error('API key is empty');
  const effortMap = effortMapOf(i.effortMap);
  Object.assign(c, {
    name: str(i.name), baseUrl: normalizeBaseUrl(i.baseUrl), harness: harnessOf(i.harness), models: modelsOf(i.models),
    ...(str(i.apiKey) ? { apiKey: str(i.apiKey) } : {}), ...(effortMap ? { effortMap } : {}),
  });
  if (!effortMap) delete c.effortMap;
  writeStore(checked(s));
  return publicView(c);
}

// Refused while a workspace names this connection (the caller passes how many).
export function deleteConnection(id: string, usedBy: number) {
  const s = readStore();
  if (!s.connections.some((c) => c.id === id)) throw new Error(`no connection ${id}`);
  if (usedBy) throw new Error(`${usedBy} workspace${usedBy > 1 ? 's use' : ' uses'} this connection: switch ${usedBy > 1 ? 'them' : 'it'} to another connection first`);
  s.connections = s.connections.filter((c) => c.id !== id);
  writeStore(s);
}

// ---- the Anthropic login settings record (key '') ----
// Not a Connection: the model catalog, the effort map and the per-model context limits of the built-in login.
// It never gains an id, name, baseUrl, apiKey or harness, and resolveConnection(undefined) keeps meaning
// "login, no connection".

// The reserved pseudo-id of the built-in Anthropic login in the store-level contextPrompts map of squads.json:
// the login is not a stored connection, so its context prompt needs a stable key of its own. Real ids are
// c-<hex>, so '@' can never collide with one. The id is immortal: no delete path may remove or empty it.
export const LOGIN_ID = '@login';

// The login's effort map, applied to every role that runs under no connection. Read per call like the rest of the store.
export const loginEffortMap = (): EffortMap | undefined => readStore().login?.effortMap;

// The login's model catalog: the ids a role, logist or arbiter under no connection may name. Empty when no
// record exists (nothing is enforced then) or when the record holds no models.
export const loginCatalog = (): ModelEntry[] => readStore().login?.models ?? [];

// The login's model entry of one model id: the capabilities, context window and reset percents the session and
// the arbiter's reset use.
export const loginModelEntry = (id?: string): ModelEntry | undefined =>
  id ? loginCatalog().find((m) => m.id === id) : undefined;

// Writes the login's model catalog, keeping the effort map and every other field of the record. Validated by
// the same schema check as every write. An empty list deletes the whole record.
export function writeLoginCatalog(models: ModelEntry[]): void {
  const s = readStore();
  if (models.length) s.login = { ...s.login, models }; else delete s.login;
  writeStore(checked(s));
}

// Saves the login record. Validated by the same schema check as every write, so a soft percent not below the
// hard one is refused with its plain message; the connections array is untouched. An all-empty record is removed,
// except the two REMOVE guards: a model a squad still names under no connection stays (the caller wires
// `referrersOf`, the squads store owns that knowledge; a model the caller lists in `swaps` is exempt, its
// references are rewritten to the new id, not dangled), and the last id never leaves the catalog, because every
// role that runs under no connection needs one.
export function updateLoginSettings(i: { effortMap?: unknown; models?: unknown }, guards: { referrersOf?: (id: string) => string[]; swaps?: { from: string; to: string }[] } = {}): LoginSettings | undefined {
  const s = readStore();
  const em = effortMapOf(i.effortMap);
  const models = modelsOf(i.models, true); // the id alone is a catalog entry: the valueless filter is gone
  for (const gone of (s.login?.models ?? []).filter((m) => !models.some((x) => x.id === m.id))) {
    if (guards.swaps?.some((x) => x.from === gone.id)) continue; // the swap rewrites the references: they do not dangle
    const refs = guards.referrersOf?.(gone.id) ?? [];
    if (refs.length) throw new Error(`${refs.length === 1 ? '1 squad uses' : `${refs.length} squads use`} model "${gone.id}" of the Anthropic login:\n${refs.map((r) => `- ${r}`).join('\n')}\nPoint them to another model first.`);
  }
  if (s.login?.models?.length && !models.length) throw new Error('Cannot remove the last model of the login catalog. Every role that runs under no connection needs one.');
  const login: LoginSettings = { ...(em && Object.keys(em).length ? { effortMap: em } : {}), ...(models.length ? { models } : {}) };
  if (login.effortMap || login.models) s.login = login; else delete s.login;
  writeStore(checked(s));
  return login.effortMap || login.models ? login : undefined; // a cleared record answers with nothing (204)
}

// The effective swaps of a login save: a from-model that leaves the catalog, rewritten to a to-model that stays.
// Only these are exempt from the REMOVE guard and rewritten in the squads file; anything else the body's swaps
// list names (a kept model, an unknown id, a to that does not stay) is dropped, so the list cannot smuggle a
// dangling reference past the guard.
export function loginSwapsOf(body: { models?: unknown; swaps?: unknown }): { from: string; to: string }[] {
  const models = modelsOf(body.models, true);
  const oldIds = new Set((readStore().login?.models ?? []).map((m) => m.id));
  const newIds = new Set(models.map((m) => m.id));
  const out: { from: string; to: string }[] = [];
  for (const x of Array.isArray(body.swaps) ? body.swaps : []) {
    if (!x || typeof x !== 'object') continue;
    const from = str((x as { from?: unknown }).from), to = str((x as { to?: unknown }).to);
    if (from && to && from !== to && oldIds.has(from) && !newIds.has(from) && newIds.has(to) && !out.some((y) => y.from === from)) out.push({ from, to });
  }
  return out;
}

// The default connection is gone: the squad of a workspace picks its connection. The route dies with the server wiring.
export function setDefaultConnection(_id: string | null) {
  throw new Error('there is no default connection any more: the squad of a workspace picks its connection');
}

// What a session was started under: the resume id of one connection must never be sent to another endpoint. '' = Anthropic login.
export const connectionKey = (c?: Connection) => (c ? `${c.id}|${c.baseUrl}` : '');

export const hasConnection = (id: string) => readStore().connections.some((c) => c.id === id);

// The connection a workspace uses: its own id. An unknown id (deleted by hand, restored archive) counts as no choice. undefined = Anthropic login.
export function resolveConnection(id?: string | null): Connection | undefined {
  return readStore().connections.find((c) => c.id === id);
}

// claudePath of the file ('bundled' = the SDK's own copy); undefined = no override. Read per call, so a hand edit applies to the next session.
export const claudePathOverride = (): string | undefined => {
  const p = readStore().claudePath;
  return str(p) || undefined;
};

export const connectionEnv = (c: Connection): Record<string, string> => ({
  ANTHROPIC_BASE_URL: c.baseUrl,
  ...(c.apiKey ? { ANTHROPIC_AUTH_TOKEN: c.apiKey } : {}),
  ENABLE_TOOL_SEARCH: 'true',
});

// Env and settings for a session or probe. No connection: both unchanged. With one, the variables go into the process env and into settings.env
// (the CLI lets ~/.claude/settings.json env win over the process env); a user key helper is dropped too.
// Every variable that selects another login, endpoint or cloud backend. With a connection they are removed from both copies first, so a leftover can neither beat nor mix with the gateway.
const ownsAuth = (k: string) => k.startsWith('ANTHROPIC_') || k === 'CLAUDE_CODE_OAUTH_TOKEN' || k.startsWith('CLAUDE_CODE_USE_');
const without = <T extends Record<string, string | undefined>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([k]) => !ownsAuth(k))) as T;
export function withConnection<S extends { env?: Record<string, string>; apiKeyHelper?: string }>(env: NodeJS.ProcessEnv, settings: S, c?: Connection): { env: NodeJS.ProcessEnv; settings: S } {
  if (!c) return { env, settings };
  const ce = connectionEnv(c);
  return { env: { ...without(env), ...ce }, settings: { ...settings, apiKeyHelper: undefined, env: { ...without(settings.env ?? {}), ...ce } } };
}

export const redact = (text: string, c: Connection) => (c.apiKey ? text.split(c.apiKey).join('***') : text).slice(0, 300);

// At most 4 KB of the body: a gateway must not make Jarvis read an endless answer.
async function readCapped(r: Response): Promise<string> {
  if (!r.body) return '';
  const dec = new TextDecoder(), rd = r.body.getReader();
  let t = '';
  try { while (t.length < 4096) { const { done, value } = await rd.read(); if (done) break; t += dec.decode(value, { stream: true }); } } catch {}
  rd.cancel().catch(() => {});
  return t;
}

export type ModelTest = { model: string; ok: boolean; status?: number; answered?: string; cacheCreationTokens?: number; cacheReadTokens?: number; error?: string };

// One 1-token request to <baseUrl>/v1/messages for one model: ok, status, the model the gateway answered with, and the
// cache token counts of the answer when the gateway reports them (the LiteLLM cache_control transparency check).
async function testModel(c: Connection, model: string): Promise<ModelTest> {
  try {
    debugRequest('POST', `${c.baseUrl}/v1/messages`, JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }));
    const r = await fetch(`${c.baseUrl}/v1/messages`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }),
    });
    await debugResponse(r);
    if (r.ok) {
      let j: any = {}; try { j = JSON.parse(await readCapped(r)); } catch {}
      const u = j?.usage ?? {};
      return {
        model, ok: true, status: r.status,
        ...(typeof j.model === 'string' ? { answered: redact(j.model, c) } : {}),
        ...(typeof u.cache_creation_input_tokens === 'number' ? { cacheCreationTokens: u.cache_creation_input_tokens } : {}),
        ...(typeof u.cache_read_input_tokens === 'number' ? { cacheReadTokens: u.cache_read_input_tokens } : {}),
      };
    }
    const t = (await readCapped(r)).slice(0, 4096);
    let msg = t; try { const j = JSON.parse(t); msg = j?.error?.message ?? j?.message ?? t; } catch {}
    return { model, ok: false, status: r.status, error: redact(String(msg).replace(/\s+/g, ' ').trim(), c) };
  } catch (e) { return { model, ok: false, error: redact((e as Error).message, c) }; }
}

// Tests every model entry of the connection. Runs on the values given (the unsaved form) and writes nothing;
// an empty key with an id reuses the stored key for this call only, and missing models fall back to the stored list. ok = all passed.
export async function testConnection(i: ConnectionInput & { id?: string }): Promise<{ ok: boolean; results: ModelTest[] }> {
  const stored = i.id ? readStore().connections.find((x) => x.id === i.id) : undefined;
  if (i.id && !stored) throw new Error(`no connection ${i.id}`);
  const apiKey = str(i.apiKey) || stored?.apiKey || '';
  if (!apiKey) throw new Error('API key is empty');
  const models = modelsOf(i.models).length ? modelsOf(i.models) : stored?.models ?? [];
  if (!models.length) throw new Error('models is empty');
  // A stored connection probed without a base URL in the body (just {id, model}) uses the stored one.
  const baseUrl = i.baseUrl !== undefined ? normalizeBaseUrl(i.baseUrl) : stored?.baseUrl;
  if (!baseUrl) throw new Error('base URL must start with http:// or https://');
  const c: Connection = { id: i.id ?? '', name: str(i.name), baseUrl, apiKey, harness: 'claude-code', models };
  const results = await Promise.all(models.map((m) => testModel(c, m.id)));
  return { ok: results.every((r) => r.ok), results };
}
