// The workspace cost ceiling: how the env value is read, and that a restart does not repeat the 80% warning.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-ceiling-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data');
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_PLAYWRIGHT = '0';
process.env.JARVIS_WORKSPACE_COST_CEILING_USD = '50$'; // a typo: the default 50 must apply, not "off"
const { addWorkspace, loadWorkspaces, workspaces, ARBITER, parseCeiling } = await import('../src/agents.ts');

const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

test('parseCeiling: 0 turns it off, a value that is not a number >= 0 falls back to 50', () => {
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  try {
    assert.deepEqual([undefined, '0', '75', '12.5'].map(parseCeiling), [50, 0, 75, 12.5]);
    assert.equal(warned, 0);
    assert.deepEqual(['50$', '', '  ', '-1', 'Infinity', 'abc'].map(parseCeiling), [50, 50, 50, 50, 50, 50]);
    assert.equal(warned, 6);
  } finally { console.warn = warn; }
});

test('the invalid env value of this process leaves the ceiling at 50: a spawn above it is refused', async () => {
  const w = addWorkspace('invalid');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } }) + line({ type: 'result', agentId: 'old', costUsd: 51 }));
  workspaces.clear();
  loadWorkspaces();
  const v = workspaces.get(w.meta.id)!;
  v.sendToAgent(ARBITER, 'tool mcp__jarvis__spawn_agent {"name":"late","task":"say hi"}\nresult', 'system');
  await until(() => events().some((e) => e.type === 'text' && /workspace cost ceiling reached: \$51\.00 spent, ceiling \$50/.test(e.text)));
  assert.equal(events().some((e) => e.type === 'spawned' && e.agent.name === 'late'), false);
});

test('after a restart with the total already over 80% the first result does not warn again', async () => {
  const w = addWorkspace('restart');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } }) + line({ type: 'result', agentId: 'old', costUsd: 45 }));
  workspaces.clear();
  loadWorkspaces();
  const v = workspaces.get(w.meta.id)!;
  assert.equal(v.summary().costUsd, 45);
  v.tellArbiter('say hi');
  await until(() => events().some((e) => e.type === 'result' && e.agentId === ARBITER));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(events().filter((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text)).length, 0);
});

test('a refused new-item pipeline spawn leaves no worktree and no branch, also after repeated resumes', async () => {
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  const spec = join(tmp, 'flow.yaml');
  writeFileSync(spec, 'pipeline: flow\nversion: 1\nsource: {kind: list, items: [{id: i1, title: Alpha}]}\ngoal: {done: all}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: wa}\n    prompt: say a\n    on: {verified: done}\n');
  const w = addWorkspace('orphan', repo);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } }) + line({ type: 'result', agentId: 'old', costUsd: 51 }));
  workspaces.clear();
  loadWorkspaces();
  const v = workspaces.get(w.meta.id)!;
  const tool = async (call: string) => { const n = events().length; v.sendToAgent(ARBITER, `tool mcp__jarvis__${call}\nresult`, 'system'); await until(() => events().slice(n).some((e) => e.type === 'result' && e.agentId === ARBITER)); };
  const clean = () => {
    assert.equal(g('branch', '--list', 'hatari/*').split('\n').map((b) => b.replace(/^[* ]+/, '')).filter((b) => b !== 'hatari/flow-fixes').length, 0);
    assert.equal(g('worktree', 'list').split('\n').length, 1);
  };
  await tool(`pipeline_start ${JSON.stringify({ spec })}`);
  await until(() => events().some((e) => e.type === 'text' && /could not start item i1: workspace cost ceiling reached/.test(e.text)));
  clean();
  await tool('pipeline_start {"pid":"flow","resume":true}'); // still at the ceiling: refused again, still no orphan, so a later start finds the original slug free
  clean();
});

test('the 80% warning is not lost while the arbiter is stopped: no warning then, exactly one after it runs again', async () => {
  const w = addWorkspace('stoppedarb');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const warnings = () => events().filter((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text)).length;
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } }));
  workspaces.clear();
  loadWorkspaces();
  const v = workspaces.get(w.meta.id)!;
  v.tellArbiter('say hi');
  await until(() => events().some((e) => e.type === 'result' && e.agentId === ARBITER));
  v.stopAgent(ARBITER);
  v.sendToAgent('old', 'cost 45\nsay big', 'system'); // 90% of 50, with the arbiter stopped
  await until(() => events().some((e) => e.type === 'result' && e.agentId === 'old'));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(warnings(), 0);
  for (const t of ['say again', 'say more']) {
    const n = events().filter((e) => e.type === 'result' && e.agentId === ARBITER).length;
    v.tellArbiter(t);
    await until(() => events().filter((e) => e.type === 'result' && e.agentId === ARBITER).length > n);
  }
  assert.equal(warnings(), 1);
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
