// Manifest of a metric collector: a program the server runs on a timer that prints the current metrics as JSON.
// Lives in the metric collectors folder, with the same hash-pinned approval as a runner source. Pure: no registry, no SDK.
// The per-field rules live in templates/metric-collector/schema.json (named schema "collector-manifest", checked by validateAgainst);
// what is left here are the cross-field rules the schema cannot say (folder name, {id}, claude, loader variables)
// and the clamps and defaults of the collector config.
// Every fault message is one plain line in the runners' form `<file>: <path> (<what it controls>) <why>. Allowed: <rule>.` (the rule texts mirror the schema).
import { basename } from 'node:path';
import { FormatVersionError, formats, readVersion, versionNotice } from '../formats.ts';
import { clamp, isObj } from '../runners/runner-manifest-parts.ts';
import { screenshotRel, type SourceManifest } from '../runners/runner-sources.ts';
import { validateAgainst } from '../runners/runner-schema.ts';
import { getCollectorConfig } from './metric-collectors-config.ts';

export type MetricManifest = SourceManifest & {
  schema: number; description: string;
  label?: string; // optional display name; absent = the UI shows `name`
  pollS: number; timeoutS: number; needs: string[];
};

const FILE = 'manifest.json';
// What each code-checked field controls and the plain rule for it, from the x-allowed texts of the schema.
const FIELD: Record<string, [string, string]> = {
  name: ['collector name', 'only lowercase letters, digits and hyphens, up to 40 characters, starting with a letter or digit'],
  label: ['display label', 'one line of text, 1 to 80 characters'],
  command: ['command', 'a list of 1 to 40 non-empty texts, without {id}'],
  args: ['extra arguments', 'a list of up to 40 non-empty texts, without {id}'],
  cwd: ['working folder', 'a folder path, or null for this folder'],
  'env.pass': ['passed variables', 'up to 30 variable names (letters, digits and underscores, not starting with a digit)'],
  'env.set': ['fixed variables', 'variable names with text values up to 500 characters'],
};
const show = (v: unknown) => { const t = JSON.stringify(v) ?? 'undefined'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };
// One plain message; `allowed` defaults to the rule of the field.
const msg = (path: string, why: string, allowed?: string) => `${FILE}: ${path} (${FIELD[path]?.[0] ?? path}) ${why}. Allowed: ${allowed ?? FIELD[path]?.[1] ?? 'a value of the right kind'}.`;

// Validates manifest.json content. `folderName`, when given, must equal `name`. Throws a one-line Error; the screenshot is only warned about.
export function validateMetricManifest(raw: unknown, folderName?: string): { manifest: MetricManifest; warnings: string[] } {
  if (!isObj(raw)) throw new Error(`${FILE}: the file holds ${show(raw)}. Allowed: one JSON object.`);
  const C = getCollectorConfig(), L = C.limits, warnings: string[] = [];
  let version: number, missing: boolean;
  try { ({ version, missing } = readVersion(formats().collector, raw.schema)); } catch (e) { if (e instanceof FormatVersionError) throw new Error(`manifest: ${e.message}`); throw e; }
  warnings.push(...versionNotice(formats().collector, version, missing).map((l, i) => (i ? l : `manifest: ${l}`)));
  // A legacy manifest carries `needs` as one plain string; it is normalized to a list of one in memory (the
  // file is never rewritten) and only warned about, so an old collector keeps running instead of failing.
  if (typeof raw.needs === 'string') {
    warnings.push('manifest: needs is a plain string, not a list; treated as a list of one');
    raw.needs = raw.needs === '' ? [] : [raw.needs];
  }
  const { screenshot, ...rest } = raw; // a bad screenshot is only a warning, see below
  const problems = validateAgainst('collector-manifest', rest, FILE);
  if (problems.length) throw new Error(problems[0].message);
  const name = raw.name as string;
  if (folderName !== undefined && name !== folderName) throw new Error(msg('name', `is "${name}", but the folder is called "${folderName}"`, `the same as the folder name "${folderName}"`));
  const command = raw.command as string[];
  // `{id}` is a job placeholder that never belongs in a collector.
  if (command.some((c) => c.includes('{id'))) throw new Error(msg('command', 'holds {id} or {ids}, which a metric collector never uses'));
  if (/^claude/.test(basename(command[0])) || command.some((c) => basename(c) === 'claude')) throw new Error(msg('command', 'runs claude', 'a program that is not claude: metric collectors are plain programs and never run an LLM'));
  const args = raw.args === undefined ? [] : raw.args as string[];
  if (args.some((a) => a.includes('{id'))) throw new Error(msg('args', 'holds {id} or {ids}, which a metric collector never uses'));
  const cwd = raw.cwd as string | null | undefined;
  if (cwd != null && (cwd === '' || cwd.includes('\0'))) throw new Error(msg('cwd', `is ${show(cwd)}`));
  // The schema checks the types; the config gives the defaults and the clamp bounds.
  const num = (v: unknown, def: number) => (v === undefined ? def : v as number);
  const pollS = clamp(num(raw.pollS, C.defaults.pollS), L.minPollS, L.maxPollS);
  const timeoutS = clamp(num(raw.timeoutS, C.defaults.timeoutS), L.minTimeoutS, L.maxTimeoutS);
  // Environment on top of a small fixed base: no ANTHROPIC_ or CLAUDE secrets, no PATH or loader variables (the schema checks the names and shapes).
  const rawEnv = raw.env as { pass?: string[]; set?: Record<string, string> } | undefined;
  const pass = rawEnv?.pass ?? [];
  for (const n of pass) if (/^(ANTHROPIC_|CLAUDE)/i.test(n)) throw new Error(msg('env.pass', `names ${n}`, 'names of variables that are not ANTHROPIC_ or CLAUDE variables'));
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawEnv?.set ?? {})) {
    if (/^(ANTHROPIC_|CLAUDE)/i.test(k) || /^(PATH|PYTHONPATH|PYTHONHOME|NODE_OPTIONS|NODE_PATH|PERL5LIB|RUBYLIB|BASH_ENV|LD_AUDIT|LD_PRELOAD|LD_LIBRARY_PATH)$/.test(k) || /^(LD_|DYLD_)/.test(k)) throw new Error(msg('env.set', `names ${k}`, 'variable names that are not ANTHROPIC_, CLAUDE, PATH, LD_ or similar loader variables'));
    set[k] = v;
  }
  const needs = raw.needs === undefined ? [] : raw.needs as string[];
  // The label is trimmed like the description; an empty one leaves the manifest, so the UI shows the name (the edit path does the same).
  const label = (raw.label as string | undefined)?.trim();
  const manifest: MetricManifest = { schema: version, name, description: (raw.description as string).trim(), command, args, cwd: cwd ?? null, pollS, timeoutS, env: { pass, set }, needs, ...(label && { label }) };
  if (screenshot !== undefined) {
    const s = screenshotRel(screenshot);
    if ('rel' in s) manifest.screenshot = s.rel; else warnings.push(`manifest: screenshot ignored (${s.warn})`);
  }
  return { manifest, warnings };
}
