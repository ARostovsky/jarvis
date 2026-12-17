// The shipped template: schema 1 is complete, both example manifests pass it, and the example folder loads like an installed collector.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateMetricManifest } from '../../src/metric-collectors/metric-collector-manifest.ts';
import { createMetricCollectorRegistry, loadMetricCollector } from '../../src/metric-collectors/metric-collector-sources.ts';
import { metricCollectorCheck } from '../../src/metric-collectors/metric-collector-check.ts';
import { schemaOf } from '../../src/runners/runner-schema.ts';

const dir = join(import.meta.dirname, '..', '..', 'templates', 'metric-collector');

// Every property of every object node of the schema.
function missing(node: any, path: string, out: string[]): string[] {
  for (const [k, v] of Object.entries<any>(node.properties ?? {})) {
    for (const f of ['title', 'description', 'x-allowed']) if (typeof v[f] !== 'string' || !v[f]) out.push(`${path}${k}: ${f}`);
    if (v.type === 'object') missing(v, `${path}${k}.`, out);
  }
  return out;
}

test('schema 1: every property has a non-empty title, description and x-allowed', () => {
  assert.deepEqual(missing(schemaOf('collector-manifest'), '', []), []);
});

test('the template manifests pass schema 1 and the registry load', async () => {
  const example = JSON.parse(readFileSync(join(dir, 'manifest.example.json'), 'utf8'));
  const { manifest, warnings } = validateMetricManifest(example);
  assert.deepEqual([manifest.name, warnings], ['example-metrics', []]);
  const data = mkdtempSync(join(tmpdir(), 'jarvis-tmpl-'));
  const registry = createMetricCollectorRegistry({ data, dir: join(dir, 'examples'), locations: () => ({ data, notes: [], projects: [] }) });
  const listed = registry.list();
  assert.ok(listed.length >= 1 && listed.every((i) => i.state !== 'invalid'), JSON.stringify(listed.map((i) => [i.name, i.error])));
  assert.equal(loadMetricCollector(join(dir, 'examples', 'json-file')).manifest.name, 'json-file');
  // metric-collector-check validates the example folder and runs its program once
  const c = await metricCollectorCheck(join(dir, 'examples', 'json-file'));
  assert.ok(c.ok, c.text);
  assert.match(c.text, /OK$/);
});
