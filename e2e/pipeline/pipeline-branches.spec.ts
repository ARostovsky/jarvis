import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, post, say, tmp, uniq } from '../helpers.ts';

// A throwaway repo on main with a file `f`; the pipeline makes its worktrees under the e2e data dir.
function mainRepo() {
  const repo = tmp('prepo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 't'); // the server collects in this repo: it needs the identity from the repo, a CI host has none
  g('config', 'user.email', 't@t');
  writeFileSync(join(repo, 'f'), 'v1\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'init');
  return { repo, g };
}
const COMMIT = (file: string, content: string) => `bash echo ${content} > ${file} && git add ${file} && git -c user.name=t -c user.email=t@t commit -q -m "${file}"`;

// Two agent steps in the item worktree (the default workdir). `a` and `b` commit one file each, named after the item's slug.
const spec = (name: string, items: string[], extra = '', a = COMMIT('a-{{item.slug}}.txt', 'a'), b = COMMIT('b-{{item.slug}}.txt', 'b')) => {
  const file = join(tmp('pipeb'), `${name}.yaml`);
  const ind = (s: string) => `      ${s}`;
  writeFileSync(file, `pipeline: ${name}
version: 2
source: {kind: list, items: [${items.map((t, i) => `{id: i${i + 1}, title: ${t}}`).join(', ')}]}
goal: {done: all}
pool: ${extra.includes('pool:') ? extra.match(/pool: (\d+)/)![1] : 1}
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    prompt: |
${ind(a)}
${ind('say a done')}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb, role: coder}
    prompt: |
${ind(b)}
${ind('say b done')}
    on: {verified: done, failed: escalate}
`);
  return file;
};

const caller = (page: any, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, `tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const agentOf = (ws: string, pid: string, item: string) => {
  const log = events(ws);
  return ([...log].reverse().find((e) => (e.type === 'pipeline_moved' && e.pid === pid && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.pid === pid && e.item.id === item))?.agent) as string;
};
const spawnedAgent = (ws: string, id: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.id === id)?.agent;
const reported = (ws: string, id: string) => events(ws).some((e) => e.type === 'routed' && e.to === 'arbiter' && String(e.text).startsWith(`[agent ${id} finished`));
// Waits for the item's current step agent to report, then moves the item with verified.
async function step(call: ReturnType<typeof caller>, ws: string, pid: string, item: string, verdict = 'verified') {
  const id = agentOf(ws, pid, item);
  await expect.poll(() => reported(ws, id)).toBe(true);
  return call('pipeline_advance', { pipeline: pid, item, verdict, agent: id });
}
const quiet = (repo: string) => {
  for (const f of ['CHERRY_PICK_HEAD', 'REBASE_HEAD', 'MERGE_HEAD', 'rebase-merge', 'rebase-apply']) expect(existsSync(join(repo, '.git', f)), f).toBe(false);
};

test('two steps of an item share one worktree on hatari/<topic>; done items are collected into hatari/<pid>-fixes by cherry-pick, the next item starts from it, and no merge exists', async ({ page }) => {
  const { repo, g } = mainRepo();
  const ws = await createWs(page, uniq('pb'), { project: repo });
  const call = caller(page, ws);
  const main = g('rev-parse', 'main');
  expect(await call('pipeline_start', { spec: spec('flow', ['Alpha', 'Beta']) })).toContain('started flow');
  expect(g('rev-parse', 'hatari/flow-fixes')).toBe(main); // made from base at start

  const a1 = agentOf(ws, 'flow', 'i1'), wa = spawnedAgent(ws, a1);
  expect(wa.branch).toBe('hatari/alpha');
  expect(wa.sharedWorkdir).toBe(true);
  expect(wa.cwd).toContain('item-flow-alpha');
  expect(await step(call, ws, 'flow', 'i1')).toContain('i1 a -> b');
  const wb = spawnedAgent(ws, agentOf(ws, 'flow', 'i1'));
  expect(wb.cwd).toBe(wa.cwd); // the second step works in the same worktree, after the first
  expect(wb.id).not.toBe(wa.id);
  expect(await step(call, ws, 'flow', 'i1')).toContain('i1 b -> done');
  expect(g('log', '--format=%s', `${main}..hatari/flow-fixes`).split('\n').reverse()).toEqual(['a-alpha.txt', 'b-alpha.txt']);
  expect(g('log', '--format=%s', `${main}..hatari/alpha`).split('\n').reverse()).toEqual(['a-alpha.txt', 'b-alpha.txt']); // the item branch stays
  expect(existsSync(wa.cwd)).toBe(false); // a clean worktree goes when the item ends

  // The next item started from the fixes branch: its worktree has the first item's files.
  const wbeta = spawnedAgent(ws, agentOf(ws, 'flow', 'i2'));
  expect(wbeta.branch).toBe('hatari/beta');
  expect(readFileSync(join(wbeta.cwd, 'a-alpha.txt'), 'utf8')).toBe('a\n');
  expect(await step(call, ws, 'flow', 'i2')).toContain('i2 a -> b');
  expect(await step(call, ws, 'flow', 'i2')).toContain('pipeline flow finished: 2 done');
  expect(g('log', '--format=%s', `${main}..hatari/flow-fixes`).split('\n').reverse()).toEqual(['a-alpha.txt', 'b-alpha.txt', 'a-beta.txt', 'b-beta.txt']);

  expect(g('log', '--merges', '--format=%h', 'hatari/flow-fixes')).toBe('');
  expect(g('branch', '--list', 'jarvis/*')).toBe(''); // no jarvis/ branch for a pipeline agent
  expect(g('rev-parse', 'main')).toBe(main);
  expect(g('remote')).toBe('');
  expect(g('status', '--porcelain')).toBe('');
  quiet(repo);
});

test('a conflict while collecting aborts cleanly, leaves the fixes branch where it was, and escalates the item with its worktree kept', async ({ page }) => {
  const { repo, g } = mainRepo();
  const ws = await createWs(page, uniq('pbc'), { project: repo });
  const call = caller(page, ws);
  // Both items rewrite the one file `f` from the same start: pool 2 starts both from the fixes branch at base.
  const rewrite = COMMIT('f', '{{item.slug}}');
  const file = spec('clash', ['Alpha', 'Beta'], 'pool: 2', rewrite, COMMIT('g-{{item.slug}}.txt', 'g'));
  await call('pipeline_start', { spec: file });
  expect(await step(call, ws, 'clash', 'i1')).toContain('i1 a -> b');
  expect(await step(call, ws, 'clash', 'i2')).toContain('i2 a -> b');
  expect(await step(call, ws, 'clash', 'i1')).toContain('i1 b -> done'); // collected
  const fixes = g('rev-parse', 'hatari/clash-fixes');
  expect(g('show', 'hatari/clash-fixes:f')).toBe('alpha');
  const betaCwd = spawnedAgent(ws, agentOf(ws, 'clash', 'i2')).cwd;
  const out = await step(call, ws, 'clash', 'i2'); // beta's `f` conflicts with alpha's
  expect(out).toMatch(/ESCALATE: i2 b cherry-pick of hatari\/beta onto hatari\/clash-fixes stopped/);
  expect(g('rev-parse', 'hatari/clash-fixes')).toBe(fixes); // at its old commit
  expect(g('status', '--porcelain')).toBe('');
  quiet(repo);
  expect(g('log', '--merges', '--format=%h', 'hatari/clash-fixes')).toBe('');
  expect(g('rev-parse', 'main')).toBe(g('rev-list', '--max-parents=0', 'main')); // main still the first commit
  expect(g('remote')).toBe('');
  expect(execFileSync('git', ['-C', betaCwd, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(''); // the item worktree is intact
  expect(existsSync(betaCwd)).toBe(true); // an escalated item keeps its worktree
  expect(g('log', '--format=%s', 'main..hatari/beta')).toContain('f');
  expect(await call('pipeline_status', { pid: 'clash' })).toMatch(/done 1 of all.*escalated 1/s);
  expect(events(ws).filter((e) => e.type === 'pipeline_moved' && e.item === 'i2').at(-1).to).toBe('escalate');
});

test('a second run of the same spec (demo-2) gets its own branch names and worktrees', async ({ page }) => {
  const { repo, g } = mainRepo();
  const ws = await createWs(page, uniq('pbn'), { project: repo });
  const call = caller(page, ws);
  const file = spec('demo', ['Alpha']);
  await call('pipeline_start', { spec: file });
  await call('pipeline_start', { spec: file });
  const first = spawnedAgent(ws, agentOf(ws, 'demo', 'i1')), second = spawnedAgent(ws, agentOf(ws, 'demo-2', 'i1'));
  expect(first.branch).toBe('hatari/alpha');
  expect(second.branch).toBe('hatari/alpha-2');
  expect(first.cwd).not.toBe(second.cwd);
  expect(g('branch', '--list', 'hatari/*', '--format=%(refname:short)').split('\n').sort()).toEqual(['hatari/alpha', 'hatari/alpha-2', 'hatari/demo-2-fixes', 'hatari/demo-fixes']);
  expect(g('branch', '--list', 'jarvis/*')).toBe('');
});

test('deleting a step agent keeps the item worktree and its uncommitted files; archiving with the item in flight commits them to the item branch', async ({ page }) => {
  const { repo, g } = mainRepo();
  const ws = await createWs(page, uniq('pbd'), { project: repo });
  const call = caller(page, ws);
  const file = spec('keep', ['Alpha', 'Beta'], 'pool: 2', 'write unsaved.txt kept', 'say unused');
  await call('pipeline_start', { spec: file });
  const alpha = spawnedAgent(ws, agentOf(ws, 'keep', 'i1')), beta = spawnedAgent(ws, agentOf(ws, 'keep', 'i2'));
  for (const a of [alpha, beta]) await expect.poll(() => reported(ws, a.id)).toBe(true);
  expect(readFileSync(join(alpha.cwd, 'unsaved.txt'), 'utf8')).toBe('kept');

  expect((await post(page, '/api/delete', { ws, id: alpha.id })).ok()).toBe(true); // no dirty choice asked: the worktree is not the agent's
  expect(readFileSync(join(alpha.cwd, 'unsaved.txt'), 'utf8')).toBe('kept');
  expect(g('worktree', 'list', '--porcelain')).toContain(`worktree ${alpha.cwd.replace(/^\/private/, '')}`);

  const r = await post(page, '/api/workspaces/archive', { ws, commit: true });
  expect(r.ok(), await r.text()).toBe(true);
  expect(g('show', 'hatari/beta:unsaved.txt')).toBe('kept'); // beta's agent still stood for its worktree: committed on its branch
  expect(existsSync(beta.cwd)).toBe(false);
  expect(readFileSync(join(alpha.cwd, 'unsaved.txt'), 'utf8')).toBe('kept'); // alpha's agent is deleted: nothing took its worktree, which stays as it is
  expect(g('branch', '--list', 'jarvis/*')).toBe('');
});

test('a skipped item is rerun in the same pipeline on its own branch with a new worktree; a finished pipeline refuses', async ({ page }) => {
  const { repo, g } = mainRepo();
  const ws = await createWs(page, uniq('pbr'), { project: repo });
  const call = caller(page, ws);
  await call('pipeline_start', { spec: spec('rerun', ['Alpha', 'Beta'], 'pool: 2') });
  const first = agentOf(ws, 'rerun', 'i1'), oldCwd = spawnedAgent(ws, first).cwd;
  await expect.poll(() => reported(ws, first)).toBe(true);
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i1', verdict: 'failed', agent: first })).toContain('ESCALATE: i1 a');
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i1', resolve: 'skip' })).toContain('i1 a -> skip');
  expect(existsSync(oldCwd)).toBe(false); // the skip freed the clean worktree
  expect(g('rev-parse', '--verify', 'hatari/alpha')).toBeTruthy(); // the branch stays
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i1', resolve: 'skip' })).toContain('already skipped');
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i1', resolve: 'retry' })).toMatch(/i1 a -> a, agent /);
  const again = agentOf(ws, 'rerun', 'i1');
  expect(again).not.toBe(first);
  expect(spawnedAgent(ws, again).cwd).toBe(oldCwd); // a new worktree on the same branch, same folder
  expect(existsSync(oldCwd)).toBe(true);
  expect(execFileSync('git', ['-C', oldCwd, 'branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe('hatari/alpha');
  expect(await call('pipeline_status', { pid: 'rerun' })).toMatch(/done 0 of all, in progress 2/);
  expect(await step(call, ws, 'rerun', 'i1')).toContain('i1 a -> b');
  expect(await step(call, ws, 'rerun', 'i1')).toContain('i1 b -> done');
  expect(g('log', '--format=%s', 'hatari/rerun-fixes')).toContain('a-alpha.txt');
  expect(await step(call, ws, 'rerun', 'i2', 'failed')).toContain('ESCALATE: i2 a');
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i2', resolve: 'skip' })).toContain('pipeline rerun finished: 1 done, 1 skipped');
  expect(await call('pipeline_advance', { pipeline: 'rerun', item: 'i2', resolve: 'retry' })).toMatch(/pipeline rerun is done: a skipped item can be rerun only while the pipeline runs/);
});
