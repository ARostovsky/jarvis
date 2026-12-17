import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvedNote, metricsOn, metricsPrompt, metricsToolNames } from '../../src/metrics/metrics-wiring.ts';
import { jobsPrompt } from '../../src/runners/runners-wiring.ts';
import { getRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';
import { validateMetricManifest } from '../../src/metrics/metric-manifest.ts';
import { parseMetrics } from '../../src/metrics/metrics-output.ts';
import { sourceCheck } from '../../src/metrics/metrics-check.ts';

const withEnv = (k: string, v: string | undefined, f: () => void) => { const o = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; try { f(); } finally { if (o === undefined) delete process.env[k]; else process.env[k] = o; } };

test('the metrics paragraph and tools exist only with the runner feature on and JARVIS_METRICS not 0', () => {
  withEnv('JARVIS_METRICS', undefined, () => {
    assert.equal(metricsOn(), true);
    assert.deepEqual(metricsToolNames(), ['mcp__jarvis__list_metric_sources', 'mcp__jarvis__metrics_status']);
    const withNotes = metricsPrompt('/notes', '/repo');
    assert.match(withNotes, /templates\/metric-source\/SKILL\.md/);
    assert.match(withNotes, /\/notes\/runners\.md/);
    assert.doesNotMatch(metricsPrompt(undefined, '/repo'), /metric-source\/SKILL\.md/, 'no template path without a notes folder');
    assert.match(metricsPrompt(undefined, '/repo'), /needs a notes folder/);
  });
  withEnv('JARVIS_METRICS', '0', () => { assert.deepEqual([metricsOn(), metricsToolNames(), metricsPrompt('/notes')], [false, [], '']); });
  const on = getRunnersConfig();
  setRunnersConfig({ ...on, enabled: false });
  try { assert.deepEqual([metricsOn(), metricsToolNames(), metricsPrompt('/notes'), jobsPrompt('/notes')], [false, [], '', '']); } finally { setRunnersConfig(on); }
});

test('the approval note names the kind and sends a metric source to the panel, not to watch_jobs', () => {
  assert.match(approvedNote('eu', 'metrics'), /approved metric source eu\. It shows in the Metrics panel/);
  assert.doesNotMatch(approvedNote('eu', 'metrics'), /watch_jobs/);
  assert.match(approvedNote('ci', 'jobs'), /watch_runners/);
});

const DIR = new URL('../../templates/metric-source/', import.meta.url).pathname;
test('the template: frontmatter, valid manifest, example output without warnings', () => {
  assert.match(readFileSync(DIR + 'SKILL.md', 'utf8'), /^---\nname: metric-source\ndescription: .+\n---\n/);
  const m = JSON.parse(readFileSync(DIR + 'manifest.example.json', 'utf8'));
  assert.deepEqual(validateMetricManifest(m, 'example-metrics').warnings, []);
  assert.ok(m.command.includes('metric_source_example.py'));
  const p = parseMetrics(execFileSync('python3', [DIR + 'metric_source_example.py'], { encoding: 'utf8' }));
  assert.ok(p.ok && p.warnings.length === 0);
  assert.ok(p.ok && p.metrics.some((x) => x.always) && p.metrics.some((x) => x.default === false) && p.metrics.some((x) => typeof x.value === 'string'));
});

test('job-source-check on a metric source prints the metrics by group and OK; it takes no ids; a failing script is FAIL', async () => {
  const ex = DIR + 'examples/json-file';
  const r = await sourceCheck(ex, []);
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /^Cluster\n {2}nodes_ready: Nodes ready = 28 \(always\)/m);
  assert.match(r.text, /5 metrics in 2 groups\nOK$/);
  const withId = await sourceCheck(ex, ['a']);
  assert.deepEqual([withId.ok, /takes no ids/.test(withId.text)], [false, true]);
  const d = join(realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-mcheck-'))), 'bad');
  mkdirSync(d);
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'bad', kind: 'metrics', description: 'd', command: ['sh', 'x.sh'], needs: ['VPN'] }));
  writeFileSync(join(d, 'x.sh'), 'echo "login expired" >&2; exit 2');
  const f = await sourceCheck(d, []);
  assert.deepEqual([f.ok, /login expired/.test(f.text), /needs: VPN/.test(f.text), f.text.endsWith('FAIL')], [false, true, true, true]);
});

test('runner-check on a runner source folder still runs the runner check', async () => {
  const r = await sourceCheck(new URL('../../templates/runner-source/examples/json-file/', import.meta.url).pathname, ['job-1']);
  assert.match(r.text, /^runner source json-file/);
});
