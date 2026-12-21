// The git steps of a pipeline on a throwaway repo: integration branch, collect by cherry-pick, conflict, branch names. No server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { branchTaken, collect, hasBranch, integrationBranch, prepareIntegration } from '../../src/pipeline/pipeline-git.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

const root = mkdtempSync(join(tmpdir(), 'jarvis-pipegit-test-'));
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe', env }).trim();
let n = 0;

// A repo on main, with a file `f` and `g`.
function fixture() {
  const repo = join(root, `repo${++n}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't'); // collect runs git with the process env: the identity comes from the repo, a CI host has none
  git(repo, 'config', 'user.email', 't@t');
  writeFileSync(join(repo, 'f'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'g'), 'g\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  // An item worktree on hatari/<topic>, started from the integration branch the way the server does.
  const item = (pid: string, topic: string, file: string, content: string) => {
    const dir = join(root, `wt${++n}`);
    git(repo, 'worktree', 'add', '-q', '-b', `hatari/${topic}`, dir, integrationBranch(pid));
    writeFileSync(join(dir, file), content);
    git(dir, 'add', file);
    git(dir, 'commit', '-qm', `${topic}: ${file}`);
    return dir;
  };
  return { repo, item };
}
const noHalfState = (repo: string) => {
  assert.equal(git(repo, 'status', '--porcelain'), '');
  const gitdir = join(repo, '.git');
  for (const f of ['CHERRY_PICK_HEAD', 'REBASE_HEAD', 'MERGE_HEAD', 'rebase-merge', 'rebase-apply']) assert.ok(!existsSync(join(gitdir, f)), f);
  assert.deepEqual(existsSync(join(gitdir, 'worktrees')) ? readdirSync(join(gitdir, 'worktrees')).filter((d) => d.startsWith('jarvis-collect')) : [], []); // the throwaway worktree is gone
};

test('prepareIntegration makes hatari/<pid>-fixes at base, keeps an existing one, and refuses a missing base', async () => {
  const { repo } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  assert.equal(git(repo, 'rev-parse', 'hatari/demo-fixes'), git(repo, 'rev-parse', 'main'));
  git(repo, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(repo, 'x'), 'x');
  git(repo, 'add', 'x');
  git(repo, 'commit', '-qm', 'x');
  prepareIntegration(repo, 'demo', 'side'); // exists: not moved
  assert.equal(git(repo, 'rev-parse', 'hatari/demo-fixes'), git(repo, 'rev-parse', 'main'));
  assert.throws(() => prepareIntegration(repo, 'other', 'nope'), /base branch "nope" does not exist/);
  assert.ok(!hasBranch(repo, 'hatari/other-fixes'));
});

test('two items collected in turn: the fixes branch has both commits, the second item started from the first, and no merge commit exists', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  const main = git(repo, 'rev-parse', 'main');
  const one = item('demo', 'one', 'a.txt', 'A\n');
  assert.deepEqual(await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main'), { ok: true, picked: 1 });
  assert.equal(git(repo, 'show', 'hatari/demo-fixes:a.txt'), 'A');
  const two = item('demo', 'two', 'b.txt', 'B\n'); // started from the fixes branch
  assert.equal(readFileSync(join(two, 'a.txt'), 'utf8'), 'A\n', 'the next item contains the earlier item');
  writeFileSync(join(two, 'c.txt'), 'C\n');
  git(two, 'add', 'c.txt');
  git(two, 'commit', '-qm', 'two: c.txt');
  assert.deepEqual(await collect(repo, 'hatari/two', 'hatari/demo-fixes', 'main'), { ok: true, picked: 2 });
  assert.deepEqual(git(repo, 'log', '--format=%s', `${main}..hatari/demo-fixes`).split('\n').reverse(), ['one: a.txt', 'two: b.txt', 'two: c.txt']);
  assert.equal(git(repo, 'log', '--merges', '--format=%h', 'hatari/demo-fixes'), '', 'git log --merges on the fixes branch');
  assert.equal(git(repo, 'rev-parse', 'main'), main, 'main untouched');
  assert.equal(git(repo, 'remote'), '');
  assert.ok(existsSync(one), 'the item worktree is not touched by collect');
  assert.deepEqual(await collect(repo, 'hatari/two', 'hatari/demo-fixes', 'main'), { ok: true, picked: 0, note: 'item done with no new commits on its branch: nothing collected' }); // again: nothing left to pick
  noHalfState(repo);
});

test('a conflicting item aborts cleanly: fixes branch unchanged, no half-applied state, item branch and worktree untouched', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  item('demo', 'one', 'f', 'one\nTWO FROM ONE\nthree\n');
  const w2 = item('demo', 'two', 'f', 'one\nTWO FROM TWO\nthree\n'); // both rewrite line 2, from the same start
  assert.equal((await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main')).ok, true);
  const fixes = git(repo, 'rev-parse', 'hatari/demo-fixes'), tip = git(repo, 'rev-parse', 'hatari/two');
  const r = await collect(repo, 'hatari/two', 'hatari/demo-fixes', 'main');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /cherry-pick of hatari\/two onto hatari\/demo-fixes stopped/);
  assert.equal(git(repo, 'rev-parse', 'hatari/demo-fixes'), fixes, 'fixes branch at its old commit');
  assert.equal(git(repo, 'rev-parse', 'hatari/two'), tip);
  assert.equal(git(w2, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'log', '--merges', '--format=%h', 'hatari/demo-fixes'), '');
  noHalfState(repo);
});

test('collect refuses a merge commit on the item branch and a fixes branch that is checked out', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  const w = item('demo', 'one', 'a.txt', 'A\n');
  git(repo, 'branch', 'other', 'main');
  writeFileSync(join(repo, 'o'), 'o');
  git(repo, 'checkout', '-q', 'other');
  git(repo, 'add', 'o');
  git(repo, 'commit', '-qm', 'o');
  git(repo, 'checkout', '-q', 'main');
  git(w, 'reset', '-q', '--hard', git(w, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-p', 'other', '-m', 'planted merge')); // the case of an agent that broke the rule, made without git merge
  const r = await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main');
  assert.match((r as { error: string }).error, /has a merge commit/);
  git(w, 'reset', '-q', '--hard', 'HEAD~1');
  git(repo, 'checkout', '-q', 'hatari/demo-fixes');
  assert.match((await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main') as { error: string }).error, /checked out/);
  git(repo, 'checkout', '-q', 'main');
  assert.equal((await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main')).ok, true);
  assert.equal(git(repo, 'log', '--merges', '--format=%h', 'hatari/demo-fixes'), '');
  noHalfState(repo);
});

test('collect of a branch that never existed is a no-op, of a missing fixes branch an error', async () => {
  const { repo } = fixture();
  assert.deepEqual(await collect(repo, 'hatari/none', 'hatari/demo-fixes', 'main'), { ok: true, picked: 0, note: 'item done with its branch gone: nothing collected' });
  git(repo, 'branch', 'hatari/real', 'main');
  assert.match((await collect(repo, 'hatari/real', 'hatari/demo-fixes', 'main') as { error: string }).error, /does not exist/);
});

test('branchTaken sees a branch, a branch below it and a branch above it', async () => {
  const { repo } = fixture();
  git(repo, 'branch', 'hatari/a', 'main');
  git(repo, 'branch', 'hatari/b/c', 'main');
  assert.equal(branchTaken(repo, 'hatari/a'), true);
  assert.equal(branchTaken(repo, 'hatari/a/x'), true); // a branch `hatari/a` blocks `hatari/a/x`
  assert.equal(branchTaken(repo, 'hatari/b'), true); // `hatari/b/c` blocks `hatari/b`
  assert.equal(branchTaken(repo, 'hatari/free'), false);
});

test('collect never signs: signing on with a gpg that cannot run still collects, and the item keeps its own commits unsigned', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  item('demo', 'one', 'a.txt', 'A\n');
  git(repo, 'config', 'commit.gpgSign', 'true');
  git(repo, 'config', 'tag.gpgSign', 'true');
  git(repo, 'config', 'gpg.program', '/nonexistent/gpg');
  assert.deepEqual(await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main'), { ok: true, picked: 1 });
  assert.equal(git(repo, 'log', '--format=%G?', '-1', 'hatari/demo-fixes'), 'N');
});

test('a git call that hangs times out and the collect fails with a clear message, leaving no half state', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  item('demo', 'one', 'a.txt', 'A\n');
  // a smudge filter makes the checkout of the throwaway worktree wait
  writeFileSync(join(repo, '.gitattributes'), 'f filter=slow\n');
  git(repo, 'add', '.gitattributes');
  git(repo, 'commit', '-qm', 'attrs');
  git(repo, 'branch', '-f', 'hatari/demo-fixes', 'main');
  git(repo, 'config', 'filter.slow.smudge', 'sleep 5; cat');
  git(repo, 'config', 'filter.slow.required', 'true');
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { gitTimeoutMs: 700 } }), []));
  const t = Date.now();
  try {
    const r = await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main');
    assert.ok(!r.ok && /git timed out after 0\.7 s/.test(r.error), JSON.stringify(r));
    assert.ok(Date.now() - t < 4000);
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
  git(repo, 'config', '--unset', 'filter.slow.smudge');
  git(repo, 'config', '--unset', 'filter.slow.required');
  noHalfState(repo);
});

test('an item rebased onto a moved base brings only its own commits: the base commits are not copied into the fixes branch', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  const dir = item('demo', 'one', 'a.txt', 'A\n');
  writeFileSync(join(repo, 'g'), 'g moved\n'); // the project moves on: main gets a commit the fixes branch lacks
  git(repo, 'commit', '-qam', 'main moved');
  git(dir, 'rebase', 'main');
  assert.equal(git(dir, 'rev-list', '--count', 'main..HEAD'), '1');
  assert.deepEqual(await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main'), { ok: true, picked: 1 });
  assert.equal(git(repo, 'log', '--format=%s', 'main..hatari/demo-fixes'), 'one: a.txt');
  assert.equal(git(repo, 'show', 'hatari/demo-fixes:g'), 'g'); // main's change is not on the fixes branch
  assert.deepEqual((await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main')).ok, true); // and a second collect still picks nothing
  assert.equal(git(repo, 'log', '--merges', '--format=%h', 'hatari/demo-fixes'), '');
});

test('a repo with no git identity gives an error that names the identity, not a conflict', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  item('demo', 'one', 'a.txt', 'A\n');
  const home = join(root, `home${++n}`);
  mkdirSync(home);
  git(repo, 'config', '--unset-all', 'user.name');
  git(repo, 'config', '--unset-all', 'user.email');
  git(repo, 'config', 'user.useConfigOnly', 'true'); // no guessing from the host name
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (/^GIT_(AUTHOR|COMMITTER|CONFIG)/.test(k)) delete process.env[k];
  Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
  try {
    const r = await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main');
    assert.ok(!r.ok && r.error === 'collect needs a git identity: set user.name and user.email for the project repo (git config), then resolve with retry', JSON.stringify(r));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  assert.equal(git(repo, 'rev-parse', 'hatari/demo-fixes'), git(repo, 'rev-parse', 'main'));
  noHalfState(repo);
});

test('an item done with uncommitted files gets an explicit note: its commits are collected, the files are not, the worktree stays', async () => {
  const { repo, item } = fixture();
  prepareIntegration(repo, 'demo', 'main');
  const dir = item('demo', 'one', 'a.txt', 'A\n');
  writeFileSync(join(dir, 'unsaved.txt'), 'work\n');
  const note = 'item done with uncommitted files in its worktree: nothing collected for them, worktree kept';
  assert.deepEqual(await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main'), { ok: true, picked: 1, note });
  assert.deepEqual(await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main'), { ok: true, picked: 0, note }); // nothing new, still dirty: same line
  assert.equal(readFileSync(join(dir, 'unsaved.txt'), 'utf8'), 'work\n');
});

test('an existing hatari/<pid>-fixes with commits of its own is adopted, with a warning; one without commits or just made gives none', async () => {
  const { repo, item } = fixture();
  assert.equal(prepareIntegration(repo, 'demo', 'main'), undefined); // made now
  assert.equal(prepareIntegration(repo, 'demo', 'main'), undefined); // exists, nothing beyond base
  item('demo', 'one', 'a.txt', 'A\n');
  assert.equal((await collect(repo, 'hatari/one', 'hatari/demo-fixes', 'main')).ok, true);
  const before = git(repo, 'rev-parse', 'hatari/demo-fixes');
  assert.match(prepareIntegration(repo, 'demo', 'main') ?? '', /^warning: branch hatari\/demo-fixes already existed with 1 commit not in main; it is used as it is/);
  assert.equal(git(repo, 'rev-parse', 'hatari/demo-fixes'), before); // adopted, not moved
});
