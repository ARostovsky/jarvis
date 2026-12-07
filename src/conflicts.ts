// Early conflict check between branches of live agents, no SDK. `git merge-tree --write-tree` trial-merges two commits without touching any branch, worktree, index or file; it only writes unreferenced objects into the object store, which `git gc` prunes. Nothing here resolves, pauses or changes anything: the caller tells the arbiter.
import { execFileSync } from 'node:child_process';

export type Conflict = { a: string; b: string; paths: string[] };

// These calls block the server: one check (all pairs of one branch) gets BUDGET_MS in total, the pairs left after it are skipped.
const BUDGET_MS = 10_000;
let deadline = 0;
const run = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe', timeout: Math.max(1, (deadline || Date.now() + BUDGET_MS) - Date.now()) });
const ok = (repo: string, ...args: string[]) => { try { run(repo, ...args); return true; } catch { return false; } };
let oldGitTold = false;

// What agent branches are checked against: main.
export function baseRef(repo: string): string | undefined {
  const find = (refs: string[]) => refs.find((r) => ok(repo, 'rev-parse', '--verify', '--quiet', r));
  const remote = find(['refs/remotes/origin/main', 'refs/remotes/origin/master']), local = find(['refs/heads/main', 'refs/heads/master']);
  return remote && local && ok(repo, 'merge-base', '--is-ancestor', remote, local) ? local : remote ?? local;
}

// Paths that conflict when `a` and `b` are merged, [] for a clean merge. A failure of git (unrelated histories, a missing ref, a timeout) counts as no conflict: the check is advice, never a gate. A ref git cannot merge exits 1 too, with no output, so no paths.
export function conflictPaths(repo: string, a: string, b: string): string[] {
  try {
    run(repo, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b);
    return [];
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    if (err.status === 129 && !oldGitTold) { oldGitTold = true; console.warn('conflict check is off: git merge-tree --write-tree needs git 2.38 or newer'); }
    if (err.status !== 1) return [];
    return [...new Set((err.stdout ?? '').split('\0').slice(1).filter(Boolean))]; // first field is the tree id
  }
}

// Conflicts of `branch` with the base and with each of `others`. Only branches with commits of their own are checked: a branch with none cannot conflict with anything. `base` conflicts are named with b = base.
export function conflictsOf(repo: string, branch: string, others: string[], base?: string): Conflict[] {
  deadline = Date.now() + BUDGET_MS;
  try { return check(repo, branch, others, base ?? baseRef(repo)); } finally { deadline = 0; }
}
function check(repo: string, branch: string, others: string[], base: string | undefined): Conflict[] {
  const ahead = (ref: string) => { try { return Number(run(repo, 'rev-list', '--count', ref, ...(base ? [`^${base}`] : [])).trim()) > 0; } catch { return false; } };
  if (!ahead(branch)) return [];
  const out: Conflict[] = [];
  const add = (b: string, paths: string[]) => paths.length && out.push({ a: branch, b, paths });
  if (base) add(base, conflictPaths(repo, branch, base));
  for (const o of new Set(others)) if (o !== branch && Date.now() < deadline && ahead(o)) add(o, conflictPaths(repo, branch, o));
  return out;
}
