// The per-model thinking switch (connections.json model entry `thinking: false`): the session options of
// agents and the arbiter carry `thinking: {"type":"disabled"}` to the SDK, one mechanism for both
// (resetEntry resolves the effective model entry, connection models and the login catalog alike).
// Absent flag = the option stays out, the SDK default applies.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-think-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-think-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// c1: m1 has no thinking field (the default), m2 carries thinking:false. The login catalog covers alien
// (thinking:false) for the no-connection path plus sonnet for anything that falls back to the default model.
mkdirSync(join(process.env.XDG_CONFIG_HOME, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [
  { id: 'c1', name: 'C1', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [
    { id: 'm1', capabilities: { vision: false } },
    { id: 'm2', capabilities: { vision: false }, thinking: false },
  ] },
], login: { models: [
  { id: 'alien', capabilities: { vision: false }, thinking: false },
  { id: 'sonnet', capabilities: { vision: true } },
] } }));

const role = (over: Record<string, unknown> = {}) => ({ id: 's', description: 'the s role', ...over });
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'off', name: 'Off', arbiter: { connection: 'c1', model: 'm2' }, roles: [role({ connection: 'c1', model: 'm2' })] }),
    testSquad({ id: 'on', name: 'On', arbiter: { connection: 'c1', model: 'm1' }, roles: [role({ connection: 'c1', model: 'm1' })] }),
    testSquad({ id: 'loginoff', name: 'Login off', arbiter: { model: 'alien' }, roles: [role({ model: 'alien' })] }),
  ],
});

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, n: string) => addWorkspace(n, undefined, {}, undefined, undefined, undefined, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;

const spawnSay = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, task: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, role: 's', task })}`);
  await wait(() => texts(ws, (spawned(ws, name) ?? { id: '' }).id).some((t) => t.includes('done')), `agent ${name} said done`);
  return texts(ws, spawned(ws, name).id);
};

test('a model entry with thinking:false sends the session options thinking disabled, agents and arbiter alike', async () => {
  const w = ws9('off', 'thinking off');
  const lines = await spawnSay(w.meta.id, w, 'agent-off', 'option thinking\nsay done');
  assert.ok(lines.some((t) => t.includes('thinking={"type":"disabled"}')), 'the agent session options carry thinking disabled');
  tell(w, 'option thinking\nsay done');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.includes('thinking={"type":"disabled"}')), 'the arbiter options carry thinking disabled');
});

test('a model entry without the flag changes nothing: no thinking key in the options', async () => {
  const w = ws9('on', 'thinking on');
  const lines = await spawnSay(w.meta.id, w, 'agent-on', 'option thinking\nsay done');
  assert.ok(lines.some((t) => t.includes('thinking=undefined')), 'no thinking option without the flag');
  tell(w, 'option thinking\nsay done');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.includes('thinking=undefined')), 'the arbiter options carry no thinking key');
});

test('the login catalog entry applies the same way under no connection', async () => {
  const w = ws9('loginoff', 'thinking login off');
  const lines = await spawnSay(w.meta.id, w, 'agent-login', 'option thinking\nsay done');
  assert.ok(lines.some((t) => t.includes('thinking={"type":"disabled"}')), 'the login model entry disables thinking too');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
