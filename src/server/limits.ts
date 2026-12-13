// Optional resource limits for the daemon: `jarvis start` wraps it in a systemd user scope. Off unless a JARVIS_LIMIT_* variable is set; no numbers are built in.
import { spawnSync } from 'node:child_process';

export type Limits = { cpu?: string; memory?: string; memoryMax?: string; swapMax?: string; tasks?: string };

export const limitsFromEnv = (env: NodeJS.ProcessEnv = process.env): Limits => {
  const v = (k: string) => env[k]?.trim() || undefined;
  return { cpu: v('JARVIS_LIMIT_CPU'), memory: v('JARVIS_LIMIT_MEMORY'), memoryMax: v('JARVIS_LIMIT_MEMORY_MAX'), swapMax: v('JARVIS_LIMIT_SWAP_MAX'), tasks: v('JARVIS_LIMIT_TASKS') };
};

// "44G" passes to systemd as is (its suffixes are upper case only); "50%" of RAM becomes bytes. Zero is refused: MemoryMax=0 is out of range, MemoryHigh=0 throttles everything.
const size = (name: string, s: string, ram: number) => {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(s);
  const bytes = m ? Math.floor(ram * Number(m[1]) / 100) : /^\d+(?:\.\d+)?[KMGT]?$/.test(s) ? Number.parseFloat(s) : Number.NaN;
  if (!(bytes > 0)) throw new Error(`${name}: "${s}" is neither a percent above 0 nor a size like 44G`);
  return m ? String(bytes) : s;
};

/** Properties for `systemd-run -p`; empty when no limit is set. Throws on a malformed value. */
export function limitProps(l: Limits, cpus: number, ram: number): string[] {
  const p: string[] = [];
  if (l.cpu) {
    const m = /^(\d+(?:\.\d+)?)%$/.exec(l.cpu);
    if (!m || !(Number(m[1]) > 0 && Number(m[1]) <= 100)) throw new Error(`JARVIS_LIMIT_CPU: "${l.cpu}" is not a percent above 0 and up to 100 like 85%`);
    p.push(`CPUQuota=${Math.max(1, Math.round(Number(m[1]) * cpus))}%`); // 100% = one CPU
  }
  if (l.memory) p.push(`MemoryHigh=${size('JARVIS_LIMIT_MEMORY', l.memory, ram)}`);
  if (l.memoryMax) p.push(`MemoryMax=${size('JARVIS_LIMIT_MEMORY_MAX', l.memoryMax, ram)}`);
  if (l.swapMax) p.push(`MemorySwapMax=${size('JARVIS_LIMIT_SWAP_MAX', l.swapMax, ram)}`);
  if (l.tasks) {
    if (!/^[1-9]\d*$/.test(l.tasks)) throw new Error(`JARVIS_LIMIT_TASKS: "${l.tasks}" is not a whole number >= 1`);
    p.push(`TasksMax=${l.tasks}`);
  }
  return p;
}

/** Runs `true` with the same wrapper, so a missing systemd user session and a value systemd rejects both fall back instead of failing the daemon start. Returns why it failed, or '' when it works. */
export const probe = (wrapper: string[]): string => {
  if (process.platform !== 'linux') return 'needs Linux with a systemd user session';
  const r = spawnSync(wrapper[0], [...wrapper.slice(1), 'true'], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000 });
  return r.status === 0 ? '' : r.error?.message || r.stderr.trim().split('\n')[0] || `exit ${r.status ?? r.signal}`;
};

/** The command to spawn: `cmd` itself, or wrapped in a scope. `note` says why limits were skipped. */
export function limitedCommand(cmd: string[], l: Limits, cpus: number, ram: number, check: (wrapper: string[]) => string = probe): { argv: string[]; note?: string } {
  let props: string[];
  try { props = limitProps(l, cpus, ram); } catch (e) { return { argv: cmd, note: `limits skipped: ${(e as Error).message}` }; }
  if (!props.length) return { argv: cmd };
  const wrapper = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=jarvis.slice', ...props.flatMap((x) => ['-p', x]), '--'];
  const why = check(wrapper);
  if (why) return { argv: cmd, note: `limits skipped: systemd-run --user failed (${why})` };
  return { argv: [...wrapper, ...cmd] };
}
