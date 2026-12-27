import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { writeSquadsFile } from '../write-squads-file.ts';

// The squad switch of a workspace (plan 3.1/3.4) on a server of its own: PATCH /api/workspaces/squad assigns the
// squad (absent squadId = the file's default, an unknown squad is refused), the workspace restarts its sessions
// with a note naming the squad, GET /api/workspaces carries the per-workspace squad fields, and a role agent's
// session key follows its squad's connection. Port 1200 of the worker, own throwaway data and config homes.
const PORT = MAIN_PORT + 1200;
const URL = `http://127.0.0.1:${PORT}`;
const URL_A = 'http://127.0.0.1:1', URL_B = 'http://127.0.0.1:2'; // nothing listens there: the fake SDK never calls a base URL
let server: ChildProcess | undefined;
let data = '';
test.use({ baseURL: URL });

test.beforeAll(async () => {
  data = tmp('sqsw');
  const config = tmp('sqswcfg');
  writeServerConfigs(data);
  // Two connections and two squads, each with one searcher role on its own connection; squad B carries its own
  // arbiter model, so the workspace payload must show it while squad A falls back to the fixed default.
  mkdirSync(join(config, 'jarvis'), { recursive: true });
  writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({
    version: 1,
    connections: [
      { id: 'gw-a', name: 'Gateway A', baseUrl: URL_A, apiKey: 'k-a', harness: 'claude-code', models: [{ id: 'm-a', capabilities: { vision: false } }] },
      { id: 'gw-b', name: 'Gateway B', baseUrl: URL_B, apiKey: 'k-b', harness: 'claude-code', models: [{ id: 'm-b', capabilities: { vision: false } }] },
    ],
  }, null, 2));
  const role = (conn: string, model: string) => [{ id: 'searcher', description: 'finds things', model, effort: 'low', connection: conn, base: 'searcher' }];
  writeSquadsFile(data, {
    defaultSquadId: 'sq-a',
    squads: [
      { id: 'sq-a', name: 'Squad A', roles: role('gw-a', 'm-a') },
      { id: 'sq-b', name: 'Squad B', arbiter: { model: 'm-b', effort: 'high' }, roles: role('gw-b', 'm-b') },
    ],
  });
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const patch = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'PATCH', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const wsOf = async (id: string) => ((await (await fetch(`${URL}/api/workspaces`)).json()).workspaces as any[]).find((w) => w.id === id);
const eventsOf = (ws: string): any[] =>
  existsSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl')) ? readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) : [];
const arbiterSessions = (ws: string) => eventsOf(ws).filter((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId);

test('PATCH /api/workspaces/squad assigns the squad and restarts the session; absent squadId is the file default', async () => {
  const ws = (await (await post('/api/workspaces', { name: uniq('squad') })).json()).id;
  const other = (await (await post('/api/workspaces', { name: uniq('squad') })).json()).id;
  // A fresh workspace sits on the file's default squad; the payload carries the per-workspace squad fields.
  expect(await wsOf(ws)).toMatchObject({ squadId: 'sq-a', squadLabel: 'Squad A', arbiterModel: 'sonnet' }); // no arbiter block: the fixed default model
  await post('/api/say', { ws, text: 'say warm' });
  await expect.poll(() => arbiterSessions(ws).length).toBeGreaterThan(0);
  const first = arbiterSessions(ws)[0].sessionId;

  // The switch: the squad becomes the workspace's own, every session restarts and the note names the squad.
  expect((await patch('/api/workspaces/squad', { ws, squadId: 'sq-b' })).status).toBe(204);
  expect(eventsOf(ws).find((e) => e.type === 'squad')).toMatchObject({ squadId: 'sq-b' });
  expect(eventsOf(ws).some((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId === undefined)).toBe(true); // the restart dropped the old session id
  expect(eventsOf(ws).find((e) => e.type === 'text' && e.text?.includes('Squad is now'))?.text).toContain('Squad is now "Squad B"');
  expect(eventsOf(ws).find((e) => e.type === 'text' && e.text?.includes('Squad is now'))?.notice).toBe(true); // a server notice (gray italic), so a finish unfold never serves it as the report body
  expect(await wsOf(ws)).toMatchObject({ squadId: 'sq-b', squadLabel: 'Squad B', arbiterModel: 'm-b' }); // squad B's own arbiter model
  expect(await wsOf(other)).toMatchObject({ squadId: 'sq-a', squadLabel: 'Squad A' }); // per workspace: the other one keeps the default

  await post('/api/say', { ws, text: 'say after' });
  await expect.poll(() => arbiterSessions(ws).length).toBeGreaterThan(1);
  const second = arbiterSessions(ws).at(-1).sessionId;
  expect(second).toBeTruthy();
  expect(second).not.toBe(first); // the fresh session of the new squad, not a resume of the old one

  // Absent squadId returns the workspace to the file's default; an unknown squad is refused.
  expect((await patch('/api/workspaces/squad', { ws })).status).toBe(204);
  expect(eventsOf(ws).filter((e) => e.type === 'squad').at(-1)).toMatchObject({ squadId: null });
  expect(await wsOf(ws)).toMatchObject({ squadId: 'sq-a', squadLabel: 'Squad A', arbiterModel: 'sonnet' });
  expect((await patch('/api/workspaces/squad', { ws, squadId: 'nope' })).status).toBe(400);
});

test("a role agent's session key follows its squad's connection", async () => {
  const ws = (await (await post('/api/workspaces', { name: uniq('squadkey') })).json()).id;
  const spawnUnder = (name: string) => post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: `say ${name} done`, role: 'searcher' })}` });
  const agentId = (name: string) => eventsOf(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent?.id ?? '';
  const sessionKey = (name: string) => eventsOf(ws).find((e) => e.type === 'session' && e.agentId === agentId(name) && e.sessionId)?.connection;

  // The default squad's searcher runs through gateway A: its session key is the connection's.
  await spawnUnder('fa');
  await expect.poll(() => sessionKey('fa')).toBe(`gw-a|${URL_A}`);
  expect(eventsOf(ws).find((e) => e.type === 'spawned' && e.agent.name === 'fa')?.agent).toMatchObject({ model: 'm-a', role: 'searcher' });

  // A squad on another connection: the switch drops the running agent's session, the next spawn runs through gateway B.
  expect((await patch('/api/workspaces/squad', { ws, squadId: 'sq-b' })).status).toBe(204);
  await expect.poll(() => eventsOf(ws).some((e) => e.type === 'session' && e.agentId === agentId('fa') && e.sessionId === undefined)).toBe(true);
  await spawnUnder('fb');
  await expect.poll(() => sessionKey('fb')).toBe(`gw-b|${URL_B}`);
  expect(eventsOf(ws).find((e) => e.type === 'spawned' && e.agent.name === 'fb')?.agent).toMatchObject({ model: 'm-b', role: 'searcher' });
});
