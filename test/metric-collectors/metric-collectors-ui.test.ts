import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { metricsUiDefaults, metricsUiFile, normMetricsUi, readMetricsUi, saveMetricsUi, seedMetricsUi, writeMetricsUi } from '../../src/metric-collectors/metric-collectors-ui.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'jarvis-metrics-ui-'));
const at = (file: string) => statSync(file).mtimeMs;
const wait = () => new Promise((r) => setTimeout(r, 20)); // a rewrite inside this window would show a different mtime

test('the defaults: the panel is off, everything is empty, the sparklines are on', () => {
  assert.deepEqual(metricsUiDefaults(), { panel: false, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true });
});

test('junk in any field falls back to its default; ids are deduplicated and non-strings dropped', () => {
  assert.deepEqual(normMetricsUi(undefined), metricsUiDefaults());
  assert.deepEqual(normMetricsUi('junk'), metricsUiDefaults());
  assert.deepEqual(normMetricsUi({ panel: 'yes', hidden: ['a', 'a', 5, null], over: { 'x/a': false, 'x/b': 'no' }, order: { s: ['b', 'a', 'a', 3], m: { web: ['x', 'y', 2], e: [], bad: 5 } }, groups: 1, graphs: 'off' }),
    { panel: false, hidden: ['a'], over: { 'x/a': false }, order: { s: ['b', 'a'], m: { web: ['x', 'y'] } }, groups: false, graphs: true });
});

test('a first open without a seed writes the defaults and returns them; the next open reads the file and writes nothing', async () => {
  const file = metricsUiFile(join(dir(), 'ws'));
  assert.equal(existsSync(file), false);
  assert.deepEqual(seedMetricsUi(file, []), metricsUiDefaults());
  assert.equal(existsSync(file), true);
  const first = at(file);
  await wait();
  assert.deepEqual(seedMetricsUi(file, []), metricsUiDefaults()); // the file is there now: no rewrite
  assert.equal(at(file), first);
});

test('a first open seeds from the newest metrics-ui.json of the same project and writes the result', async () => {
  const root = dir(), old = metricsUiFile(join(root, 'a')), fresh = metricsUiFile(join(root, 'b')), none = metricsUiFile(join(root, 'c'));
  writeMetricsUi(old, { ...metricsUiDefaults(), panel: true, hidden: ['old'] });
  await wait();
  writeMetricsUi(fresh, { ...metricsUiDefaults(), panel: true, groups: true, over: { 'web/a': false } });
  // `old` is the newest by mtime: the seed comes from it, not from `fresh`
  utimesSync(old, new Date(), new Date(Date.now() + 5000));
  const target = metricsUiFile(join(root, 'ws'));
  assert.deepEqual(seedMetricsUi(target, [none, old, fresh]), readMetricsUi(old));
  assert.deepEqual(readMetricsUi(target), readMetricsUi(old)); // the seeded result is written
  assert.equal(readMetricsUi(none), undefined); // an unreadable seed is skipped, not fatal
});

test('a file of the workspace itself beats any seed', () => {
  const root = dir(), own = metricsUiFile(join(root, 'ws')), other = metricsUiFile(join(root, 'o'));
  writeMetricsUi(own, { ...metricsUiDefaults(), hidden: ['mine'] });
  writeMetricsUi(other, { ...metricsUiDefaults(), hidden: ['theirs'] });
  assert.deepEqual(seedMetricsUi(own, [other]).hidden, ['mine']);
});

test('a file that is not valid JSON reads as absent, so the next open seeds over it', () => {
  const root = dir(), file = metricsUiFile(join(root, 'ws'));
  mkdirSync(join(root, 'ws')); // a torn write left the folder behind, the file half written
  writeFileSync(file, '{"panel": tru');
  assert.equal(readMetricsUi(file), undefined);
  assert.deepEqual(seedMetricsUi(file, []), metricsUiDefaults());
  assert.deepEqual(readMetricsUi(file), metricsUiDefaults());
});

test('PATCH writes only when the payload differs from the stored state', async () => {
  const file = metricsUiFile(join(dir(), 'ws'));
  const ui = { panel: true, hidden: ['a'], over: { 'web/x': false }, order: { s: ['b', 'a'], m: { web: ['x'] } }, groups: true, graphs: false };
  assert.deepEqual(saveMetricsUi(file, ui), ui); // no file yet: a real change, written
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), ui);
  const first = at(file);
  await wait();
  assert.deepEqual(saveMetricsUi(file, ui), ui); // identical payload: no write, the mtime is unchanged
  assert.equal(at(file), first);
  assert.deepEqual(saveMetricsUi(file, { ...ui, hidden: [] }), { ...ui, hidden: [] }); // a real change: written
  assert.notEqual(at(file), first);
  assert.deepEqual(readMetricsUi(file)?.hidden, []);
});

test('PATCH with a payload equal to the defaults creates no file for a fresh workspace', () => {
  const file = metricsUiFile(join(dir(), 'ws'));
  saveMetricsUi(file, metricsUiDefaults());
  assert.equal(existsSync(file), false);
});
