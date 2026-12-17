import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifestProblems } from '../../src/runners/runner-sources.ts';
import { validateAgainst } from '../../src/runners/runner-schema.ts';

const OK = { schema: 1, name: 'demo', description: 'd', mode: 'oneshot', command: ['x'] };
const CFG = { version: 1, enabled: true, paths: { sourcesDir: '~/x' }, limits: { maxProcesses: 4 } };
const man = (o: object, folder?: string) => manifestProblems({ ...OK, ...o }, folder);
const cfg = (o: object) => validateAgainst('config', { ...CFG, ...o }, 'runners.json').map((p) => p.message);
const NAME_RULE = 'only lowercase letters, digits and hyphens, up to 40 characters, starting with a letter or digit';

// The form is `<file>: <path> (<title>) <why>. Allowed: <rule>.`: the title of the field stands in the brackets.
test('manifest messages: the examples of the plain-language form', () => {
  assert.deepEqual(man({ name: 'GitHub_PRs' }), [`manifest.json: name (runner type name) is "GitHub_PRs". Allowed: ${NAME_RULE}.`]);
  assert.deepEqual(man({ mode: undefined }), ['manifest.json: mode (run mode) is missing. Allowed: "oneshot" or "daemon".']);
  assert.deepEqual(man({ restart_policy: 'survive' }), ['manifest.json: restart_policy (restart policy) is set, but mode is "oneshot". Allowed: only with mode "daemon".']);
  assert.deepEqual(man({ colour: 'red' }), ['manifest.json: "colour" is not a known setting. Remove it or check the spelling.']);
});

test('config messages: the examples of the plain-language form, with what happens next', () => {
  assert.deepEqual(cfg({ limits: { maxProcesses: 0 } }), ['runners.json: limits.maxProcesses (process cap) is 0. Allowed: a whole number from 1 to 64. Jarvis does not start.']);
  assert.deepEqual(cfg({ defaults: { pollS: 'fast' } }), ['runners.json: defaults.pollS (default runner tick) is "fast". Allowed: a number of seconds from limits.minPollS to limits.maxPollS. Using the default 60.']);
});

test('one message per kind of fault', () => {
  const at = (m: string[]) => { assert.equal(m.length, 1, m.join('\n')); return m[0]; };
  // missing
  assert.equal(at(man({ command: undefined })), 'manifest.json: command (command) is missing. Allowed: a list of 1 to 40 non-empty texts, without {id}.');
  assert.equal(at(man({ schema: undefined })), 'manifest.json: schema (format version) is missing. Allowed: the number 1.');
  // wrong type
  assert.equal(at(man({ pollS: 'often' })), 'manifest.json: pollS (runner tick) is "often". Allowed: a number of seconds.');
  assert.equal(at(man({ cwd: 3 })), 'manifest.json: cwd (working folder) is 3. Allowed: a folder path, or null for this folder.');
  // out of range
  assert.equal(at(man({ queueTickS: 0 })), 'manifest.json: queueTickS (queue tick) is 0. Allowed: a number of seconds from 0.1 to 3600.');
  assert.equal(at(man({ queueTickS: 9000 })), 'manifest.json: queueTickS (queue tick) is 9000. Allowed: a number of seconds from 0.1 to 3600.');
  assert.equal(at(man({ command: [] })), 'manifest.json: command (command) is []. Allowed: a list of 1 to 40 non-empty texts, without {id}.');
  // not in the list
  assert.equal(at(man({ notify: 'loud' })), 'manifest.json: notify (notify) is "loud". Allowed: "any", "terminal", "failed" or "none".');
  assert.equal(at(man({ mode: 'forever' })), 'manifest.json: mode (run mode) is "forever". Allowed: "oneshot" or "daemon".');
  // bad format
  assert.equal(at(man({ env: { pass: ['1a'] } })), 'manifest.json: env.pass item 1 (passed variables) is "1a". Allowed: up to 30 variable names (letters, digits and underscores, not starting with a digit).');
  assert.equal(at(man({ description: 'a\nb' })), 'manifest.json: description (description) is "a\\nb". Allowed: one line of text, 1 to 300 characters.');
  // a record member with a bad name, and a bad value inside a record
  assert.equal(at(man({ env: { set: { '1a': 'x' } } })), 'manifest.json: env.set (fixed variables) has the name "1a". Allowed: variable names with text values up to 500 characters.');
  assert.match(at(man({ mode: 'oneshot', slow_fields: { cost: 'soon' } })), /^manifest\.json: slow_fields\.cost \(slow fields\) is "soon"\. Allowed: field names cost, costUsd/);
  assert.match(at(man({ slow_fields: { id: '30m' } })), /^manifest\.json: slow_fields \(slow fields\) has the name "id"\. Allowed: field names cost/);
  // unknown key, also in a nested object
  assert.equal(at(man({ env: { colour: 1 } })), 'manifest.json: "env.colour" is not a known setting. Remove it or check the spelling.');
  assert.equal(at(cfg({ log: { loud: true } })), 'runners.json: "log.loud" is not a known setting. Remove it or check the spelling.');
  // the file itself
  assert.deepEqual(manifestProblems([], undefined), ['manifest.json: the file holds []. Allowed: one JSON object.']);
  assert.deepEqual(validateAgainst('config', 'x', 'runners.json').map((p) => p.message), ['runners.json: the file holds "x". Allowed: one JSON object. Jarvis does not start.']);
});

