import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readPipelinesConfig, resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { pipelineToolNames, PIPELINE_TOOLS } from '../../src/pipeline/pipeline-wiring.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

const GOOD = { version: 1, enabled: true, limits: { maxPool: 50 } };
const MODULE = resolve('src/pipeline/pipelines-config.ts');
// Runs the loader the way the server does at start: its own process, XDG_DATA_HOME = a fresh folder, with `file` (text) as pipelines.json or no file. Prints "listening" only after the loader returned.
function start(file?: string) {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-pipelines-config-test-'));
  if (file !== undefined) { mkdirSync(join(data, 'jarvis')); writeFileSync(join(data, 'jarvis', 'pipelines.json'), file); }
  const code = `const { initPipelinesConfig } = await import(${JSON.stringify(MODULE)}); const c = initPipelinesConfig(); console.log('listening ' + JSON.stringify({ enabled: c.enabled, maxPool: c.limits.maxPool, gitTimeoutMs: c.limits.gitTimeoutMs, pool: c.defaults.pool, scriptTimeoutS: c.defaults.scriptTimeoutS }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: data } });
  return { data, status: r.status, out: r.stdout, err: r.stderr, lines: r.stderr.split('\n').filter(Boolean), file: join(data, 'jarvis', 'pipelines.json') };
}
const json = (o: unknown) => JSON.stringify(o);

test('missing file: created from the example, logged, and the loader returns', () => {
  const r = start();
  assert.equal(r.status, 0);
  assert.ok(existsSync(r.file));
  assert.deepEqual(JSON.parse(readFileSync(r.file, 'utf8')), JSON.parse(readFileSync('templates/pipelines/pipelines.example.json', 'utf8')));
  assert.equal(r.lines.filter((l) => l.includes(`pipelines config: created ${r.file} with defaults`)).length, 1);
  assert.equal(r.lines.length, 1);
  const c = JSON.parse(r.out.replace('listening ', ''));
  assert.deepEqual([c.enabled, c.maxPool, c.gitTimeoutMs, c.pool], [true, 50, 120000, 1]);
});

for (const [what, cfg, text] of [
  ['maxPool 0', { ...GOOD, limits: { maxPool: 0 } }, 'pipelines.json: limits.maxPool (largest pool) is 0. Allowed: a whole number from 1 to 500. Jarvis does not start.'],
  ['enabled "yes"', { ...GOOD, enabled: 'yes' }, 'pipelines.json: enabled (pipelines on) is "yes". Allowed: true or false. Jarvis does not start.'],
  ['missing limits', { version: 1, enabled: true }, 'pipelines.json: limits (limits) is missing. Allowed: an object with maxPool and optional bounds. Jarvis does not start.'],
  ['version 2', { ...GOOD, version: 2 }, 'pipelines.json: version (config version) is 2. Allowed: the number 1. Jarvis does not start.'],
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
    assert.match(r.err, /^pipelines\.json: /);
    assert.match(r.err, /Jarvis does not start\.\n$/);
  }
});
test('optional fault: one warning, the default is used, the loader returns', () => {
  const r = start(json({ ...GOOD, defaults: { pool: 'one' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.ok(r.lines[0].endsWith('pipelines.json: defaults.pool (default pool) is "one". Allowed: a whole number from 1 to limits.maxPool. Using the default 1.'), r.lines[0]);
  assert.equal(JSON.parse(r.out.replace('listening ', '')).pool, 1);
});
test('unknown key: a warning that names it, the rest is used', () => {
  const r = start(json({ ...GOOD, limits: { maxPool: 7, colour: 'red' } }));
  assert.equal(r.status, 0);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /pipelines\.json: "limits\.colour" is not a known setting\. Remove it or check the spelling\.$/);
  assert.equal(JSON.parse(r.out.replace('listening ', '')).maxPool, 7);
});

test('resolve: defaults come from the schema, the default pool is clamped into maxPool', () => {
  const c = resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 4 } }, []);
  assert.deepEqual([c.enabled, c.limits.maxPool, c.limits.gitTimeoutMs, c.defaults.pool], [true, 4, 120000, 1]);
  assert.equal(resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 2 }, defaults: { pool: 9 } }, []).defaults.pool, 2);
});
test('resolve: the script step timeout defaults to 600 and clamps into 1 to 86400', () => {
  assert.equal(resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 4 } }, []).defaults.scriptTimeoutS, 600);
  assert.equal(resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 4 }, defaults: { scriptTimeoutS: 5 } }, []).defaults.scriptTimeoutS, 5);
  assert.equal(resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 4 }, defaults: { scriptTimeoutS: 0 } }, []).defaults.scriptTimeoutS, 1);
  assert.equal(resolvePipelinesConfig({ version: 1, enabled: true, limits: { maxPool: 4 }, defaults: { scriptTimeoutS: 90000 } }, []).defaults.scriptTimeoutS, 86400);
  const bad = start(json({ ...GOOD, defaults: { scriptTimeoutS: 'soon' } }));
  assert.equal(bad.status, 0);
  assert.match(bad.lines[0], /pipelines\.json: defaults\.scriptTimeoutS \(script step timeout\) is "soon"\. Allowed: a whole number of seconds from 1 to 86400\. Using the default 600\.$/);
  assert.equal(JSON.parse(bad.out.replace('listening ', '')).scriptTimeoutS, 600);
});
test('readPipelinesConfig leaves the file alone when it exists', () => {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-pipelines-config-test-'));
  writeFileSync(join(data, 'pipelines.json'), json(GOOD));
  const r = readPipelinesConfig(data);
  assert.equal(r.created, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'pipelines.json'), 'utf8')), GOOD);
  assert.equal(r.config?.limits.maxPool, 50);
});
test('enabled: false gives the arbiter no pipeline tools, the same for the prompt', async () => {
  assert.deepEqual(pipelineToolNames(), PIPELINE_TOOLS);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ enabled: false }), []));
  try {
    assert.deepEqual(pipelineToolNames(), []);
    const { pipelinePrompt } = await import('../../src/pipeline/pipeline-wiring.ts');
    assert.equal(pipelinePrompt(), '');
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
  assert.deepEqual(pipelineToolNames(), PIPELINE_TOOLS);
});
