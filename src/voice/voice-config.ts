// The voice config file ($XDG_DATA_HOME/jarvis/voice.json): read once when the server starts, validated against
// voice.schema.json, resolved into one typed object. Mirrors pipelines-config.ts. Every setting of the voice
// input feature except the on/off switch lives here (the switch is the JARVIS_VOICE environment flag; the
// feature reads no other environment variable).
// The must-have setting (version) stops the server when missing or invalid; any other fault is one warning line and the default is used.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logLine } from '../server/perf.ts';
import { dataFolder } from '../runners/runners-config.ts';
import { nodeAt, validateAgainst } from '../runners/runner-schema.ts';

export type VoiceConfig = {
  mode: 'gpu' | 'cpu';
  python: string;
  model: string;
  langs: string;
  prompt: string;
  promptDefault: boolean;
  vocabFile: string;
  autosend: boolean;
  command: string[];
  captureCommand: string[];
  muteCommand: string[];
  muteOutput: boolean;
  idleS: number;
  timeoutS: number;
  maxS: number;
  leaseS: number;
  debugWavDir: string;
};
export type VoiceConfigRead = { config?: VoiceConfig; fatal: string[]; warnings: string[]; created?: string };

const FILE = 'voice.json';
const EXAMPLE = new URL('../../templates/voice/voice.example.json', import.meta.url);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// Turns a parsed file into the config. `bad` holds the paths of the optional settings the schema refused: their default is used. Pure, no file access.
export function resolveVoiceConfig(raw: unknown, bad: string[]): VoiceConfig {
  const isBad = (key: string) => bad.some((b) => b === key || b.startsWith(`${key}.`));
  const get = (...path: string[]) => {
    const v = path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), raw);
    return v === undefined || isBad(path.join('.')) ? nodeAt('voice-config', path)?.default : v;
  };
  const s = (...path: string[]) => get(...path) as string;
  const a = (...path: string[]) => get(...path) as unknown[] as string[];
  const mode = s('mode') === 'cpu' ? 'cpu' : 'gpu';
  return {
    mode,
    python: s('python'),
    model: s('model'),
    langs: s('langs'),
    prompt: s('prompt'),
    promptDefault: get('promptDefault') as boolean,
    vocabFile: s('vocabFile'),
    autosend: get('autosend') as boolean,
    command: a('command'),
    captureCommand: a('captureCommand'),
    muteCommand: a('muteCommand'),
    muteOutput: get('muteOutput') as boolean,
    idleS: get('idleS') as number,
    timeoutS: get('timeoutS') as number,
    maxS: get('maxS') as number,
    leaseS: get('leaseS') as number,
    debugWavDir: s('debugWavDir'),
  };
}

// Reads the file in `dataDir`. A missing file is created from the example (atomic write). Never exits and never logs: the caller prints `fatal` and `warnings`.
export function readVoiceConfig(dataDir = dataFolder()): VoiceConfigRead {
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
  const problems = validateAgainst('voice-config', raw, FILE);
  const fatal = problems.filter((p) => p.mustHave).map((p) => p.message);
  if (fatal.length) return { fatal, warnings: [], created };
  const warnings: string[] = [];
  const bad = problems.filter((p) => !p.message.endsWith('Remove it or check the spelling.')).map((p) => p.path.join('.'));
  warnings.push(...problems.map((p) => p.message));
  return { config: resolveVoiceConfig(raw, bad), fatal: [], warnings, created };
}

let current: VoiceConfig | undefined;
// Loads the file once. A must-have fault prints the messages to stderr and ends the process with code 1; call it before the server listens.
export function initVoiceConfig(dataDir = dataFolder()): VoiceConfig {
  const r = readVoiceConfig(dataDir);
  if (r.created) logLine(`voice config: created ${r.created} with defaults`);
  if (!r.config) {
    for (const m of r.fatal) process.stderr.write(`${m}\n`);
    process.exit(1);
  }
  for (const w of r.warnings) logLine(w);
  return current = r.config;
}
// The loaded config; the first call loads it when the server did not.
export const getVoiceConfig = (): VoiceConfig => current ??= initVoiceConfig();
// Tests: replace the loaded config.
export const setVoiceConfig = (c: VoiceConfig | undefined) => { current = c; };