test('cross-field and code rules use the same form', () => {
  const at = (m: string[]) => { assert.equal(m.length, 1, m.join('\n')); return m[0]; };
  assert.equal(at(man({ mode: 'daemon', slow_fields: { cost: '30m' } })), 'manifest.json: slow_fields (slow fields) is set, but mode is "daemon". Allowed: only with mode "oneshot".');
  assert.equal(at(man({ name: 'other' }, 'demo')), 'manifest.json: name (runner type name) is "other", but the folder is called "demo". Allowed: the same as the folder name "demo".');
  assert.equal(at(man({ args: [] })), 'manifest.json: args (arguments) holds {id} 0 times. Allowed: a list of up to 40 non-empty texts that holds {id} exactly once.');
  assert.equal(at(man({ args: ['{id}', '--x={id}'] })), 'manifest.json: args (arguments) holds {id} 2 times. Allowed: a list of up to 40 non-empty texts that holds {id} exactly once.');
  assert.equal(at(man({ args: ['{ids}'] })), 'manifest.json: args (arguments) uses {ids}, which is not supported: a runner serves one item. Allowed: a list of up to 40 non-empty texts that holds {id} exactly once.');
  assert.equal(at(man({ command: ['x', '{id}'] })), 'manifest.json: command (command) holds {id} or {ids}, which belong in args. Allowed: a list of 1 to 40 non-empty texts, without {id}.');
  assert.equal(at(man({ command: ['uv', 'run', 'claude'] })), 'manifest.json: command (command) runs claude. Allowed: a program that is not claude: runners are plain programs and never run an LLM.');
  assert.equal(at(man({ command: ['/usr/bin/claude-code'] })).includes('runs claude'), true);
  assert.equal(at(man({ env: { pass: ['ANTHROPIC_API_KEY'] } })), 'manifest.json: env.pass (passed variables) names ANTHROPIC_API_KEY. Allowed: names of variables that are not ANTHROPIC_ or CLAUDE variables.');
  for (const k of ['PATH', 'LD_PRELOAD', 'CLAUDE_X', 'DYLD_X']) assert.match(at(man({ env: { set: { [k]: 'x' } } })), new RegExp(`^manifest\\.json: env\\.set \\(fixed variables\\) names ${k}\\. Allowed: variable names that are not ANTHROPIC_, CLAUDE, PATH, LD_ or similar loader variables\\.$`));
  assert.equal(at(man({ idPattern: '(' })), 'manifest.json: idPattern (item id rule) is not a valid regular expression. Allowed: a valid regular expression, up to 300 characters.');
  assert.equal(at(man({ cancel: { args: ['--cancel'] } })), 'manifest.json: cancel.args (cancel arguments) holds {id} 0 times. Allowed: a list of 1 to 40 non-empty texts that holds {id} exactly once.');
  assert.match(at(man({ cancel: { command: ['claude'], args: ['{id}'] } })), /^manifest\.json: cancel\.command \(cancel program\) runs claude\./);
});

