// The squads API and the per-workspace squad: /api/squads CRUD, PATCH /api/workspaces/squad, /api/connections/probe.
// Same pattern as runner-routes.test.ts: a probe port, a throwaway data and config home, the fake SDK.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const probe = createServer();
const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as any).port)));
probe.close();
const tmp = mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-squads-'));
Object.assign(process.env, { PORT: String(port), XDG_DATA_HOME: join(tmp, 'data'), XDG_CONFIG_HOME: join(tmp, 'config'), JARVIS_FAKE_SDK: resolve('e2e/fake-sdk.ts'), JARVIS_TMPGUARD: '0', JARVIS_STATUS_URL: 'http://127.0.0.1:1/' });
process.env.JARVIS_ENV_FILE ??= '/dev/null';
delete process.env.JARVIS_VOICE;
const { addWorkspace } = await import('../../src/agents/agents.ts');
await import('../../src/server/server.ts'); // listens on PORT at import
after(() => { setTimeout(() => process.exit(0), 100); });
const base = `http://127.0.0.1:${port}`, origin = base;
const json = { 'content-type': 'application/json', origin };
const call = (method: string, path: string, body?: object, headers: Record<string, string> = json) => fetch(base + path, { method, headers, body: body && JSON.stringify(body) });

test('GET /api/squads serves the whole store the boot created from the example', async () => {
  const r = await fetch(base + '/api/squads');
  assert.equal(r.status, 200);
  const store = await r.json();
  assert.equal(store.version, 1);
  assert.ok(store.squads.length >= 1, 'the example squad exists');
});

test('the squads CRUD commands answer; a delete a live workspace names is refused with its plain message', async () => {
  const roles = [{ id: 'r1', description: 'does things', model: 'haiku' }]; // a login role: an id of the boot-seeded catalog, or the write is refused
  const made = await (await call('POST', '/api/squads/create', { name: 'routes squad', roles })).json();
  assert.match(made.id, /^s-/);
  assert.equal((await call('POST', '/api/squads/create', { name: 'empty', roles: [] })).status, 400); // a command: refused by the handler, not by routing

  const renamed = await (await call('POST', '/api/squads/update', { id: made.id, name: 'routes squad 2', roles })).json();
  assert.equal(renamed.name, 'routes squad 2');
  assert.equal((await call('POST', '/api/squads/update', { id: 'nope', name: 'x', roles })).status, 400);

  assert.equal((await call('POST', '/api/squads/default', { id: made.id })).status, 204);

  // A live workspace on the squad blocks the delete; the refusal names it and says what to do.
  const ws = (await addWorkspace('squad routes')).meta.id;
  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws, squadId: made.id })).status, 204);
  const refused = await call('POST', '/api/squads/delete', { id: made.id });
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /squad routes\n.*Switch them to another squad first\./);

  // Back on the file's default (first squad now that the default was this one), the delete goes through.
  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws })).status, 204);
  assert.equal((await call('POST', '/api/squads/delete', { id: made.id })).status, 204);
  const list = await (await fetch(base + '/api/squads')).json();
  assert.ok(!list.squads.some((q: any) => q.id === made.id));
  assert.equal(list.defaultSquadId, undefined); // deleting the default clears the mark

  // The last squad never goes: every workspace needs one.
  for (const q of list.squads) assert.equal((await call('POST', '/api/squads/delete', { id: q.id })).status, 400);
});

test('PATCH /api/workspaces/squad switches the squad; GET /api/workspaces carries squad and arbiter model per workspace', async () => {
  const ws = (await addWorkspace('squad payload')).meta.id;
  const made = await (await call('POST', '/api/squads/create', { name: 'payload squad', roles: [{ id: 'r1', description: 'd', model: 'sonnet' }], arbiter: { model: 'opus' } })).json();
  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws: 'nope', squadId: made.id })).status, 400); // no such workspace
  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws, squadId: 'nope' })).status, 400); // validated by agents.ts
  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws, squadId: made.id }, { ...json, origin: 'http://evil.example' })).status, 403);

  assert.equal((await call('PATCH', '/api/workspaces/squad', { ws, squadId: made.id })).status, 204);
  const body = await (await fetch(base + '/api/workspaces')).json();
  assert.equal(body.arbiterModel, undefined); // the global fields are gone, the squad carries the model
  assert.equal(body.ceilingDefault, undefined);
  const w = body.workspaces.find((x: any) => x.id === ws);
  assert.equal(w.squadId, made.id);
  assert.equal(w.squadLabel, 'payload squad');
  assert.equal(w.arbiterModel, 'opus');
  await call('PATCH', '/api/workspaces/squad', { ws }); // back on the default, so the cleanup delete goes through
  assert.equal((await call('POST', '/api/squads/delete', { id: made.id })).status, 204);
});

test('/api/connections/probe probes one model of a stored connection or a full input', async () => {
  const stub = createServer((req, res) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: 'stubbed', usage: { input_tokens: 1, output_tokens: 1 } }))); });
  const stubPort = await new Promise<number>((r) => stub.listen(0, '127.0.0.1', () => r((stub.address() as any).port)));

  const r = await (await call('POST', '/api/connections/probe', { name: 'probe', baseUrl: `http://127.0.0.1:${stubPort}`, apiKey: 'k', model: 'some-model' })).json();
  assert.equal(r.ok, true);
  assert.equal(r.results[0].model, 'some-model');
  assert.equal(r.results[0].answered, 'stubbed');

  // A stored connection probed with just {id, model}: the stored base URL and key answer, no base URL needed in the body.
  const conn = await (await call('POST', '/api/connections/create', { name: 'stored probe', baseUrl: `http://127.0.0.1:${stubPort}`, apiKey: 'stored-k', models: [{ id: 'some-model', capabilities: {} }] })).json();
  const stored = await (await call('POST', '/api/connections/probe', { id: conn.id, model: 'some-model' })).json();
  assert.equal(stored.ok, true);
  assert.equal(stored.results[0].answered, 'stubbed');
  assert.equal((await call('POST', '/api/connections/probe', { id: 'nope', model: 'm' })).status, 400);
  stub.close();
});

test('POST /api/connections/probe {ws} runs one cheap call through the squad of that workspace', async () => {
  const health = await import('../../src/server/health.ts');
  const conn = await (await call('POST', '/api/connections/create', { name: 'probe squad conn', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', models: [{ id: 'm', capabilities: {} }] })).json();
  const squad = await (await call('POST', '/api/squads/create', { name: 'probe squad', roles: [{ id: 'searcher', description: 'd', model: 'm', connection: conn.id, base: 'searcher' }] })).json();
  const ws = (await addWorkspace('probe ws', undefined, {}, undefined, undefined, undefined, undefined, squad.id)).meta.id;
  const r = await (await call('POST', '/api/connections/probe', { ws })).json();
  assert.equal(r.ok, true);
  // The outcome lands like a real run, on the key of the connection the probe went through (the squad's searcher).
  const outcome = health.current.outcomes[`${conn.id}|http://127.0.0.1:1`]; // health.current is reassigned per publish: read it live
  assert.ok(outcome);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, undefined);
});

test('the workspace ceiling route is gone', async () => {
  assert.equal((await call('POST', '/api/workspaces/ceiling', { ws: 'x', ceiling: 1 })).status, 404);
});
