// A logist's entry outlives its worktree: a cleanup agent deleted the worktrees and branches of 7 idle git-ops
// logists (23-12-2026) and every later send died on needWorkdir's "has no workdir" error. A send now heals the
// entry instead: a respawn makes a fresh worktree and branch from the same path a fresh spawn takes, and the
// reuse path of a live entry (which never runs spawnLogist) heals the same way in needWorkdir. A branch that
// survived the deleted folder is checked out again, its committed work kept; a stale git registration of the
// missing path is re-registered with -f, git's own override for it. No other agent's data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-logist-heal-'));
process.env.XDG_DATA_HOME = join(tmp, 'data');
process.env.XDG_CONFIG_HOME = join(tmp, 'cfg');
process.env.GIT_CONFIG_GLOBAL = '/dev/null'; // no user hooks or signing
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const repo = join(tmp, 'repo');
mkdirSync(repo);
git(repo, 'init', '-q');
git(repo, 'config', 'user.name', 'T');
git(repo, 'config', 'user.email', 't@t');
writeFileSync(join(repo, 'f'), 'v1\n');
git(repo, 'add', 'f');
git(repo, 'commit', '-qm', 'init');

const gitops = { id: 'gitops', description: 'the gitops logist', model: 'haiku', scope: 'workspace' };
writeSquadsFile(data, { squads: [testSquad({ id: 'h', logists: [gitops] })] });

const { addWorkspace, logists, logistClock } = await import('../../src/agents/agents.ts');
const { resolveSquad } = await import('../../src/agents/squads.ts');

const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const agentOf = (ws: string, id: string) => events(ws).flatMap((e) => e.type === 'spawned' && e.agent.id === id ? [e.agent] : [])[0];
const status = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const stopGitops = (wsId: string) => logists.requestStop('h', resolveSquad('h')!.logists!.find((x) => x.id === 'gitops')!, wsId);

test('a send to a stopped logist whose worktree and branch were deleted respawns over a fresh worktree', async () => {
  let now = Date.now();
  logistClock.now = () => now;
  const w = addWorkspace('heal respawn', repo, {}, undefined, undefined, undefined, undefined, 'h');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say first"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('first'), 'the logist said first');
  await wait(() => (status(w.meta.id, 'gitops') ?? 'idle') === 'idle', 'the turn ended');
  const old = agentOf(w.meta.id, 'gitops').cwd;
  assert.ok(existsSync(old), 'the worktree exists');
  now += 61_000; // past the 1-minute TTL of the test squads file
  assert.deepEqual(logists.sweep().map((e: any) => e.logistId), ['gitops']);
  await wait(() => status(w.meta.id, 'gitops') === 'stopped', 'the idle sweep stopped the session');
  // The incident of 23-12-2026: a cleanup agent deleted an idle logist's worktree and its branch.
  rmSync(old, { recursive: true, force: true });
  git(repo, 'worktree', 'prune');
  git(repo, 'branch', '-D', `jarvis/${basename(old)}`);
  assert.ok(!existsSync(old), 'the worktree and its branch are gone');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say second"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('second'), 'the logist answered over a healed workdir');
  const healed = logists.byAgent('gitops', w.meta.id)!.worktree!;
  assert.ok(existsSync(healed), 'the registry entry points at a dir that exists on disk');
  assert.ok(git(repo, 'rev-parse', '--verify', `refs/heads/jarvis/${basename(healed)}`).length > 0, 'the fresh branch exists');
  logistClock.now = () => Date.now();
  stopGitops(w.meta.id);
});

test('a send to a live logist whose worktree was deleted under it heals the entry and keeps the surviving branch', async () => {
  const w = addWorkspace('heal reuse', repo, {}, undefined, undefined, undefined, undefined, 'h');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say one"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('one'), 'the logist said one');
  const cwd = agentOf(w.meta.id, 'gitops').cwd;
  // Committed work on the logist's branch, then the folder is deleted: the branch survives, the registration goes stale.
  writeFileSync(join(cwd, 'kept.txt'), 'work\n');
  git(cwd, 'add', 'kept.txt');
  git(cwd, 'commit', '-qm', 'logist work');
  rmSync(cwd, { recursive: true, force: true });
  assert.ok(!existsSync(cwd), 'the worktree folder is gone');
  // The reuse path of a live entry never runs spawnLogist: the heal must come from the send's own workdir check.
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say two"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('two'), 'the logist answered over a healed workdir');
  assert.ok(existsSync(cwd), 'the worktree was recreated at the same path');
  assert.ok(existsSync(join(cwd, 'kept.txt')), 'the surviving branch was checked out again, its committed work kept');
  assert.equal(logists.byAgent('gitops', w.meta.id)!.worktree, cwd, 'the registry entry still names the worktree');
  stopGitops(w.meta.id);
});
