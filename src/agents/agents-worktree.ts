import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, promises as fsP, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { lstat as lstatP, rm as rmP, unlink as unlinkP } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DATA_DIR } from '../server/local-file.ts';
import { STATUS_ARGS } from './verdict.ts';
import { integrationBranch } from '../pipeline/pipeline-git.ts';
import { ARBITER, git, gitA, exists, execFileP, type Agent } from './agents-types.ts';

export const WORKTREES = join(DATA_DIR, 'worktrees');
let seq = 0; // workCommit's throwaway index files

// False also when the repo itself is gone.
export const hasBranch = (repo: string, branch: string) => {
  try {
    git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

// Async twin of hasBranch: keep in step.
export const hasBranchA = async (repo: string, branch: string) => {
  try {
    await gitA(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

// The repo's main branch, or undefined when it has none of the usual names.
// The branch of an agent's worktree: jarvis/<name of its folder under worktrees/>, or the item branch of a pipeline worktree.
// Derived from the folder name, never recomputed from the bare id: a logist's folder is <id>-<hash8 of its workspace>,
// and entries from before that keep working (their folder name is the id).
export const branchOf = (a: Agent) => a.branch ?? `jarvis/${basename(a.cwd)}`;
export const mainBranch = (repo: string) => ['main', 'master'].find((b) => hasBranch(repo, b));
export const mainBranchA = async (repo: string) => { for (const b of ['main', 'master']) if (await hasBranchA(repo, b)) return b; };
// Removes a worktree when that loses nothing, else returns why it stayed: no uncommitted or ignored files, except an untracked seeded folder (symlink: unlinked; real dir: deleted). Never --force. Throws when git refuses.
type Wd = Pick<Agent, 'cwd' | 'repo'>;
function removeCleanWorktree(a: Wd): string | undefined {
  const at = wtGit(a);
  const isSeed = (p: string) => SEED_DIRS.includes(p.replace(/\/$/, ''));
  const dirty = wtChanges(a, at).split('\n').filter((l) => l && !(l.startsWith('?? ') && isSeed(l.slice(3))));
  const ignored = wtIgnored(a).filter((p) => !isSeed(p));
  if (dirty.length || ignored.length) return `${a.cwd} kept: it has uncommitted or ignored files`;
  // An untracked seeded folder (a symlink or an install's dir) is the only thing it may hold besides the checkout, and blocks git worktree remove. SEED_DIRS, not a hardcoded name, so a list extension cannot silently break the cleanup.
  for (const name of SEED_DIRS) {
    if (git(a.cwd, ...at, 'ls-files', '--', name).trim()) continue; // a tracked one is left to git
    const p = join(a.cwd, name);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) unlinkSync(p); // the link only, never its target
    else if (st) rmSync(p, { recursive: true });
  }
  git(a.repo!, 'worktree', 'remove', a.cwd);
}
// Removes an agent's worktree and jarvis/<id> branch when that loses nothing, else returns why it was kept (undefined: removed or nothing to do).
// Safe: every commit of the branch is on main (ancestor, or a rebase-merge that git cherry shows as all '-'; an agent that changed nothing is an ancestor too),
// and the worktree has no uncommitted or ignored files, except an untracked seeded folder (symlink: unlinked; real dir: deleted). Never --force, never -D unless cherry proved the commits are on main.
export function cleanupWorktree(a: Agent): string | undefined {
  if (!a.repo || a.id === ARBITER || a.sharedWorkdir) return; // a pipeline item's worktree outlives its step agents: only the pipeline frees it, when the item ends
  const branch = branchOf(a);
  try {
    if (!hasBranch(a.repo, branch)) return;
    const main = mainBranch(a.repo);
    if (!main) return `${branch} kept: no main branch in ${a.repo}`;
    let ancestor = true;
    try {
      git(a.repo, 'merge-base', '--is-ancestor', branch, main);
    } catch {
      ancestor = false;
    }
    if (!ancestor && git(a.repo, 'cherry', main, branch).split('\n').some((l) => l.startsWith('+')))
      return `${branch} kept: it has commits that are not on ${main}`;
    if (existsSync(a.cwd)) {
      const kept = removeCleanWorktree(a);
      if (kept) return kept;
    }
    try {
      git(a.repo, 'branch', '-d', branch);
    } catch {
      git(a.repo, 'branch', '-D', branch); // -d also compares with HEAD or a rebase-merge; both proofs above passed
    }
  } catch (e) {
    return `${branch} kept: ${(e as Error).message.trim()}`;
  }
}

// Async twins of removeCleanWorktree and cleanupWorktree for archiving; keep them in step with the sync versions.
async function removeCleanWorktreeA(a: Wd): Promise<string | undefined> {
  const at = await wtGitA(a);
  const isSeed = (p: string) => SEED_DIRS.includes(p.replace(/\/$/, ''));
  const dirty = (await wtChangesA(a, at)).split('\n').filter((l) => l && !(l.startsWith('?? ') && isSeed(l.slice(3))));
  const ignored = (await wtIgnoredA(a)).filter((p) => !isSeed(p));
  if (dirty.length || ignored.length) return `${a.cwd} kept: it has uncommitted or ignored files`;
  // An untracked seeded folder (a symlink or an install's dir) is the only thing it may hold besides the checkout, and blocks git worktree remove. SEED_DIRS, not a hardcoded name, so a list extension cannot silently break the cleanup.
  for (const name of SEED_DIRS) {
    if ((await gitA(a.cwd, ...at, 'ls-files', '--', name)).trim()) continue; // a tracked one is left to git
    const p = join(a.cwd, name);
    const st = await lstatP(p).catch(() => undefined);
    if (st?.isSymbolicLink()) await unlinkP(p); // the link only, never its target
    else if (st) await rmP(p, { recursive: true });
  }
  await gitA(a.repo!, 'worktree', 'remove', a.cwd);
}
export async function cleanupWorktreeA(a: Agent): Promise<string | undefined> {
  if (!a.repo || a.id === ARBITER || a.sharedWorkdir) return;
  const branch = branchOf(a);
  try {
    if (!(await hasBranchA(a.repo, branch))) return;
    const main = await mainBranchA(a.repo);
    if (!main) return `${branch} kept: no main branch in ${a.repo}`;
    let ancestor = true;
    try {
      await gitA(a.repo, 'merge-base', '--is-ancestor', branch, main);
    } catch {
      ancestor = false;
    }
    if (!ancestor && (await gitA(a.repo, 'cherry', main, branch)).split('\n').some((l) => l.startsWith('+')))
      return `${branch} kept: it has commits that are not on ${main}`;
    if (await exists(a.cwd)) {
      const kept = await removeCleanWorktreeA(a);
      if (kept) return kept;
    }
    try {
      await gitA(a.repo, 'branch', '-d', branch);
    } catch {
      await gitA(a.repo, 'branch', '-D', branch);
    }
  } catch (e) {
    return `${branch} kept: ${(e as Error).message.trim()}`;
  }
}

// Git options for an agent's worktree. The agent can replace the .git file in its cwd with its own repo, whose hooks and config would then run here,
// so the git dir comes from the repo the server chose: <its common git dir>/worktrees/<name>, named by git worktree add after the worktree folder.
function wtGit(a: Wd): string[] {
  const common = git(a.repo!, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  return ['--git-dir', join(common, 'worktrees', basename(a.cwd)), '--work-tree', a.cwd];
}

// Async twin of wtGit: keep in step.
export async function wtGitA(a: Wd): Promise<string[]> {
  const common = (await gitA(a.repo!, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim();
  return ['--git-dir', join(common, 'worktrees', basename(a.cwd)), '--work-tree', a.cwd];
}

// git status and git add -A run git inside a tracked nested repo (a submodule) with that repo's own config, which the agent can write too.
// So status skips submodule work trees and add leaves gitlinks out; git worktree remove then refuses a worktree with submodules, so nothing is lost.
// --untracked-files=normal: status.showUntrackedFiles=no in a config would hide untracked files, which git worktree remove deletes too.
export const wtChanges = (a: Wd, at = wtGit(a)) => git(a.cwd, ...at, ...STATUS_ARGS).trim();
export const wtChangesA = async (a: Wd, at?: string[]) => (await gitA(a.cwd, ...(at ?? await wtGitA(a)), ...STATUS_ARGS)).trim();
// What git ignores (.env, node_modules): status leaves it out, a commit too, and git worktree remove deletes it without asking. An ignored dir is one entry.
const IGNORED_ARGS = ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignored=matching', '--ignore-submodules=dirty'];
export const wtIgnored = (a: Wd) => ignoredPaths(git(a.cwd, ...wtGit(a), ...IGNORED_ARGS));
export const wtIgnoredA = async (a: Wd) => ignoredPaths(await gitA(a.cwd, ...await wtGitA(a), ...IGNORED_ARGS));
function ignoredPaths(raw: string) {
  const fields = raw.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const l = fields[i];
    if ('RC'.includes(l[0] || ' ') || 'RC'.includes(l[1] || ' ')) i++; // a rename or copy is followed by its from path
    else if (l.startsWith('!! ')) paths.push(l.slice(3).replace(/\/$/, ''));
  }
  return paths;
}

// Commits everything in the worktree, async: it runs on request paths (agent delete) that must not block the event loop on a big repo.
const addAllA = async (g: (...args: string[]) => Promise<string>) =>
  g('add', '-A', '--', '.', ...(await g('ls-files', '-s', '-z')).split('\0').filter((l) => l.startsWith('160000 ')).map((l) => `:(exclude,literal)${l.split('\t')[1]}`));
export async function commitWorkA(a: Agent, message: string) {
  const at = await wtGitA(a);
  const g = (...args: string[]) => gitA(a.cwd, ...at, ...args);
  await addAllA(g);
  await g('commit', '-m', message);
}

// The worktree's HEAD plus its uncommitted work (untracked files too) as a commit, built in a throwaway index so the checkout itself is untouched.
// Async: it runs on the spawn path, where a git worktree add on a big repo must not block the event loop.
export async function workCommitA(a: Agent): Promise<string> {
  const at = await wtGitA(a);
  const head = (await gitA(a.cwd, ...at, 'rev-parse', 'HEAD')).trim();
  if (!(await wtChangesA(a, at))) return head;
  const env = { ...process.env, GIT_INDEX_FILE: join(tmpdir(), `jarvis-index-${process.pid}-${++seq}`) };
  const g = (...args: string[]) => execFileP('git', ['-C', a.cwd, ...at, ...args], { encoding: 'utf8', env }).then((r) => r.stdout.trim());
  try {
    await g('read-tree', head);
    await addAllA(g);
    return await g('commit-tree', await g('write-tree'), '-p', head, '-m', 'jarvis: uncommitted work of the parent at spawn');
  } finally {
    rmSync(env.GIT_INDEX_FILE, { force: true });
  }
}

// The repo-local dependency folders seeded into a fresh worktree, in the order they are tried: present in the
// checkout, expensive to rebuild. A folder may join the list only when it is path-independent (no embedded absolute
// paths: npm's .bin links are relative, while a venv's console-script shebangs and activate scripts point back at the
// python of the checkout they were made in, so pip from a seeded copy writes the checkout's site-packages) and not
// rewritten in place under normal use (target and .gradle share lock inodes and rewrite caches): node_modules
// qualifies, .venv, venv, target and .gradle do not. Extending the seeding is adding a name that passes that rule
// here, nothing else.
export const SEED_DIRS = ['node_modules'];

// Seeds a fresh worktree's SEED_DIRS folders from the checkout of the repo it was made from: every file hardlinked
// (the same inode, no data copied), dirs fresh, symlinks recreated as they are (a relative target stays inside the
// seeded tree), so each worktree gets its own private folders, never a symlink, and the usual
// "[ -d <folder> ] || <install>" gate (npm ci, uv sync, cargo) skips the install.
// Hardlinks share inodes: replacing or deleting a seeded file (rm, mv, sed -i, a package manager's reinstall) is
// confined to one worktree, but an in-place rewrite (patch-package, a plain > redirect, a write that does not unlink
// first) writes the shared inode, which is also the checkout's copy and every other seeded worktree's.
// A hardlink failure (cross-device, FS without hardlinks) falls back to a plain copy (symlinks verbatim: a relative
// target stays inside the seeded tree, an absolute one keeps pointing where it did); a copy failure too removes the
// partial seed, so the gate still runs the install on a clean tree. An ENOENT mid-walk means the checkout is being
// rebuilt right now: the partial seed is removed the same way, so the gate re-runs the install instead of trusting a
// half-copied folder.
// Never throws and never slows the spawn beyond the metadata walk: one log line per folder. lstat, not existsSync,
// for the worktree side: a folder already there, however broken or symlinked, is never seeded over.
// The fs calls go through the fs.promises object, not bare import bindings, so a test can mock link or cp.
export async function seedDirsA(repo: string, dir: string): Promise<void> {
  for (const name of SEED_DIRS) await seedDirA(join(repo, name), join(dir, name));
}
async function seedDirA(from: string, to: string): Promise<void> {
  const there = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };
  if (!existsSync(from) || there(to)) return;
  const enoent = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
  const why = (e: unknown) => (e as Error).message.trim().split('\n')[0];
  const drop = () => fsP.rm(to, { recursive: true, force: true }).catch(() => {}); // a partial seed would pass the -d gate with broken deps
  try {
    await hardlinkTreeA(from, to);
    console.log(`seed: ${to} (hardlinks of ${from})`);
  } catch (e) {
    if (enoent(e)) {
      console.log(`seed: ${from} changed during seeding; the partial ${to} was removed, the gate will run install`);
      await drop();
      return;
    }
    console.log(`seed: hardlink of ${from} failed (${why(e)}), copying`);
    try {
      await fsP.cp(from, to, { recursive: true, verbatimSymlinks: true, force: false }); // force:false: a partial hardlink pass left identical files behind
      console.log(`seed: ${to} (copy of ${from})`);
    } catch (e2) {
      console.log(enoent(e2) ? `seed: ${from} changed during seeding; the partial ${to} was removed, the gate will run install` : `seed of ${to} failed (${why(e2)}): the gate will run install`);
      await drop();
    }
  }
}
async function hardlinkTreeA(from: string, to: string): Promise<void> {
  await fsP.mkdir(to, { recursive: true });
  for (const ent of await fsP.readdir(from, { withFileTypes: true })) {
    const f = join(from, ent.name), t = join(to, ent.name);
    if (ent.isDirectory()) await hardlinkTreeA(f, t);
    else if (ent.isSymbolicLink()) await fsP.symlink(await fsP.readlink(f), t);
    else await fsP.link(f, t); // hardlinks a fifo too; a dirent type the FS cannot report falls through and a link of a dir raises, which the copy fallback covers
  }
}

// owner: the repo to record instead of repo, when repo is another agent's worktree.
// ws: the workspace id of a logist (the only caller that passes it): its folder and branch end in a hash of the
// workspace id, as itemDir's do, so two workspaces with the same logist id and the same git project never share a
// folder or a branch; the readable part is for the user. Other agents keep the plain id.
// Async: the worktree add of a spawn checks out a big repo, which must not block the event loop.
export async function makeWorkdirA(id: string, repo?: string, from?: string, owner?: string, ws?: string): Promise<{ cwd: string; repo?: string; base?: string }> {
  mkdirSync(WORKTREES, { recursive: true });
  const name = ws ? `${id}-${createHash('sha256').update(ws).digest('hex').slice(0, 8)}` : id;
  const dir = join(WORKTREES, name);
  // shortcut: repo is trusted, but spawn_agent lets an agent name any path, its own worktree included, whose .git it controls; restrict repo to the project and its parents' repos if agents start doing that.
  if (repo && existsSync(join(repo, '.git'))) {
    // A deleted worktree leaves its dead registration behind (a cleaned-up logist): -f re-registers the missing
    // path, the override git itself names for it. A branch that survived the folder is checked out again, its
    // committed work kept; only a missing one is made, as a fresh spawn's always is (a fresh id never has one).
    const readd = !existsSync(dir) && (await worktreeBranchA(repo, dir)) !== undefined ? ['-f'] : [];
    const branch = `jarvis/${name}`;
    if (await hasBranchA(repo, branch)) await gitA(repo, 'worktree', 'add', ...readd, dir, branch);
    else await gitA(repo, 'worktree', 'add', ...readd, '-b', branch, dir, ...(from ? [from] : []));
    await seedDirsA(resolve(repo), dir);
    return { cwd: dir, repo: owner ?? resolve(repo), base: (await gitA(dir, 'rev-parse', 'HEAD')).trim() };
  }
  // shortcut: non-git repo is used in place (no isolation), add copy/sandbox if this bites
  if (repo) return { cwd: resolve(repo) };
  mkdirSync(dir, { recursive: true });
  return { cwd: dir };
}

// ---- pipeline item worktrees ----
// An item of a pipeline works in worktrees/item-<pid>-<topic>-<hash> on its branch hatari/<topic>. It is made from the integration branch hatari/<pid>-fixes at the item's first workdir step; later steps of the item find it there.
export type ItemWorkdir = { cwd: string; repo: string; branch: string };
// The folder name ends in a hash of workspace, pipeline and branch (joined by a character none of them holds), so `demo` + `2-x` and `demo-2` + `x`, or two workspaces with the same pid, never share a folder; the readable part is for the user.
export const itemDir = (ws: string, pid: string, branch: string) => join(WORKTREES, `${`item-${pid}-${branch.replace(/^hatari\//, '').replace(/\//g, '-')}`.slice(0, 100)}-${createHash('sha256').update([ws, pid, branch].join('\0')).digest('hex').slice(0, 8)}`);
// The branch a registered worktree of the repo has at that path, '' for a detached one, undefined when none is registered there.
// Async twin of the porcelain read: the item worktree add of a spawn checks out a big repo, which must not block the event loop.
async function worktreeBranchA(repo: string, cwd: string): Promise<string | undefined> {
  const at = join(realpathSync(dirname(cwd)), basename(cwd)); // git lists real paths
  for (const block of (await gitA(repo, 'worktree', 'list', '--porcelain')).split('\n\n')) {
    const lines = block.split('\n');
    if (lines[0] === `worktree ${at}`) return lines.find((l) => l.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? '';
  }
}
// Makes or finds the item's worktree. Refuses a folder that is not the item's own, so two items never share one by a name clash.
export async function itemWorkdirA(repo: string, ws: string, pid: string, branch: string): Promise<ItemWorkdir> {
  mkdirSync(WORKTREES, { recursive: true });
  const cwd = itemDir(ws, pid, branch), at = await worktreeBranchA(repo, cwd);
  if (at === branch && existsSync(cwd)) return { cwd, repo, branch };
  if (existsSync(cwd)) throw new Error(`${cwd} exists and is not the worktree of ${branch}`);
  if (at !== undefined && at !== branch) throw new Error(`${cwd} is registered as a worktree of ${at || 'a detached head'}, not of ${branch}: left as it is`);
  if (at !== undefined) await gitA(repo, 'worktree', 'remove', cwd); // registered for this branch, but the folder is gone: drop only this registration
  if (await hasBranchA(repo, branch)) await gitA(repo, 'worktree', 'add', cwd, branch); // the branch outlived its worktree (item ended, archive)
  else await gitA(repo, 'worktree', 'add', '-b', branch, cwd, integrationBranch(pid));
  await seedDirsA(resolve(repo), cwd); // only the fresh-add paths reach here: a found worktree keeps whatever it has
  return { cwd, repo, branch };
}
// The end of an item: its worktree is removed when it has nothing uncommitted or ignored, the branch always stays. Returns why the worktree stayed, or undefined.
export async function freeItemWorkdirA(repo: string, ws: string, pid: string, branch: string): Promise<string | undefined> {
  const cwd = itemDir(ws, pid, branch);
  try {
    if (!existsSync(cwd) || (await worktreeBranchA(repo, cwd)) !== branch) return;
    const kept = await removeCleanWorktreeA({ cwd, repo });
    return kept && `item worktree ${kept}; branch ${branch} stays`;
  } catch (e) {
    return `item worktree ${cwd} kept: ${(e as Error).message.trim().split('\n')[0]}`;
  }
}

// canCommit: whether committing would keep anything, so the UI knows whether to offer it.
export class DirtyWorktree extends Error {
  canCommit: boolean;
  constructor(message: string, canCommit = true) {
    super(message);
    this.canCommit = canCommit;
  }
}
