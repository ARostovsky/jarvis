import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connectionsProblems, initConnectionsConfig, CONNECTIONS_FILE } from '../../src/agents/connections-config.ts';

// The form is `<file>: <path> (<title>) <why>. Allowed: <rule>.`: the title of the field stands in the brackets.
// must-have faults end with "Jarvis does not start."; optional ones say what happens instead.
const CONN = { id: 'c-1', name: 'GW', baseUrl: 'https://llm.example.com', apiKey: 'sk-1', harness: 'claude-code', models: [{ id: 'qwen3-max', capabilities: { vision: false } }] };
const file = (o: object) => connectionsProblems({ version: 1, connections: [CONN], ...o }).map((p) => p.message);
const one = (o: object, path: (string | number)[]) => connectionsProblems({ version: 1, connections: [CONN], ...o }).find((p) => p.path.join('.') === path.join('.'))?.message;

function home() { const d = mkdtempSync(join(tmpdir(), 'jarvis-conn-msg-')); process.env.XDG_CONFIG_HOME = d; return d; }
const write = (text: string) => { const f = join(process.env.XDG_CONFIG_HOME!, 'jarvis', CONNECTIONS_FILE); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };

test('messages: the examples of the plain-language form', () => {
  assert.deepEqual(file({ version: 2 }), ['connections.json: version (format version) is 2. Allowed: the number 1. Jarvis does not start.']);
  assert.deepEqual(file({ connections: [{ ...CONN, apiKey: '' }] }), ['connections.json: connections item 1.apiKey (API key) is "". Allowed: the token your proxy expects. Jarvis does not start.']);
  assert.deepEqual(file({ connections: [{ ...CONN, harness: 'vm' }] }), ['connections.json: connections item 1.harness (harness) is "vm". Allowed: "claude-code" (the only one that works), "pi", "junie" or "codex" (not supported yet). Jarvis does not start.']);
  assert.deepEqual(file({ connections: [{ ...CONN, colour: 'red' }] }), ['connections.json: "connections item 1.colour" is not a known setting. Remove it or check the spelling.']);
  assert.ok(one({ connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, reset: { softPercent: 80, hardPercent: 75 } }] }] }, ['connections', 0, 'models', 0, 'reset'])!
    .includes('has softPercent 80 and hardPercent 75. Allowed: a soft percent lower than the hard percent.'));
  assert.deepEqual(file({ claudePath: '' }), ['connections.json: claudePath (claude binary) is "". Allowed: a file path, or the word bundled. Ignoring it.']);
});

test('a missing file is fine; a bad optional setting is one warning, a must-have fault stops the boot', () => {
  const d = home();
  try {
    assert.deepEqual(initConnectionsConfig(), { fatal: [], warnings: [] }); // no file: login only
    write(JSON.stringify({ version: 1, connections: [CONN], claudePath: 5 }));
    const warn = initConnectionsConfig();
    assert.deepEqual(warn.fatal, []);
    assert.equal(warn.warnings.length, 1);
    assert.ok(warn.warnings[0].includes('claudePath (claude binary)'));
    write('{ nope');
    const badJson = initConnectionsConfig();
    assert.equal(badJson.fatal.length, 1);
    assert.ok(badJson.fatal[0].includes('is not valid JSON'));
    write(JSON.stringify({ version: 1, connections: [{ ...CONN, models: [] }] }));
    const noModels = initConnectionsConfig();
    assert.equal(noModels.fatal.length, 1);
    assert.ok(noModels.fatal[0].endsWith('Jarvis does not start.'));
    write(JSON.stringify({ version: 1, connections: [CONN] }));
    assert.deepEqual(initConnectionsConfig(), { fatal: [], warnings: [] });
  } finally { rmSync(d, { recursive: true, force: true }); }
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
  { version: 1 }, { version: '1', connections: [] }, { version: 1, connections: 'x' }, { version: 1, connections: [5] },
  { version: 1, connections: [{ ...CONN, id: 'UPPER', models: [] }] },
  { version: 1, connections: [{ ...CONN, name: '', models: [] }] },
  { version: 1, connections: [{ ...CONN, baseUrl: 'ftp://x', models: [] }] },
  { version: 1, connections: [{ ...CONN, apiKey: 5, models: [] }] },
  { version: 1, connections: [{ ...CONN, harness: 5, models: [] }] },
  { version: 1, connections: [{ ...CONN, models: {} }] },
  { version: 1, connections: [{ ...CONN, models: [5] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: '', capabilities: { vision: false } }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x' }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: {} }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: 'yes' } }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, contextWindow: 'big' }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, reset: { softPercent: '50' } }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, pricing: { inputUsdPerMtok: -1 } }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, pricing: { inputUsdPerMtok: 'x' } }] }] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true, websearch: 'maybe' } }] }] },
  // login entries reach the same model-item node through $defs: the plain form must survive the factoring
  { version: 1, connections: [], login: { models: [{ id: 'x', capabilities: 5 }] } },
  { version: 1, connections: [], login: { models: [{ id: 'x', reset: { softPercent: 'x' } }] } },
  { version: 1, connections: [], login: { models: [{ id: 'x', colour: 1 }] } },
  { version: 1, connections: [], login: { models: [{ id: 'x', capabilities: { vision: 'yes' } }] } },
  { version: 1, connections: [{ ...CONN, effortMap: { low: '' } }] },
  { version: 1, connections: [{ ...CONN, effortMap: { turbo: 'x' } }] },
  { version: 1, claudePath: 5, connections: [CONN] },
  { version: 1, claudePath: '', connections: [CONN] },
  { version: 1, connections: [{ ...CONN, extra: 1, models: [] }] },
  { version: 2, connections: [CONN] },
  { version: 1, connections: [{ ...CONN, models: [{ id: 'x', capabilities: { vision: true }, reset: { softPercent: 90, hardPercent: 10 } }] }] },
];

test('no message of the bad-file corpus holds regular expression text or schema words', () => {
  assert.ok(BAD.length >= 25);
  for (const o of BAD) {
    const msgs = connectionsProblems(o).map((p) => p.message);
    if (msgs.length) plain(msgs);
  }
});
