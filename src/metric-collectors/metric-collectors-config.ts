// The metric collectors config file ($XDG_DATA_HOME/jarvis/metric-collectors.json): read once when the server starts, validated against
// metric-collectors-config.schema.json, resolved into one typed object. Mirrors runners-config.ts.
// Must-have settings (version, enabled, paths.sourcesDir, limits.maxConcurrent) stop the server when missing or invalid; any other fault is one warning line and the default is used.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { logLine } from '../server/perf.ts';
import { dataFolder } from '../runners/runners-config.ts';
import { fieldMessage, nodeAt, validateAgainst } from '../runners/runner-schema.ts';

export type CollectorLimits = { maxConcurrent: number; minPollS: number; maxPollS: number; minTimeoutS: number; maxTimeoutS: number; maxRows: number; retentionHours: number };
export type CollectorConfig = {
  enabled: boolean;
  paths: { sourcesDir: string };
  limits: CollectorLimits;
  defaults: { pollS: number; timeoutS: number };
};
export type CollectorConfigRead = { config?: CollectorConfig; fatal: string[]; warnings: string[]; created?: string };

const FILE = 'metric-collectors.json';
const EXAMPLE = new URL('../../templates/metric-collector/metric-collectors.example.json', import.meta.url);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const home = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Turns a parsed file into the config. `bad` holds the paths of the optional settings the schema refused: their default is used. Pure, no file access.
export function resolveCollectorConfig(raw: unknown, bad: string[]): CollectorConfig {
  const isBad = (key: string) => bad.some((b) => b === key || b.startsWith(`${key}.`));
  const get = (...path: string[]) => {
    const v = path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), raw);
    return v === undefined || isBad(path.join('.')) ? nodeAt('collector-config', path)?.default : v;
  };
  const n = (...path: string[]) => get(...path) as number;
  const limits = Object.fromEntries(Object.keys(nodeAt('collector-config', ['limits'])!.properties).map((k) => [k, n('limits', k)])) as CollectorLimits;
  return {
    enabled: get('enabled') as boolean,
    paths: { sourcesDir: home(get('paths', 'sourcesDir') as string) },
    limits,
    defaults: {
      pollS: clamp(n('defaults', 'pollS'), limits.minPollS, limits.maxPollS),
      timeoutS: clamp(n('defaults', 'timeoutS'), limits.minTimeoutS, limits.maxTimeoutS),
    },
  };
}

// Reads the file in `dataDir`. A missing file is created from the example (atomic write). Never exits and never logs: the caller prints `fatal` and `warnings`.
export function readCollectorConfig(dataDir = dataFolder()): CollectorConfigRead {
  const file = join(dataDir, FILE);
  let created: string | undefined;
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, readFileSync(EXAMPLE));
    renameSync(tmp, file);
    created = file;
  }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    return { fatal: [`${FILE}: ${file} is not valid JSON (${(e as Error).message}). Fix the file or delete it to get the defaults. Jarvis does not start.`], warnings: [], created };
  }
  const problems = validateAgainst('collector-config', raw, FILE);
  const fatal = problems.filter((p) => p.mustHave).map((p) => p.message);
  if (fatal.length) return { fatal, warnings: [], created };
  const warnings: string[] = [];
  const bad = problems.filter((p) => !p.message.endsWith('Remove it or check the spelling.')).map((p) => p.path.join('.'));
  warnings.push(...problems.map((p) => p.message));
  const config = resolveCollectorConfig(raw, bad);
  if (!isAbsolute(config.paths.sourcesDir)) return { fatal: [fieldMessage('collector-config', FILE, ['paths', 'sourcesDir'], `is ${JSON.stringify((raw as any).paths?.sourcesDir)}`, undefined, ' Jarvis does not start.')], warnings: [], created };
  return { config, fatal: [], warnings, created };
}

let current: CollectorConfig | undefined;
// Loads the file once. A must-have fault prints the messages to stderr and ends the process with code 1; call it before the server listens.
export function initCollectorConfig(dataDir = dataFolder()): CollectorConfig {
  const r = readCollectorConfig(dataDir);
  if (r.created) logLine(`metric collectors config: created ${r.created} with defaults`);
  if (!r.config) {
    for (const m of r.fatal) process.stderr.write(`${m}\n`);
    process.exit(1);
  }
  for (const w of r.warnings) logLine(w);
  return current = r.config;
}
// The loaded config; the first call loads it when the server did not.
export const getCollectorConfig = (): CollectorConfig => current ??= initCollectorConfig();
// Tests: replace the loaded config.
export const setCollectorConfig = (c: CollectorConfig | undefined) => { current = c; };
// The sample history window of the config, in milliseconds (the store and the sink prune against it).
export const retentionMs = () => getCollectorConfig().limits.retentionHours * 3600_000;
