import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { queueTickS, readRunnersConfig, resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';

const GOOD = { version: 1, enabled: true, paths: { sourcesDir: '/srv/runners' }, limits: { maxProcesses: 4 } };
const MODULE = resolve('src/runners/runners-config.ts');
// Runs the loader the way the server does at start: its own process, XDG_DATA_HOME = a fresh folder, with `file` (text) as runners.json or no file. Prints "listening" only after the loader returned.
function start(file?: string) {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-runners-config-test-'));
  if (file !== undefined) { mkdirSync(join(data, 'jarvis')); writeFileSync(join(data, 'jarvis', 'runners.json'), file); }
  const code = `const { initRunnersConfig } = await import(${JSON.stringify(MODULE)}); const c = initRunnersConfig(); console.log('listening ' + JSON.stringify({ maxProcesses: c.limits.maxProcesses, pollS: c.defaults.pollS, sourcesDir: c.paths.sourcesDir, stateDir: c.paths.stateDir }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: data } });
  return { data, status: r.status, out: r.stdout, err: r.stderr, lines: r.stderr.split('\n').filter(Boolean), file: join(data, 'jarvis', 'runners.json') };
}
const json = (o: unknown) => JSON.stringify(o);

test('missing file: created from the example, logged, and the loader returns', () => {
  const r = start();
  assert.equal(r.status, 0);
  assert.ok(existsSync(r.file));
  assert.deepEqual(JSON.parse(readFileSync(r.file, 'utf8')), JSON.parse(readFileSync('templates/runner-source/runners.example.json', 'utf8')));
  assert.equal(r.lines.filter((l) => l.includes(`runners config: created ${r.file} with defaults`)).length, 1);
  assert.equal(r.lines.length, 1);
  const c = JSON.parse(r.out.replace('listening ', ''));
  assert.deepEqual([c.maxProcesses, c.pollS, c.sourcesDir, c.stateDir], [4, 60, join(homedir(), '.config/jarvis/runner-sources'), join(r.data, 'jarvis', 'runners')]);
});

for (const [what, cfg, text] of [
  ['maxProcesses 0', { ...GOOD, limits: { maxProcesses: 0 } }, 'runners.json: limits.maxProcesses (process cap) is 0. Allowed: a whole number from 1 to 64. Jarvis does not start.'],
  ['enabled "yes"', { ...GOOD, enabled: 'yes' }, 'runners.json: enabled (runners on) is "yes". Allowed: true or false. Jarvis does not start.'],
  ['missing sourcesDir', { ...GOOD, paths: {} }, 'runners.json: paths.sourcesDir (runner sources folder) is missing. Allowed: an absolute path or a path starting with ~/. Jarvis does not start.'],
  ['relative sourcesDir', { ...GOOD, paths: { sourcesDir: 'runners' } }, 'runners.json: paths.sourcesDir (runner sources folder) is "runners". Allowed: an absolute path or a path starting with ~/. Jarvis does not start.'],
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
    assert.match(r.err, /^runners\.json: /);
    assert.match(r.err, /Jarvis does not start\.\n$/);
  }
});
test('optional fault: one warning, the default is used, the loader returns', () => {
  const r = start(json({ ...GOOD, defaults: { pollS: 'fast' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.ok(r.lines[0].endsWith('runners.json: defaults.pollS (default runner tick) is "fast". Allowed: a number of seconds from limits.minPollS to limits.maxPollS. Using the default 60.'));
  assert.equal(JSON.parse(r.out.replace('listening ', '')).pollS, 60);
});
test('unknown key: a warning that names it, the rest is used', () => {
  const r = start(json({ ...GOOD, limits: { maxProcesses: 7, colour: 'red' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /runners\.json: "limits\.colour" is not a known setting\. Remove it or check the spelling\.$/);
  assert.equal(JSON.parse(r.out.replace('listening ', '')).maxProcesses, 7);
});

test('resolve: ~/ is expanded, defaults come from the schema, defaults are clamped into the limits, bad queue entries are dropped', () => {
  const c = resolveRunnersConfig({ ...GOOD, paths: { sourcesDir: '~/r' }, limits: { maxProcesses: 2, minPollS: 100 }, defaults: { pollS: 20 }, queues: { 'gh-prs': { tickS: 3 }, Bad: { tickS: 1 }, 'x': { tickS: 'no' } } }, ['queues.x.tickS'], '/d');
  assert.equal(c.paths.sourcesDir, join(homedir(), 'r'));
  assert.equal(c.paths.stateDir, '/d/runners');
  assert.deepEqual([c.limits.maxProcesses, c.limits.maxOutputBytes, c.limits.backoffMaxS, c.limits.maxFolderFiles], [2, 2097152, 300, 50]);
  assert.equal(c.defaults.pollS, 100);
  assert.deepEqual(c.queues, { 'gh-prs': { tickS: 3 } });
  assert.deepEqual(c.log, { dispatch: true, redactArgPrefixes: ['--token', '--password', '--secret', '--key'] });
});
test('queue tick: queues.<type>.tickS wins over the manifest value', () => {
  setRunnersConfig(resolveRunnersConfig({ ...GOOD, queues: { a: { tickS: 5 } } }, [], '/d'));
  assert.equal(queueTickS('a', 1), 5);
  assert.equal(queueTickS('b', 1), 1);
});
test('readRunnersConfig leaves the file alone when it exists', () => {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-runners-config-test-'));
  writeFileSync(join(data, 'runners.json'), json(GOOD));
  const r = readRunnersConfig(data);
  assert.equal(r.created, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'runners.json'), 'utf8')), GOOD);
  assert.equal(r.config?.paths.sourcesDir, '/srv/runners');
});
