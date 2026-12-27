import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { squadsProblems, initSquadsConfig, squadsConfigFile } from '../../src/agents/squads-config.ts';

// The form is `<file>: <path> (<title>) <why>. Allowed: <rule>.`: the title of the field stands in the brackets.
// must-have faults end with "Jarvis does not start."; optional ones say what happens instead.
const CONN = [{ id: 'gw', models: [{ id: 'qwen3-max', capabilities: { vision: false, websearch: true } }, { id: 'eye', capabilities: { vision: true, websearch: true } }] }];
// The login model catalog fixture: what the corpus names under no connection (plus the ids the cross rules use).
const LOGIN = [{ id: 'qwen3-max', capabilities: { vision: false, websearch: true } }, { id: 'eye', capabilities: { vision: true, websearch: true } }, { id: 'm', capabilities: { vision: true, websearch: true } }];
const ROLE = { id: 'coder', description: 'writes code', model: 'qwen3-max' };
const SQUAD = { id: 's1', name: 'Main', roles: [ROLE] };
// The squad the boot test writes after the seed: its role must name a model of the catalog the seed just wrote.
const LOGIN_SQUAD = { ...SQUAD, roles: [{ ...ROLE, model: 'sonnet' }] };
const raw = (o: object) => ({ version: 1, squads: [SQUAD], ...o });
const msgs = (o: object) => squadsProblems(raw(o), CONN, LOGIN).map((p) => p.message);

function home() { const d = mkdtempSync(join(tmpdir(), 'jarvis-squads-msg-')); process.env.XDG_DATA_HOME = d; process.env.XDG_CONFIG_HOME = join(d, 'config'); return d; }
const write = (text: string) => { const f = squadsConfigFile(); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };

test('messages: the examples of the plain-language form', () => {
  assert.deepEqual(msgs({ version: 2 }), ['squads.json: version (format version) is 2. Allowed: the number 1. Jarvis does not start.']);
  assert.deepEqual(msgs({ squads: [{ id: 's1', name: 'Main' }] }), ['squads.json: squads item 1.roles (roles) is missing. Allowed: a list of 1 to 30 role objects. Jarvis does not start.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, extra: 1 }] }), ['squads.json: "squads item 1.extra" is not a known setting. Remove it or check the spelling.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ ...ROLE, id: 'UPPER' }] }] }), ['squads.json: squads item 1.roles item 1.id (id) is "UPPER". Allowed: lowercase letters, digits and hyphens, up to 40 characters. Jarvis does not start.']);
  assert.deepEqual(msgs({ logistIdleTtlMinutes: 0 }), ['squads.json: logistIdleTtlMinutes (logist idle minutes) is 0. Allowed: a number of minutes from 1 to 10080. Using the default 30.']);
});

test('messages: the cross-field rules of section 6, in the same plain form', () => {
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ ...ROLE, connection: 'gone' }] }] }),
    ['squads.json: squads item 1.roles item 1.connection (connection) names "gone" which is not in connections.json. Allowed: the id of a connection in connections.json.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ ...ROLE, connection: 'gw', model: 'nope' }] }] }),
    ['squads.json: squads item 1.roles item 1.model (model) is "nope" which connection "gw" does not serve. Allowed: one of the models of connection "gw".']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ id: 'vision', description: 'sees', connection: 'gw', model: 'qwen3-max', base: 'vision' }] }] }),
    ['squads.json: squads item 1.roles item 1.model (model) is "qwen3-max" which cannot see images, but the role has base "vision". Allowed: a model that sees images for a role with base "vision".']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, logists: [{ id: 'browser', description: 'browser', model: 'eye', tools: ['pw'] }] }] }),
    ['squads.json: squads item 1.logists item 1.tools item 1 (MCP servers) names "pw" which is not in the MCP server catalog. Allowed: up to 20 catalog names.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [ROLE, { ...ROLE, description: 'second' }] }] }),
    ['squads.json: squads item 1.roles item 2.id (id) is "coder", already used by role item 1 of this squad. Allowed: an id no other role or logist of this squad uses.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, logists: [{ id: 'coder', description: 'clash', model: 'eye' }] }] }),
    ['squads.json: squads item 1.logists item 1.id (id) is "coder", already used by role item 1 of this squad. Allowed: an id no other role or logist of this squad uses.']);
  assert.deepEqual(msgs({ squads: [SQUAD, SQUAD] }),
    ['squads.json: squads item 2.id (id) repeats the id of an earlier squad. Allowed: an id no other squad uses.']);
  assert.deepEqual(msgs({ defaultSquadId: 'gone' }),
    ['squads.json: defaultSquadId (default squad) names "gone" which is not one of the squads. Allowed: the id of one of the squads.']);
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, arbiter: { connection: 'gone', model: 'm' } }] }),
    ['squads.json: squads item 1.arbiter.connection (connection) names "gone" which is not in connections.json. Allowed: the id of a connection in connections.json.']);
  // the per-connection context prompts: a valid map passes, the reserved @login key is one of the valid ids,
  // a key naming a missing connection faults like a role's own
  assert.deepEqual(msgs({ contextPrompts: { gw: 'Be terse.' } }), []);
  assert.deepEqual(msgs({ contextPrompts: { '@login': 'Be terse.' } }), []);
  assert.deepEqual(msgs({ contextPrompts: { gone: 'Be terse.' } }),
    ['squads.json: contextPrompts.gone (context prompt) names "gone" which is not in connections.json. Allowed: the id of a connection in connections.json, or "@login" for the built-in Anthropic login.']);
});

