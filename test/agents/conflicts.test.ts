// Early conflict check on throwaway git repos: clean pair, conflicting pair, branch against main, branch without commits, base choice, a missing ref. No server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseRef, conflictPaths, conflictsOf, laneLive } from '../../src/agents/conflicts.ts';

const root = mkdtempSync(join(tmpdir(), 'jarvis-conflicts-test-'));
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe', env }).trim();
let n = 0;

// A repo on main with files f and g; `commit(branch, file, text)` commits on a branch made from main's first commit, in a throwaway checkout of the repo.
function fixture() {
  const repo = join(root, `repo${++n}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'f'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'g'), 'g\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  const commit = (branch: string, file: string, text: string, from = 'main') => {
    const dir = join(root, `wt${++n}`);
    git(repo, 'worktree', 'add', '-q', '-b', branch, dir, from);
    writeFileSync(join(dir, file), text);
    git(dir, 'add', file);
    git(dir, 'commit', '-qm', `${branch}: ${file}`);
  };
  return { repo, commit };
}
const snapshot = (repo: string) => [git(repo, 'for-each-ref'), git(repo, 'status', '--porcelain'), git(repo, 'worktree', 'list')].join('\n');

test('branches that touch different files do not conflict', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'ONE\ntwo\nthree\n');
  commit('jarvis/b', 'g', 'changed\n');
  const before = snapshot(repo);
  assert.deepEqual(await conflictsOf(repo, 'jarvis/a', ['jarvis/a', 'jarvis/b']), []);
  assert.equal(snapshot(repo), before); // nothing changed
});

test('two branches that change the same lines conflict, with the path', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  commit('jarvis/b', 'f', 'one\nB\nthree\n');
  commit('jarvis/c', 'g', 'other\n');
  const before = snapshot(repo);
  assert.deepEqual(await conflictsOf(repo, 'jarvis/a', ['jarvis/b', 'jarvis/c']), [{ a: 'jarvis/a', b: 'jarvis/b', paths: ['f'] }]);
  assert.equal(snapshot(repo), before);
});

test('a branch that conflicts with a moved main is reported against main', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  writeFileSync(join(repo, 'f'), 'one\nMAIN\nthree\n');
  git(repo, 'commit', '-qam', 'main moves');
  assert.equal(await baseRef(repo), 'refs/heads/main');
  assert.deepEqual(await conflictsOf(repo, 'jarvis/a', []), [{ a: 'jarvis/a', b: 'refs/heads/main', paths: ['f'] }]);
});

test('origin/main is the base when there is one', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  const tip = git(repo, 'rev-parse', 'main');
  git(repo, 'update-ref', 'refs/remotes/origin/main', tip);
  git(repo, 'checkout', '-q', '-b', 'moved');
  writeFileSync(join(repo, 'f'), 'one\nREMOTE\nthree\n');
  git(repo, 'commit', '-qam', 'remote moves');
  git(repo, 'update-ref', 'refs/remotes/origin/main', git(repo, 'rev-parse', 'moved'));
  assert.equal(await baseRef(repo), 'refs/remotes/origin/main');
  assert.deepEqual(await (await conflictsOf(repo, 'jarvis/a', [])).map((c) => c.b), ['refs/remotes/origin/main']);
});

test('a branch without commits of its own is never checked, nor used as a partner', async () => {
  const { repo, commit } = fixture();
  git(repo, 'branch', 'jarvis/empty');
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  writeFileSync(join(repo, 'f'), 'one\nMAIN\nthree\n');
  git(repo, 'commit', '-qam', 'main moves');
  assert.deepEqual(await conflictsOf(repo, 'jarvis/empty', ['jarvis/a']), []);
  assert.deepEqual(await (await conflictsOf(repo, 'jarvis/a', ['jarvis/empty'])).map((c) => c.b), ['refs/heads/main']);
});

test('local main is the base when it already contains origin/main', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  git(repo, 'update-ref', 'refs/remotes/origin/main', git(repo, 'rev-parse', 'main'));
  writeFileSync(join(repo, 'f'), 'one\nMAIN\nthree\n');
  git(repo, 'commit', '-qam', 'unpushed merge');
  assert.equal(await baseRef(repo), 'refs/heads/main');
  assert.deepEqual(await (await conflictsOf(repo, 'jarvis/a', [])).map((c) => c.b), ['refs/heads/main']);
});

test('a ref git cannot merge is no conflict', async () => {
  const { repo, commit } = fixture();
  commit('jarvis/a', 'f', 'one\nA\nthree\n');
  assert.deepEqual(await conflictPaths(repo, 'jarvis/a', 'jarvis/missing'), []); // git exits 1 here too, with no tree id
  assert.deepEqual(await conflictsOf(repo, 'jarvis/a', ['jarvis/missing']), []);
});

test('laneLive: working lanes live, idle ones live only within the TTL, ttl 0 keeps every non-stopped lane', () => {
  const now = 1_000_000, ttl = 10;
  const age = (min: number) => now - min * 60_000;
  assert.equal(laneLive('running', undefined, ttl, now), true);
  assert.equal(laneLive('waiting', undefined, ttl, now), true);
  assert.equal(laneLive('idle', age(9), ttl, now), true); // fresh: a lane between turns
  assert.equal(laneLive('idle', age(10), ttl, now), false); // past the TTL: a dead lane
  assert.equal(laneLive('error', age(10), ttl, now), false);
  assert.equal(laneLive('stopped', age(9), ttl, now), false); // stopped never pairs
  assert.equal(laneLive('idle', undefined, ttl, now), false); // unknown age counts as stale
  // The knob off (0): the old watcher behavior, every non-stopped lane.
  for (const status of ['running', 'waiting', 'idle', 'error'] as const) assert.equal(laneLive(status, undefined, 0, now), true);
  assert.equal(laneLive('stopped', age(1000), 0, now), false);
});
