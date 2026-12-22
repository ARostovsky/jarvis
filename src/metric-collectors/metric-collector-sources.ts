// The metric collector registry: the folder it installs into (paths.sourcesDir in metric-collectors.json), its data files and its loader (the manifest rules live in metric-collector-manifest.ts).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createRegistry, hashFolder, loadSource, type FileInfo, type Locations, type Registry } from '../runners/runner-sources.ts';
import { validateMetricManifest, type MetricManifest } from './metric-collector-manifest.ts';
import { getCollectorConfig } from './metric-collectors-config.ts';

// The hash strategy of the collector registry: the approval pins ONLY the program file the manifest's command points
// at (the script). manifest.json holds what the user may tune (pollS, label, thresholds), so editing it must not make
// the collector unapproved; editing the script must. The folder rules still run (hashFolder): symlinks, banned dirs,
// the file and size caps. A folder whose command runs only programs outside the folder (nothing relative to pin)
// pins every file except manifest.json instead. `files` stays the whole folder: the approval card and the record
// keep showing every file.
export function hashCollectorFolder(dir: string): { sha256: string; files: FileInfo[] } {
  const whole = hashFolder(dir, 'metric collector folder');
  let raw: any;
  try { raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch { return whole; } // a broken manifest is a validation fault, not a hashing one
  const entries: unknown[] = [...(Array.isArray(raw.command) ? raw.command : []), ...(Array.isArray(raw.args) ? raw.args : [])];
  const script = entries.find((e): e is string => typeof e === 'string' && !isAbsolute(e) && !e.startsWith('-') && existsSync(join(dir, e)) && lstatSync(join(dir, e)).isFile());
  if (script) {
    const pinned = whole.files.find((f) => f.path === script);
    if (!pinned) throw new Error(`metric collector folder: the command file ${script} is not covered by the folder hash (a Python bytecode file)`);
    return { sha256: pinned.sha256, files: whole.files };
  }
  const rest = whole.files.filter((f) => f.path !== 'manifest.json');
  return { sha256: createHash('sha256').update(rest.map((f) => `${f.path}\0${f.size}\0${f.sha256}`).join('\n')).digest('hex'), files: whole.files };
}

// Reads and validates a metric collector folder: manifest, hash and file rules, and the location rules when `loc` is given.
// The pin (sha256) is the script hash above, not the folder hash.
export const loadMetricCollector = (folder: string, opts: { loc?: Locations; name?: string } = {}) => {
  const l = loadSource(folder, validateMetricManifest, opts, 'metric collector');
  return { ...l, sha256: hashCollectorFolder(folder).sha256 };
};

// The registry of one server: approval records, staging and the metric collectors folder.
export function createMetricCollectorRegistry(o: { data: string; dir?: string; locations: () => Locations }): Registry<MetricManifest> {
  return createRegistry({
    data: o.data, dir: o.dir ?? getCollectorConfig().paths.sourcesDir, locations: o.locations,
    files: { approvals: 'metric-collector-sources.json', staging: 'metric-collector-staging', old: 'metric-collector-old' },
    load: loadMetricCollector, hash: hashCollectorFolder, label: 'metric collector',
  });
}
