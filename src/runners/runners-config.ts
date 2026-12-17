// The runners config file ($XDG_DATA_HOME/jarvis/runners.json): read once when the server starts, validated against runners-config.schema.json, resolved into one typed object.
// Must-have settings (version, enabled, paths.sourcesDir, limits.maxProcesses) stop the server when missing or invalid; any other fault is one warning line and the default is used.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { logLine } from '../server/perf.ts';
import { fieldMessage, nodeAt, validateAgainst } from './runner-schema.ts';

export type RunnersLimits = {
  maxProcesses: number; maxDaemons: number; minPollS: number; maxPollS: number; minTimeoutS: number; maxTimeoutS: number; minSlowS: number; maxSlowS: number;
  maxIdsCap: number; maxOutputBytes: number; maxLogBytes: number; maxFolderFiles: number; maxFolderBytes: number; backoffMaxS: number; unreachableNoticeMin: number; killGraceS: number;
};
export type RunnersConfig = {
  enabled: boolean;
  paths: { sourcesDir: string; stateDir: string };
  limits: RunnersLimits;
  defaults: { pollS: number; timeoutS: number; queueTickS: number; maxIds: number };
  queues: Record<string, { tickS: number }>;
  log: { dispatch: boolean; redactArgPrefixes: string[] };
};
export type ConfigRead = { config?: RunnersConfig; fatal: string[]; warnings: string[]; created?: string };

const FILE = 'runners.json';
// The Jarvis data folder, as local-file.ts has it (DATA_DIR), read at call time so a test can set XDG_DATA_HOME first.
export const dataFolder = () => join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis');
const EXAMPLE = new URL('../../templates/runner-source/runners.example.json', import.meta.url);
const TYPE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const home = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Turns a parsed file into the config. `bad` holds the paths of the optional settings the schema refused: their default is used. Pure, no file access.
export function resolveRunnersConfig(raw: unknown, bad: string[], dataDir: string, warn: (m: string) => void = () => {}): RunnersConfig {
  const isBad = (key: string) => bad.some((b) => b === key || b.startsWith(`${key}.`));
  const get = (...path: string[]) => {
    const v = path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), raw);
    return v === undefined || isBad(path.join('.')) ? nodeAt('config', path)?.default : v;
  };
  const n = (...path: string[]) => get(...path) as number;
  const limits = Object.fromEntries(Object.keys(nodeAt('config', ['limits'])!.properties).map((k) => [k, n('limits', k)])) as RunnersLimits;
  const sourcesDir = home(get('paths', 'sourcesDir') as string);
  let stateDir = get('paths', 'stateDir') as string;
  stateDir = stateDir.startsWith('<data>') ? join(dataDir, 'runners') : home(stateDir);
  if (!isAbsolute(stateDir)) {
    warn(fieldMessage('config', FILE, ['paths', 'stateDir'], `is ${JSON.stringify(get('paths', 'stateDir'))}`, undefined, ` Using the default ${JSON.stringify(join(dataDir, 'runners'))}.`));
    stateDir = join(dataDir, 'runners');
  }
  const queues: RunnersConfig['queues'] = {};
  if (isObj((raw as any)?.queues)) {
    for (const [name, q] of Object.entries<any>((raw as any).queues)) if (TYPE_NAME.test(name) && !isBad(`queues.${name}`) && isObj(q) && typeof q.tickS === 'number') queues[name] = { tickS: q.tickS };
  }
  return {
    enabled: get('enabled') as boolean,
    paths: { sourcesDir, stateDir },
    limits,
    defaults: {
      pollS: clamp(n('defaults', 'pollS'), limits.minPollS, limits.maxPollS),
      timeoutS: clamp(n('defaults', 'timeoutS'), limits.minTimeoutS, limits.maxTimeoutS),
      queueTickS: n('defaults', 'queueTickS'),
      maxIds: clamp(n('defaults', 'maxIds'), 1, limits.maxIdsCap),
    },
    queues,
    log: { dispatch: get('log', 'dispatch') as boolean, redactArgPrefixes: get('log', 'redactArgPrefixes') as string[] },
  };
}

// Reads the file in `dataDir`. A missing file is created from the example (atomic write). Never exits and never logs: the caller prints `fatal` and `warnings`.
export function readRunnersConfig(dataDir = dataFolder()): ConfigRead {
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
  const problems = validateAgainst('config', raw, FILE);
  const fatal = problems.filter((p) => p.mustHave).map((p) => p.message);
  if (fatal.length) return { fatal, warnings: [], created };
  const warnings: string[] = [];
  const bad = problems.filter((p) => !p.message.endsWith('Remove it or check the spelling.')).map((p) => p.path.join('.'));
  warnings.push(...problems.map((p) => p.message));
  const config = resolveRunnersConfig(raw, bad, dataDir, (m) => warnings.push(m));
  if (!isAbsolute(config.paths.sourcesDir)) return { fatal: [fieldMessage('config', FILE, ['paths', 'sourcesDir'], `is ${JSON.stringify((raw as any).paths.sourcesDir)}`, undefined, ' Jarvis does not start.')], warnings: [], created };
  return { config, fatal: [], warnings, created };
}

let current: RunnersConfig | undefined;
// Loads the file once. A must-have fault prints the messages to stderr and ends the process with code 1; call it before the server listens.
export function initRunnersConfig(dataDir = dataFolder()): RunnersConfig {
  const r = readRunnersConfig(dataDir);
  if (r.created) logLine(`runners config: created ${r.created} with defaults`);
  if (!r.config) {
    for (const m of r.fatal) process.stderr.write(`${m}\n`);
    process.exit(1);
  }
  for (const w of r.warnings) logLine(w);
  return current = r.config;
}
// The loaded config; the first call loads it when the server did not.
export const getRunnersConfig = (): RunnersConfig => current ??= initRunnersConfig();
// Tests: replace the loaded config.
export const setRunnersConfig = (c: RunnersConfig | undefined) => { current = c; };
// The queue tick of a runner type in seconds: config `queues.<type>.tickS`, else the manifest value (which already falls back to defaults.queueTickS). A UI override wins over both, in the queue itself.
export const queueTickS = (type: string, manifestTickS: number): number => getRunnersConfig().queues[type]?.tickS ?? manifestTickS;
