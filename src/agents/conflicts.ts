// Early conflict check between branches of live agents, no SDK. `git merge-tree --write-tree` trial-merges two commits without touching any branch, worktree, index or file; it only writes unreferenced objects into the object store, which `git gc` prunes. Nothing here resolves, pauses or changes anything: the caller tells the arbiter.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { timed, logLine, allow } from '../server/perf.ts';
import type { Status } from './agents-types.ts';

export type Conflict = { a: string; b: string; paths: string[] };

// A lane the arbiter may still have to sequence: working now, or idle/error for less than the TTL, on the same
// idleSince clock the sweep reads (src/agents/idle-ttl.ts). ttl 0 (the knob off) keeps the old filter: every
// non-stopped lane is live. An undefined idleSinceMs counts as stale: excluded.
export const laneLive = (status: Status, idleSinceMs: number | undefined, ttlMinutes: number, now: number): boolean =>
  status === 'running' || status === 'waiting' || status === 'parked' ||
  (status === 'idle' || status === 'error') && (ttlMinutes === 0 || (idleSinceMs !== undefined && now - idleSinceMs < ttlMinutes * 60_000));

// The git calls are async, so the event loop stays free; one check (all pairs of one branch) still gets BUDGET_MS in total, the pairs left after it are skipped.
const BUDGET_MS = 10_000;
const execFileP = promisify(execFile);
// ctx: what the caller wants in the slow-call log (a workspace id); deadline: absolute ms of the check's budget.
type Run = { ctx?: string; deadline: number };
const run = (r: Run, repo: string, ...args: string[]) => timed(`git ${args[0]}`, r.ctx, async () => (await execFileP('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: Math.max(1, r.deadline - Date.now()) })).stdout);
const ok = async (r: Run, repo: string, ...args: string[]) => { try { await run(r, repo, ...args); return true; } catch { return false; } };
let oldGitTold = false;

// What agent branches are checked against: main.
export async function baseRef(repo: string, r: Run = { deadline: Date.now() + BUDGET_MS }): Promise<string | undefined> {
  const find = async (refs: string[]) => { for (const x of refs) if (await ok(r, repo, 'rev-parse', '--verify', '--quiet', x)) return x; };
  const remote = await find(['refs/remotes/origin/main', 'refs/remotes/origin/master']), local = await find(['refs/heads/main', 'refs/heads/master']);
  return remote && local && (await ok(r, repo, 'merge-base', '--is-ancestor', remote, local)) ? local : remote ?? local;
}

// Paths that conflict when `a` and `b` are merged, [] for a clean merge. A failure of git (unrelated histories, a missing ref, a timeout) counts as no conflict: the check is advice, never a gate. A ref git cannot merge exits 1 too, with no output, so no paths.
export async function conflictPaths(repo: string, a: string, b: string, r: Run = { deadline: Date.now() + BUDGET_MS }): Promise<string[]> {
  try {
    await run(r, repo, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b);
    return [];
  } catch (e) {
    const err = e as { code?: number | string; stdout?: string }; // async execFile: the exit status is `code`
    if (err.code === 129 && !oldGitTold) { oldGitTold = true; console.warn('conflict check is off: git merge-tree --write-tree needs git 2.38 or newer'); }
    if (err.code !== 1) {
      if (err.code !== 129 && allow('merge-tree failed', 10_000)) logLine(`conflict check${r.ctx ? ` ${r.ctx}` : ''}: git merge-tree failed (${err.code ?? 'no exit code'}), counted as no conflict`);
      return [];
    }
    return [...new Set((err.stdout ?? '').split('\0').slice(1).filter(Boolean))]; // first field is the tree id
  }
}

// Conflicts of `branch` with the base and with each of `others`. Only branches with commits of their own are checked: a branch with none cannot conflict with anything. `base` conflicts are named with b = base.
export async function conflictsOf(repo: string, branch: string, others: string[], base?: string, ctx?: string): Promise<Conflict[]> {
  const r: Run = { ctx, deadline: Date.now() + BUDGET_MS };
  return check(r, repo, branch, others, base ?? await baseRef(repo, r));
}
async function check(r: Run, repo: string, branch: string, others: string[], base: string | undefined): Promise<Conflict[]> {
  const ahead = async (ref: string) => { try { return Number((await run(r, repo, 'rev-list', '--count', ref, ...(base ? [`^${base}`] : []))).trim()) > 0; } catch { return false; } };
  if (!(await ahead(branch))) return [];
  const out: Conflict[] = [];
  const add = (b: string, paths: string[]) => paths.length && out.push({ a: branch, b, paths });
  if (base) add(base, await conflictPaths(repo, branch, base, r));
  for (const o of new Set(others)) if (o !== branch && Date.now() < r.deadline && await ahead(o)) add(o, await conflictPaths(repo, branch, o, r));
  return out;
}
