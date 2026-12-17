import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRunnerSource, validateManifest } from '../../src/runners/runner-sources.ts';
import { validateAgainst } from '../../src/runners/runner-schema.ts';

const DIR = new URL('../../templates/runner-source/', import.meta.url).pathname;
const run = (...args: string[]) => JSON.parse(execFileSync('python3', [DIR + 'runner_example.py', ...args], { encoding: 'utf8' }));
const STATES = ['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown'];

test('example runner source prints schema v1 with a row per id', () => {
  const out = run('a1', 'b2'); // the program also takes several ids; Jarvis passes one
  assert.equal(out.schema, 1);
  assert.ok(!Number.isNaN(Date.parse(out.checked)));
  assert.deepEqual(out.rows.map((r: any) => r.id), ['a1', 'b2']);
  for (const r of out.rows) assert.ok(STATES.includes(r.state));
});

test('fast run leaves slow fields out, slow run returns only id and the asked fields', () => {
  assert.ok(!('costUsd' in run('a1').rows[0]));
  const slow = run('--fields', 'cost', 'a1');
  assert.deepEqual(Object.keys(slow.rows[0]).sort(), ['costUsd', 'id']);
  assert.equal(typeof slow.rows[0].costUsd, 'number');
});

test('the optional cancel call prints one schema 1 object for the id; the example manifest declares it', () => {
  assert.deepEqual(run('--cancel', 'a1'), { schema: 1, id: 'a1', ok: true, state: 'stopped' });
  const m = JSON.parse(readFileSync(DIR + 'manifest.example.json', 'utf8'));
  assert.deepEqual(validateManifest(m).manifest.cancel, { command: m.command, args: ['--cancel', '{id}'] });
});

test('example manifest is valid schema v1 and matches the example script', () => {
  const m = JSON.parse(readFileSync(DIR + 'manifest.example.json', 'utf8'));
  assert.equal(m.schema, 1);
  assert.equal(m.mode, 'oneshot');
  assert.equal('kind' in m, false);
  assert.match(m.name, /^[a-z0-9][a-z0-9-]{0,39}$/);
  assert.deepEqual(m.args, ['{id}']);
  assert.ok(m.slow_fields.cost);
  assert.ok(m.command.includes('runner_example.py'));
});

test('every manifest under templates/runner-source passes schema 1 and loads as a runner source', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-template-')));
  const example = join(root, 'example');
  mkdirSync(example);
  cpSync(DIR + 'manifest.example.json', join(example, 'manifest.json'));
  cpSync(DIR + 'runner_example.py', join(example, 'runner_example.py'));
  const folders = [example, ...readdirSync(DIR + 'examples', { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => DIR + 'examples/' + d.name)];
  assert.equal(folders.length, 4);
  for (const f of folders) {
    assert.deepEqual(validateAgainst('manifest', JSON.parse(readFileSync(join(f, 'manifest.json'), 'utf8')), 'manifest.json'), [], f);
    const l = loadRunnerSource(f);
    if (l.manifest.kind !== 'jobs') throw new Error(`expected a runner source: ${f}`);
    assert.equal(l.manifest.mode, 'oneshot', f);
    assert.deepEqual(l.manifest.args.filter((a) => a.includes('{id}')).length, 1, f);
  }
});

test('skill template has frontmatter and stays generic', () => {
  const t = readFileSync(DIR + 'SKILL.md', 'utf8');
  assert.match(t, /^---\nname: runner-source\ndescription: .+\n---\n/);
  assert.doesNotMatch(t, /zenml|benchroom|long-horizon/i);
});
