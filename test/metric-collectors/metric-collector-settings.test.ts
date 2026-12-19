// Settings of the Metric collectors dialog ($DATA/metric-collector-settings.json): the show mode per metric, the global
// enabled flag, validation and storage. Mirrors test/runners/runner-settings.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-collector-settings-')));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // the settings file of this test never touches the real data dir
const { globalEnabledOf, globalRunOf, setGlobalEnabled, setShowMode, showModeOf } = await import('../../src/metric-collectors/metric-collector-settings.ts');
const file = (dir = 'data') => join(tmp, dir, 'jarvis', 'metric-collector-settings.json');

test('show modes are stored per collector and metric, "default" removes the override', () => {
  assert.equal(existsSync(file()), false);
  assert.deepEqual(showModeOf('demo'), {});
  setShowMode('demo', { up: 'always', down: 'off' });
  assert.deepEqual(showModeOf('demo'), { up: 'always', down: 'off' });
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')), { showMode: { demo: { up: 'always', down: 'off' } } });
  setShowMode('demo', { up: 'default' });
  assert.deepEqual(showModeOf('demo'), { down: 'off' });
  setShowMode('demo', { down: 'default' });
  assert.deepEqual(showModeOf('demo'), {});
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')), {}); // an empty map is left out, an old file keeps its shape
  setShowMode('other', { m: 'off' });
  assert.deepEqual(showModeOf('demo'), {});
  assert.deepEqual(showModeOf('other'), { m: 'off' });
  setShowMode('other', { m: 'default' });
});

test('bad show mode values are refused with a plain message', () => {
  const before = existsSync(file()) ? readFileSync(file(), 'utf8') : '';
  assert.throws(() => setShowMode('demo', { 'bad id': 'always' }), /is not a metric id/);
  assert.throws(() => setShowMode('demo', { up: 'sometimes' as never }), /Allowed: always, default or off/);
  assert.equal(existsSync(file()) ? readFileSync(file(), 'utf8') : '', before); // a refused value writes nothing
});

test('globalEnabled is the Runs choice: Nowhere stores false, Everywhere stores true, Per workspace is the absent key', () => {
  assert.equal(globalRunOf('demo'), 'per-workspace'); // no override: each workspace decides
  assert.equal(globalEnabledOf('demo'), true);
  setGlobalEnabled('demo', false); // Nowhere
  assert.equal(globalRunOf('demo'), 'nowhere');
  assert.equal(globalEnabledOf('demo'), false);
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')), { globalEnabled: { demo: false } });
  setGlobalEnabled('demo', true); // Everywhere
  assert.equal(globalRunOf('demo'), 'everywhere');
  assert.equal(globalEnabledOf('demo'), true);
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')), { globalEnabled: { demo: true } });
  setGlobalEnabled('demo', 'per-workspace'); // clears the override
  assert.equal(globalRunOf('demo'), 'per-workspace');
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')), {});
  assert.throws(() => setGlobalEnabled('demo', 'yes' as never), /Allowed: true, false or 'per-workspace'/);
});

test('a hand-edited file with bad values is read leniently', () => {
  mkdirSync(join(tmp, 'data2', 'jarvis'), { recursive: true });
  writeFileSync(file('data2'), JSON.stringify({ showMode: { demo: { up: 'sometimes', down: 'off', 'bad id': 'always' } }, globalEnabled: { demo: true, other: false, third: 'yes' } }));
  process.env.XDG_DATA_HOME = join(tmp, 'data2'); // a new path reads the file again
  assert.deepEqual(showModeOf('demo'), { down: 'off' }); // the bad mode and the bad id are dropped
  assert.equal(globalRunOf('demo'), 'everywhere'); // true is a stored override now
  assert.equal(globalRunOf('other'), 'nowhere');
  assert.equal(globalRunOf('third'), 'per-workspace'); // a bad value is ignored
  assert.equal(globalEnabledOf('other'), false);
  process.env.XDG_DATA_HOME = join(tmp, 'data');
});
