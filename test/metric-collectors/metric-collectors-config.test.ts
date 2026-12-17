// The metric collectors config file: created from the example when missing, must-have faults stop the process, optional faults warn and use the default. Mirrors test/runners/runners-config.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readCollectorConfig, resolveCollectorConfig, setCollectorConfig } from '../../src/metric-collectors/metric-collectors-config.ts';

const GOOD = { version: 1, enabled: true, paths: { sourcesDir: '/srv/collectors' }, limits: { maxConcurrent: 4 } };
const MODULE = resolve('src/metric-collectors/metric-collectors-config.ts');
// Runs the loader the way the server does at start: its own process, XDG_DATA_HOME = a fresh folder, with `file` (text) as metric-collectors.json or no file. Prints "listening" only after the loader returned.
function start(file?: string) {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-collectors-config-test-'));
  if (file !== undefined) { mkdirSync(join(data, 'jarvis')); writeFileSync(join(data, 'jarvis', 'metric-collectors.json'), file); }
  const code = `const { initCollectorConfig } = await import(${JSON.stringify(MODULE)}); const c = initCollectorConfig(); console.log('listening ' + JSON.stringify({ enabled: c.enabled, maxConcurrent: c.limits.maxConcurrent, pollS: c.defaults.pollS, sourcesDir: c.paths.sourcesDir }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: data } });
  return { data, status: r.status, out: r.stdout, err: r.stderr, lines: r.stderr.split('\n').filter(Boolean), file: join(data, 'jarvis', 'metric-collectors.json') };
}
const json = (o: unknown) => JSON.stringify(o);

test('missing file: created from the example, logged, and the loader returns', () => {
  const r = start();
  assert.equal(r.status, 0);
  assert.ok(existsSync(r.file));
  assert.deepEqual(JSON.parse(readFileSync(r.file, 'utf8')), JSON.parse(readFileSync('templates/metric-collector/metric-collectors.example.json', 'utf8')));
  assert.equal(r.lines.filter((l) => l.includes(`metric collectors config: created ${r.file} with defaults`)).length, 1);
  assert.equal(r.lines.length, 1);
  const c = JSON.parse(r.out.replace('listening ', ''));
  assert.deepEqual([c.enabled, c.maxConcurrent, c.pollS, c.sourcesDir], [true, 4, 60, join(homedir(), '.config/jarvis/metric-collectors')]);
});

for (const [what, cfg, text] of [
  ['maxConcurrent 0', { ...GOOD, limits: { maxConcurrent: 0 } }, 'metric-collectors.json: limits.maxConcurrent (process cap) is 0. Allowed: a whole number from 1 to 16. Jarvis does not start.'],
  ['enabled "yes"', { ...GOOD, enabled: 'yes' }, 'metric-collectors.json: enabled (metric collectors on) is "yes". Allowed: true or false. Jarvis does not start.'],
  ['missing sourcesDir', { ...GOOD, paths: {} }, 'metric-collectors.json: paths.sourcesDir (collector sources folder) is missing. Allowed: an absolute path or a path starting with ~/. Jarvis does not start.'],
  ['relative sourcesDir', { ...GOOD, paths: { sourcesDir: 'collectors' } }, 'metric-collectors.json: paths.sourcesDir (collector sources folder) is "collectors". Allowed: an absolute path or a path starting with ~/. Jarvis does not start.'],
] as const) {
  test(`must-have fault (${what}): plain message on stderr, exit 1, never reaches listen`, () => {
    const r = start(json(cfg));
    assert.equal(r.status, 1);
    assert.ok(!r.out.includes('listening'));
    assert.deepEqual(r.lines, [text]);
  });
}
test('must-have fault: unparsable file and a non-object', () => {
  for (const text of ['{ nope', '[1]', '"x"']) {
    const r = start(text);
    assert.equal(r.status, 1, text);
    assert.ok(!r.out.includes('listening'));
    assert.match(r.err, /^(metric-collectors\.json: |metric-collectors\.json: the file holds )/);
    assert.match(r.err, /Jarvis does not start\.\n$/);
  }
});
test('optional fault: one warning, the default is used, the loader returns', () => {
  const r = start(json({ ...GOOD, defaults: { pollS: 'fast' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.ok(r.lines[0].endsWith('metric-collectors.json: defaults.pollS (default tick) is "fast". Allowed: a number of seconds from limits.minPollS to limits.maxPollS. Using the default 60.'));
  assert.equal(JSON.parse(r.out.replace('listening ', '')).pollS, 60);
});
test('unknown key: a warning that names it, the rest is used', () => {
  const r = start(json({ ...GOOD, limits: { maxConcurrent: 7, colour: 'red' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /metric-collectors\.json: "limits\.colour" is not a known setting\. Remove it or check the spelling\.$/);
  assert.equal(JSON.parse(r.out.replace('listening ', '')).maxConcurrent, 7);
});

test('resolve: ~/ is expanded, limits and defaults come from the schema, defaults are clamped into the limits', () => {
  const c = resolveCollectorConfig({ ...GOOD, paths: { sourcesDir: '~/c' }, limits: { maxConcurrent: 2, minPollS: 100 }, defaults: { pollS: 20 } }, []);
  assert.equal(c.paths.sourcesDir, join(homedir(), 'c'));
  assert.deepEqual([c.limits.maxConcurrent, c.limits.maxRows, c.limits.retentionHours, c.limits.maxTimeoutS], [2, 200, 24, 300]);
  assert.equal(c.defaults.pollS, 100);
  assert.deepEqual(c.defaults, { pollS: 100, timeoutS: 20 });
});
test('enabled false is the off-switch the wiring reads', async () => {
  const before = resolveCollectorConfig(GOOD, []);
  setCollectorConfig({ ...before, enabled: false });
  const { metricCollectorsOn, metricCollectorToolNames } = await import('../../src/metric-collectors/metric-collectors-wiring.ts');
  assert.deepEqual([metricCollectorsOn(), metricCollectorToolNames('/n')], [false, []]);
  setCollectorConfig(before);
});
test('readCollectorConfig leaves the file alone when it exists', () => {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-collectors-config-test-'));
  writeFileSync(join(data, 'metric-collectors.json'), json(GOOD));
  const r = readCollectorConfig(data);
  assert.equal(r.created, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'metric-collectors.json'), 'utf8')), GOOD);
  assert.equal(r.config?.paths.sourcesDir, '/srv/collectors');
});
