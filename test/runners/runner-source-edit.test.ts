// The manifest edit path of an installed runner source: the optional display label. Mirrors the
// metric collector config edit: atomic rewrite, approval re-pinned at the new hash, refusal when
// the folder changed out-of-band.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry, type Locations } from '../../src/runners/runner-sources.ts';
import { runnerSourceList } from '../../src/runners/runner-source-admin.ts';
import { editRunnerSourceConfig } from '../../src/runners/runner-source-edit.ts';
import { resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';

const REAL = { version: 1, enabled: true, paths: { sourcesDir: '/x' }, limits: { maxProcesses: 4 } };
setRunnersConfig(resolveRunnersConfig(REAL, [], tmpdir()));

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-runsrc-edit-')));
const locs = (r: string): Locations => ({ data: join(r, 'data'), notes: [], projects: [] });
const manifestOf = (d: string) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));

function setup() {
  const r = tmp();
  mkdirSync(join(r, 'jobsrc', 'demo'), { recursive: true });
  writeFileSync(join(r, 'jobsrc', 'demo', 'manifest.json'), JSON.stringify({ schema: 1, name: 'demo', description: 'd', mode: 'oneshot', command: ['node', 's.mjs'] }));
  writeFileSync(join(r, 'jobsrc', 'demo', 's.mjs'), 'console.log(1)');
  const reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  return { r, reg, dir: join(r, 'jobsrc', 'demo') };
}
const approve = (reg: ReturnType<typeof createRegistry>) => {
  const h = reg.info('demo');
  const l = reg.stage(h.folder);
  reg.approve('demo', l.sha256);
};

test('label edit: writes manifest.json atomically, re-pins the approval, the id keys stay', () => {
  const { reg, dir } = setup();
  approve(reg);
  assert.equal(reg.info('demo').state, 'approved');
  const before = reg.info('demo').sha256;
  const out = editRunnerSourceConfig(reg, 'demo', { label: 'Cloud Build' });
  assert.equal(out.approved, true);
  assert.notEqual(out.sha256, before); // the manifest is part of the folder hash
  assert.equal(manifestOf(dir).label, 'Cloud Build');
  assert.equal(reg.info('demo').state, 'approved'); // the pin moved with the edit
  assert.equal(runnerSourceList(reg).find((p) => p.name === 'demo')?.label, 'Cloud Build');
  // null removes the field again, and the pin follows once more
  editRunnerSourceConfig(reg, 'demo', { label: null });
  assert.equal('label' in manifestOf(dir), false);
  assert.equal(reg.info('demo').state, 'approved');
  assert.equal(runnerSourceList(reg).find((p) => p.name === 'demo')?.label, undefined);
  assert.equal(manifestOf(dir).name, 'demo'); // the id is never touched
});

test('label edit refuses bad values and a folder that changed since approval', () => {
  const { reg, dir } = setup();
  approve(reg);
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', {}), /nothing to set/);
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', { label: 5 }), /label .* Allowed: one line of text/);
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', { label: '  ' }), /one line of text/);
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', { label: 'two\nlines' }), /label/);
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', { label: 'x'.repeat(81) }), /label/);
  assert.equal('label' in manifestOf(dir), false); // nothing was written
  assert.throws(() => editRunnerSourceConfig(reg, 'nope', { label: 'x' }), /nope is invalid/); // the route layer maps this to 404
  writeFileSync(join(dir, 's.mjs'), 'console.log(2)'); // out-of-band change: the pin no longer matches
  assert.throws(() => editRunnerSourceConfig(reg, 'demo', { label: 'x' }), /changed since approval/);
});

test('label edit of an unapproved folder works and leaves it unapproved', () => {
  const { reg } = setup();
  const out = editRunnerSourceConfig(reg, 'demo', { label: 'Draft label' });
  assert.equal(out.approved, false);
  assert.equal(reg.info('demo').state, 'unapproved'); // the edit itself is not an approval
});