test('messages: the login catalog rules, in the same plain form', () => {
  // a no-connection role naming a model outside the catalog: fatal, the allowed ids in the rule text
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ ...ROLE, model: 'alien' }] }] }),
    ['squads.json: squads item 1.roles item 1.model (model) is "alien" which the Anthropic login does not serve. Allowed: one of the login model ids: qwen3-max, eye, m.']);
  // a base-vision role on a login entry without vision: the same fatal shape as the connection rule
  assert.deepEqual(msgs({ squads: [{ ...SQUAD, roles: [{ id: 'vision', description: 'sees', model: 'qwen3-max', base: 'vision' }] }] }),
    ['squads.json: squads item 1.roles item 1.model (model) is "qwen3-max" of the Anthropic login which cannot see images, but the role has base "vision". Allowed: a model that sees images for a role with base "vision".']);
  // an empty login list is lenient: the pre-catalog behavior of a fresh home and a hand-emptied record
  assert.deepEqual(squadsProblems(raw({}), CONN, []), []);
});

test('a missing file is created from the example; a must-have fault stops the boot, an optional fault warns', () => {
  const d = home();
  try {
    const boot = initSquadsConfig();
    assert.deepEqual([boot.fatal, boot.warnings, boot.created, boot.seeded], [[], [], true, ['haiku', 'sonnet', 'opus']]); // the seed lands in this home's connections.json
    write('{ nope');
    const badJson = initSquadsConfig();
    assert.equal(badJson.created, false);
    assert.equal(badJson.fatal.length, 1);
    assert.ok(badJson.fatal[0].includes('is not valid JSON'));
    write(JSON.stringify({ version: 1, squads: [{ id: 's1', name: 'Main' }] })); // roles missing: must-have
    const fatal = initSquadsConfig();
    assert.equal(fatal.fatal.length, 1);
    assert.ok(fatal.fatal[0].endsWith('Jarvis does not start.'));
    write(JSON.stringify({ version: 1, logistIdleTtlMinutes: 0, squads: [LOGIN_SQUAD] }));
    const warn = initSquadsConfig();
    assert.deepEqual(warn.fatal, []);
    assert.equal(warn.warnings.length, 1);
    assert.ok(warn.warnings[0].includes('logist idle minutes'));
    write(JSON.stringify({ version: 1, squads: [LOGIN_SQUAD] }));
    assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: [] });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the shipped example squad passes validation with the seeded catalog and no connections at all', () => {
  const example = JSON.parse(readFileSync(new URL('../../templates/squads/squads.example.json', import.meta.url), 'utf8'));
  const triple = ['haiku', 'sonnet', 'opus'].map((id) => ({ id, capabilities: { vision: true, websearch: true } }));
  assert.deepEqual(squadsProblems(example, [], triple), []); // what a fresh boot validates after the seed
});

