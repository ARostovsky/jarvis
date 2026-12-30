import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testCollectorConfig, testRunnersConfig } from '../../e2e/runners-config-file.ts';
import { resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';
import { getCollectorConfig, resolveCollectorConfig, setCollectorConfig } from '../../src/metric-collectors/metric-collectors-config.ts';
import { approvedNote, metricCollectorsOn, metricCollectorsPrompt, metricCollectorToolNames, METRIC_COLLECTOR_RULES } from '../../src/metric-collectors/metric-collectors-wiring.ts';
import { jobsPrompt } from '../../src/runners/runners-wiring.ts';
import { validateMetricManifest } from '../../src/metric-collectors/metric-collector-manifest.ts';
import { parseMetrics } from '../../src/metric-collectors/metric-collector-output.ts';
import { metricCollectorCheck } from '../../src/metric-collectors/metric-collector-check.ts';
import { runnerCheck } from '../../src/runners/runner-check.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-collectors-wiring-test-')));
setRunnersConfig(resolveRunnersConfig(testRunnersConfig(join(tmp, 'runner-sources')), [], tmp));
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(join(tmp, 'collector-sources')), []));

test('the metric collectors paragraph and tools exist only with the feature enabled; the proposal needs no notes folder; the runners config does not gate them', () => {
  assert.equal(metricCollectorsOn(), true);
  const tools = ['mcp__jarvis__list_metric_collectors', 'mcp__jarvis__metric_collector_status', 'mcp__jarvis__propose_metric_collector'];
  assert.deepEqual(metricCollectorToolNames(), tools); // no notes folder: the propose tool stays
  const withNotes = metricCollectorsPrompt('/notes', '/repo');
  assert.match(withNotes, /templates\/metric-collector\/SKILL\.md/);
  assert.match(withNotes, /\/notes\/metric-collectors\.md/);
  assert.match(withNotes, new RegExp(METRIC_COLLECTOR_RULES.slice(0, 40)));
  const bare = metricCollectorsPrompt(undefined, '/repo');
  assert.match(bare, /no notes folder/); // the decision note degrades to a warning, the offer stays
  assert.match(bare, /propose_metric_collector/);
  assert.match(bare, /templates\/metric-collector\/SKILL\.md/);
  assert.ok(!bare.includes('metric-collectors.md'));
  const on = getCollectorConfig();
  setCollectorConfig({ ...on, enabled: false });
  try {
    assert.deepEqual([metricCollectorsOn(), metricCollectorToolNames(), metricCollectorsPrompt('/n')], [false, [], '']);
    assert.ok(jobsPrompt('/n')); // the runners stay on: the two configs are separate
  } finally { setCollectorConfig(on); }
});

test('the approval note sends a metric collector to the panel, not to watch_runners; without notes it says the approval is not recorded', () => {
  assert.match(approvedNote('eu', '/n'), /approved metric collector eu\. It shows in the Metrics panel/);
  assert.match(approvedNote('eu', '/n'), /record it in the notes/);
  assert.doesNotMatch(approvedNote('eu', '/n'), /watch_runners/);
  assert.match(approvedNote('eu'), /no notes folder, the approval is not recorded/);
  assert.ok(!approvedNote('eu').includes('record it in the notes'));
});

const DIR = new URL('../../templates/metric-collector/', import.meta.url).pathname;
test('the template: frontmatter, valid manifest, example output without warnings', () => {
  assert.match(readFileSync(DIR + 'SKILL.md', 'utf8'), /^---\nname: metric-collector\ndescription: .+\n---\n/);
  const m = JSON.parse(readFileSync(DIR + 'manifest.example.json', 'utf8'));
  assert.deepEqual(validateMetricManifest(m, 'example-metrics').warnings, []);
  assert.ok(m.command.includes('metric_collector_example.py'));
  const p = parseMetrics(execFileSync('python3', [DIR + 'metric_collector_example.py'], { encoding: 'utf8' }));
  assert.ok(p.ok && p.warnings.length === 0);
  assert.ok(p.ok && p.metrics.some((x) => x.always) && p.metrics.some((x) => x.default === false) && p.metrics.some((x) => typeof x.value === 'string'));
});

test('metric-collector-check prints the metrics by group and OK; a failing script is FAIL', async () => {
  const ex = DIR + 'examples/json-file';
  const r = await metricCollectorCheck(ex);
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /^Cluster\n {2}nodes_ready: Nodes ready = 28 \(always\)/m);
  assert.match(r.text, /5 metrics in 2 groups\nOK$/);
  const d = join(realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-mcheck-'))), 'bad');
  mkdirSync(d);
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'bad', description: 'd', command: ['sh', 'x.sh'], needs: ['VPN'] }));
  writeFileSync(join(d, 'x.sh'), 'echo "login expired" >&2; exit 2');
  const f = await metricCollectorCheck(d);
  assert.deepEqual([f.ok, /login expired/.test(f.text), /needs: VPN/.test(f.text), f.text.endsWith('FAIL')], [false, true, true, true]);
});

test('runner-check on a runner source folder still runs the runner check', async () => {
  const r = await runnerCheck(new URL('../../templates/runner-source/examples/json-file/', import.meta.url).pathname, ['job-1']);
  assert.match(r.text, /^runner source json-file/);
});
