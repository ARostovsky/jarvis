// Plain-language messages of the metric collectors: the config schema (validateAgainst) and the manifest code rules (validateMetricManifest).
// Every message is one line in the form `<file>: <path> (<what it controls>) <why>. Allowed: <rule>.`, never regex or schema words. Mirrors test/runners/runner-messages.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMetricManifest } from '../../src/metric-collectors/metric-collector-manifest.ts';
import { validateAgainst } from '../../src/runners/runner-schema.ts';

const CFG = { version: 1, enabled: true, paths: { sourcesDir: '~/x' }, limits: { maxConcurrent: 4 } };
const cfg = (o: object) => validateAgainst('collector-config', { ...CFG, ...o }, 'metric-collectors.json').map((p) => p.message);
const base = (o: object) => ({ schema: 1, name: 'm1', description: 'd', command: ['node', 'm.mjs'], ...o });
// All messages of a manifest: the thrown fault, or the warnings of a valid one.
const man = (o: object, folder?: string): string[] => {
  try { return validateMetricManifest(base(o), folder).warnings; } catch (e) { return [(e as Error).message]; }
};

test('config messages: the examples of the plain-language form, with what happens next', () => {
  assert.deepEqual(cfg({ limits: { maxConcurrent: 0 } }), ['metric-collectors.json: limits.maxConcurrent (process cap) is 0. Allowed: a whole number from 1 to 16. Jarvis does not start.']);
  assert.deepEqual(cfg({ defaults: { pollS: 'fast' } }), ['metric-collectors.json: defaults.pollS (default tick) is "fast". Allowed: a number of seconds from limits.minPollS to limits.maxPollS. Using the default 60.']);
});

test('manifest messages: the examples of the plain-language form', () => {
  assert.deepEqual(man({ args: ['{id}'] }), ['manifest.json: args (extra arguments) holds {id} or {ids}, which a metric collector never uses. Allowed: a list of up to 40 non-empty texts, without {id}.']);
  assert.deepEqual(man({ command: ['claude'] }), ['manifest.json: command (command) runs claude. Allowed: a program that is not claude: metric collectors are plain programs and never run an LLM.']);
  assert.deepEqual(man({ name: 'other' }, 'm1'), ['manifest.json: name (collector name) is "other", but the folder is called "m1". Allowed: the same as the folder name "m1".']);
});

test('one message per kind of fault', () => {
  const at = (m: string[]) => { assert.equal(m.length, 1, m.join('\n')); return m[0]; };
  // missing
  assert.equal(at(cfg({ version: undefined })), 'metric-collectors.json: version (config version) is missing. Allowed: the number 1. Jarvis does not start.');
  assert.equal(at(man({ command: undefined })), 'manifest.json: command (command) is missing. Allowed: a list of 1 to 40 non-empty texts, without {id}.');
  // wrong type
  assert.equal(at(cfg({ paths: { sourcesDir: 3 } })), 'metric-collectors.json: paths.sourcesDir (collector sources folder) is 3. Allowed: an absolute path or a path starting with ~/. Jarvis does not start.');
  assert.equal(at(man({ pollS: 'often' })), 'manifest.json: pollS (tick) is "often". Allowed: a number of seconds.');
  // out of range
  assert.equal(at(cfg({ limits: { maxConcurrent: 4, minPollS: 0 } })), 'metric-collectors.json: limits.minPollS (shortest tick) is 0. Allowed: a number of seconds from 1 to 3600. Using the default 15.');
  assert.equal(at(man({ command: [] })), 'manifest.json: command (command) is []. Allowed: a list of 1 to 40 non-empty texts, without {id}.');
  // not in the list
  assert.equal(at(cfg({ version: 2 })), 'metric-collectors.json: version (config version) is 2. Allowed: the number 1. Jarvis does not start.');
  // unknown key
  assert.equal(at(cfg({ extra: 1 })), 'metric-collectors.json: "extra" is not a known setting. Remove it or check the spelling.');
  assert.equal(at(man({ bogus: 1 })), 'manifest.json: "bogus" is not a known setting. Remove it or check the spelling.');
  // {id} in args and a claude command
  assert.equal(at(man({ args: ['x', '{ids}'] })), 'manifest.json: args (extra arguments) holds {id} or {ids}, which a metric collector never uses. Allowed: a list of up to 40 non-empty texts, without {id}.');
  assert.equal(at(man({ command: ['uv', 'run', 'claude'] })), 'manifest.json: command (command) runs claude. Allowed: a program that is not claude: metric collectors are plain programs and never run an LLM.');
  // the files themselves
  assert.throws(() => validateMetricManifest(undefined), /manifest\.json: the file holds undefined\. Allowed: one JSON object\.$/);
  assert.deepEqual(validateAgainst('collector-config', 5, 'metric-collectors.json').map((p) => p.message), ['metric-collectors.json: the file holds 5. Allowed: one JSON object. Jarvis does not start.']);
});

