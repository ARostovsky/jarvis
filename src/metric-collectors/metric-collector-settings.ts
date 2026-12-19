// Settings the user changes in the Metric collectors dialog, kept outside the manifest and outside the approvals:
// `$DATA/metric-collector-settings.json` holds per collector the show mode of each metric and the Runs choice
// (Everywhere / Per workspace / Nowhere). Pattern copied from runner-settings.ts.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataFolder } from '../runners/runners-config.ts';
import { ID_RE } from './metric-collector-output.ts';

const FILE = 'metric-collector-settings.json';
const NAME = 'metric collector settings';
export const SHOW_MODES = ['always', 'default', 'off'] as const;
export type ShowMode = (typeof SHOW_MODES)[number];
type Settings = { showMode: Record<string, Record<string, 'always' | 'off'>>; globalEnabled: Record<string, boolean> };
// The Runs choice of one collector: Everywhere (true) runs it in every workspace, Nowhere (false) in none,
// Per workspace (absent) lets each workspace's Enabled setting decide. The workspace lists are never changed here.
export type GlobalRun = 'everywhere' | 'per-workspace' | 'nowhere';
let cache: { path: string; s: Settings } | undefined;

const path = () => join(dataFolder(), FILE);
function read(): Settings {
  const p = path();
  if (cache?.path === p) return cache.s;
  const s: Settings = { showMode: {}, globalEnabled: {} };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const [c, modes] of Object.entries<any>(raw?.showMode ?? {})) {
      if (!modes || typeof modes !== 'object') continue; // a hand-edited bad value is ignored
      const clean: Record<string, 'always' | 'off'> = {};
      for (const [id, mode] of Object.entries<any>(modes)) if ((mode === 'always' || mode === 'off') && ID_RE.test(id)) clean[id] = mode; // "default" is the absent key
      if (Object.keys(clean).length) s.showMode[c] = clean;
    }
    for (const [c, v] of Object.entries<any>(raw?.globalEnabled ?? {})) if (v === true || v === false) s.globalEnabled[c] = v; // an absent key means Per workspace
  } catch { /* no file or not JSON: no overrides */ }
  cache = { path: p, s };
  return s;
}
function write(s: Settings) {
  const p = path(), tmp = `${p}.${process.pid}.tmp`;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(s) as (keyof Settings)[]) if (Object.keys(s[k]).length) out[k] = s[k]; // an empty map is left out, so an old file keeps its shape
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
  renameSync(tmp, p);
}
function setKey<K extends keyof Settings>(k: K, name: string, v: Settings[K][string] | null) {
  const s = read(), next: Settings = { showMode: { ...s.showMode }, globalEnabled: { ...s.globalEnabled } };
  if (v === null) delete next[k][name];
  else next[k][name] = v;
  write(next);
  cache = { path: path(), s: next };
}

// The stored show mode of the metrics of one collector: only "always" and "off" are stored, a missing key means "default".
export const showModeOf = (name: string): Record<string, 'always' | 'off'> => read().showMode[name] ?? {};
// Stores the show mode of the given metrics of one collector; "default" removes the override of that metric, and a
// collector with no override left is removed from the file. The values must be valid: the route checked them.
export function setShowMode(name: string, modes: Record<string, ShowMode>) {
  for (const [id, mode] of Object.entries(modes)) {
    if (!ID_RE.test(id)) throw new Error(`${NAME}: showMode key ${JSON.stringify(id)} is not a metric id`);
    if (!(SHOW_MODES as readonly string[]).includes(mode)) throw new Error(`${NAME}: showMode of ${id} is ${JSON.stringify(mode)}. Allowed: always, default or off.`);
  }
  const next = { ...read().showMode[name] };
  for (const [id, mode] of Object.entries(modes)) {
    if (mode === 'default') delete next[id];
    else next[id] = mode;
  }
  if (Object.keys(next).length) setKey('showMode', name, next);
  else setKey('showMode', name, null);
}
// The Runs choice of one collector: Everywhere overrides every workspace list, Nowhere overrides them too, Per workspace (absent) follows them.
export const globalRunOf = (name: string): GlobalRun => { const v = read().globalEnabled[name]; return v === true ? 'everywhere' : v === false ? 'nowhere' : 'per-workspace'; };
// Backward-looking helper: false only when the collector is turned off everywhere (Nowhere).
export const globalEnabledOf = (name: string): boolean => read().globalEnabled[name] !== false;
// `true` = Everywhere, `false` = Nowhere, 'per-workspace' clears the override. The workspace lists are kept unchanged.
export function setGlobalEnabled(name: string, on: boolean | GlobalRun) {
  if (on !== true && on !== false && on !== 'per-workspace') throw new Error(`${NAME}: globalEnabled is ${JSON.stringify(on)}. Allowed: true, false or 'per-workspace'.`);
  setKey('globalEnabled', name, on === 'per-workspace' ? null : on);
}
