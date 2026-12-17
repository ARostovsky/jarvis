import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateMetricManifest } from '../../src/metrics/metric-manifest.ts';
import { createRegistry, hashFolder, loadRunnerSource } from '../../src/runners/runner-sources.ts';
import { runnerSourceList } from '../../src/runners/runner-source-admin.ts';
import { createJobs } from '../../src/runners/runners.ts';
import { runnerCheck } from '../../src/runners/runner-check.ts';

const base = (o: object = {}) => ({ schema: 1, name: 'm1', kind: 'metrics', description: 'd', command: ['node', 'm.mjs'], ...o });
const bad = (o: object, re: RegExp) => assert.throws(() => validateMetricManifest(base(o), undefined), re);

test('metric manifest: defaults, clamps and one-line errors', () => {
  const m = validateMetricManifest(base()).manifest;
  assert.deepEqual([m.kind, m.pollS, m.timeoutS, m.args, m.cwd], ['metrics', 60, 20, [], null]);
  assert.equal(validateMetricManifest(base({ pollS: 0 })).manifest.pollS, 1);
  assert.equal(validateMetricManifest(base({ timeoutS: 0 })).manifest.timeoutS, 1);
  assert.equal(validateMetricManifest(base({ timeoutS: 9999 })).manifest.timeoutS, 300);
  bad({ pollS: '30' }, /manifest: pollS must be a number$/);
  bad({ args: ['{id}'] }, /manifest: args must not hold \{id\}/);
  bad({ args: ['x', '{ids}'] }, /manifest: args must not hold/);
  bad({ command: ['node', '{id}'] }, /command must not hold/);
  bad({ command: ['claude'] }, /claude/);
  bad({ kind: 'jobs' }, /manifest: kind "jobs" is not "metrics"$/);
  bad({ env: { set: { PATH: 'x' } } }, /not allowed/);
  assert.throws(() => validateMetricManifest(base(), 'other'), /folder name/);
  assert.ok(validateMetricManifest(base({ bogus: 1 })).warnings.some((w) => /bogus/.test(w)));
});

function setup(m: object = {}) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metric-')));
  const d = join(r, 'src', 'm1');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify(base(m)));
  writeFileSync(join(d, 'm.mjs'), 'console.log(1)');
  const registry = createRegistry({ data: join(r, 'data'), dir: join(r, 'src'), locations: () => ({ data: join(r, 'data'), notes: [], projects: [] }) });
  return { r, d, registry };
}

test('a metrics folder loads, lists with its kind and goes through the normal approval', () => {
  const { d, registry } = setup();
  assert.equal(loadRunnerSource(d).manifest.kind, 'metrics');
  let l = runnerSourceList(registry).find((x) => x.name === 'm1')!;
  assert.deepEqual([l.kind, l.status, l.pollS], ['metrics', 'not-approved', 60]);
  assert.equal(l.idPattern, undefined);
  registry.approve('m1', hashFolder(d).sha256);
  assert.equal(runnerSourceList(registry).find((x) => x.name === 'm1')!.status, 'approved');
  assert.equal(registry.use('m1').manifest.kind, 'metrics');
  writeFileSync(join(d, 'm.mjs'), 'console.log(2)');
  assert.throws(() => registry.use('m1'), /files changed, approve again/);
  l = runnerSourceList(registry).find((x) => x.name === 'm1')!;
  assert.equal(l.status, 'changed');
});

test('an unknown kind is an invalid job source', () => {
  const { registry } = setup({ kind: 'weather', mode: 'oneshot' });
  const l = runnerSourceList(registry).find((x) => x.name === 'm1')!;
  assert.deepEqual([l.status, /^manifest\.json: "kind" is not a known setting/.test(l.error!)], ['invalid', true]);
});

test('watch_jobs and job-source-check refuse a metric source with a clear error', async () => {
  const { d, registry, r } = setup();
  registry.approve('m1', hashFolder(d).sha256);
  const panels = { setPanel() {}, removePanel() {}, setPanelStatus() {}, onPanelAction() {}, panels: () => [] };
  const jobs = createJobs({ panels: panels as never, registry, timers: false });
  await assert.rejects(() => jobs.watch('m1', ['a']), /^Error: m1 is a metric source, not a runner source$/);
  const c = await runnerCheck(d, ['a']);
  assert.deepEqual([c.ok, /metric source/.test(c.text)], [false, true]);
  void r;
});

test('usableSources: list_job_sources leaves metric sources out, list_metric_sources leaves job sources out', async () => {
  const { usableSources } = await import('../../src/runners/runner-source-admin.ts');
  const m = setup(), jr = join(m.r, 'src', 'j1');
  mkdirSync(jr);
  writeFileSync(join(jr, 'manifest.json'), JSON.stringify({ schema: 1, name: 'j1', description: 'd', mode: 'oneshot', command: ['node', 'j.mjs'] }));
  writeFileSync(join(jr, 'j.mjs'), 'x');
  m.registry.approve('m1', hashFolder(m.d).sha256);
  m.registry.approve('j1', hashFolder(jr).sha256);
  const list = runnerSourceList(m.registry);
  assert.deepEqual(usableSources(list, 'jobs').map((x) => x.name), ['j1']);
  assert.deepEqual(usableSources(list, 'metrics').map((x) => x.name), ['m1']);
  assert.deepEqual(usableSources(list, 'metrics', ['j1']), [], 'the workspace allow list applies');
});