test('valid manifests have no messages; an invalid screenshot is not a problem here', () => {
  assert.deepEqual(man({}), []);
  assert.deepEqual(man({ mode: 'daemon', restart_policy: 'survive', args: ['--id={id}'] }), []);
  assert.deepEqual(man({ screenshot: 5 }), []);
});

const BAD_MANIFESTS: object[] = [
  { name: 'Upper' }, { name: 'x'.repeat(41) }, { name: '' }, { description: undefined }, { description: 'a\nb' }, { description: 'x'.repeat(301) },
  { mode: undefined }, { mode: 'forever' }, { restart_policy: 'survive' }, { mode: 'daemon', restart_policy: 'never' }, { command: [] }, { command: 'x' },
  { command: ['claude'] }, { command: ['x', '{id}'] }, { args: [] }, { args: ['{id}', '{id}'] }, { args: ['{ids}'] }, { pollS: 'often' }, { queueTickS: 0 }, { queueTickS: 5000 },
  { mode: 'daemon', slow_fields: { cost: '30m' } }, { slow_fields: { nope: '30m' } }, { slow_fields: { cost: 'soon' } }, { slow_fields: 3 }, { idPattern: '(' }, { idPattern: 'x'.repeat(301) },
  { env: { pass: ['1a'] } }, { env: { pass: ['ANTHROPIC_KEY'] } }, { env: { set: { PATH: '/x' } } }, { env: { set: { '1a': 'x' } } }, { env: { set: { A: 'x'.repeat(501) } } }, { env: { pass: 'x' } },
  { cancel: {} }, { cancel: { args: ['--cancel'] } }, { cancel: { args: ['{ids}'] } }, { cancel: { command: [], args: ['{id}'] } }, { colour: 'red' }, { notify: 'loud' },
  { needs: new Array(11).fill('VPN') }, { cwd: 3 }, { maxIds: 'many' }, { timeoutS: 'slow' }, { env: { colour: 1 } },
];
const BAD_CONFIGS: object[] = [
  { limits: { maxProcesses: 0 } }, { limits: { maxProcesses: 100 } }, { limits: { maxProcesses: 'four' } }, { limits: { maxProcesses: 1.5 } }, { enabled: 'yes' }, { enabled: undefined },
  { paths: undefined }, { paths: {} }, { paths: { sourcesDir: '' } }, { paths: { sourcesDir: '~/x', stateDir: 3 } }, { limits: undefined }, { limits: 5 }, { version: 2 }, { version: undefined },
  { defaults: { pollS: 'fast' } }, { defaults: { queueTickS: 0 } }, { defaults: { maxIds: 0 } }, { limits: { maxProcesses: 4, minPollS: 0 } }, { limits: { maxProcesses: 4, maxOutputBytes: 5 } },
  { limits: { maxProcesses: 4, killGraceS: -1 } }, { log: { dispatch: 'yes' } }, { log: { redactArgPrefixes: ['x'] } }, { log: { redactArgPrefixes: 'x' } }, { queues: { Bad: { tickS: 1 } } },
  { queues: { a: { tickS: 0 } } }, { queues: { a: {} } }, { extra: 1 }, { defaults: { colour: 1 } },
];
const DENY = ['^', '$', '[a-z', '{0,', 'pattern', 'enum', 'schema', 'additionalProperties', 'minimum', 'maximum', 'invalid_', '/properties/'];
// Corpus note: a wrong `schema` field is left out of the corpus, because that member is itself called schema.
function plain(msgs: string[]) {
  assert.ok(msgs.length);
  for (const m of msgs) {
    assert.ok(!m.includes('\n') && m.length <= 300, `one line of at most 300 characters: ${m}`);
    for (const d of DENY) assert.ok(!m.includes(d), `"${d}" in: ${m}`);
  }
}

test('no message of 40 bad manifests holds regular expression text or schema words', () => {
  assert.ok(BAD_MANIFESTS.length >= 30);
  for (const o of BAD_MANIFESTS) plain(man(o));
});

test('no message of 25 bad configs holds regular expression text or schema words', () => {
  assert.ok(BAD_CONFIGS.length >= 15);
  for (const o of BAD_CONFIGS) plain(cfg(o));
  plain(validateAgainst('config', 5, 'runners.json').map((p) => p.message));
});
