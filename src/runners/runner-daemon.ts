// Process half of daemon runners: spawn in an own process group, pid and lock files, the /proc check, the kill ladder, the capped stderr log, the status file.
// State per runner lives in <stateDir>/<runnerId>/{pid,proc.json,lock,status.json,stderr.log}. The supervisor logic (queue turns, backoff, restart policy) is in runners.ts.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRunnersConfig } from './runners-config.ts';
import { sizeText } from './runner-sources.ts';

export const runnerDir = (runnerId: string) => join(getRunnersConfig().paths.stateDir, runnerId);
export const statusFile = (runnerId: string) => join(runnerDir(runnerId), 'status.json');
const pidFile = (runnerId: string) => join(runnerDir(runnerId), 'pid');
const recordFile = (runnerId: string) => join(runnerDir(runnerId), 'proc.json');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Runner ids of the daemons this server runs now (started or re-attached): `limits.maxDaemons` counts them.
export const runningDaemons = new Set<string>();

export function readPid(runnerId: string): number | undefined {
  try { const n = Number(readFileSync(pidFile(runnerId), 'utf8').trim()); return Number.isInteger(n) && n > 1 ? n : undefined; } catch { return undefined; }
}
// The pid file goes with its record; a daemon that is still ours and alive keeps both (see killDaemon).
export const removePid = (runnerId: string) => { rmSync(pidFile(runnerId), { force: true }); rmSync(recordFile(runnerId), { force: true }); };
export function pidAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } }
// The start time of a process in clock ticks since boot (field 22 of /proc/<pid>/stat), or undefined when it is gone or a zombie.
export function procStart(pid: number): string | undefined {
  try {
    const rest = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()!.split(' '); // the name in field 2 may hold spaces and brackets: cut after the last ")"
    return rest[0] === 'Z' || rest[0] === 'X' ? undefined : rest[19];
  } catch { return undefined; }
}
// What spawn recorded: the pid and its start time pin the process (a reused pid has another start time), `type` and `ws` let a scan find the daemons of one runner type in one workspace.
type ProcRecord = { pid: number; start: string; argv: string[]; type: string; ws: string };
export function readRecord(runnerId: string): ProcRecord | undefined {
  try { const r = JSON.parse(readFileSync(recordFile(runnerId), 'utf8')); return typeof r?.pid === 'number' && typeof r.start === 'string' ? r : undefined; } catch { return undefined; }
}
// True when `pid` is the process spawn recorded for this runner: alive, same start time. The argv is not compared (a shebang, an exec or a changed process title changes /proc/<pid>/cmdline).
export const daemonUp = (runnerId: string, pid: number) => pidAlive(pid) && readRecord(runnerId)?.pid === pid && procStart(pid) === readRecord(runnerId)?.start;
// Runner ids in the state folder whose record is of this type and workspace and whose pid file exists.
export function daemonsOfType(type: string, ws: string): string[] {
  try { return readdirSync(getRunnersConfig().paths.stateDir).filter((id) => { const r = readRecord(id); return r?.type === type && r.ws === ws && readPid(id) !== undefined; }); } catch { return []; }
}

// Cuts a log that grew past `max` bytes to its newest half (in place: the daemon keeps writing to the same file).
export function capLog(file: string, max = getRunnersConfig().limits.maxLogBytes) {
  try {
    const size = statSync(file).size;
    if (size <= max) return;
    const keep = Math.floor(max / 2), buf = readFileSync(file).subarray(size - keep);
    truncateSync(file, 0);
    writeFileSync(file, buf, { flag: 'a' });
  } catch { /* no log yet */ }
}

export const capStderr = (runnerId: string) => capLog(join(runnerDir(runnerId), 'stderr.log'));

