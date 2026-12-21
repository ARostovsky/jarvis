// Process half of a pipeline script step: one argv command, never a shell (the runner sources of src/runners/runner-process.ts are the precedent).
// A placeholder fills one whole argv word, so item text never reaches a shell and is never split into words.
import { spawn } from 'node:child_process';

export type ScriptRun = { code: number | null; stdout: string; stderr: string; timedOut?: boolean; error?: string };
export type ScriptHandle = { done: Promise<ScriptRun>; kill: () => void };

const TAIL = 512 * 1024; // the captured output keeps at most this much of its tail, so a chatty command cannot grow memory without bound

// Spawns one command and settles when it ends. Detached, so the timer's group SIGKILL takes the whole child tree; `kill` works before and after settle (an extra signal changes nothing). `error` is the spawn failure, `code` null then and for a killed child; a timeout sets `timedOut`.
export function runScriptCommand(argv: string[], o: { cwd: string; timeoutMs: number }): ScriptHandle {
  let out = '', err = '', timedOut = false, settled = false;
  const keep = (s: string, d: string) => (s + d).slice(-TAIL);
  let child;
  try {
    child = spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  } catch (e) {
    return { done: Promise.resolve({ code: null, stdout: '', stderr: '', error: (e as Error).message.slice(0, 300) }), kill: () => {} };
  }
  const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
  const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
  const done = new Promise<ScriptRun>((resolve) => {
    const settle = (code: number | null, error?: string) => {
      if (settled) return; // error and close both fire on a failed spawn: the first answer wins
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err, ...(timedOut && { timedOut: true }), ...(error && { error }) });
    };
    child.stdout?.on('data', (d) => { out = keep(out, String(d)); });
    child.stderr?.on('data', (d) => { err = keep(err, String(d)); });
    child.on('error', (e) => settle(null, e.message.slice(0, 300)));
    child.on('close', (code) => settle(code));
  });
  return { done, kill };
}
