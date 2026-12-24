// The spawn restart guard and the reworded limit notices: a spawn into the worktree of a running agent is
// refused with the owner named (the arbiter misread the old context alert as the agent already dead and spawned
// a successor into its worktree, twice in one day), an idle or stopped owner never blocks, and the context and
// cost alerts tell the parent the agent is still running and must be stopped before a restart.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-restart-guard-test-'));
process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-restart-guard-data-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-restart-guard-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;
writeSquadsFile(data, { squads: [testSquad({ roles: [] })] });

// A plain git repo the agents work in, as a workspace project would be.
const repo = join(tmp, 'repo');
mkdirSync(repo);
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
git(repo, 'init', '-q');
git(repo, 'config', 'user.name', 'T');
git(repo, 'config', 'user.email', 't@t');
writeFileSync(join(repo, 'f'), 'v1\n');
git(repo, 'add', 'f');
git(repo, 'commit', '-qm', 'init');

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const status = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const routed = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter').map((e) => e.text as string);
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const spawnTool = (name: string, task: string, repoArg?: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, ...(repoArg ? { repo: repoArg } : {}) })}`;
// Spawns and waits for the agent to appear, then for the status the test needs.
const grow = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, task: string, repoArg?: string, until?: 'running' | 'idle' | 'stopped') => {
  tell(w, spawnTool(name, task, repoArg));
  await wait(() => !!spawned(ws, name), `agent ${name} spawned`);
  const a = spawned(ws, name);
  if (until) await wait(() => status(ws, a.id) === until, `agent ${name} became ${until}`);
  return a;
};

test('a spawn into the worktree of a running agent is refused with the owner named', async () => {
  const w = addWorkspace('guard clash', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const ws = w.meta.id;
  const owner = await grow(ws, w, 'owner', 'sleep 60000\nsay never', repo, 'running');
  tell(w, `${spawnTool('succ', 'say done', owner.cwd)}\nresult`);
  await wait(() => texts(ws, 'arbiter').some((t) => t?.includes(`worktree ${owner.cwd} is owned by running agent ${owner.id} (owner); stop it first`)), 'the refusal reached the arbiter');
  assert.ok(!spawned(ws, 'succ'), 'nothing was spawned into the running owner\'s worktree');
  await w.stopAgent(owner.id);
  await wait(() => status(ws, owner.id) === 'stopped', 'the owner stopped');
});

test('a spawn after the owner went idle at a stopping point is allowed', async () => {
  const w = addWorkspace('guard idle', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const ws = w.meta.id;
  const owner = await grow(ws, w, 'calm', 'say calm done', repo, 'idle');
  const succ = await grow(ws, w, 'succ', 'say succ done', owner.cwd);
  assert.notEqual(succ.cwd, owner.cwd, 'the successor got a worktree of its own');
  await wait(() => texts(ws, succ.id).includes('succ done'), 'the successor ran');
});

test('a spawn after the owner stopped is allowed, session dead and all', async () => {
  const w = addWorkspace('guard stopped', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const ws = w.meta.id;
  // An uncommitted file keeps the worktree through the stop's cleanup.
  const owner = await grow(ws, w, 'gone', 'write kept.txt mine\nsay gone done', repo, 'idle');
  await w.stopAgent(owner.id);
  await wait(() => status(ws, owner.id) === 'stopped', 'the owner stopped');
  assert.ok(existsSync(owner.cwd), 'the dirty worktree survived the stop');
  const succ = await grow(ws, w, 'succ', 'say succ done', owner.cwd);
  assert.notEqual(succ.cwd, owner.cwd);
});

test('the context and cost alerts tell the parent the agent is still running and must be stopped first', async () => {
  const w = addWorkspace('guard alerts', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const ws = w.meta.id;
  const big = await grow(ws, w, 'big', 'usage 250000\ncost 11\nsay big done', repo, 'idle');
  const ctx = routed(ws).find((t) => /^\[agent \S+ context 250k tokens, over \d+k\]/.test(t));
  assert.ok(ctx, 'the context alert went out');
  assert.match(ctx, /The agent is still running and may self-compact or finish on its own\./);
  assert.match(ctx, /Do not spawn a replacement into its worktree/);
  assert.match(ctx, /wait for its stop report, then restart it \(a fresh session or a successor\)/);
  const cost = routed(ws).find((t) => /^\[agent \S+ cost \$11\.00, over \$10\]/.test(t));
  assert.ok(cost, 'the cost alert went out');
  assert.match(cost, /The agent is still running: do not spawn a replacement into its worktree\./);
  assert.match(cost, /send it a stop instruction, wait for its stop report, then restart it/);
  assert.equal(routed(ws).filter((t) => /context 250k/.test(t)).length, 1, 'the context alert fires once per session');
  assert.ok(texts(ws, big.id).includes('big done'), 'the agent finished its turn');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
