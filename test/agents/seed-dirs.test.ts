// A fresh worktree gets the repo checkout's SEED_DIRS folders (node_modules today) seeded into its own private
// folders: hardlinked, never a symlink, so the usual "[ -d node_modules ] || npm ci" gate skips npm ci. A hardlink
// that raises falls back to a plain copy; a copy that fails too, or a source that changes under the walk, leaves
// nothing behind. The walk itself is name-agnostic (one list, one shared path): pinning the list pins the decision
// that only path-independent, not-in-place-rewritten folders may join it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { promises as fsP } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-seed-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents-worktree.ts loads
process.env.GIT_CONFIG_GLOBAL = '/dev/null'; // no user hooks or signing
const { SEED_DIRS, seedDirsA, makeWorkdirA, itemWorkdirA } = await import('../../src/agents/agents-worktree.ts');

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const repo = join(tmp, 'repo');
mkdirSync(repo);
git(repo, 'init', '-q');
git(repo, 'config', 'user.name', 'T');
git(repo, 'config', 'user.email', 't@t');
writeFileSync(join(repo, 'f'), 'v1\n');
git(repo, 'add', 'f');
git(repo, 'commit', '-qm', 'init');

// A fake checkout node_modules: nested dirs, files with content, a relative .bin symlink, an absolute symlink (the
// two link shapes a real one holds).
const fakeNodeModules = (root: string) => {
  mkdirSync(join(root, 'node_modules', 'pkg', 'lib'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'package.json'), '{"name":"pkg"}\n');
  writeFileSync(join(root, 'node_modules', 'pkg', 'lib', 'x.js'), 'the content of x\n');
  mkdirSync(join(root, 'node_modules', '.bin'));
  symlinkSync('../pkg/lib/x.js', join(root, 'node_modules', '.bin', 'x'));
  symlinkSync('/usr/bin/env', join(root, 'node_modules', 'pkg', 'env'));
};
const xjs = (root: string) => join(root, 'node_modules', 'pkg', 'lib', 'x.js');

test('the list holds node_modules only: no folder that embeds absolute paths or is rewritten in place', () => {
  assert.deepEqual(SEED_DIRS, ['node_modules']);
});

test('seeds the checkout folders as hardlinks: same inodes, fresh dirs, symlinks kept as links', async () => {
  const src = join(tmp, 'src-hl'), wt = join(tmp, 'wt-hl');
  mkdirSync(wt);
  fakeNodeModules(src);
  const ino = statSync(xjs(src)).ino, links = statSync(xjs(src)).nlink;
  await seedDirsA(src, wt);
  const nm = join(wt, 'node_modules');
  assert.ok(lstatSync(nm).isDirectory()); // the worktree's own folder, never a symlink
  assert.equal(statSync(xjs(wt)).ino, ino); // the same inode: a hardlink, a copy would have its own
  assert.ok(statSync(xjs(wt)).nlink > links); // the inode's link count grew
  assert.equal(readFileSync(xjs(wt), 'utf8'), 'the content of x\n');
  assert.notEqual(statSync(join(nm, 'pkg')).ino, statSync(join(src, 'node_modules', 'pkg')).ino); // dirs are fresh
  assert.ok(lstatSync(join(nm, '.bin', 'x')).isSymbolicLink());
  assert.equal(readlinkSync(join(nm, '.bin', 'x')), '../pkg/lib/x.js'); // relative: it stays inside the seeded tree
  assert.equal(readlinkSync(join(nm, 'pkg', 'env')), '/usr/bin/env'); // absolute: kept pointing where it did
});

test('falls back to a plain copy per folder when the hardlink raises (cross-device)', async (t) => {
  const src = join(tmp, 'src-cp'), wt = join(tmp, 'wt-cp');
  mkdirSync(wt);
  fakeNodeModules(src);
  t.mock.method(fsP, 'link', async () => { throw new Error('Invalid cross-device link'); });
  await seedDirsA(src, wt);
  const nm = join(wt, 'node_modules');
  assert.equal(readFileSync(xjs(wt), 'utf8'), 'the content of x\n');
  assert.notEqual(statSync(xjs(wt)).ino, statSync(xjs(src)).ino); // a copy, not a link
  assert.ok(lstatSync(join(nm, '.bin', 'x')).isSymbolicLink());
  assert.equal(readlinkSync(join(nm, '.bin', 'x')), '../pkg/lib/x.js'); // verbatim: a relative target stays inside the seeded tree
});

