// The /proc sweep and the SIGTERM/SIGKILL escalation a stop uses on the agent CLI's children, against real
// processes: the walk finds the children of a detached tree (the CLI's Bash spawns are setsid'd group leaders,
// so a detached tree mirrors them), every child of a group leader stays in its group, a child that ignores
// SIGTERM dies by the escalation, a pid that is not a group leader gets the plain signal, and a dead root
// walks to nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

import { descendantsOf, terminateChildren } from '../../src/agents/child-pids.ts';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
const hangsTermProof = ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60_000);"];
const left: number[] = []; // every root this file spawned, for after() to end by group
const track = (c: { pid?: number }) => { if (c.pid) left.push(c.pid); return c.pid!; };
after(() => { for (const pid of left) { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} } } });

test('the walk finds the children of a detached tree and terminateChildren ends them', async () => {
  const root = track(spawn('sh', ['-c', 'sleep 300 & sleep 301 & wait'], { detached: true, stdio: 'ignore' }));
  await until(() => descendantsOf(root).length >= 2); // both sleeps are live children now
  const kids = descendantsOf(root);
  assert.ok(kids.length >= 2);
  assert.ok(kids.every((k) => k.pgid === root)); // they stayed in the root's own group, like the CLI's setsid'd Bash spawns: a group signal ends each subtree
  terminateChildren(kids, 400);
  await until(() => descendantsOf(root).length === 0); // the root still waits, its children are gone
});

test('a child that ignores SIGTERM dies by the SIGKILL escalation', async () => {
  const pid = track(spawn(process.execPath, hangsTermProof, { detached: true, stdio: 'ignore' }));
  await until(() => alive(pid));
  terminateChildren([{ pid, pgid: pid }], 300); // a group leader, as the walk reports a setsid'd Bash spawn
  await until(() => !alive(pid)); // the TERM it ignores cannot outlive the 300 ms grace
});

test('a child of a foreign group gets the plain pid signal, never a group one', async () => {
  const pid = track(spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000);'], { stdio: 'ignore' })); // no detached: the test process's group, not its own
  await until(() => alive(pid));
  terminateChildren([{ pid, pgid: 0 }], 60_000); // pgid never matches the pid: the signal goes to the pid alone, and the 60 s escalation never fires before its death
  await until(() => !alive(pid)); // SIGTERM alone ends it
});

test('a root that does not exist walks to nothing', () => {
  assert.deepEqual(descendantsOf(999_999_999), []);
});