export type Spawned = { ok: true; pid: number } | { ok: false; error: string };
// Starts the daemon. The O_EXCL lock file is held until the pid file is written and refuses a second start at the same time; a lock older than 10 s is a crash leftover and is taken over. A live daemon of this runner (per its record) is never started twice.
export function spawnDaemon(o: { runnerId: string; itemId: string; type: string; ws: string; argv: string[]; cwd: string; env: Record<string, string> }): Spawned {
  const dir = runnerDir(o.runnerId), lock = join(dir, 'lock');
  mkdirSync(dir, { recursive: true });
  const take = () => closeSync(openSync(lock, 'wx'));
  try { take(); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, error: (e as Error).message };
    let age = 0;
    try { age = Date.now() - statSync(lock).mtimeMs; } catch { /* gone */ }
    if (age < 10_000) return { ok: false, error: 'another start of this runner is in progress' };
    rmSync(lock, { force: true });
    try { take(); } catch (e2) { return { ok: false, error: (e2 as Error).message }; }
  }
  let fd: number | undefined;
  try {
    const live = readPid(o.runnerId);
    if (live !== undefined && daemonUp(o.runnerId, live)) return { ok: false, error: 'this runner already has a live daemon' };
    const log = join(dir, 'stderr.log');
    capLog(log);
    rmSync(statusFile(o.runnerId), { force: true }); // the last run's status must not pass for the new daemon's (it also gates the first SIGUSR1)
    fd = openSync(log, 'a');
    const child = spawn(o.argv[0], o.argv.slice(1), {
      cwd: o.cwd, detached: true, stdio: ['ignore', fd, fd],
      env: { ...o.env, JARVIS_RUNNER_ID: o.itemId, JARVIS_RUNNER_STATUS_FILE: statusFile(o.runnerId) },
    });
    child.on('error', () => {}); // a missing program is seen as an exit by the supervisor
    child.unref();
    if (!child.pid) return { ok: false, error: `cannot start ${o.argv[0]}` };
    const start = procStart(child.pid);
    if (start === undefined) return { ok: false, error: `${o.argv[0]} exited at once` };
    writeFileSync(recordFile(o.runnerId), JSON.stringify({ pid: child.pid, start, argv: o.argv, type: o.type, ws: o.ws }));
    writeFileSync(pidFile(o.runnerId), String(child.pid));
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 300) };
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(lock, { force: true });
  }
}

// SIGTERM to the process group, SIGKILL after `limits.killGraceS`. Does nothing to a pid that is not the recorded daemon. The pid file goes only when the daemon is gone or was never ours: a daemon that survives SIGKILL keeps it.
export async function killDaemon(runnerId: string, pid: number | undefined = readPid(runnerId)) {
  const up = () => pid !== undefined && daemonUp(runnerId, pid);
  if (pid !== undefined && up()) {
    const sig = (s: NodeJS.Signals) => { try { process.kill(-pid, s); } catch { try { process.kill(pid, s); } catch { /* gone */ } } };
    sig('SIGTERM');
    const until = Date.now() + getRunnersConfig().limits.killGraceS * 1000;
    while (up() && Date.now() < until) await sleep(25);
    if (up()) { sig('SIGKILL'); for (let i = 0; i < 40 && up(); i++) await sleep(25); }
  }
  if (up()) return; // still alive and not killed: keep the pid file, the next stop tries again
  removePid(runnerId);
  runningDaemons.delete(runnerId);
}

// The mtime of the status file in ns (as text), or undefined when there is none: a change means the daemon wrote it.
export function statusStamp(runnerId: string): string | undefined {
  try { return String(statSync(statusFile(runnerId), { bigint: true }).mtimeNs); } catch { return undefined; }
}
// The status text, undefined when there is no file, or {error} when it is larger than `limits.maxOutputBytes` (it is not read then).
export function readStatus(runnerId: string): string | { error: string } | undefined {
  try {
    const max = getRunnersConfig().limits.maxOutputBytes, size = statSync(statusFile(runnerId)).size;
    return size > max ? { error: `status file larger than ${sizeText(max)}` } : readFileSync(statusFile(runnerId), 'utf8');
  } catch { return undefined; }
}
