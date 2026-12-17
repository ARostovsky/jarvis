// The metric collector registry: the folder it installs into (paths.sourcesDir in metric-collectors.json), its data files and its loader (the manifest rules live in metric-collector-manifest.ts).
import { createRegistry, loadSource, type Locations, type Registry } from '../runners/runner-sources.ts';
import { validateMetricManifest, type MetricManifest } from './metric-collector-manifest.ts';
import { getCollectorConfig } from './metric-collectors-config.ts';

// Reads and validates a metric collector folder: manifest, hash and file rules, and the location rules when `loc` is given.
export const loadMetricCollector = (folder: string, opts: { loc?: Locations; name?: string } = {}) => loadSource(folder, validateMetricManifest, opts, 'metric collector');

// The registry of one server: approval records, staging and the metric collectors folder.
export function createMetricCollectorRegistry(o: { data: string; dir?: string; locations: () => Locations }): Registry<MetricManifest> {
  return createRegistry({
    data: o.data, dir: o.dir ?? getCollectorConfig().paths.sourcesDir, locations: o.locations,
    files: { approvals: 'metric-collector-sources.json', staging: 'metric-collector-staging', old: 'metric-collector-old' },
    load: loadMetricCollector, label: 'metric collector',
  });
}
