// The OS side of stopping an agent session: the SDK's abort ends only the agent CLI process it spawned, and the
// CLI's background Bash children (each one setsid'd into its own process group, so they survive the CLI's death)
// would outlive the session as orphans. The SDK reports background tasks without pids (BackgroundTaskSummary
// carries ids only), so a stop discovers the CLI's live children by walking /proc parent links down from the CLI
// pid, which the server captures by wrapping the SDK's process spawn (spawnClaudeCodeProcess in agents.ts).

import { readdirSync, readFileSync } from 'node:fs';

// One live descendant of the agent CLI process: its pid and its process group id.
export type ChildPid = { pid: number; pgid: number };

// Every live descendant of root (root itself excluded): one /proc scan, then a parent-link walk. A process
// that exits between readdir and its stat read is skipped; a child the CLI spawns after this scan is invisible
// to the walk, which is why kill snapshots the pids before it ends the CLI.
export function descendantsOf(root: number): ChildPid[] {
  const pgidOf = new Map<number, number>(), kidsOf = new Map<number, number[]>();
  try {
    for (const name of readdirSync('/proc')) {
      if (name[0] < '0' || name[0] > '9') continue;
      let stat: string;
      try { stat = readFileSync(`/proc/${name}/stat`, 'utf8'); } catch { continue; } // it exited in between
      const close = stat.lastIndexOf(')'); // the comm field may contain ')' itself
      if (close < 0) continue;
      const fields = stat.slice(close + 2).split(' '); // state, ppid, pgrp, ...
      if (fields.length < 3) continue;
      const pid = Number(name), ppid = Number(fields[1]);
      pgidOf.set(pid, Number(fields[2]));
      const kids = kidsOf.get(ppid);
      kids ? kids.push(pid) : kidsOf.set(ppid, [pid]);
    }
  } catch { return []; } // /proc is Linux only; with no walk there is nothing to end
  const out: ChildPid[] = [], queue = [root];
  for (let i = 0; i < queue.length; i++) for (const pid of kidsOf.get(queue[i]) ?? []) (queue.push(pid), out.push({ pid, pgid: pgidOf.get(pid) ?? 0 }));
  return out;
}

const sig = (c: ChildPid, s: NodeJS.Signals) => {
  // Group signal when the child leads its own group (the CLI's Bash tool spawns are setsid'd, so this ends their
  // whole subtree); a child of a foreign group, like the server's own, gets the plain pid signal: kill(-pid)
  // with another group's id would signal unrelated processes.
  try { process.kill(c.pgid === c.pid ? -c.pid : c.pid, s); } catch {} // already gone
};

// Ends the CLI's children: SIGTERM now, SIGKILL for whatever is still alive after escalateAfterMs, like the
// SDK's own short grace before it kills the CLI. The caller must snapshot the pids while the CLI still lives:
// once it is dead the children are orphans and no parent link reaches them.
export function terminateChildren(kids: ChildPid[], escalateAfterMs = 5000): void {
  if (!kids.length) return;
  for (const c of kids) sig(c, 'SIGTERM');
  setTimeout(() => { for (const c of kids) sig(c, 'SIGKILL'); }, escalateAfterMs).unref();
}