test('valid manifests and configs have no messages', () => {
  assert.deepEqual(man({}), []);
  assert.deepEqual(man({ args: ['--extra'], pollS: 30, env: { pass: ['TOKEN'], set: { A: 'b' } }, needs: ['VPN'] }), []);
  assert.deepEqual(cfg({ limits: { maxConcurrent: 4, minPollS: 1 }, defaults: { pollS: 30, timeoutS: 10 } }), []);
});

const BAD_MANIFESTS: object[] = [
  { name: 'Upper' }, { name: 'x'.repeat(41) }, { name: '' }, { name: 5 }, { name: undefined },
  { description: undefined }, { description: '' }, { description: 'a\nb' }, { description: 'x'.repeat(301) },
  { command: undefined }, { command: [] }, { command: 'x' }, { command: [''] }, { command: ['claude'] }, { command: ['claude-code'] },
  { command: ['x', '{id}'] }, { command: ['x', '{ids}'] }, { args: 3 }, { args: ['{id}'] }, { args: ['{ids}'] }, { args: [''] },
  { cwd: 3 }, { cwd: '' }, { pollS: 'often' }, { timeoutS: 'slow' },
  { env: 5 }, { env: { pass: ['1a'] } }, { env: { pass: ['ANTHROPIC_KEY'] } }, { env: { pass: 'x' } },
  { env: { set: { PATH: '/x' } } }, { env: { set: { LD_PRELOAD: 'x' } } }, { env: { set: { '1a': 'x' } } }, { env: { set: { A: 5 } } },
  { needs: new Array(11).fill('VPN') }, { needs: 'VPN' }, { bogus: 'red' },
];
const BAD_CONFIGS: object[] = [
  { limits: { maxConcurrent: 0 } }, { limits: { maxConcurrent: 100 } }, { limits: { maxConcurrent: 'four' } }, { limits: { maxConcurrent: 1.5 } },
  { enabled: 'yes' }, { enabled: undefined }, { paths: undefined }, { paths: {} }, { paths: { sourcesDir: '' } }, { paths: { sourcesDir: 3 } },
  { limits: undefined }, { limits: 5 }, { version: 2 }, { version: undefined }, { defaults: { pollS: 'fast' } }, { defaults: { timeoutS: 0 } },
  { limits: { maxConcurrent: 4, minPollS: 0 } }, { limits: { maxConcurrent: 4, maxPollS: 100000 } }, { limits: { maxConcurrent: 4, maxRows: 0 } },
  { limits: { maxConcurrent: 4, retentionHours: 0 } }, { extra: 1 }, { defaults: { colour: 1 } },
];
const DENY = ['^', '$', '[a-z', '{0,', 'pattern', 'enum', 'schema', 'additionalProperties', 'minimum', 'invalid_', '/properties/'];
// Corpus note: a wrong `schema` field is left out of the corpus, because that member is itself called schema.
function plain(msgs: string[]) {
  assert.ok(msgs.length);
  for (const m of msgs) {
    assert.ok(!m.includes('\n') && m.length <= 300, `one line of at most 300 characters: ${m}`);
    for (const d of DENY) assert.ok(!m.includes(d), `"${d}" in: ${m}`);
  }
}

test('no message of the bad manifests holds regular expression text or schema words', () => {
  assert.ok(BAD_MANIFESTS.length >= 30);
  for (const o of BAD_MANIFESTS) plain(man(o));
});

test('no message of the bad configs holds regular expression text or schema words', () => {
  assert.ok(BAD_CONFIGS.length >= 15);
  for (const o of BAD_CONFIGS) plain(cfg(o));
  plain(validateAgainst('collector-config', 5, 'metric-collectors.json').map((p) => p.message));
});
