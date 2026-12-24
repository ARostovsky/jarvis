// The pipelines config file ($XDG_DATA_HOME/jarvis/pipelines.json): read once when the server starts, validated against
// pipelines-config.schema.json, resolved into one typed object. Mirrors metric-collectors-config.ts.
// Must-have settings (version, enabled, limits.maxPool) stop the server when missing or invalid; any other fault is one warning line and the default is used.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logLine } from '../server/perf.ts';
import { dataFolder } from '../runners/runners-config.ts';
import { nodeAt, validateAgainst } from '../runners/runner-schema.ts';

export type PipelineLimits = { maxPool: number; maxItems: number; gitTimeoutMs: number };
export type PipelinesConfig = {
  enabled: boolean;
  limits: PipelineLimits;
  defaults: { pool: number; scriptTimeoutS: number };
};
export type PipelinesConfigRead = { config?: PipelinesConfig; fatal: string[]; warnings: string[]; created?: string };

const FILE = 'pipelines.json';
const EXAMPLE = new URL('../../templates/pipelines/pipelines.example.json', import.meta.url);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Turns a parsed file into the config. `bad` holds the paths of the optional settings the schema refused: their default is used. Pure, no file access.
export function resolvePipelinesConfig(raw: unknown, bad: string[]): PipelinesConfig {
  const isBad = (key: string) => bad.some((b) => b === key || b.startsWith(`${key}.`));
  const get = (...path: string[]) => {
    const v = path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), raw);
    return v === undefined || isBad(path.join('.')) ? nodeAt('pipeline-config', path)?.default : v;
  };
  const n = (...path: string[]) => get(...path) as number;
  const limits = Object.fromEntries(Object.keys(nodeAt('pipeline-config', ['limits'])!.properties).map((k) => [k, n('limits', k)])) as PipelineLimits;
  return {
    enabled: get('enabled') as boolean,
    limits,
    defaults: { pool: clamp(n('defaults', 'pool'), 1, limits.maxPool), scriptTimeoutS: clamp(n('defaults', 'scriptTimeoutS'), 1, 86_400) },
  };
}

// Reads the file in `dataDir`. A missing file is created from the example (atomic write). Never exits and never logs: the caller prints `fatal` and `warnings`.
export function readPipelinesConfig(dataDir = dataFolder()): PipelinesConfigRead {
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
  const problems = validateAgainst('pipeline-config', raw, FILE);
  const fatal = problems.filter((p) => p.mustHave).map((p) => p.message);
  if (fatal.length) return { fatal, warnings: [], created };
  const warnings: string[] = [];
  const bad = problems.filter((p) => !p.message.endsWith('Remove it or check the spelling.')).map((p) => p.path.join('.'));
  warnings.push(...problems.map((p) => p.message));
  return { config: resolvePipelinesConfig(raw, bad), fatal: [], warnings, created };
}

let current: PipelinesConfig | undefined;
// Loads the file once. A must-have fault prints the messages to stderr and ends the process with code 1; call it before the server listens.
export function initPipelinesConfig(dataDir = dataFolder()): PipelinesConfig {
  const r = readPipelinesConfig(dataDir);
  if (r.created) logLine(`pipelines config: created ${r.created} with defaults`);
  if (!r.config) {
    for (const m of r.fatal) process.stderr.write(`${m}\n`);
    process.exit(1);
  }
  for (const w of r.warnings) logLine(w);
  return current = r.config;
}
// The loaded config; the first call loads it when the server did not.
export const getPipelinesConfig = (): PipelinesConfig => current ??= initPipelinesConfig();
// Tests: replace the loaded config.
export const setPipelinesConfig = (c: PipelinesConfig | undefined) => { current = c; };
