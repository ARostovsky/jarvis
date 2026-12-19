import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { writeSquadsFile } from '../write-squads-file.ts';

// Local health (plan 3.9) on a server of its own: the /api/health stream carries level, local and the
// per-connection outcome map; a run colors only the key of the connection it went through; a probe runs
// only when asked for (POST /api/connections/probe): {ws} is the status probe and its outcome lands like
// a real run, a full connection input is the /api/connections/test answer, an HTTP response only.
const PORT = MAIN_PORT + 2000;
const URL = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | undefined;
let stub: Server | undefined;
let stubUrl = '';
let stubHits: { auth?: string; body?: any }[] = [];
let data = '';
test.use({ baseURL: URL });

test.beforeAll(async () => {
  stub = createServer((req, res) => {
    let body = ''; req.on('data', (c) => body += c); req.on('end', () => {
      stubHits.push({ auth: String(req.headers.authorization), body: JSON.parse(body) });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: 'stub-model', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 0 } }));
    });
  }).listen(0, '127.0.0.1');
  await once(stub, 'listening');
  stubUrl = `http://127.0.0.1:${(stub.address() as any).port}`;

  data = tmp('health');
  const config = tmp('healthcfg');
  writeServerConfigs(data);
  // Two connections (their base URLs point at the stub; the fake SDK never calls them) and two squads, each
  // with one searcher role on its own connection. Written into the server's own homes, never the worker's.
  mkdirSync(join(config, 'jarvis'), { recursive: true });
  writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({
    version: 1,
    connections: [
      { id: 'gw-a', name: 'Gateway A', baseUrl: stubUrl, apiKey: 'k-a', harness: 'claude-code', models: [{ id: 'm-a', capabilities: { vision: false } }] },
      { id: 'gw-b', name: 'Gateway B', baseUrl: stubUrl, apiKey: 'k-b', harness: 'claude-code', models: [{ id: 'm-b', capabilities: { vision: false } }] },
    ],
  }, null, 2));
  const squad = (id: string, conn: string, model: string) => ({
    id, name: `Squad ${id}`, reset: { saveTimeoutMs: 1000 },
    roles: [{ id: 'searcher', description: 'finds things', model, effort: 'low', connection: conn, base: 'searcher' }],
  });
  writeSquadsFile(data, { defaultSquadId: 'sq-a', squads: [squad('sq-a', 'gw-a', 'm-a'), squad('sq-b', 'gw-b', 'm-b')] });

  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => {
  if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
  stub?.close(); stub?.closeAllConnections();
});

const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const patch = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'PATCH', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

// The health stream, buffered: `messages` grows with every payload the server sends.
async function healthStream() {
  const messages: any[] = [];
  const ac = new AbortController();
  const res = await fetch(`${URL}/api/health`, { signal: ac.signal });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  void (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body!) {
        buf += decoder.decode(chunk);
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          for (const line of buf.slice(0, i).split('\n')) if (line.startsWith('data: ')) messages.push(JSON.parse(line.slice(6)));
          buf = buf.slice(i + 2);
        }
      }
    } catch { /* aborted: the caller stops the stream */ }
  })();
  return { messages, stop: () => ac.abort() };
}

test('the stream sends level, local and the outcomes map, and nothing runs on its own', async () => {
  const { messages, stop } = await healthStream();
  try {
    await expect.poll(() => messages.length).toBeGreaterThan(0);
    expect(messages[0]).toEqual({ level: 'unknown', outcomes: {} }); // nothing ran: no local yet
    await new Promise((r) => setTimeout(r, 800)); // a probe on connect, like the old server ran, would land here
    expect(messages).toHaveLength(1);
    expect(stubHits).toEqual([]);
  } finally { stop(); }
});

