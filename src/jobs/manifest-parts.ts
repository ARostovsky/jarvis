// Manifest rules shared by job sources and metric sources: name, limits, and the env, command and cwd checks. Pure, no imports from the registry.
import { basename } from 'node:path';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// The tests lower the minimum poll and slow interval with JARVIS_JOBS_MIN_POLL_S.
export function limits() {
  const t = Number(process.env.JARVIS_JOBS_MIN_POLL_S);
  const test = Number.isFinite(t) && t > 0;
  return { minPollS: test ? t : 15, minSlowS: test ? t : 900, maxSlowS: 3600, minTimeoutS: test ? Math.min(5, t) : 5 };
}
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const strList = (v: unknown, what: string, max: number, len: number): string[] => {
  if (!Array.isArray(v) || v.length > max || v.some((s) => typeof s !== 'string' || !s || s.length > len || s.includes('\0'))) throw new Error(`manifest: ${what} must be a list of at most ${max} non-empty strings`);
  return v as string[];
};
export const num = (v: unknown, def: number, what: string) => {
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`manifest: ${what} must be a number`);
  return v;
};

// The command must run no LLM; `{id` is a job placeholder that never belongs in a command.
export function checkCommand(command: string[]) {
  if (command.some((c) => c.includes('{id'))) throw new Error('manifest: command must not hold {id} or {ids}');
  if (/^claude/.test(basename(command[0]))) throw new Error('manifest: the command may not be a claude binary (job sources are deterministic, no LLM)');
  if (command.some((c) => basename(c) === 'claude')) throw new Error('manifest: the command may not run claude (job sources are deterministic, no LLM)');
}
export function parseCwd(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !v || v.includes('\0')) throw new Error('manifest: cwd must be a path string or null');
  return v;
}
export function parseEnv(raw: unknown): { pass: string[]; set: Record<string, string> } {
  const env = raw === undefined ? {} : raw;
  if (!isObj(env)) throw new Error('manifest: env must be an object');
  const envName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
  const pass = env.pass === undefined ? [] : strList(env.pass, 'env.pass', 30, 64);
  for (const n of pass) if (!envName.test(n) || /^(ANTHROPIC_|CLAUDE)/i.test(n)) throw new Error(`manifest: env.pass "${n}" is not allowed`);
  const set: Record<string, string> = {};
  if (env.set !== undefined) {
    if (!isObj(env.set)) throw new Error('manifest: env.set must be an object');
    for (const [k, v] of Object.entries(env.set)) {
      if (!envName.test(k) || /^(ANTHROPIC_|CLAUDE)/i.test(k) || /^(PATH|PYTHONPATH|PYTHONHOME|NODE_OPTIONS|NODE_PATH|PERL5LIB|RUBYLIB|BASH_ENV|LD_AUDIT|LD_PRELOAD|LD_LIBRARY_PATH)$/.test(k) || /^(LD_|DYLD_)/.test(k) || typeof v !== 'string' || v.length > 500 || v.includes('\0')) throw new Error(`manifest: env.set.${k} is not allowed`);
      set[k] = v;
    }
  }
  return { pass, set };
}
export function parseDescription(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 300 || /[\r\n]/.test(v)) throw new Error('manifest: description must be one non-empty line, at most 300 chars');
  return v.trim();
}
