// The arbiter's connection comes from its squad (plan 3.4): squad.arbiter.connection, absent = the Anthropic login,
// never the workspace's own connection choice. Role agents keep their own path: role.connection, else the workspace's
// own choice, else the squad arbiter's.
// A squad change that flips the arbiter's connection key restarts the session, and the restart note names the connection.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadarb-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadarb-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// One gateway connection the squads point the arbiter (and one role) at, and the login catalog covering the
// models the plain squad names under no connection (its arbiter and the 'seek' role).
mkdirSync(join(process.env.XDG_CONFIG_HOME, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [
  { id: 'gw', name: 'Gateway', baseUrl: 'https://gw.example.com', apiKey: 'sk-test-gw-1234567890', harness: 'claude-code', models: [{ id: 'qwen3-max', capabilities: { vision: false, websearch: true } }] },
], login: { models: [
  { id: 'qwen3-max', capabilities: { vision: false, websearch: true } },
  { id: 'haiku', capabilities: { vision: true, websearch: true } },
] } }));
const GW_KEY = 'gw|https://gw.example.com';

// ongw: the arbiter runs on the Gateway. plain: no arbiter.connection, the login. Roles: one through the Gateway, one without a connection.
const roles = () => [
  { id: 'coder', description: 'writes code through the gateway', connection: 'gw', model: 'qwen3-max' },
  { id: 'seek', description: 'mechanical lookups', model: 'haiku' },
];
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'ongw', name: 'On gateway', arbiter: { connection: 'gw', model: 'qwen3-max' }, roles: roles() }),
    testSquad({ id: 'plain', name: 'Plain', arbiter: { model: 'qwen3-max' }, roles: roles() }),
  ],
});

const { addWorkspace, setWorkspaceSquad } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const sessionKeys = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.connection);
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, name: string, connectionId?: string) => addWorkspace(name, undefined, {}, undefined, undefined, connectionId, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const spawnKey = async (ws: string, w: { tellArbiter: (t: string) => void }, role: string, name: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, role, task: 'say done' })}`);
  for (let i = 0; i < 200; i++) {
    const a = spawned(ws, name);
    if (a && sessionKeys(ws, a.id).length) return sessionKeys(ws, a.id)[0];
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`agent ${name} never started a session`);
};

test('the arbiter runs on its squad arbiter.connection; a squad without it keeps the login', async () => {
  const w = ws9('ongw', 'arbiter on gateway');
  tell(w, 'say hi');
  await wait(() => sessionKeys(w.meta.id, 'arbiter').length > 0, 'the arbiter session started');
  assert.equal(sessionKeys(w.meta.id, 'arbiter')[0], GW_KEY);
  const p = ws9('plain', 'arbiter on login', 'gw'); // the workspace's own choice must not reach the arbiter
  tell(p, 'say hi');
  await wait(() => sessionKeys(p.meta.id, 'arbiter').length > 0, 'the plain arbiter session started');
  assert.equal(sessionKeys(p.meta.id, 'arbiter')[0], '', 'no arbiter.connection means the Anthropic login');
});

test('role agents keep their own path: role.connection, a role without one runs on the login', async () => {
  const w = ws9('ongw', 'roles on gateway');
  assert.equal(await spawnKey(w.meta.id, w, 'coder', 'viagw'), GW_KEY); // the role's own connection
  assert.equal(await spawnKey(w.meta.id, w, 'seek', 'nologin'), ''); // a role without a connection runs on the login ('' = Anthropic login), as before
  const p = ws9('plain', 'roles workspace choice', 'gw');
  tell(p, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'viaws', task: 'say done' })}`);
  for (let i = 0; i < 200; i++) { // a role-less spawn falls to the workspace choice, unchanged
    const a = spawned(p.meta.id, 'viaws');
    if (a && sessionKeys(p.meta.id, a.id).length) { assert.equal(sessionKeys(p.meta.id, a.id)[0], GW_KEY); break; }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(spawned(p.meta.id, 'viaws') && sessionKeys(p.meta.id, spawned(p.meta.id, 'viaws').id).length, 'the role-less spawn started a session');
});

test('a squad change that flips the arbiter connection key restarts the session, the note names the connection', async () => {
  const w = ws9('plain', 'arbiter switch', 'gw');
  tell(w, 'say hi');
  await wait(() => sessionKeys(w.meta.id, 'arbiter').length > 0, 'the first arbiter session started');
  assert.equal(sessionKeys(w.meta.id, 'arbiter')[0], '');
  await setWorkspaceSquad(w.meta.id, 'ongw');
  assert.ok(texts(w.meta.id, 'arbiter').some((t) => t.includes('Squad is now "On gateway"; the arbiter runs on Gateway.')), 'the note names the gateway');
  const dropped = events(w.meta.id).filter((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId === undefined);
  assert.ok(dropped.length > 0, 'the old session id was dropped by the restart');
  tell(w, 'say hi again');
  await wait(() => sessionKeys(w.meta.id, 'arbiter').length > 1, 'the arbiter started a new session');
  assert.equal(sessionKeys(w.meta.id, 'arbiter').at(-1), GW_KEY, 'the new session runs through the gateway');
  await setWorkspaceSquad(w.meta.id, 'plain');
  assert.ok(texts(w.meta.id, 'arbiter').some((t) => t.includes('Squad is now "Plain"; the arbiter runs on the Anthropic login.')), 'the note names the login');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
