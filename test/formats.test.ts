import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changelogProblems, currentVersionProblems, FormatVersionError, formats, readVersion, versionNotice, type FormatDef, type Formats } from '../src/formats.ts';
import { withFormats } from './formats-env.ts';

const def: FormatDef = { name: 'pipeline spec', field: 'version', current: 3, supported: [2, 3], changes: { 2: { summary: 'two', migrate: ['do A'] }, 3: { summary: 'three', migrate: ['do B', 'do C'] } } };
const kind = (v: unknown) => { try { readVersion(def, v); } catch (e) { assert.ok(e instanceof FormatVersionError); return e; } assert.fail('accepted'); };

test('a missing field reads as 1, then the rules for 1 apply', () => {
  assert.deepEqual(readVersion({ ...def, current: 1, supported: [1] }, undefined), { version: 1, missing: true });
  assert.equal(kind(undefined).kind, 'unsupported');
  assert.match(kind(undefined).message, /no version field: read as 1; add `version: 1` before migrating/);
});

test('a value that is not a positive integer is refused', () => {
  for (const v of ['1', 0, -1, 1.5, null, true]) { const e = kind(v); assert.equal(e.kind, 'invalid'); assert.match(e.message, /^version must be a positive integer \(got /); }
});

test('the current version is silent, an older readable one warns with the changes since it', () => {
  assert.deepEqual(versionNotice(def, 3), []);
  assert.deepEqual(readVersion(def, 3), { version: 3, missing: false });
  const w = versionNotice(def, 2).join('\n');
  assert.match(w, /pipeline spec is version 2, Jarvis writes 3\. Changes since:/);
  assert.match(w, /version 3: three/); assert.match(w, /- do B/); assert.match(w, /- do C/);
  assert.doesNotMatch(w, /two|do A/);
  assert.match(w, /docs\/FORMAT-CHANGES\.md/);
});

test('an older version that is not supported is refused with every change since it', () => {
  const e = kind(1);
  assert.equal(e.kind, 'unsupported');
  assert.match(e.message, /^Jarvis no longer reads pipeline spec version 1; it writes 3\. Changes since:/);
  assert.match(e.message, /version 2: two[\s\S]*version 3: three/);
});

test('a newer version is refused and says to update Jarvis', () => {
  const e = kind(4);
  assert.equal(e.kind, 'newer');
  assert.match(e.message, /is version 4, this Jarvis knows up to 3: update Jarvis, or write the file in version 3/);
});

test('JARVIS_FORMATS_FILE replaces the table; without it the spec is at 2 and the manifests at 1', () => {
  assert.equal(formats().spec.current, 2); assert.equal(formats().manifest.current, 1);
  assert.deepEqual([formats().spec.supported, formats().manifest.field], [[2], 'schema']);
  withFormats({ spec: { current: 2, supported: [1, 2] } }, () => { assert.equal(formats().spec.current, 2); assert.equal(formats().manifest.current, 1); });
  assert.throws(() => withFormats({ spec: { current: 2, supported: [1] } }, formats), /JARVIS_FORMATS_FILE spec/);
});

test('docs/FORMAT-CHANGES.md matches the changes table; a table entry without a section, or a section without an entry, is a problem', () => {
  const md = readFileSync(new URL('../docs/FORMAT-CHANGES.md', import.meta.url), 'utf8');
  assert.deepEqual(changelogProblems(md, formats()), []);
  const f: Formats = { spec: def, manifest: { ...def, name: 'runner manifest', field: 'schema', current: 1, supported: [1], changes: {} }, collector: { ...def, name: 'metric collector manifest', field: 'schema', current: 1, supported: [1], changes: {} } };
  const good = '## Spec 3 (from 2)\nthree\n- [ ] do B\n- [ ] do C\n\n## Spec 2 (from 1)\ntwo\n- [ ] do A\n';
  assert.deepEqual(changelogProblems(good, f), []);
  assert.deepEqual(changelogProblems(good.replace('- [ ] do C', ''), f), ['Spec 3: migrate step missing: do C']);
  assert.deepEqual(changelogProblems(good.replace('three', 'drifted'), f), ['Spec 3: summary differs from the table']);
  assert.deepEqual(changelogProblems(good.split('## Spec 2')[0], f), ['Spec 2: no section in docs/FORMAT-CHANGES.md']);
  assert.deepEqual(changelogProblems(good + '\n## Manifest 2 (from 1)\nx\n', f), ['Manifest 2: section without a table entry']);
});

test('the docs that name the current versions match the table', () => {
  const rd = (n: string) => readFileSync(new URL(`../${n}`, import.meta.url), 'utf8');
  const docs = { changes: rd('docs/FORMAT-CHANGES.md'), pipelines: rd('docs/PIPELINES.md'), runnerSources: rd('docs/RUNNERS.md'), metricCollectors: rd('docs/METRIC-COLLECTORS.md') };
  assert.deepEqual(currentVersionProblems(docs, formats()), []);
  const f: Formats = { spec: { ...def, current: 3, supported: [2, 3] }, manifest: { ...def, name: 'runner manifest', field: 'schema', current: 1, supported: [1], changes: {} }, collector: { ...def, name: 'metric collector manifest', field: 'schema', current: 1, supported: [1], changes: {} } };
  assert.equal(currentVersionProblems(docs, f).length, 2); // spec row, PIPELINES
  assert.deepEqual(currentVersionProblems({ ...docs, runnerSources: docs.runnerSources.replace('Jarvis is at `1`', 'Jarvis is at `2`') }, formats()), ['docs/RUNNERS.md, "Jarvis is at": says 2, current is 1']);
});
