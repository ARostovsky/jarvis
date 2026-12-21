// The git steps of a pipeline on the project repo: the integration branch and the collect step. The only git commands here that change history are `branch`, `worktree add/remove` of a throwaway folder, `cherry-pick` there and `update-ref`. Never `git merge`, never a merge commit, never a push, never a delete of a branch.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPipelinesConfig } from './pipelines-config.ts';
import { execFileP } from '../agents/agents-types.ts';

// No hook of the repo runs: agents can write .git/hooks. No signing: the server never asks for the user's key (a pinentry would block it) and does not sign in their name. Every call has a timeout, as these calls block the server: limits.gitTimeoutMs of pipelines.json, default 120 s.
const timeoutMs = () => getPipelinesConfig().limits.gitTimeoutMs;
const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'tag.forceSignAnnotated=false', ...args], { encoding: 'utf8', timeout: timeoutMs(), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
// Async twin of run for collect: its worktree add and cherry-pick run off the event loop, a big repo blocked it for seconds.
const runA = async (cwd: string, ...args: string[]) => (await execFileP('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'tag.forceSignAnnotated=false', ...args], { encoding: 'utf8', timeout: timeoutMs(), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
const timedOut = (e: unknown) => (e as { code?: string }).code === 'ETIMEDOUT' || ((e as { killed?: boolean }).killed && (e as { signal?: string }).signal === 'SIGTERM'); // promisified execFile kills a timed-out git with SIGTERM and no code, execFileSync says ETIMEDOUT
const oneLine = (e: unknown) => timedOut(e) ? `git timed out after ${timeoutMs() / 1000} s` : String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').slice(0, 3).join(' ').slice(0, 300);

export const integrationBranch = (pid: string) => `hatari/${pid}-fixes`;

export const hasBranch = (repo: string, branch: string) => {
  try { run(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`); return true; } catch (e) { if (timedOut(e)) throw e; return false; }
};

// True when a new branch of this name cannot be made: it exists, a branch lies below it (`a/b` under `a`) or one of its parents is a branch.
export function branchTaken(repo: string, name: string): boolean {
  const parts = name.split('/');
  for (let i = 1; i <= parts.length; i++) if (hasBranch(repo, parts.slice(0, i).join('/'))) return true;
  try { return !!run(repo, 'for-each-ref', '--count=1', '--format=%(refname)', `refs/heads/${name}/`); } catch (e) { if (timedOut(e)) throw e; return false; }
}

// True when the worktree where the branch is checked out has changes or untracked files.
async function uncommitted(repo: string, branch: string): Promise<boolean> {
  let dir: string | undefined;
  for (const block of (await runA(repo, 'worktree', 'list', '--porcelain')).split('\n\n')) {
    const lines = block.split('\n');
    if (lines.includes(`branch refs/heads/${branch}`)) dir = lines[0].slice('worktree '.length);
  }
  return !!dir && existsSync(dir) && (await runA(dir, 'status', '--porcelain')) !== '';
}

// Creates hatari/<pid>-fixes from base unless it exists (then it is used as it is: its commits stay, and a warning says it already had commits of its own). Throws when base is no branch.
export function prepareIntegration(repo: string, pid: string, base: string): string | undefined {
  if (!hasBranch(repo, base)) throw new Error(`base branch "${base}" does not exist in ${repo}`);
  const fixes = integrationBranch(pid);
  if (!hasBranch(repo, fixes)) return void run(repo, 'branch', fixes, base);
  const n = run(repo, 'rev-list', '--count', `refs/heads/${fixes}`, `^refs/heads/${base}`);
  if (n !== '0') return `warning: branch ${fixes} already existed with ${n} commit${n === '1' ? '' : 's'} not in ${base}; it is used as it is, and the items collect on top of them`;
}

// note: a line for the arbiter when the item's work did not all reach the fixes branch.
export type Collected = { ok: true; picked: number; note?: string } | { ok: false; error: string };

// Puts the commits of an item branch (those the integration branch lacks) on top of the integration branch with `git cherry-pick`, in a throwaway worktree, and moves the branch only when every pick worked (update-ref with the old value, so a branch that moved meanwhile is not overwritten). A conflict aborts the pick; the integration branch, the item branch, the item's worktree and the repo's own checkout stay as they were. Nothing is merged, no merge commit is made, nothing is pushed.
// base: what the item branch may share with the project; its commits are never copied, so an item rebased onto a moved base brings only its own commits.
export async function collect(repo: string, branch: string, fixes: string, base: string): Promise<Collected> {
  const fail = (error: string): Collected => ({ ok: false, error });
  let tmp: string | undefined;
  try {
    if (!hasBranch(repo, branch)) return { ok: true, picked: 0, note: 'item done with its branch gone: nothing collected' }; // an item that never had a worktree
    if (!hasBranch(repo, fixes)) return fail(`integration branch ${fixes} does not exist`);
    const dirty = (await uncommitted(repo, branch)) ? 'item done with uncommitted files in its worktree: nothing collected for them, worktree kept' : undefined;
    const old = await runA(repo, 'rev-parse', `refs/heads/${fixes}`);
    if ((await runA(repo, 'worktree', 'list', '--porcelain')).split('\n').includes(`branch refs/heads/${fixes}`)) return fail(`integration branch ${fixes} is checked out in a worktree: its files would go out of step; check out another branch there`);
    const notBase = hasBranch(repo, base) ? [`^refs/heads/${base}`] : [];
    const range = [`refs/heads/${fixes}..refs/heads/${branch}`, ...notBase];
    if ((await runA(repo, 'rev-list', '--merges', '--count', ...range)) !== '0') return fail(`${branch} has a merge commit; the pipeline never merges`);
    // --cherry-pick leaves out commits whose patch the fixes branch has already (an item collected before), so a second collect picks nothing.
    const commits = (await runA(repo, 'rev-list', '--reverse', '--topo-order', '--right-only', '--cherry-pick', `refs/heads/${fixes}...refs/heads/${branch}`, ...notBase)).split('\n').filter(Boolean);
    if (!commits.length) return { ok: true, picked: 0, note: dirty ?? 'item done with no new commits on its branch: nothing collected' };
    tmp = mkdtempSync(join(tmpdir(), 'jarvis-collect-'));
    await runA(repo, 'worktree', 'add', '--detach', tmp, old);
    try {
      await runA(tmp, 'cherry-pick', '--empty=drop', ...commits);
    } catch (e) {
      try { await runA(tmp, 'cherry-pick', '--abort'); } catch {}
      if (/Committer identity unknown|Please tell me who you are|empty ident name|unable to auto-detect email/i.test(String((e as { stderr?: string }).stderr))) return fail('collect needs a git identity: set user.name and user.email for the project repo (git config), then resolve with retry');
      return fail(`cherry-pick of ${branch} onto ${fixes} stopped: ${oneLine(e)}`);
    }
    await runA(repo, 'update-ref', '-m', `collect ${branch}`, `refs/heads/${fixes}`, await runA(tmp, 'rev-parse', 'HEAD'), old);
    return { ok: true, picked: commits.length, ...(dirty && { note: dirty }) };
  } catch (e) {
    return fail(`collect of ${branch} into ${fixes} failed: ${oneLine(e)}`);
  } finally {
    if (tmp) { // only the folder made above, which holds nothing of the user's
      try { await runA(repo, 'worktree', 'remove', '--force', tmp); } catch {}
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