// The deny list of the runners messages (test/runners/runner-messages.test.ts): no regex or schema words ever reach a message.
const DENY = ['^', '$', '[a-z', '{0,', 'pattern', 'enum', 'schema', 'additionalProperties', 'minimum', 'maximum', 'invalid_', '/properties/'];
function plain(msgs: string[]) {
  assert.ok(msgs.length);
  for (const m of msgs) {
    assert.ok(!m.includes('\n') && m.length <= 300, `one line of at most 300 characters: ${m}`);
    for (const d of DENY) assert.ok(!m.includes(d), `"${d}" in: ${m}`);
  }
}

const BAD: unknown[] = [
  5, 'x', null, [], {},
  { version: 1 }, { version: '1', squads: [SQUAD] }, { version: 1, squads: 'x' }, { version: 1, squads: [5] },
  { version: 1, squads: [{ id: 's1', name: 'Main' }] },
  { version: 1, squads: [{ ...SQUAD, name: '' }] },
  { version: 1, squads: [{ ...SQUAD, id: 'UPPER' }] },
  { version: 1, squads: [{ ...SQUAD, roles: [] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [5] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, id: '' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, description: '' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, model: '' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, effort: 'turbo' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, base: 'chief' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, prompt: 5 }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, label: 5 }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, connection: 'gone' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ ...ROLE, connection: 'gw', model: 'nope' }] }] },
  { version: 1, squads: [{ ...SQUAD, roles: [{ id: 'vision', description: 'd', connection: 'gw', model: 'qwen3-max', base: 'vision' }] }] },
  { version: 1, squads: [{ ...SQUAD, logists: [{ description: 'd', model: 'm' }] }] },
  { version: 1, squads: [{ ...SQUAD, logists: [{ id: 'g', model: 'm' }] }] },
  { version: 1, squads: [{ ...SQUAD, logists: [{ id: 'g', description: 'd', model: 'm', tools: ['pw'] }] }] },
  { version: 1, squads: [{ ...SQUAD, logists: [{ id: 'g', description: 'd', model: 'm', scope: 'everywhere' }] }] },
  { version: 1, squads: [{ ...SQUAD, logists: [{ id: 'coder', description: 'd', model: 'm' }] }] },
  { version: 1, squads: [{ ...SQUAD, arbiter: {} }] },
  { version: 1, squads: [{ ...SQUAD, arbiter: { connection: 'gone', model: 'm' } }] },
  { version: 1, squads: [{ ...SQUAD, limits: { maxTurns: 0 } }] },
  { version: 1, squads: [{ ...SQUAD, reset: { saveTimeoutMs: 10 } }] },
  { version: 1, squads: [{ ...SQUAD, reset: { softPercent: 50 } }] },
  { version: 1, squads: [{ ...SQUAD, costCeilingUsd: -1 }] },
  { version: 1, defaultSquadId: 'gone', squads: [SQUAD] },
  { version: 1, defaultSquadId: 5, squads: [SQUAD] },
  { version: 1, logistIdleTtlMinutes: 0, squads: [SQUAD] },
  { version: 1, maxLiveLogists: 0, squads: [SQUAD] },
  { version: 1, plugins: ['a'], squads: [SQUAD] },
  { version: 1, mcpServers: 5, squads: [SQUAD] },
  { version: 1, mcpServers: { pw: 5 }, squads: [SQUAD] },
  { version: 1, mcpServers: { pw: { args: [] } }, squads: [SQUAD] },
  { version: 1, contextPrompts: 5, squads: [SQUAD] },
  { version: 1, contextPrompts: { gone: 'x' }, squads: [SQUAD] },
  { version: 1, contextPrompts: { gw: 5 }, squads: [SQUAD] },
  { version: 1, contextPrompts: { '@login': 5 }, squads: [SQUAD] },
  { version: 1, contextPrompts: { '@login': 'x', gone: 'y' }, squads: [SQUAD] },
  { version: 1, squads: [SQUAD, SQUAD] },
  { version: 2, squads: [SQUAD] },
];

test('no message of the bad-file corpus holds regular expression text or schema words', () => {
  assert.ok(BAD.length >= 25);
  for (const o of BAD) {
    const out = squadsProblems(o, CONN);
    if (out.length) plain(out.map((p) => p.message));
  }
});
