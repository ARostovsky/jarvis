import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, statSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectionsFile, createConnection, updateConnection, deleteConnection, setDefaultConnection, listConnections, normalizeBaseUrl, resolveConnection, connectionEnv, withConnection, connectionKey, testConnection, readStore, claudePathOverride, updateLoginSettings, loginSwapsOf, loginEffortMap, loginModelEntry, loginCatalog, writeLoginCatalog, HARNESS } from '../../src/agents/connections.ts';
import { effortFor } from '../../src/agents/agents-roles.ts';
import { resetBounds } from '../../src/agents/reset.ts';

const KEY = 'sk-secret-1234567890abcd';
function home() { const d = mkdtempSync(join(tmpdir(), 'jarvis-conn-test-')); process.env.XDG_CONFIG_HOME = d; return d; }
const MODELS = [{ id: 'qwen3-max', capabilities: { vision: false, websearch: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0, outputUsdPerMtok: 0 } }, { id: 'vision-model', capabilities: { vision: true, websearch: true } }];
const input = { name: 'Company', baseUrl: 'https://llm.example.com/v1/', apiKey: KEY, models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } };

test('store round trip: version 1, models, effortMap and claudePath survive a write and a read', () => {
  const d = home();
  try {
    const c = createConnection(input);
    const s = readStore();
    assert.equal(s.version, 1);
    assert.deepEqual(s.connections, [{ id: c.id, name: 'Company', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } }]);
    // a hand-written claudePath is kept by the reads and the writes of the store
    writeFileSync(connectionsFile(), JSON.stringify({ version: 1, claudePath: '/opt/claude', connections: s.connections }));
    assert.equal(claudePathOverride(), '/opt/claude');
    updateConnection(c.id, { ...input, name: 'Renamed' });
    assert.equal(claudePathOverride(), '/opt/claude');
    assert.equal(readStore().connections[0].name, 'Renamed');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The optional per-model display label: kept on write and read, and a blank label stores nothing (the id shows).
test('a model label round trips; absent or blank means absent, so the id stays the default', () => {
  const d = home();
  try {
    const c = createConnection({ ...input, models: [...MODELS, { id: 'nvidia/qwen3-235b-a22b-nvfp4', label: 'Qwen3 Max', capabilities: { vision: false, websearch: true } }] });
    const m = readStore().connections[0].models[2]!;
    assert.deepEqual(m, { id: 'nvidia/qwen3-235b-a22b-nvfp4', label: 'Qwen3 Max', capabilities: { vision: false, websearch: true } });
    assert.equal(listConnections().connections[0]!.models[2]!.label, 'Qwen3 Max'); // the public view carries it
    updateConnection(c.id, { ...input, models: [...MODELS, { id: 'nvidia/qwen3-235b-a22b-nvfp4', label: '   ', capabilities: { vision: false, websearch: true } }] });
    assert.equal('label' in readStore().connections[0].models[2]!, false); // blank stores nothing
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The per-model thinking switch: thinking:false is the only stored state (the sessions of such a model
// run with the SDK thinking option disabled); true or absent normalizes away, so the default never
// carries a key and a hand edit cannot smuggle a half value past the tolerant parse.
test('a model entry thinking:false round trips; thinking:true or absent stores nothing', () => {
  const d = home();
  try {
    const c = createConnection({ ...input, models: [...MODELS,
      { id: 'no-think', capabilities: { vision: false, websearch: true }, thinking: false },
      { id: 'thinks', capabilities: { vision: false, websearch: true }, thinking: true }] });
    const m = readStore().connections[0].models;
    assert.equal(m[2]!.thinking, false);
    assert.equal('thinking' in m[3]!, false); // true is the default: it stores nothing
    assert.equal(listConnections().connections[0]!.models[2]!.thinking, false); // the public view carries it
    updateConnection(c.id, { ...input, models: [...MODELS, { id: 'no-think', capabilities: { vision: false, websearch: true } }] });
    assert.equal('thinking' in readStore().connections[0].models[2]!, false); // a save without the field clears it
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('claudePath: absent or blank means no override; the accessor reads the file every call', () => {
  const d = home();
  try {
    assert.equal(claudePathOverride(), undefined); // no file at all: login only
    mkdirSync(join(d, 'jarvis'), { recursive: true });
    writeFileSync(connectionsFile(), JSON.stringify({ version: 1, claudePath: '  ', connections: [] }));
    assert.equal(claudePathOverride(), undefined);
    writeFileSync(connectionsFile(), JSON.stringify({ version: 1, claudePath: 'bundled', connections: [] }));
    assert.equal(claudePathOverride(), 'bundled');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the file is written with mode 0600 in a private directory, and the list never carries the key', () => {
  const d = home();
  try {
    const c = createConnection(input);
    assert.equal(statSync(connectionsFile()).mode & 0o777, 0o600);
    assert.equal(statSync(join(d, 'jarvis')).mode & 0o777, 0o700);
    const l = JSON.stringify(listConnections());
    assert.ok(!l.includes(KEY) && !l.includes('apiKey'));
    assert.deepEqual([c.hasKey, c.keyTail, c.baseUrl, c.models], [true, 'abcd', 'https://llm.example.com', MODELS as any]);
    updateConnection(c.id, { ...input, apiKey: '' });
    assert.equal(statSync(connectionsFile()).mode & 0o777, 0o600);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('an update with an empty key keeps the stored one, a new key replaces it; a short key shows no tail', () => {
  const d = home();
  try {
    const c = createConnection(input);
    updateConnection(c.id, { ...input, apiKey: '' });
    assert.equal(readStore().connections[0].apiKey, KEY);
    const u = updateConnection(c.id, { ...input, apiKey: 'short' });
    assert.equal(readStore().connections[0].apiKey, 'short');
    assert.equal(u.keyTail, undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('base URL: trailing slash and pasted /v1 are stripped; other schemes and junk are refused', () => {
  assert.equal(normalizeBaseUrl(' http://localhost:4000/ '), 'http://localhost:4000');
  assert.equal(normalizeBaseUrl('https://x.org/proxy/v1'), 'https://x.org/proxy');
  assert.equal(normalizeBaseUrl('https://x.org/v1/'), 'https://x.org');
  for (const bad of ['', 'ftp://x', 'x.org', 'http://', 42]) assert.throws(() => normalizeBaseUrl(bad));
});

test('delete: a used connection is refused by its reference count; the key of a connection never leaks into the message', () => {
  const d = home();
  try {
    const a = createConnection(input);
    assert.equal(resolveConnection(a.id)?.id, a.id);
    assert.equal(resolveConnection(undefined), undefined); // no global default any more: the squad picks
    assert.equal(resolveConnection('gone'), undefined); // an unknown id counts as no choice
    assert.throws(() => deleteConnection(a.id, 2), /2 workspaces use/);
    assert.throws(() => deleteConnection('nope', 0), /no connection nope/);
    deleteConnection(a.id, 0);
    assert.deepEqual(listConnections().connections, []);
    assert.throws(() => setDefaultConnection(a.id), /no default connection/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the file is read at every call, not cached', () => {
  const d = home();
  try {
    const c = createConnection(input);
    assert.equal(resolveConnection(c.id)?.apiKey, KEY);
    updateConnection(c.id, { ...input, apiKey: 'another-key-value-1' });
    assert.equal(resolveConnection(c.id)?.apiKey, 'another-key-value-1');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('env: the gateway variables go to env and settings.env over the user settings; the user key and helper are dropped; no model alias variables exist any more', () => {
  const d = home();
  try {
    const c = resolveConnection(createConnection(input).id)!;
    const e = connectionEnv(c);
    assert.deepEqual(e, { ANTHROPIC_BASE_URL: 'https://llm.example.com', ANTHROPIC_AUTH_TOKEN: KEY, ENABLE_TOOL_SEARCH: 'true' });
    assert.ok(!Object.keys(e).some((k) => k.startsWith('ANTHROPIC_DEFAULT')));
    const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'user', ANTHROPIC_BASE_URL: 'http://old' };
    const settings = { apiKeyHelper: 'helper.sh', model: 'x', env: { ANTHROPIC_BASE_URL: 'http://dummy', ANTHROPIC_API_KEY: 'u2', KEEP: '1' } };
    const r = withConnection(base, settings, c);
    assert.equal(r.env.ANTHROPIC_BASE_URL, 'https://llm.example.com');
    assert.equal(r.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(r.settings.env!.ANTHROPIC_API_KEY, undefined);
    assert.equal(r.env.PATH, '/bin');
    assert.deepEqual(r.settings.env, { KEEP: '1', ...e });
    assert.equal(r.settings.apiKeyHelper, undefined);
    assert.equal(r.settings.model, 'x');
    const same = withConnection(base, settings, undefined);
    assert.equal(same.env, base); assert.equal(same.settings, settings);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('withConnection: leftover login, token and cloud-backend variables in the env or the settings never reach a session', () => {
  const d = home();
  try {
    const c = resolveConnection(createConnection(input).id)!, e = connectionEnv(c);
    const leak = { ANTHROPIC_AUTH_TOKEN: 'old', ANTHROPIC_MODEL: 'old-model', ANTHROPIC_SMALL_FAST_MODEL: 'old', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1' };
    const r = withConnection({ PATH: '/bin', ...leak }, { env: { ...leak, KEEP: '1' } }, c);
    for (const k of Object.keys(leak)) { const want = (e as Record<string, string | undefined>)[k]; assert.equal(r.env[k], want, k); assert.equal((r.settings.env as Record<string, string | undefined>)[k], want, k); }
    assert.equal(r.env.ANTHROPIC_AUTH_TOKEN, KEY);
    assert.deepEqual(r.settings.env, { KEEP: '1', ...e });
    // no connection: untouched
    const same = withConnection({ ...leak }, { env: { ...leak } }, undefined);
    assert.equal(same.env.ANTHROPIC_MODEL, 'old-model');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('connectionKey differs by connection and by endpoint; Anthropic login is empty', () => {
  const d = home();
  try {
    const c = createConnection(input), k1 = connectionKey(resolveConnection(c.id));
    assert.equal(connectionKey(undefined), '');
    updateConnection(c.id, { ...input, baseUrl: 'https://other.example.com' });
    assert.notEqual(connectionKey(resolveConnection(c.id)), k1);
    updateConnection(c.id, { ...input, apiKey: 'a-new-key-1234567' });
    assert.equal(connectionKey(resolveConnection(c.id)), connectionKey(resolveConnection(c.id)));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('harness: claude-code saves, a stub is refused with a plain message, junk is refused', () => {
  const d = home();
  try {
    assert.equal(HARNESS['claude-code'].available, true);
    assert.ok(!HARNESS.pi.available && !HARNESS.junie.available && !HARNESS.codex.available);
    assert.throws(() => createConnection({ ...input, harness: 'pi' }), /Pi is not supported yet/);
    assert.throws(() => createConnection({ ...input, harness: 'nope' as never }), /not one of/);
    const c = createConnection(input);
    assert.throws(() => updateConnection(c.id, { ...input, harness: 'junie' }), /Junie is not supported yet/);
    assert.equal(readStore().connections[0].harness, 'claude-code');
    assert.equal(listConnections().connections[0].harness, 'claude-code');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('writes validate first: a bad edit is refused to the caller and never written', () => {
  const d = home();
  try {
    const c = createConnection(input);
    const before = readFileSync(connectionsFile(), 'utf8');
    const bad = (models: unknown) => { try { updateConnection(c.id, { ...input, models: models as any }); return false; } catch { return true; } };
    assert.ok(bad([])); // a connection needs at least one model
    assert.ok(bad([{ id: '', capabilities: { vision: true } }])); // a model entry needs its id
    assert.ok(bad([{ id: 'x', capabilities: { vision: true }, reset: { softPercent: 80, hardPercent: 75 } }])); // soft must be lower than hard
    assert.equal(readFileSync(connectionsFile(), 'utf8'), before);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a gateway connection needs a key, and the base URL carries no user name or password', () => {
  const d = home();
  try {
    assert.throws(() => createConnection({ ...input, apiKey: '' }), /API key is empty/);
    assert.throws(() => createConnection({ ...input, baseUrl: 'https://user:pw@llm.example.com' }), /user name or password/);
    const c = createConnection(input);
    assert.throws(() => updateConnection(c.id, { ...input, baseUrl: 'https://u@llm.example.com' }), /user name or password/);
    // a stored connection without a key (hand edited) cannot be saved without one either
    writeFileSync(connectionsFile(), JSON.stringify({ version: 1, connections: [{ id: 'x', name: 'X', baseUrl: 'http://h', harness: 'claude-code', models: MODELS }] }));
    assert.throws(() => updateConnection('x', { name: 'X', baseUrl: 'http://h', models: MODELS }), /API key is empty/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('test request: 1 token to /v1/messages for every model entry and a bearer key; cache counts are reported; the result and errors never hold the key', async () => {
  const d = home();
  const seen: any[] = [];
  let mode: 'ok' | 'leak' | 'cache' = 'ok';
  const srv = createServer((req, res) => {
    let b = ''; req.on('data', (x) => (b += x)).on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) });
      if (mode === 'ok') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: 'qwen3-max-real', content: [] }));
      else if (mode === 'cache') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: 'qwen3-max-real', content: [], usage: { cache_creation_input_tokens: 7, cache_read_input_tokens: 3 } }));
      else res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `bad key ${KEY}` } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  try {
    const c = createConnection({ ...input, baseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1` });
    const ok = await testConnection({ id: c.id, baseUrl: c.baseUrl, models: MODELS });
    assert.deepEqual(ok, { ok: true, results: MODELS.map((m) => ({ model: m.id, ok: true, status: 200, answered: 'qwen3-max-real' })) });
    assert.deepEqual(seen.map((x) => x.body.model).sort(), ['qwen3-max', 'vision-model']);
    assert.deepEqual([seen[0].url, seen[0].auth, seen[0].body.max_tokens], ['/v1/messages', `Bearer ${KEY}`, 1]);
    mode = 'cache';
    const cached = await testConnection({ id: c.id, baseUrl: c.baseUrl, models: MODELS });
    assert.deepEqual(cached.results.map((r) => [r.cacheCreationTokens, r.cacheReadTokens]), [[7, 3], [7, 3]]);
    // unsaved form values: the stored key is reused for an empty key field, nothing is written
    const before = readFileSync(connectionsFile(), 'utf8');
    seen.length = 0;
    const form = await testConnection({ id: c.id, baseUrl: c.baseUrl, apiKey: '', models: [{ id: 'only-this', capabilities: { vision: false, websearch: true } }] });
    assert.deepEqual(form.results.map((r) => r.model), ['only-this']);
    assert.equal(seen[0].auth, `Bearer ${KEY}`);
    await assert.rejects(testConnection({ baseUrl: c.baseUrl, apiKey: '', models: MODELS }), /API key is empty/);
    await assert.rejects(testConnection({ baseUrl: c.baseUrl, apiKey: KEY, models: [] }), /models is empty/); // no models given and none stored
    assert.equal(readFileSync(connectionsFile(), 'utf8'), before);
    assert.equal(listConnections().connections.length, 1);
    mode = 'leak';
    const bad = await testConnection({ id: c.id, baseUrl: c.baseUrl, models: MODELS });
    assert.equal(bad.ok, false); assert.equal(bad.results.length, 2); assert.ok(bad.results.every((r) => r.status === 401));
    assert.ok(!JSON.stringify(bad).includes(KEY) && bad.results[0].error!.includes('***'));
    srv.close();
    const down = await testConnection({ id: c.id, baseUrl: c.baseUrl, models: MODELS });
    assert.equal(down.ok, false); assert.ok(!JSON.stringify(down).includes(KEY));
    assert.ok(!readFileSync(connectionsFile(), 'utf8').includes('undefined'));
  } finally { srv.close(); rmSync(d, { recursive: true, force: true }); }
});

test('the test request reads at most a few KB of an error body', async () => {
  const d = home();
  const srv = createServer((_q, res) => { res.writeHead(500, { 'content-type': 'text/plain' }); const t = setInterval(() => res.write('x'.repeat(8192)), 1); res.on('close', () => clearInterval(t)); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const c = createConnection({ ...input, baseUrl: `http://127.0.0.1:${(srv.address() as any).port}` });
    const r = await testConnection({ id: c.id, baseUrl: c.baseUrl, models: MODELS });
    assert.equal(r.ok, false);
    assert.ok(r.results.every((x) => x.error!.length <= 300));
  } finally { srv.closeAllConnections(); srv.close(); rmSync(d, { recursive: true, force: true }); }
});

// The login settings record (Q52 B): the editable part of the built-in Anthropic login. It carries the effort map
// and the model catalog (full entries: capabilities, context limits, pricing), and it is never a Connection.
test('login settings: round trip, effort map and reset bounds applied, and an all-empty save removes the record', () => {
  const d = home();
  try {
    assert.equal(loginEffortMap(), undefined); // no record: the effort words pass through
    assert.equal(loginModelEntry('sonnet'), undefined);
    assert.equal(effortFor(undefined, 'medium'), 'medium');
    assert.deepEqual(resetBounds(loginModelEntry('sonnet'), 200_000), { soft: 100_000, hard: 150_000 }); // the plain defaults
    const rec = updateLoginSettings({ effortMap: { low: 'low', medium: 'high', high: 'max' }, models: [{ id: 'sonnet', contextWindow: 100_000, reset: { softPercent: 40, hardPercent: 90 } }, { id: 'haiku' }] });
    // the id alone is a catalog entry now; capabilities default to what the login always served
    assert.deepEqual(rec, { effortMap: { low: 'low', medium: 'high', high: 'max' }, models: [
      { id: 'sonnet', capabilities: { vision: true, websearch: true }, contextWindow: 100_000, reset: { softPercent: 40, hardPercent: 90 } },
      { id: 'haiku', capabilities: { vision: true, websearch: true } },
    ] });
    assert.equal(loginEffortMap()?.medium, 'high');
    assert.equal(effortFor(undefined, 'medium', loginEffortMap()), 'high'); // the login map applies under no connection
    assert.equal(effortFor(undefined, 'medium'), 'medium'); // nobody passes it: nothing changes
    assert.deepEqual(resetBounds(loginModelEntry('sonnet'), 200_000), { soft: 40_000, hard: 90_000 }); // the record's window and percents beat the session window
    assert.deepEqual(resetBounds(loginModelEntry('haiku'), 200_000), { soft: 100_000, hard: 150_000 }); // an entry without values keeps the defaults
    const listed = listConnections() as any;
    assert.equal(listed.connections.length, 0);
    assert.deepEqual(listed.login, rec); // the record travels with the list, never as a connection
    // the catalog accessors: loginCatalog reads the record's models, writeLoginCatalog replaces them and keeps
    // the effort map, an empty list deletes the whole record
    assert.deepEqual(loginCatalog(), rec.models);
    writeLoginCatalog([{ id: 'alien', capabilities: { vision: false, websearch: false } }]);
    assert.deepEqual(loginCatalog(), [{ id: 'alien', capabilities: { vision: false, websearch: false } }]);
    assert.equal(loginEffortMap()?.medium, 'high');
    writeLoginCatalog([]);
    assert.equal(readStore().login, undefined);
    updateLoginSettings({ effortMap: {}, models: [] });
    assert.equal(loginEffortMap(), undefined);
    assert.equal(readStore().login, undefined); // an all-empty save removes the record
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The swap list of a login save: only a from-model that leaves the catalog for a to-model that stays is
// effective; the rest of the body's swaps list is dropped, so it cannot smuggle a dangling reference past
// the REMOVE guard, and only an effective swap is exempt from it.
test('a login swap: the effective list is filtered, and the REMOVE guard exempts a swapped id', () => {
  const d = home();
  try {
    const cap = () => ({ capabilities: { vision: true, websearch: true } });
    updateLoginSettings({ models: [{ id: 'haiku', ...cap() }, { id: 'sonnet', ...cap() }, { id: 'opus', ...cap() }] });
    const next = [{ id: 'haiku', ...cap() }, { id: 'sonnet-6', ...cap() }, { id: 'opus', ...cap() }];
    assert.deepEqual(loginSwapsOf({ models: next, swaps: [
      { from: 'sonnet', to: 'sonnet-6' }, // effective
      { from: 'sonnet', to: 'other' }, // a duplicate from: the first wins
      { from: 'haiku', to: 'opus' }, // haiku stays: not a swap
      { from: 'alien', to: 'sonnet-6' }, // unknown id
      { from: 'sonnet', to: 'sonnet' }, // to equals from
      { from: 'opus', to: 'gone' }, // to does not stay
      'junk',
    ] }), [{ from: 'sonnet', to: 'sonnet-6' }]);
    assert.deepEqual(loginSwapsOf({ models: next }), []); // no swaps key: nothing, a plain save
    // two models leave together: both swaps are effective in one save
    assert.deepEqual(loginSwapsOf({ models: [{ id: 'haiku', ...cap() }, { id: 'sonnet-6', ...cap() }], swaps: [{ from: 'sonnet', to: 'sonnet-6' }, { from: 'opus', to: 'haiku' }] }), [{ from: 'sonnet', to: 'sonnet-6' }, { from: 'opus', to: 'haiku' }]);
    // the guard: a swapped id is exempt even while a squad names it, an unlisted one is still refused
    const refs = (id: string) => (id === 'sonnet' ? ['Main: role coder'] : id === 'opus' ? ['Main: role reviewer'] : []);
    updateLoginSettings({ models: next }, { referrersOf: refs, swaps: [{ from: 'sonnet', to: 'sonnet-6' }] });
    assert.deepEqual(loginCatalog().map((m) => m.id), ['haiku', 'sonnet-6', 'opus']);
    assert.throws(() => updateLoginSettings({ models: [{ id: 'haiku', ...cap() }, { id: 'sonnet-6', ...cap() }] }, { referrersOf: refs, swaps: [{ from: 'sonnet', to: 'sonnet-6' }] }), /1 squad uses model "opus"/); // opus also leaves and is not swapped
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The invariant of the login record: it must never turn the '' key into a stored connection. resolveConnection
// with no pick keeps meaning "login, no connection", whatever the file holds.
test('login settings invariant: the record never becomes a stored connection; a bad reset block is refused', () => {
  const d = home();
  try {
    updateLoginSettings({ effortMap: { medium: 'high' }, models: [{ id: 'opus', contextWindow: 300_000, reset: { softPercent: 80, hardPercent: 90 } }] });
    assert.equal(resolveConnection(undefined), undefined);
    assert.equal(resolveConnection(''), undefined);
    assert.equal(resolveConnection('login'), undefined);
    assert.equal(connectionKey(undefined), '');
    assert.deepEqual(readStore().connections, []);
    assert.throws(() => updateConnection('', { name: 'X', baseUrl: 'https://x.example.com', apiKey: 'k', models: MODELS } as any), /no connection/);
    assert.throws(() => deleteConnection('', 0), /no connection/);
    assert.throws(() => updateLoginSettings({ models: [{ id: 'opus', reset: { softPercent: 90, hardPercent: 80 } }] }), /soft percent/); // the same cross rule as stored connections
    assert.equal(loginModelEntry('opus')?.reset?.softPercent, 80); // refused write kept the stored record
    // a hand-edited file with the record reads back; the record survives a connection write beside it
    const c = createConnection(input);
    assert.equal(loginEffortMap()?.medium, 'high');
    assert.deepEqual(loginModelEntry('opus'), { id: 'opus', capabilities: { vision: true, websearch: true }, contextWindow: 300_000, reset: { softPercent: 80, hardPercent: 90 } });
    assert.equal(readStore().connections.length, 1); // the login record did not become a second connection
    assert.equal(readStore().connections[0].id, c.id);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
