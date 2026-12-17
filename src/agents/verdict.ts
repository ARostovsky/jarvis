import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { timed, logLine } from '../server/perf.ts';
import { join } from 'node:path';
import { readPlain } from '../notes/notes-layout.ts';

export type Verdict = 'verified' | 'partial' | 'failed' | 'none';

// The first non-empty line of a report must be `VERDICT: verified|partial|failed` (the prompt asks agents for it there; later lines may quote a child's report or sit in a code block); anything else is 'none'. The keyword is upper case, so prose like "verdict: failed tests" does not count. Heading, list, bold and backtick markers around it are fine, the value is case-insensitive.
export function parseVerdict(text: string): Verdict {
  const m = /^[ \t#*_`\d.)-]*VERDICT[*_`]*:?[ \t*_`]*((?i:verified|partial|failed))(?![\w-])/.exec(text.trimStart().split('\n', 1)[0]);
  return m ? (m[1].toLowerCase() as Verdict) : 'none';
}

// Env override: JARVIS_VERIFY_GATE is a JSON object {"<repo path>": "<shell command>"}. Unset, invalid or no entry = none.
// Values of every `KEY: value` line of a report, with the same marker tolerance as parseVerdict (list, heading, bold and backtick markers around the key and the value, so `- **SIGNATURE:** x` and a backticked path are read).
export function reportLines(text: string, key: string): string[] {
  const re = new RegExp(`^[ \\t#*_\`\\d.)>-]*${key}[*_\`]*:[ \\t*_\`]*(.*?)[ \\t*_\`]*$`, 'gm');
  return [...text.matchAll(re)].map((m) => m[1]);
}

// True when a finished report of a step agent is whole and clean enough for the server to route it itself (a step with arbiter: false): the turn succeeded and was the last queued one, the parsed VERDICT is verified, the capped text sent to the parent is the full text, and no server gate failed. The pipeline checks the rest.
export function autoEligible(r: { subtype: string; verdict: string; text: string; brief: string; note: string; queued?: number }): boolean {
  return r.subtype === 'success' && r.verdict === 'verified' && !r.queued && r.brief === r.text && !r.note.includes('[server gate FAILED');
}

export function gateFor(repo: string | undefined, raw = process.env.JARVIS_VERIFY_GATE): string | undefined {
  if (!repo || !raw) return undefined;
  try {
    const cmd = JSON.parse(raw)[repo];
    return typeof cmd === 'string' && cmd.trim() ? cmd : undefined;
  } catch {
    console.warn('JARVIS_VERIFY_GATE is not a JSON object: no gate');
    return undefined;
  }
}

// The workspace's own gate: file `gate` in the root of its notes folder, read at call time. Only for the workspace's project repo. Missing, unreadable or empty file, or no notes folder or project repo = none.
export function gateFromNotes(notes: string | undefined, projectRepo: string | undefined, repo: string | undefined): string | undefined {
  if (!notes || !projectRepo || repo !== projectRepo) return undefined;
  return readPlain(join(notes, 'gate'))?.trim() || undefined;
}

// Order: env override for the repo, then the notes file, else no gate.
export const resolveGate = (repo: string | undefined, notes: string | undefined, projectRepo: string | undefined) => gateFor(repo) ?? gateFromNotes(notes, projectRepo, repo);

// git status args shared with wtChanges in agents.ts: --untracked-files=normal (a config cannot hide untracked files), --ignore-submodules=dirty (a submodule's own config, which the agent can write, never runs here).
export const STATUS_ARGS = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=dirty'];

const execFileP = promisify(execFile);

// False only when git proves the worktree is as it started: `status --porcelain` is empty (ignored files do not count), and HEAD and the branch tip are both still `base` (a commit moved off the branch by a detach or a switch does not hide it). No base, or any git error (a deleted branch too): true, so the gate runs. `at` = extra git options (see wtGit in agents.ts).
export async function hasChanges(cwd: string, base: string | undefined, at: string[] = [], branch?: string, ctx?: string): Promise<boolean> {
  if (!base) return true;
  try {
    const git = (...a: string[]) => timed(`git ${a[0]}`, ctx, async () => (await execFileP('git', ['-C', cwd, ...at, ...a], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })).stdout.trim());
    if (await git(...STATUS_ARGS)) return true;
    const tips = (await git('rev-parse', 'HEAD', ...(branch ? [`refs/heads/${branch}`] : []))).split('\n'); // not a commit count: a reset to an older commit leaves 0 commits beyond base
    return tips.some((t) => t !== base);
  } catch (e) {
    logLine(`hasChanges failed${ctx ? ` ${ctx}` : ''}: ${(e as Error).message.split('\n')[0].slice(0, 200)}`); // treated as changed: the gate runs
    return true;
  }
}

