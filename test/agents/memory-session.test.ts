// Tiered memory wired into sessions: the settings object carries each agent's auto-memory dir (workspace tier for
// the arbiter, project tier for a repo agent, a shared task folder per slug, inherited by sub-agents). Fake SDK, no API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-memory-session-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, ARBITER } = await import('../../src/agents/agents.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const settingsText = (id: string, agent: string) => log(id).filter((e) => e.type === 'text' && e.agentId === agent).map((e) => e.text as string).find((t) => t.startsWith('settings='));
const until = async (f: () => boolean, n = 400) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
const settingsOf = async (id: string, agent: string) => {
  await until(() => settingsText(id, agent) !== undefined);
  return JSON.parse(settingsText(id, agent)!.slice('settings='.length));
};
const spawnedId = async (id: string, name: string) => {
  await until(() => log(id).some((e) => e.type === 'spawned' && e.agent.name === name));
  return log(id).filter((e) => e.type === 'spawned' && e.agent.name === name).at(-1)!.agent.id as string;
};
const spawnLine = (name: string, opts: Record<string, unknown> = {}) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: 'option settings', ...opts })}`;
const gitRepo = () => {
  const repo = mkdtempSync(join(tmp, 'memrepo-'));
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-q', '-m', 'x']);
  return repo;
};

test('the arbiter session settings carry the workspace memory tier', async () => {
  const w = addWorkspace('mem ws'), id = w.meta.id;
  w.tellArbiter('option settings');
  const s = await settingsOf(id, ARBITER);
  assert.equal(s.autoMemoryEnabled, true);
  assert.ok(s.autoMemoryDirectory.endsWith(join('workspaces', id, 'memory')), s.autoMemoryDirectory);
});

test('an agent spawned with a repo gets the project memory tier, not the workspace one', async () => {
  const repo = gitRepo();
  const w = addWorkspace('mem repo'), id = w.meta.id;
  w.tellArbiter(spawnLine('r1', { repo }));
  const r1 = await spawnedId(id, 'r1');
  const s = await settingsOf(id, r1);
  assert.equal(s.autoMemoryEnabled, true);
  assert.match(s.autoMemoryDirectory, /memory\/projects\/[a-z0-9-]+-[0-9a-f]{8}$/, s.autoMemoryDirectory);
  assert.ok(!s.autoMemoryDirectory.includes(id), 'the workspace id stays out of the project tier');
});

test('agents with the same task slug share one task memory folder, a different slug gets its own', async () => {
  const w = addWorkspace('mem share'), id = w.meta.id;
  w.tellArbiter([spawnLine('t1', { memoryTask: 'share-me' }), spawnLine('t2', { memoryTask: 'share-me' }), spawnLine('t3', { memoryTask: 'solo' })].join('\n'));
  const [a, b, c] = await Promise.all([settingsOf(id, await spawnedId(id, 't1')), settingsOf(id, await spawnedId(id, 't2')), settingsOf(id, await spawnedId(id, 't3'))]);
  assert.equal(a.autoMemoryDirectory, b.autoMemoryDirectory, 'the same slug is the same folder');
  assert.ok(a.autoMemoryDirectory.endsWith(join('memory-tasks', 'share-me')), a.autoMemoryDirectory);
  assert.ok(c.autoMemoryDirectory.endsWith(join('memory-tasks', 'solo')), c.autoMemoryDirectory);
  assert.notEqual(a.autoMemoryDirectory, c.autoMemoryDirectory);
});

test('sub-agents inherit the parent task slug; a memoryTask on a sub-agent spawn is refused', async () => {
  const w = addWorkspace('mem inherit'), id = w.meta.id;
  const task = [spawnLine('sub1'), spawnLine('sub2', { memoryTask: 'beta' }), 'option settings'].join('\n');
  w.tellArbiter(spawnLine('lead', { lead: true, memoryTask: 'alpha', task }));
  const lead = await spawnedId(id, 'lead');
  const sub1 = await spawnedId(id, 'sub1');
  const sub2 = await spawnedId(id, 'sub2');
  const [ls, s1, s2] = await Promise.all([settingsOf(id, lead), settingsOf(id, sub1), settingsOf(id, sub2)]);
  for (const [who, s] of [['lead', ls], ['sub1', s1], ['sub2', s2]] as const) {
    assert.ok(s.autoMemoryDirectory.endsWith(join('memory-tasks', 'alpha')), `${who} inherits the parent slug: ${s.autoMemoryDirectory}`);
  }
  assert.ok(!s2.autoMemoryDirectory.includes('beta'), 'the sub-agent spawn cannot override the slug; the parent decides');
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