test('a partial seed is removed when the copy fails after the first hardlink', async (t) => {
  const src = join(tmp, 'src-partial'), wt = join(tmp, 'wt-partial');
  mkdirSync(wt);
  fakeNodeModules(src);
  const real = fsP.link;
  let linked = 0;
  t.mock.method(fsP, 'link', async (f: string, to: string) => (linked++ < 1 ? real(f, to) : Promise.reject(new Error('no more inodes'))));
  t.mock.method(fsP, 'cp', async () => { throw new Error('copy refused'); });
  await seedDirsA(src, wt);
  assert.ok(linked >= 1); // the first file did get linked: this is a real partial seed, not a no-op
  assert.ok(!existsSync(join(wt, 'node_modules'))); // the partial seed is gone: the -d gate fails, npm ci runs
});

test('a source that changes under the walk (ENOENT) is dropped, not copied over', async (t) => {
  const src = join(tmp, 'src-gone'), wt = join(tmp, 'wt-gone');
  mkdirSync(wt);
  fakeNodeModules(src);
  const real = fsP.link;
  let linked = 0;
  t.mock.method(fsP, 'link', async (f: string, to: string) => (linked++ < 1 ? real(f, to) : Promise.reject(Object.assign(new Error('no such file'), { code: 'ENOENT' }))));
  const cp = t.mock.method(fsP, 'cp', async () => { throw new Error('must not run'); });
  await seedDirsA(src, wt);
  assert.ok(linked >= 1); // a partial seed existed
  assert.ok(!existsSync(join(wt, 'node_modules'))); // removed: the gate re-runs the install
  assert.equal(cp.mock.callCount(), 0); // ENOENT is the source moving, not a link problem: no copy attempt
});

test('skips per folder when the checkout lacks it, or the worktree already has it', async () => {
  const bare = join(tmp, 'src-bare'), wt1 = join(tmp, 'wt-bare');
  mkdirSync(bare);
  mkdirSync(wt1);
  await seedDirsA(bare, wt1);
  assert.ok(!existsSync(join(wt1, 'node_modules')));
  const src = join(tmp, 'src-has'), wt2 = join(tmp, 'wt-has');
  fakeNodeModules(src);
  mkdirSync(join(wt2, 'node_modules'), { recursive: true });
  writeFileSync(join(wt2, 'node_modules', 'marker'), 'keep me\n');
  await seedDirsA(src, wt2);
  assert.equal(readFileSync(join(wt2, 'node_modules', 'marker'), 'utf8'), 'keep me\n');
  assert.ok(!existsSync(join(wt2, 'node_modules', 'pkg'))); // nothing seeded over it
  const wt3 = join(tmp, 'wt-link'), own = join(tmp, 'wt-link-own');
  mkdirSync(own, { recursive: true });
  mkdirSync(wt3, { recursive: true });
  symlinkSync(own, join(wt3, 'node_modules'));
  await seedDirsA(src, wt3); // a node_modules symlink counts as "already has one": never seeded through it
  assert.equal(readlinkSync(join(wt3, 'node_modules')), own);
  assert.ok(!existsSync(join(own, 'pkg'))); // the link target stays untouched: no shared mutable state
});

test('a worktree made by makeWorkdirA is seeded from the repo checkout', async () => {
  fakeNodeModules(repo);
  const { cwd } = await makeWorkdirA('seed-agent', repo);
  assert.equal(basename(cwd), 'seed-agent');
  assert.equal(statSync(xjs(repo)).ino, statSync(xjs(cwd)).ino);
});

test('a fresh pipeline item worktree is seeded too', async () => {
  git(repo, 'branch', 'hatari/seed-topic');
  const item = await itemWorkdirA(repo, 'ws', 'p', 'hatari/seed-topic');
  assert.equal(statSync(xjs(repo)).ino, statSync(xjs(item.cwd)).ino);
  const again = await itemWorkdirA(repo, 'ws', 'p', 'hatari/seed-topic'); // found, not made: no second seed over it
  assert.equal(again.cwd, item.cwd);
  assert.equal(statSync(xjs(repo)).nlink, statSync(xjs(item.cwd)).nlink); // the inode's link count did not grow again
});

test('a repo without node_modules spawns a worktree without one', async () => {
  const bare = join(tmp, 'repo-bare');
  mkdirSync(bare);
  git(bare, 'init', '-q');
  git(bare, 'config', 'user.name', 'T');
  git(bare, 'config', 'user.email', 't@t');
  writeFileSync(join(bare, 'f'), 'v1\n');
  git(bare, 'add', 'f');
  git(bare, 'commit', '-qm', 'init');
  const { cwd } = await makeWorkdirA('seed-bare', bare);
  assert.ok(existsSync(join(cwd, 'f')));
  assert.ok(!existsSync(join(cwd, 'node_modules')));
});