export const GATE_TIMEOUT_S = (() => {
  const n = Number(process.env.JARVIS_VERIFY_GATE_TIMEOUT_S ?? 600);
  return Number.isFinite(n) && n > 0 ? n : 600;
})();

export type GateResult = { ok: boolean; timedOut: boolean; code: number | null; signal: string | null; tail: string; seconds: number };

const TAIL_CHARS = 1500; // what reaches the arbiter, about the size of a capped report
const live = new Set<number>(); // process groups of running gates
const killLive = () => live.forEach((pid) => { try { process.kill(-pid, 'SIGKILL'); } catch {} });
process.on('exit', killLive);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(sig, () => { killLive(); process.kill(process.pid, sig); }); // `exit` does not fire on a signal; the default action runs once the handler is gone

// Runs the command once in cwd, asynchronously. The whole process group is killed on timeout, on kill() and when the shell exits (a background child must not hold the gate open or leak). Never rejects.
export function runGate(cmd: string, cwd: string, timeoutS = GATE_TIMEOUT_S): Promise<GateResult> & { kill: () => void } {
  let kill = () => {};
  const p = new Promise<GateResult>((resolve) => {
    let out = '', timedOut = false, done = false;
    const t0 = Date.now();
    const finish = (code: number | null, extra = '', signal: string | null = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      live.delete(child.pid!);
      resolve({ ok: code === 0 && !timedOut, timedOut, code, signal, seconds: Math.round((Date.now() - t0) / 100) / 10, tail: (out + extra).slice(-TAIL_CHARS).trimEnd().split('\n').slice(-30).join('\n') });
    };
    const child = spawn('sh', ['-c', cmd], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const killGroup = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch {} };
    kill = killGroup;
    live.add(child.pid!);
    const take = (d: string) => { out = (out + d).slice(-TAIL_CHARS); };
    for (const s of [child.stdout, child.stderr]) (s.setEncoding('utf8'), s.on('data', take));
    const timer = setTimeout(() => { timedOut = true; killGroup(); finish(null); }, timeoutS * 1000);
    child.on('error', (e) => finish(null, `\n${(e as NodeJS.ErrnoException).code === 'ENOENT' ? `cannot start the gate: its folder ${cwd} is gone (or sh is missing)` : e.message}`));
    child.on('exit', (code, signal) => { // pipes held by a grandchild that left the group (setsid) would delay 'close' for good: give the output a moment, then settle
      killGroup();
      setTimeout(() => (finish(code, '', signal), child.stdout.destroy(), child.stderr.destroy()), 200);
    });
    child.on('close', (code, signal) => (killGroup(), finish(code, '', signal)));
  });
  return Object.assign(p, { kill: () => kill() });
}

// The line(s) the arbiter reads after the agent's report.
export function gateNote(cmd: string, r: GateResult): string {
  if (r.ok) return `\n[server gate passed: ${cmd} (${r.seconds}s)]`;
  return `\n[server gate FAILED: ${r.timedOut ? 'timed out' : (r.signal ? `killed by ${r.signal}` : `exit ${r.code}`)}: ${cmd} (${r.seconds}s). The VERDICT is downgraded from verified to partial because the gate failed. Last output:]\n${r.tail}`;
}
