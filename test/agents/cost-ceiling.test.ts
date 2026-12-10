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
const { addWorkspace, loadWorkspaces, workspaces, ARBITER, parseCeiling, ceilingInput, setWorkspaceCeiling } = await import('../../src/agents/agents.ts');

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

const logOf = (id: string) => join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl');
const eventsOf = (id: string): any[] => readFileSync(logOf(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const oldAgent = (id: string, usd = 0) => `${JSON.stringify({ at: 1, type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } })}\n${usd ? JSON.stringify({ at: 1, type: 'result', agentId: 'old', costUsd: usd }) + '\n' : ''}`;
const reload = (id: string) => { workspaces.clear(); loadWorkspaces(); return workspaces.get(id)!; };

test('ceilingInput: empty is the default, 0 is off, a number >= 0 is kept, anything else is an error', () => {
  assert.deepEqual([undefined, null, '', '  '].map(ceilingInput), [undefined, undefined, undefined, undefined]);
  assert.deepEqual([0, '0', 12.5, '7'].map(ceilingInput), [0, 0, 12.5, 7]);
  for (const bad of ['abc', '-1', -1, NaN, Infinity, '1e999', {}, true]) assert.throws(() => ceilingInput(bad), /ceiling: Must be a number >= 0 \(0 = no ceiling\); leave empty for the default\.$/);
});

test('a ceiling given at creation is logged, survives a restart, and falls back to the default when cleared', () => {
  assert.equal(addWorkspace('plain').summary().ceiling, 50); // no value: the default
  assert.throws(() => addWorkspace('bad', undefined, {}, undefined, undefined, undefined, 'x'), /ceiling: Must be a number >= 0/);
  assert.equal([...workspaces.values()].some((w) => w.meta.name === 'bad'), false); // refused before anything exists
  const w = addWorkspace('own', undefined, {}, undefined, undefined, undefined, 7);
  assert.deepEqual([w.summary().ceilingUsd, w.summary().ceiling], [7, 7]);
  assert.deepEqual(eventsOf(w.meta.id).filter((e) => e.type === 'ceiling').map((e) => e.usd), [7]);
  const v = reload(w.meta.id);
  assert.deepEqual([v.summary().ceilingUsd, v.summary().ceiling], [7, 7]);
  setWorkspaceCeiling(w.meta.id, 0);
  assert.equal(reload(w.meta.id).summary().ceiling, 0); // 0 survives too: off, not unset
  setWorkspaceCeiling(w.meta.id, '');
  assert.deepEqual([workspaces.get(w.meta.id)!.summary().ceilingUsd, workspaces.get(w.meta.id)!.summary().ceiling], [null, 50]);
  assert.deepEqual(eventsOf(w.meta.id).filter((e) => e.type === 'ceiling').map((e) => e.usd), [7, 0, null]);
  assert.equal(reload(w.meta.id).summary().ceiling, 50);
});

test('a changed ceiling takes effect at the next spawn check without a restart', async () => {
  const w = addWorkspace('change', undefined, {}, undefined, undefined, undefined, 20);
  appendFileSync(logOf(w.meta.id), oldAgent('old', 30));
  const v = reload(w.meta.id);
  const spawn = async (name: string) => { const n = eventsOf(w.meta.id).length; v.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: 'say hi' })}\nresult`, 'system'); await until(() => eventsOf(w.meta.id).slice(n).some((e) => e.type === 'result' && e.agentId === ARBITER)); };
  await spawn('refused');
  assert.equal(eventsOf(w.meta.id).some((e) => e.type === 'spawned' && e.agent.name === 'refused'), false);
  assert.ok(eventsOf(w.meta.id).some((e) => e.type === 'text' && /ceiling \$20 \(set for this workspace\).*right-click the workspace tab.*No restart is needed/.test(e.text)));
  setWorkspaceCeiling(w.meta.id, 100);
  await spawn('allowed');
  assert.equal(eventsOf(w.meta.id).some((e) => e.type === 'spawned' && e.agent.name === 'allowed'), true);
});

test('lowering the total below 80% by a new ceiling re-arms the warning', async () => {
  const w = addWorkspace('rearm');
  appendFileSync(logOf(w.meta.id), oldAgent('old'));
  const v = reload(w.meta.id);
  const warnings = () => eventsOf(w.meta.id).filter((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text));
  const run = async (task: string) => { const n = eventsOf(w.meta.id).filter((e) => e.type === 'result' && e.agentId === 'old').length; v.sendToAgent('old', task, 'system'); await until(() => eventsOf(w.meta.id).filter((e) => e.type === 'result' && e.agentId === 'old').length > n); await new Promise((r) => setTimeout(r, 200)); };
  await run('cost 45\nsay a'); // 90% of the default 50
  assert.equal(warnings().length, 1);
  setWorkspaceCeiling(w.meta.id, 100); // 45% now
  await run('cost 85\nsay b'); // 85% of 100
  assert.equal(warnings().length, 2);
  assert.match(warnings()[1].text, /^\[workspace cost \$85\.00, 85% of the \$100 ceiling\]/);
  await run('cost 90\nsay c');
  assert.equal(warnings().length, 2); // still one per crossing
});

test('the warning floors the percent like the tab badge: 84.9% is told as 84%', async () => {
  const w = addWorkspace('floor', undefined, {}, undefined, undefined, undefined, 100);
  appendFileSync(logOf(w.meta.id), oldAgent('old'));
  const v = reload(w.meta.id);
  v.sendToAgent('old', 'cost 84.9\nsay a', 'system');
  await until(() => eventsOf(w.meta.id).some((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text)));
  assert.match(eventsOf(w.meta.id).find((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text)).text, /^\[workspace cost \$84\.90, 84% of the \$100 ceiling\]/);
});

test('create_workspace takes an optional ceiling; without it the new workspace has none of its own', async () => {
  const w = addWorkspace('maker');
  const v = reload(w.meta.id);
  const make = async (name: string, extra: object) => { const n = eventsOf(w.meta.id).length; v.sendToAgent(ARBITER, `tool mcp__jarvis__create_workspace ${JSON.stringify({ name, task: 't', ...extra })}\nresult`, 'system'); await until(() => eventsOf(w.meta.id).slice(n).some((e) => e.type === 'result' && e.agentId === ARBITER)); return [...workspaces.values()].find((x) => x.meta.name === name)!; };
  assert.deepEqual([(await make('child capped', { ceiling: 9 })).summary().ceilingUsd, (await make('child plain', {})).summary().ceilingUsd], [9, null]);
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
