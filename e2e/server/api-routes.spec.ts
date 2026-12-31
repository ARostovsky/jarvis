import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// The endpoint move of the plan (section 3.1) on a server of its own: every old arbiter route is gone (404),
// every new /api route answers with its method, and the Origin rules of POST and PATCH hold. One server, port
// 1009 of the worker, its own throwaway data and config homes.
const PORT = MAIN_PORT + 1009;
const URL = `http://127.0.0.1:${PORT}`;
const FOREIGN = 'http://evil.example';
let server: ChildProcess | undefined;
test.use({ baseURL: URL });

test.beforeAll(async () => {
  const data = tmp('api'), config = tmp('apicfg'), claude = tmp('apiclaude');
  // settingsModel is the model of the Claude CLI's own settings.json: point CLAUDE_CONFIG_DIR at a fixture,
  // or the answer depends on whether the machine's real ~/.claude has one (a CI runner has none).
  writeFileSync(join(claude, 'settings.json'), JSON.stringify({ model: 'fake-model' }));
  writeServerConfigs(data);
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, CLAUDE_CONFIG_DIR: claude, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (path: string, data: object, origin = URL) => postRaw(path, data, 'POST', origin);
const postRaw = (path: string, data: object, method = 'POST', origin = URL, type = 'application/json') =>
  fetch(`${URL}${path}`, { method, headers: { ...(origin && { origin }), ...(type && { 'content-type': type }) }, body: JSON.stringify(data) });
const get = (path: string, origin?: string) => fetch(`${URL}${path}`, { headers: origin ? { origin } : {} });

test('every old arbiter route is a 404', async () => {
  const gets = ['/workspaces', '/connections', '/pins', '/panels', '/local-file', '/recent', '/health', '/agent-log', '/events'];
  for (const p of gets) expect((await get(p)).status, p).toBe(404);
  const posts = ['/workspaces', '/workspaces/rename', '/workspaces/reorder', '/workspaces/notes', '/workspaces/connection', '/workspaces/ceiling', '/workspaces/archive',
    '/connections/create', '/connections/update', '/connections/delete', '/connections/default', '/pins/add', '/panels/action', '/local-file/open', '/local-file/resolve',
    '/say', '/answer', '/send', '/stop', '/compact', '/reset', '/stopall', '/config', '/delete', '/board', '/intent/create'];
  for (const p of posts) expect((await post(p, {})).status, p).toBe(404);
});

test('the new /api routes answer with their method', async () => {
  // GETs: JSON bodies, and the two streams answer with the SSE content type.
  const wsBody = await (await get('/api/workspaces')).json();
  expect(wsBody.workspaces).toEqual([]);
  expect(wsBody.settingsModel).toBeTruthy();
  expect('arbiterModel' in wsBody).toBe(false); // the old top-level fields died with the squad move
  expect('ceilingDefault' in wsBody).toBe(false);
  expect((await get('/api/connections')).status).toBe(200);
  // The login settings record has its own route (Q52 B): a save answers with the record. The boot seeded the
  // triple and the example squad names every id under no connection, so a save that would drop one is refused
  // with the referrer message, and the record can never be emptied through the API.
  expect((await post('/api/connections/login/update', { effortMap: { medium: 'high' }, models: [{ id: 'sonnet', contextWindow: 100000 }] })).status).toBe(400); // haiku and opus would go
  expect((await post('/api/connections/login/update', { effortMap: { medium: 'high' }, models: [{ id: 'haiku' }, { id: 'sonnet', contextWindow: 100000 }, { id: 'opus' }] })).status).toBe(200);
  expect((await (await get('/api/connections')).json()).login).toEqual({ effortMap: { medium: 'high' }, models: [
    { id: 'haiku', capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', capabilities: { vision: true, websearch: true }, contextWindow: 100000 },
    { id: 'opus', capabilities: { vision: true, websearch: true } },
  ] });
  const emptied = await post('/api/connections/login/update', {});
  expect(emptied.status).toBe(400); // every id is squad-named: nothing may leave the catalog
  expect(await emptied.text()).toContain('of the Anthropic login:');
  const loginAfter = await (await get('/api/connections')).json();
  expect(loginAfter.login).toBeTruthy(); // the refused write kept the record
  expect(loginAfter.connections).toEqual([]);
  const squads = await (await get('/api/squads')).json();
  expect(squads.version).toBe(1); // the missing squads.json is created from the example at boot
  expect(squads.squads.length).toBeGreaterThan(0);
  expect((await get('/api/recent')).status).toBe(200);

  // A workspace, then the routes that need one.
  const ws = (await (await post('/api/workspaces', { name: uniq('api') })).json()).id;
  expect(ws).toBeTruthy();
  for (const p of ['/api/pins?ws=', '/api/panels?ws=', '/api/agent-log?ws=']) expect((await get(`${p}${ws}`)).status, p).toBe(200);
  expect((await post('/api/workspaces/rename', { ws, name: 'renamed' })).status).toBe(204);
  expect((await post('/api/intent/create', { text: 'make a demo folder in /tmp for my api-routes check' })).status).toBe(200);

  // The two SSE streams answer and stay open until the client drops them.
  for (const p of [`/api/events?ws=${ws}`, '/api/health']) {
    const r = await get(p);
    expect(r.status, p).toBe(200);
    expect(r.headers.get('content-type'), p).toContain('text/event-stream');
    await r.body!.cancel();
  }

  // The squads CRUD and the squad switch of a workspace.
  const role = { id: 'worker', description: 'works', model: 'haiku' };
  const squad = await (await post('/api/squads/create', { name: 'api squad', roles: [role] })).json();
  expect(squad.id).toMatch(/^s-/);
  expect((await post('/api/squads/update', { id: squad.id, name: 'api squad 2', roles: [role] })).status).toBe(200); // the whole body: omitted lists would clear them
  expect((await post('/api/squads/default', { id: squad.id })).status).toBe(204);
  expect((await post('/api/squads/delete', { id: squad.id })).status).toBe(204); // default dies with it: the file default falls back
  const made = await (await post('/api/squads/create', { name: 'kept squad', roles: [role] })).json();
  // POST /api/workspaces takes the squad in the body (plan 3.1); an unknown squad is refused.
  expect((await post('/api/workspaces', { name: uniq('squadded'), squadId: 'nope' })).status).toBe(400);
  expect((await (await post('/api/workspaces', { name: uniq('squadded'), squadId: made.id })).json()).squadId).toBe(made.id);
  expect((await postRaw(`/api/workspaces/squad`, { ws }, 'PATCH')).status).toBe(204);
  expect((await postRaw(`/api/workspaces/squad`, { ws, squadId: made.id }, 'PATCH')).status).toBe(204);
  expect((await postRaw(`/api/workspaces/squad`, { ws, squadId: 'nope' }, 'PATCH')).status).toBe(400);
  // PATCH /api/workspaces/members: the per-workspace overrides of the squad members' disabled flags.
  // Shape-checked only (an id need not name a current member): a bad id or word is a 400, an absent
  // map clears, and the workspace summary carries what was saved.
  expect((await postRaw(`/api/workspaces/members`, { ws, members: { coder: 'on', 'git-ops': 'off' } }, 'PATCH')).status).toBe(204);
  expect((await (await get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).memberOverrides).toEqual({ coder: 'on', 'git-ops': 'off' });
  expect((await postRaw(`/api/workspaces/members`, { ws, members: { coder: 'maybe' } }, 'PATCH')).status).toBe(400);
  expect((await postRaw(`/api/workspaces/members`, { ws, members: { 'Bad!id': 'on' } }, 'PATCH')).status).toBe(400);
  expect((await postRaw(`/api/workspaces/members`, { ws, members: ['on'] }, 'PATCH')).status).toBe(400);
  expect((await postRaw(`/api/workspaces/members`, { ws }, 'PATCH')).status).toBe(204); // an absent map clears
  expect((await (await get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).memberOverrides).toBeUndefined();

  // The probe answers with the per-model results of the input it got (nothing listens on port 1: refused, but the route answered).
  const probe = await (await post('/api/connections/probe', { name: 'dead', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', model: 'm' })).json();
  expect(probe.ok).toBe(false);
  expect(probe.results).toEqual([{ model: 'm', ok: false, error: expect.any(String) }]);
  expect((await post('/api/connections/probe', { ws: 'nope' })).status).toBe(400); // the {ws} status probe needs a real workspace

  // The removed ceiling route stays removed, and a route answers only its own method.
  expect((await post('/api/workspaces/ceiling', { ws, ceiling: 5 })).status).toBe(404);
  expect((await get('/api/squads/create')).status).toBe(404);
  expect((await get('/api/say')).status).toBe(404);
  expect((await postRaw('/api/workspaces', { name: 'x' }, 'DELETE')).status).toBe(404);
  expect((await postRaw('/api/workspaces', {}, 'PATCH')).status).toBe(404);
});

test('POST and PATCH take only our own origin and content type; local-data GETs take only our own page', async () => {
  const ws = (await (await post('/api/workspaces', { name: uniq('origin') })).json()).id;
  expect((await post('/api/say', { ws, text: 'hi' }, FOREIGN)).status).toBe(403);
  expect((await fetch(`${URL}/api/say`, { method: 'POST', headers: { origin: URL, 'content-type': 'text/plain' }, body: 'hi' })).status).toBe(403);
  expect((await post('/api/say', { ws, text: 'say hi' })).status).toBe(204);
  expect((await postRaw('/api/workspaces/squad', { ws }, 'PATCH', FOREIGN)).status).toBe(403);
  expect((await postRaw('/api/workspaces/squad', { ws }, 'PATCH')).status).toBe(204);
  // GETs that read local data keep the ownPage rule: a foreign Origin header reads as a foreign page and gets a 404.
  expect((await get('/api/connections')).status).toBe(200);
  expect((await get('/api/connections', FOREIGN)).status).toBe(404);
  expect((await get(`/api/pins?ws=${ws}`)).status).toBe(200);
  expect((await get(`/api/pins?ws=${ws}`, FOREIGN)).status).toBe(404);
});
