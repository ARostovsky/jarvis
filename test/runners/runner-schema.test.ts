import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAt, propertyNames, schemaOf, validateAgainst, type SchemaName } from '../../src/runners/runner-schema.ts';

const TEMPLATES = join(import.meta.dirname, '..', '..', 'templates', 'runner-source');
const OK = { schema: 1, name: 'demo', description: 'd', mode: 'oneshot', command: ['x'] };
const CFG = { version: 1, enabled: true, paths: { sourcesDir: '~/x' }, limits: { maxProcesses: 4 } };

// Every property node under `node`, with its dotted path.
function* props(node: any, path: string[] = []): Generator<[string, any]> {
  for (const [k, v] of Object.entries<any>(node.properties ?? {})) { yield [[...path, k].join('.'), v]; yield* props(v, [...path, k]); }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') yield* props(node.additionalProperties, [...path, '*']);
}

for (const name of ['manifest', 'config'] as SchemaName[]) {
  test(`${name} schema: every property has a non-empty title, description and x-allowed`, () => {
    let n = 0;
    for (const [path, p] of props(schemaOf(name))) {
      n++;
      for (const k of ['title', 'description', 'x-allowed']) assert.ok(typeof p[k] === 'string' && p[k].trim(), `${name} ${path}: ${k}`);
    }
    assert.ok(n > 10);
  });
}

test('the config schema marks the must-have settings', () => {
  const must = [...props(schemaOf('config'))].filter(([, p]) => p['x-required-group'] === 'must-have').map(([k]) => k).sort();
  assert.deepEqual(must, ['enabled', 'limits', 'limits.maxProcesses', 'paths', 'paths.sourcesDir', 'version']);
});

test('nodeAt and propertyNames read the raw schema', () => {
  assert.equal(nodeAt('manifest', ['env', 'pass'])?.title, 'passed variables');
  assert.equal(nodeAt('manifest', ['env', 'pass', 0])?.type, 'string');
  assert.equal(nodeAt('config', ['queues', 'github-prs', 'tickS'])?.title, 'queue tick');
  assert.equal(nodeAt('manifest', ['nope']), undefined);
  assert.ok(propertyNames('manifest').includes('restart_policy'));
  assert.deepEqual(propertyNames('manifest', ['cancel']).sort(), ['args', 'command']);
});

test('valid manifests and configs give no problems', () => {
  assert.deepEqual(validateAgainst('manifest', OK, 'manifest.json'), []);
  assert.deepEqual(validateAgainst('manifest', { ...OK, mode: 'daemon', restart_policy: 'survive', slow_fields: null, env: { pass: ['TOKEN'], set: { A: 'b' } }, cancel: { args: ['{id}'] } }, 'manifest.json'), []);
  assert.deepEqual(validateAgainst('config', CFG, 'runners.json'), []);
  assert.deepEqual(validateAgainst('config', { ...CFG, defaults: { pollS: 30 }, queues: { 'github-prs': { tickS: 2 } }, log: { dispatch: false } }, 'runners.json'), []);
});

test('every manifest under templates/runner-source passes schema 1, and the example config passes schema 2', () => {
  const files: string[] = [join(TEMPLATES, 'manifest.example.json')];
  for (const d of readdirSync(join(TEMPLATES, 'examples'), { withFileTypes: true })) if (d.isDirectory()) files.push(join(TEMPLATES, 'examples', d.name, 'manifest.json'));
  assert.equal(files.length, 4);
  for (const f of files) assert.deepEqual(validateAgainst('manifest', JSON.parse(readFileSync(f, 'utf8')), 'manifest.json'), [], f);
  assert.deepEqual(validateAgainst('config', JSON.parse(readFileSync(join(TEMPLATES, 'runners.example.json'), 'utf8')), 'runners.json'), []);
});

test('config problems say whether the setting is a must-have', () => {
  const must = (c: object) => validateAgainst('config', c, 'runners.json').map((p) => p.mustHave);
  assert.deepEqual(must({ ...CFG, limits: { maxProcesses: 0 } }), [true]);
  assert.deepEqual(must({ ...CFG, enabled: 'yes' }), [true]);
  assert.deepEqual(must({ ...CFG, paths: {} }), [true]);
  assert.deepEqual(must({ version: 1 }), [true, true, true]);
  assert.deepEqual(must({ ...CFG, defaults: { pollS: 'fast' } }), [false]);
  assert.deepEqual(must({ ...CFG, paths: { sourcesDir: '~/x', stateDir: 3 } }), [false]);
  assert.deepEqual(must({ ...CFG, limits: { maxProcesses: 4, maxDaemons: -1 } }), [false]);
  assert.deepEqual(must({ ...CFG, extra: 1 }), [false]);
  assert.deepEqual(must([]), [true]);
});

test('all problems of one file are listed, not only the first', () => {
  assert.equal(validateAgainst('manifest', { ...OK, name: 'X', mode: 'x', command: [] }, 'manifest.json').length, 3);
});