test('a status probe colors the dot like a real run; a full input answer never does', async () => {
  const { messages, stop } = await healthStream();
  try {
    // The status probe (plan 3.9): {ws} runs one cheap call through the squad of that workspace (the default
    // squad's searcher, gateway A) and the outcome lands on gateway A's key, like a real run would put it there.
    const ws = (await (await post('/api/workspaces', { name: uniq('probe') })).json()).id;
    const r = await post('/api/connections/probe', { ws });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const keyA = `gw-a|${stubUrl}`;
    await expect.poll(() => messages.at(-1)?.outcomes[keyA]).toEqual({ ok: true, kind: undefined, at: expect.any(Number), latencyMs: expect.any(Number) });
    expect(messages.at(-1).level).toBe('unknown'); // the login key is still gray: level and local follow it, not the probe
    expect(messages.at(-1).local).toBeUndefined();

    // A stored connection probed without a base URL in the body (just {id, model}) uses the stored URL and key;
    // the answer is the HTTP response of the test shape, never a dot color.
    const t = await post('/api/connections/probe', { id: 'gw-a', model: 'm-a' });
    expect(t.status).toBe(200);
    expect(await t.json()).toEqual({ ok: true, results: [{ model: 'm-a', ok: true, status: 200, answered: 'stub-model', cacheCreationTokens: 1, cacheReadTokens: 0 }] });
    expect(stubHits).toHaveLength(1); // one cheap call through gateway A's base URL, with its stored key
    expect(stubHits[0].auth).toBe('Bearer k-a');
    expect(stubHits[0].body.model).toBe('m-a');
    await new Promise((r2) => setTimeout(r2, 800));
    expect(Object.keys(messages.at(-1).outcomes).sort()).toEqual([keyA]); // the test answer colors nothing
  } finally { stop(); }
});

test('a real run colors only the key of the connection it went through', async () => {
  const { messages, stop } = await healthStream();
  try {
    const ws = (await (await post('/api/workspaces', { name: uniq('run') })).json()).id; // the default squad, gateway A's searcher
    const wsB = (await (await post('/api/workspaces', { name: uniq('runb') })).json()).id;
    expect((await patch('/api/workspaces/squad', { ws: wsB, squadId: 'sq-b' })).status).toBe(204);

    // The arbiter runs on the Anthropic login: the '' key, and level and local follow it.
    expect((await post('/api/say', { ws, text: 'say one' })).status).toBe(204);
    await expect.poll(() => messages.at(-1)?.outcomes['']).toBeTruthy();
    expect(messages.at(-1)).toMatchObject({ level: 'ok', local: { ok: true }, outcomes: { '': { ok: true } } });
    expect(typeof messages.at(-1).local.at).toBe('number');
    expect(typeof messages.at(-1).local.latencyMs).toBe('number');

    // A role agent of squad A fails auth through gateway A: red on that key only, gateway B stays uncolored.
    const keyA = `gw-a|${stubUrl}`, keyB = `gw-b|${stubUrl}`;
    expect((await post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fa', task: 'apierror authentication_failed', role: 'searcher' })}` })).status).toBe(204);
    await expect.poll(() => messages.at(-1)?.outcomes[keyA]).toEqual({ ok: false, kind: 'auth', at: expect.any(Number), latencyMs: expect.any(Number) });
    expect(Object.keys(messages.at(-1).outcomes).sort()).toEqual(['', keyA]); // only its own dot
    expect(messages.at(-1).level).toBe('ok'); // the login run still decides level and local

    // A role agent of squad B succeeds through gateway B: its key turns up now, and only now.
    expect((await post('/api/say', { ws: wsB, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fb', task: 'say b done', role: 'searcher' })}` })).status).toBe(204);
    await expect.poll(() => messages.at(-1)?.outcomes[keyB]).toEqual({ ok: true, kind: undefined, at: expect.any(Number), latencyMs: expect.any(Number) });
    expect(Object.keys(messages.at(-1).outcomes).sort()).toEqual(['', keyA, keyB]);
    expect(messages.at(-1).level).toBe('ok');
  } finally { stop(); }
});
