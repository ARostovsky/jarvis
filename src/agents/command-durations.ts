// Command durations: one machine-wide command-durations.jsonl in the data dir (all workspaces use it), one line per
// completed Bash tool call of any agent, so cmd_estimate (the tool every agent gets next to host_load) can answer how
// long a command took here before. Never the raw command line: only the normalized key, in which environment-
// assignment values (the usual home of secrets and tokens) and the leading cd-compound prefix are stripped, but paths
// and arguments stay. Not the event log: this file is pruned by rewriting, which the event log never is.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const CMD_KEEP = 50; // the newest entries per key the prune keeps
export const CMD_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
export type CmdDuration = { t: number; key: string; project: string; durS: number; ms: number };

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

// The normalized key of a command, matched exactly by cmd_estimate: environment-assignment tokens (FOO=bar) drop
// wherever they sit, so an assignment value must never reach the key (a lone assignment stays: it is the whole
// command), and a leading cd-compound prefix (`cd <dir> &&` or `cd <dir>;`) drops, so `cd /abs/path && npm test`
// matches `npm test`. Everything else stays verbatim, whitespace runs collapse: commands that differ never pool.
// `npx playwright test foo.spec.ts --workers=4` -> itself, exactly.
export function normalizeCommand(cmd: string): string {
  let s = cmd.trim().replace(/\s+/g, ' ');
  const cd = s.match(/^cd (?:[^\s;&|]+|"[^"]*"|'[^']*')\s*(?:&&|;)\s*(.+)$/); // only a leading prefix, with a rest after it
  if (cd) s = cd[1];
  const toks = s.split(' ').filter(Boolean);
  const kept = toks.filter((t) => !ENV_ASSIGN.test(t));
  return (kept.length ? kept : toks).join(' ');
}

export function appendCmdDuration(file: string, e: CmdDuration) {
  mkdirSync(dirname(file), { recursive: true });
  terminateLog(file); // a crash can leave a torn last line; the next append would merge into it
  appendFileSync(file, JSON.stringify(e) + '\n');
}

// Ends a file whose last line has no newline (a crash wrote it half) so the next append starts a fresh line.
function terminateLog(file: string) {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, b = Buffer.alloc(1);
    if (size && readSync(fd, b, 0, 1, size - 1) && b[0] !== 10) appendFileSync(file, '\n');
  } catch {} finally { if (fd !== undefined) closeSync(fd); }
}

const parse = (line: string): CmdDuration | undefined => {
  try {
    const e = JSON.parse(line);
    return e && Number.isFinite(e.t) && typeof e.key === 'string' && typeof e.project === 'string' && Number.isFinite(e.ms) ? (e as CmdDuration) : undefined;
  } catch { return undefined; } // a torn last line after a crash
};

export function readCmdDurations(file: string): CmdDuration[] {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(parse).filter((e): e is CmdDuration => !!e); } catch { return []; }
}

// At server start: drop entries older than CMD_MAX_AGE_MS and keep the newest CMD_KEEP per key, one pass, rewrite via
// temp file and rename (a crash or failed write loses nothing, the old file stays). Returns the entries kept, or
// undefined when nothing needed removing or the rewrite failed (the file is then as it was).
export function pruneCmdDurations(file: string, now: number = Date.now()): CmdDuration[] | undefined {
  let all: CmdDuration[] = [];
  let junk = 0;
  try { for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const e = parse(line); if (e) all.push(e); else junk++; } } catch { return undefined; }
  const byKey = new Map<string, CmdDuration[]>();
  for (const e of all) { const a = byKey.get(e.key); if (a) a.push(e); else byKey.set(e.key, [e]); }
  const kept: CmdDuration[] = [];
  for (const a of byKey.values()) kept.push(...a.filter((e) => e.t >= now - CMD_MAX_AGE_MS).sort((x, y) => x.t - y.t).slice(-CMD_KEEP));
  if (kept.length === all.length && !junk) return undefined;
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, kept.map((e) => JSON.stringify(e) + '\n').join(''));
    renameSync(tmp, file);
    return kept;
  } catch {
    try { rmSync(tmp, { force: true }); } catch {}
    return undefined;
  }
}

export type CmdEstimate = { count: number; medianS: number | null; p90S: number | null; lastS: number | null };

// The history of one normalized key: median (a hang must not drag it), p90 (carries the tail) and the last run, in
// seconds with one decimal. count 0 = unknown command. Reads only the store, runs nothing.
export function cmdEstimate(file: string, cmd: string, now: number = Date.now()): CmdEstimate {
  const key = normalizeCommand(cmd);
  const rows = readCmdDurations(file).filter((e) => e.key === key && e.t >= now - CMD_MAX_AGE_MS);
  if (!rows.length) return { count: 0, medianS: null, p90S: null, lastS: null };
  const s = (ms: number) => Math.round(ms / 100) / 10;
  const sorted = rows.map((e) => e.ms).sort((a, b) => a - b);
  const last = rows.reduce((a, e) => (e.t > a.t ? e : a));
  return { count: sorted.length, medianS: s(sorted[Math.floor(sorted.length / 2)]), p90S: s(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)]), lastS: s(last.ms) };
}
