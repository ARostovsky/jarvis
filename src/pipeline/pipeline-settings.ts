// Settings the user changes in the Pipelines dialog, kept outside the spec files: `$DATA/pipeline-settings.json` holds the global enabled flag per pipeline spec ("Disabled everywhere"). Only `false` is stored: `true` removes the key, and a missing key means enabled. A spec disabled everywhere cannot be started in any workspace; running pipelines keep running.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataFolder } from '../runners/runners-config.ts';

const FILE = 'pipeline-settings.json';
type Settings = { globalEnabled: Record<string, false> };
let cache: { path: string; s: Settings } | undefined;

const path = () => join(dataFolder(), FILE);
function read(): Settings {
  const p = path();
  if (cache?.path === p) return cache.s;
  const s: Settings = { globalEnabled: {} };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const [k, v] of Object.entries<any>(raw?.globalEnabled ?? {})) if (v === false) s.globalEnabled[k] = false; // only `false` is stored: `true` removes the key
  } catch { /* no file or not JSON: everything is enabled */ }
  cache = { path: p, s };
  return s;
}
function write(s: Settings) {
  const p = path(), tmp = `${p}.${process.pid}.tmp`;
  const out: Record<string, unknown> = {};
  if (Object.keys(s.globalEnabled).length) out.globalEnabled = s.globalEnabled; // an empty map is left out, so an old file keeps its shape
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
  renameSync(tmp, p);
}

// True while the spec can start (the default); false means "Disabled everywhere".
export const globalEnabledOf = (name: string): boolean => read().globalEnabled[name] !== false;
// Stores the flag and updates the cache: `true` removes the key.
export function setGlobalEnabled(name: string, on: boolean) {
  const s = read(), next: Settings = { globalEnabled: { ...s.globalEnabled } };
  if (on) delete next.globalEnabled[name];
  else next.globalEnabled[name] = false;
  write(next);
  cache = { path: path(), s: next };
}
