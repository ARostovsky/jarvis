import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateMetricManifest } from '../../src/metric-collectors/metric-collector-manifest.ts';
import { createMetricCollectorRegistry, loadMetricCollector } from '../../src/metric-collectors/metric-collector-sources.ts';
import { hashCollectorFolder } from '../../src/metric-collectors/metric-collector-sources.ts';
import { metricCollectorList } from '../../src/metric-collectors/metric-collector-admin.ts';
import { usableSources } from '../../src/runners/runner-source-admin.ts';
import { metricCollectorCheck } from '../../src/metric-collectors/metric-collector-check.ts';
import { testCollectorConfig } from '../../e2e/runners-config-file.ts';
import { resolveCollectorConfig, setCollectorConfig } from '../../src/metric-collectors/metric-collectors-config.ts';

// The clamp bounds these tests assert (15 s poll, 5 s timeout): the prod defaults, not the minPollS 1 of the shared test config.
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(join(tmpdir(), 'jarvis-mcheck-cfg-'), { limits: { minPollS: 15, minTimeoutS: 5 } }), []));

const base = (o: object = {}) => ({ schema: 1, name: 'm1', description: 'd', command: ['node', 'm.mjs'], ...o });
const bad = (o: object, re: RegExp) => assert.throws(() => validateMetricManifest(base(o), undefined), re);

test('metric manifest: defaults, clamps and one-line errors', () => {
  const m = validateMetricManifest(base()).manifest;
  assert.deepEqual([m.pollS, m.timeoutS, m.args, m.cwd], [60, 20, [], null]);
  assert.equal(validateMetricManifest(base({ pollS: 1 })).manifest.pollS, 15);
  assert.equal(validateMetricManifest(base({ timeoutS: 1 })).manifest.timeoutS, 5);
  assert.equal(validateMetricManifest(base({ timeoutS: 9999 })).manifest.timeoutS, 300);
  bad({ pollS: '30' }, /manifest\.json: pollS \(tick\) is "30"\. Allowed: a number of seconds\.$/);
  bad({ args: ['{id}'] }, /manifest\.json: args \(extra arguments\) holds \{id\}/);
  bad({ args: ['x', '{ids}'] }, /manifest\.json: args \(extra arguments\) holds \{id\}/);
  bad({ command: ['node', '{id}'] }, /manifest\.json: command \(command\) holds \{id\}/);
  bad({ command: ['claude'] }, /manifest\.json: command \(command\) runs claude\./);
  bad({ env: { set: { PATH: 'x' } } }, /manifest\.json: env\.set \(fixed variables\) names PATH\./);
  assert.throws(() => validateMetricManifest(base(), 'other'), /folder is called "other"/);
  assert.throws(() => validateMetricManifest(base({ bogus: 1 })), /"bogus" is not a known setting/);
  // the optional display label: one line, 1 to 80 characters; absent = the UI shows the name
  assert.equal(validateMetricManifest(base({ label: 'Disk usage' })).manifest.label, 'Disk usage');
  assert.equal(validateMetricManifest(base()).manifest.label, undefined);
  bad({ label: '' }, /manifest\.json: label \(display label\)/);
  bad({ label: 'x'.repeat(81) }, /manifest\.json: label \(display label\)/);
  bad({ label: 'two\nlines' }, /manifest\.json: label \(display label\)/);
});

// needs is a list of strings end to end (schema, check, dialog rows); a legacy plain string is
// normalized to a list of one in memory (never rewritten on disk) and only warned about.
test('needs: a list passes, a legacy plain string is tolerated with a warning, wrong types are reported', () => {
  assert.deepEqual(validateMetricManifest(base({ needs: ['vpn', 'a login'] })).manifest.needs, ['vpn', 'a login']);
  assert.deepEqual(validateMetricManifest(base()).manifest.needs, []); // absent means no needs
  const legacy = validateMetricManifest(base({ needs: 'vpn' }));
  assert.deepEqual(legacy.manifest.needs, ['vpn']); // normalized to a list of one, not rejected
  assert.deepEqual(legacy.warnings, ['manifest: needs is a plain string, not a list; treated as a list of one']);
  assert.deepEqual(validateMetricManifest(base({ needs: '' })).manifest.needs, []); // an empty legacy string means no needs
  bad({ needs: 42 }, /manifest\.json: needs \(prerequisites\) is 42\. Allowed: up to 10 lines of text, each up to 200 characters\.$/);
  bad({ needs: ['ok', 1] }, /manifest\.json: needs item 2 \(prerequisites\) is 1\. Allowed: up to 10 lines of text, each up to 200 characters\.$/);
});

function setup(m: object = {}) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metric-')));
  const d = join(r, 'src', 'm1');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify(base(m)));
  writeFileSync(join(d, 'm.mjs'), 'console.log(1)');
  const registry = createMetricCollectorRegistry({ data: join(r, 'data'), dir: join(r, 'src'), locations: () => ({ data: join(r, 'data'), notes: [], projects: [] }) });
  return { r, d, registry };
}

test('a metric collector folder loads, lists and goes through the normal approval', () => {
  const { d, registry } = setup({ label: 'Demo collector' });
  assert.equal(loadMetricCollector(d).manifest.name, 'm1');
  assert.equal(loadMetricCollector(d).manifest.label, 'Demo collector');
  let l = metricCollectorList(registry).find((x) => x.name === 'm1')!;
  assert.deepEqual([l.status, l.pollS, l.label], ['not-approved', 60, 'Demo collector']);
  registry.approve('m1', hashCollectorFolder(d).sha256);
  assert.equal(metricCollectorList(registry).find((x) => x.name === 'm1')!.status, 'approved');
  assert.equal(registry.use('m1').manifest.name, 'm1');
  writeFileSync(join(d, 'm.mjs'), 'console.log(2)');
  assert.throws(() => registry.use('m1'), /files changed, approve again/);
  l = metricCollectorList(registry).find((x) => x.name === 'm1')!;
  assert.equal(l.status, 'changed');
});

test('an invalid manifest is an invalid collector', () => {
  const { registry } = setup({ command: ['claude'] });
  const l = metricCollectorList(registry).find((x) => x.name === 'm1')!;
  assert.deepEqual([l.status, /claude/.test(l.error!)], ['invalid', true]);
});

test('metric-collector-check validates the folder and runs the program', async () => {
  const { d, registry } = setup();
  registry.approve('m1', hashCollectorFolder(d).sha256);
  // the fixture program prints "1", not a metrics JSON object: the check reports the failed run
  const c = await metricCollectorCheck(d);
  assert.deepEqual([c.ok, /metric collector m1 \(d\)/.test(c.text), /run: FAILED/.test(c.text), /output is not a JSON object/.test(c.text), c.text.endsWith('FAIL')], [false, true, true, true, true]);
});

test('usableSources: only approved collectors, and the workspace allow list applies', async () => {
  const m = setup();
  m.registry.approve('m1', hashCollectorFolder(m.d).sha256);
  const list = metricCollectorList(m.registry);
  assert.deepEqual(usableSources(list).map((x) => x.name), ['m1']);
  assert.deepEqual(usableSources(list, ['other']), [], 'the workspace allow list applies');
});
