// A role-less spawn of a non-arbiter agent must resolve a working connection: its own connectionId, else the
// workspace's own choice, else the squad arbiter's connection, never the operator's personal login by accident.
// And a spawn, a logist spawn or a send that would start a session (the arbiter's own path included) whose
// resolved connection does not serve the model it would run is refused up front with a plain message, instead of
// dying on its first turn with a misleading model error. A path that resolves no connection runs under the
// Anthropic login, which serves the ids of its catalog record (the empty record of a fresh unit home stays
// lenient, the pre-catalog behavior). spawnAgent always has a model (the arbiter model, else
// ARBITER_MODEL), so the no-model case cannot occur; the guard checks it anyway.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-roleless-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-roleless-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// One gateway connection the squads point the arbiter at, and the login catalog limited to one id ('alien'):
// the login is a strict catalog in this file, so its refusal paths run.
mkdirSync(join(process.env.XDG_CONFIG_HOME, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [
  { id: 'gw', name: 'Gateway', baseUrl: 'https://gw.example.com', apiKey: 'sk-test-gw-1234567890', harness: 'claude-code', models: [{ id: 'qwen3-max', capabilities: { vision: false, websearch: true } }] },
], login: { models: [{ id: 'alien', capabilities: { vision: true, websearch: true } }] } }));
const GW_KEY = 'gw|https://gw.example.com';

// ongw: the arbiter runs on the Gateway, its model is one it serves; its logist 'ops' runs on it too.
// offrole: the arbiter is fine, its role names a model the Gateway does not serve (a hand edit: the squad file is
// plain data, re-read per call, so the boot validation does not see it). offmodel: the arbiter itself names the
// off-catalog model. offlog: the arbiter is fine, its logist names the off-catalog model. plain: no
// arbiter.connection, the login, which serves 'alien' of its catalog. offlogin: the arbiter is fine under the
// login too, its role names an id the login catalog does not list (the same hand edit under the login).
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'ongw', name: 'On gateway', arbiter: { connection: 'gw', model: 'qwen3-max' }, roles: [], logists: [{ id: 'ops', description: 'git housekeeping', connection: 'gw', model: 'qwen3-max', scope: 'workspace' }] }),
    testSquad({ id: 'offrole', name: 'Off-catalog role', arbiter: { connection: 'gw', model: 'qwen3-max' }, roles: [{ id: 'bad', description: 'off catalog', connection: 'gw', model: 'alien' }] }),
    testSquad({ id: 'offmodel', name: 'Off-catalog model', arbiter: { connection: 'gw', model: 'alien' }, roles: [] }),
    testSquad({ id: 'offlog', name: 'Off-catalog logist', arbiter: { connection: 'gw', model: 'qwen3-max' }, roles: [], logists: [{ id: 'badops', description: 'off catalog', connection: 'gw', model: 'alien', scope: 'workspace' }] }),
    testSquad({ id: 'plain', name: 'Plain', arbiter: { model: 'alien' }, roles: [] }),
    testSquad({ id: 'offlogin', name: 'Off-login model', arbiter: { model: 'alien' }, roles: [{ id: 'bad', description: 'off the login catalog', model: 'ghost' }] }),
  ],
});

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};
const sessionKeys = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.connection);
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, name: string) => addWorkspace(name, undefined, {}, undefined, undefined, undefined, undefined, squad);

test('a role-less spawn resolves the squad arbiter connection when the workspace has no own choice', async () => {
  const w = ws9('ongw', 'roleless on gateway');
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'viagw', task: 'say done' })}`);
  for (let i = 0; i < 200; i++) {
    const a = spawned(w.meta.id, 'viagw');
    if (a && sessionKeys(w.meta.id, a.id).length) { assert.equal(sessionKeys(w.meta.id, a.id)[0], GW_KEY); return; }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('agent viagw never started a session');
});

test('a spawn whose resolved connection does not serve its model is refused up front with a plain message', async () => {
  const w = ws9('offrole', 'role off catalog');
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'offcat', role: 'bad', task: 'say done' })}\nresult`);
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t?.includes('model "alien" which connection "Gateway" does not serve')), 'the refusal reached the arbiter');
  assert.ok(!spawned(w.meta.id, 'offcat'), 'nothing was spawned');
});

test('a spawn under the login runs when the catalog serves the model it would run', async () => {
  const w = ws9('plain', 'roleless on login');
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'nologin', task: 'say done' })}`);
  for (let i = 0; i < 200; i++) {
    const a = spawned(w.meta.id, 'nologin');
    if (a && sessionKeys(w.meta.id, a.id).length) { assert.equal(sessionKeys(w.meta.id, a.id)[0], ''); return; } // '' = the Anthropic login
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('agent nologin never started a session');
});

test('a spawn under the login whose model the catalog does not list is refused with the allowed ids', async () => {
  const w = ws9('offlogin', 'role off the login catalog');
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'nolog', role: 'bad', task: 'say done' })}\nresult`);
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t?.includes('model "ghost" which the Anthropic login does not serve. Allowed: one of the login model ids: alien.')), 'the refusal reached the arbiter');
  assert.ok(!spawned(w.meta.id, 'nolog'), 'nothing was spawned');
});

test('a send to an arbiter whose squad model its connection does not serve is refused with the same message', async () => {
  const w = ws9('offmodel', 'arbiter off catalog');
  await assert.rejects(async () => tell(w, 'say hi'), /model "alien" which connection "Gateway" does not serve/);
  assert.ok(!sessionKeys(w.meta.id, 'arbiter').length, 'no arbiter session started');
});

test('a logist spawn whose connection does not serve its model is refused before anything is made', async () => {
  const w = ws9('offlog', 'logist off catalog');
  tell(w, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'badops', message: 'say done' })}\nresult`);
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t?.includes('model "alien" which connection "Gateway" does not serve')), 'the logist refusal reached the arbiter');
  assert.ok(!spawned(w.meta.id, 'badops'), 'no logist agent was made');
});

test('a logist on a served model runs through its connection', async () => {
  const w = ws9('ongw', 'logist on gateway');
  tell(w, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'ops', message: 'say done' })}`);
  for (let i = 0; i < 200; i++) {
    const a = spawned(w.meta.id, 'ops');
    if (a && sessionKeys(w.meta.id, a.id).length) { assert.equal(sessionKeys(w.meta.id, a.id)[0], GW_KEY); return; }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('logist ops never started a session');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
