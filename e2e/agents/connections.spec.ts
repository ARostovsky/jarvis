import { createServer, type Server } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, post, say, events, uniq, createWs, writeConnections, type Page } from '../helpers.ts';
import { CONFIG_HOME } from '../../playwright.config.ts';

// API and session env delivery only: the dialog is rebuilt in a later task, so nothing here asserts on the UI.
// The spec replaces the whole connections file, so its tests run one after another, never in parallel.
test.describe.configure({ mode: 'serial' });

const KEY = 'sk-e2e-secret-0123456789wxyz';
const OTHER_KEY = 'sk-e2e-other-0123456789efgh';
const FILE = join(CONFIG_HOME, 'jarvis', 'connections.json');
type Hit = { url?: string; auth?: string; model?: string };

// A fake gateway: answers POST /v1/messages when the bearer key matches, 401 otherwise; records what it saw, reports cache token counts.
async function gateway(): Promise<{ url: string; hits: Hit[]; close: () => void }> {
  const hits: Hit[] = [];
  const srv: Server = createServer((req, res) => {
    let b = ''; req.on('data', (x) => (b += x)).on('end', () => {
      const j = (() => { try { return JSON.parse(b); } catch { return {}; } })();
      hits.push({ url: req.url, auth: req.headers.authorization, model: j.model });
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `invalid key ${req.headers.authorization}` } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: j.model, content: [{ type: 'text', text: 'ok' }], usage: { cache_creation_input_tokens: 5, cache_read_input_tokens: 2 } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/v1/`, hits, close: () => srv.close() };
}

const list = async (page: Page) => (await page.request.get('/api/connections')).json();
const MODELS = [
  { id: 'qwen3-max', capabilities: { vision: false, websearch: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.5, outputUsdPerMtok: 2 } },
  { id: 'vision-model', capabilities: { vision: true, websearch: true } },
];

test('a connections file written by hand in the new format is served by the API; the key never reaches a response', async ({ page }) => {
  const name = uniq('hand');
  writeConnections([{ id: 'e2e-hand', name, baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } }]);
  const api = await list(page);
  const c = api.connections.find((x: any) => x.id === 'e2e-hand');
  expect(c, JSON.stringify(api)).toBeTruthy();
  expect(c.models).toEqual(MODELS);
  expect(c.effortMap).toEqual({ low: 'low', medium: 'high', high: 'max' });
  expect(c.harness).toBe('claude-code');
  expect(c.hasKey).toBe(true);
  expect(c.keyTail).toBe('wxyz');
  expect(JSON.stringify(api)).not.toContain(KEY);
  expect(JSON.stringify(api)).not.toContain('apiKey');
  expect(statSync(FILE).mode & 0o777).toBe(0o600);
  // the file is read at every call: a hand edit shows up without any route
  const edited = JSON.parse(readFileSync(FILE, 'utf8'));
  edited.connections[0].name = `${name}-2`;
  writeConnections(edited.connections);
  expect((await list(page)).connections.find((x: any) => x.id === 'e2e-hand').name).toBe(`${name}-2`);
});

test('create, test, update and delete through the API; a stub harness and a keyless save are refused with plain messages', async ({ page }) => {
  const gw = await gateway(), name = uniq('gw');
  let id = '';
  try {
    expect((await post(page, '/api/connections/create', { name, baseUrl: gw.url, apiKey: KEY })).status()).toBe(400); // no models
    expect(await post(page, '/api/connections/create', { name, baseUrl: gw.url, apiKey: KEY, models: MODELS, harness: 'pi' }).then((r) => r.text())).toContain('not supported yet');
    const r = await post(page, '/api/connections/create', { name, baseUrl: gw.url, apiKey: KEY, models: MODELS });
    expect(r.ok(), await r.text()).toBe(true);
    id = (await r.json()).id;
    const api = await list(page);
    expect(api.connections.find((c: any) => c.id === id).models).toEqual(MODELS);
    expect(JSON.stringify(api)).not.toContain(KEY);

    // test per model against the gateway: one request per model entry, cache counts reported, nothing saved
    const before = readFileSync(FILE, 'utf8');
    const t = await (await post(page, '/api/connections/test', { id, baseUrl: gw.url, apiKey: '', models: MODELS })).json();
    expect(t.ok, JSON.stringify(t)).toBe(true);
    expect(t.results).toEqual(MODELS.map((m) => ({ model: m.id, ok: true, status: 200, answered: m.id, cacheCreationTokens: 5, cacheReadTokens: 2 })));
    expect(gw.hits.map((h) => h.model).sort()).toEqual(['qwen3-max', 'vision-model']);
    expect(gw.hits.every((h) => h.url === '/v1/messages' && h.auth === `Bearer ${KEY}`)).toBe(true);
    expect(readFileSync(FILE, 'utf8')).toBe(before);
    const badKey = await (await post(page, '/api/connections/test', { id, baseUrl: gw.url, apiKey: 'wrong-key-value-123456', models: MODELS })).json();
    expect(badKey.ok).toBe(false);
    expect(badKey.results.every((r: any) => r.status === 401)).toBe(true);
    expect(JSON.stringify(badKey)).not.toContain(KEY);

    // an update with an empty key keeps the stored one
    expect((await post(page, '/api/connections/update', { id, name, baseUrl: gw.url, apiKey: '', models: MODELS })).ok()).toBe(true);
    expect((await list(page)).connections.find((c: any) => c.id === id).hasKey).toBe(true);
    // a connection in use cannot be deleted; after the workspace is archived it can
    const ws = await createWs(page, uniq('cw'), { connectionId: id });
    const del = await post(page, '/api/connections/delete', { id });
    expect(del.status()).toBe(400);
    expect(await del.text()).toContain('1 workspace uses this connection');
    expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
    expect((await post(page, '/api/connections/delete', { id })).ok()).toBe(true);
    id = '';
  } finally { gw.close(); if (id) await post(page, '/api/connections/delete', { id }); }
});

test('a workspace gets the gateway env in env and settings.env; switching its connection restarts its sessions fresh', async ({ page }) => {
  const a = uniq('ca'), b = uniq('cb'), wsName = uniq('cw');
  writeConnections([
    // 'sonnet' rides along: a role-less spawn defaults to the squad default model, and the spawn refuses a model the resolved connection does not serve
    { id: 'e2e-a', name: a, baseUrl: 'http://127.0.0.1:9', apiKey: KEY, harness: 'claude-code', models: [{ id: 'model-a', capabilities: { vision: false } }, { id: 'sonnet', capabilities: { vision: false } }] },
    { id: 'e2e-b', name: b, baseUrl: 'http://127.0.0.1:19', apiKey: OTHER_KEY, harness: 'claude-code', models: [{ id: 'model-b', capabilities: { vision: false } }, { id: 'sonnet', capabilities: { vision: false } }] },
  ]);
  try {
    const ws = await createWs(page, wsName, { connectionId: 'e2e-a' });
    expect((await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).connectionId).toBe('e2e-a');
    // The workspace connection reaches the sessions of the agents it spawns (a role-less spawn has no connection of
    // its own); the arbiter runs on its squad's arbiter.connection instead (plan 3.4).
    await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'envy', task: 'option env\noption settings' })}`);
    await expect.poll(() => events(ws).filter((e) => e.type === 'spawned' && e.agent.name === 'envy').length).toBe(1);
    const id = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'envy').agent.id;
    const opts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === id && /^(env|settings)=/.test(e.text));
    await expect.poll(() => opts().length).toBe(2);
    const [env, settings] = opts().map((e) => JSON.parse(e.text.replace(/^[a-z]+=/, '')));
    for (const o of [env, settings.env]) {
      expect(o).toMatchObject({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: KEY, ENABLE_TOOL_SEARCH: 'true' });
      expect(Object.keys(o).filter((k) => k.startsWith('ANTHROPIC_DEFAULT'))).toEqual([]); // the model alias envs are gone
    }
    const first = events(ws).filter((e) => e.type === 'session' && e.agentId === id).at(-1).sessionId;
    expect(first).toBeTruthy();

    // a connection in use cannot be deleted
    expect((await post(page, '/api/connections/delete', { id: 'e2e-a' })).status()).toBe(400);

    // switch through the API: the sessions restart fresh on the new endpoint
    expect((await post(page, '/api/workspaces/connection', { ws, connectionId: 'e2e-b' })).ok()).toBe(true);
    await expect.poll(() => events(ws).filter((e) => e.type === 'session' && e.agentId === id).at(-1).sessionId).toBeUndefined();
    await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message: 'option env\noption resume' })}`);
    await expect.poll(() => events(ws).filter((e) => e.type === 'text' && e.agentId === id && /^(env|resume)=/.test(e.text)).length, { timeout: 30_000 }).toBe(3); // env of the first turn, env and resume of the second; the switch restarted the session, and that respawn turn can outrun 10 s on a loaded host
    const after = events(ws).filter((e) => e.type === 'text' && e.agentId === id && /^(env|resume)=/.test(e.text)).slice(1).map((e) => e.text);
    expect(JSON.parse(after[0].replace(/^env=/, ''))).toMatchObject({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:19', ANTHROPIC_AUTH_TOKEN: OTHER_KEY });
    expect(after[1]).toBe('resume=undefined');
    expect(events(ws).filter((e) => e.type === 'session' && e.agentId === id).at(-1).sessionId).not.toBe(first);
  } finally { writeConnections([]); } // leave nothing for the specs after this one on the same server
});

// The login settings record (Q52 B) at work under no connection: the effort map reaches the arbiter's SDK
// options, the per-model context limits drive the arbiter reset, and the record never becomes a connection.
test('the login record applies under no connection: the effort map reaches the session, the context limits drive the reset', async ({ page }) => {
  // haiku and opus ride along: the catalog must keep serving the models parallel specs spawn under the login
  writeConnections([], { login: { effortMap: { medium: 'high' }, models: [{ id: 'haiku' }, { id: 'sonnet', contextWindow: 100000, reset: { softPercent: 40, hardPercent: 90 } }, { id: 'opus' }] } });
  const ws = await createWs(page, uniq('lg'));
  try {
    // the arbiter of a connection-less workspace runs at medium: the login map sends 'high'
    await say(page, ws, 'option effort');
    await expect.poll(() => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text).find((t) => t.startsWith('effort='))).toBe('effort="high"');
    // the login record's sonnet entry: window 100000, soft 40 percent, hard 90 percent; usage 95000 crosses the
    // hard bound (the plain defaults of the reported window would sit at 500k / 600k and never trip)
    await say(page, ws, 'window 1000000', 'say warm');
    await expect.poll(() => events(ws).some((e) => e.type === 'context' && e.agentId === 'arbiter' && e.max === 1_000_000)).toBe(true);
    await say(page, ws, 'usage 95000', 'say over');
    await expect.poll(() => events(ws).filter((e) => e.type === 'compacted' && e.trigger === 'reset').length, { timeout: 10_000 }).toBe(1);
    const api = await (await page.request.get('/api/connections')).json();
    expect(api.connections).toEqual([]); // the record is served as login, never among the connections
    expect(api.login).toEqual({ effortMap: { medium: 'high' }, models: [
      { id: 'haiku', capabilities: { vision: true, websearch: true } },
      { id: 'sonnet', capabilities: { vision: true, websearch: true }, contextWindow: 100000, reset: { softPercent: 40, hardPercent: 90 } },
      { id: 'opus', capabilities: { vision: true, websearch: true } },
    ] });
  } finally {
    await post(page, '/api/workspaces/archive', { ws });
    writeConnections([]);
  }
});
