// The boot inits of connections.json and squads.json: what makes the server exit 1 before it listens and what
// only warns. The exit decision itself is three lines in server.ts; this pins the inits' return values (the
// server prints `fatal` to stderr and exits 1 when it is not empty, the same contract as the runners configs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { initConnectionsConfig, connectionsConfigFile } from '../../src/agents/connections-config.ts';
import { initSquadsConfig, squadsConfigFile } from '../../src/agents/squads-config.ts';

// The two inits read the env at call time, so each test gets its own throwaway homes.
const homes = () => {
  const h = mkdtempSync(join(tmpdir(), 'jarvis-boot-test-'));
  process.env.XDG_CONFIG_HOME = join(h, 'config');
  process.env.XDG_DATA_HOME = join(h, 'data');
  return h;
};
const write = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };

test('a missing connections.json boots fine: only the Anthropic login runs', () => {
  homes();
  assert.deepEqual(initConnectionsConfig(), { fatal: [], warnings: [] });
  assert.ok(!existsSync(connectionsConfigFile())); // the init never creates it
});

test('an unparseable connections.json is fatal; an unknown key only warns', () => {
  homes();
  write(connectionsConfigFile(), '{oops');
  const bad = initConnectionsConfig();
  assert.equal(bad.fatal.length, 1);
  assert.match(bad.fatal[0], /not valid JSON/);
  assert.match(bad.fatal[0], /does not start/);

  write(connectionsConfigFile(), JSON.stringify({ version: 1, connections: [], notASetting: true }));
  const warned = initConnectionsConfig();
  assert.deepEqual(warned.fatal, []);
  assert.equal(warned.warnings.length, 1);
  assert.match(warned.warnings[0], /notASetting/);
});

test('a missing squads.json is created from the example and boots clean; the first boot seeds the login catalog', () => {
  homes();
  const boot = initSquadsConfig();
  assert.deepEqual(boot, { fatal: [], warnings: [], created: true, seeded: ['haiku', 'sonnet', 'opus'] });
  assert.ok(existsSync(squadsConfigFile()));
  const store = JSON.parse(readFileSync(squadsConfigFile(), 'utf8'));
  assert.ok(store.squads.length >= 1);
  // the seed wrote the login record: the example squad's models, all capabilities true, no other field touched
  assert.ok(existsSync(connectionsConfigFile()));
  const login = JSON.parse(readFileSync(connectionsConfigFile(), 'utf8')).login;
  assert.deepEqual(login.models.map((m: any) => [m.id, m.capabilities]), [['haiku', { vision: true, websearch: true }], ['sonnet', { vision: true, websearch: true }], ['opus', { vision: true, websearch: true }]]);
  const again = initSquadsConfig();
  assert.equal(again.created, false); // the second boot finds it
  assert.deepEqual(again.seeded, []); // the catalog exists: nothing is adopted again
});

test('an unparseable or cross-rule-invalid squads.json is fatal', () => {
  homes();
  write(squadsConfigFile(), '{oops');
  assert.match(initSquadsConfig().fatal[0], /not valid JSON/);

  // A role that names a connection that is not in connections.json: a cross rule of the plan, must-have.
  write(squadsConfigFile(), JSON.stringify({ version: 1, squads: [{ id: 's-x', name: 'X', roles: [{ id: 'r1', description: 'd', model: 'm', connection: 'ghost' }] }] }));
  const cross = initSquadsConfig();
  assert.equal(cross.fatal.length, 1);
  assert.match(cross.fatal[0], /ghost/); // the cross rules carry their own plain message
  assert.match(cross.fatal[0], /Jarvis does not start\.$/); // and the same ending as the schema fatals
});

test('a cross-rule fatal in connections.json carries the same ending as a schema fatal', () => {
  homes();
  write(connectionsConfigFile(), JSON.stringify({ version: 1, connections: [{ id: 'c', name: 'C', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'm', capabilities: { vision: false }, reset: { softPercent: 80, hardPercent: 75 } }] }] }));
  const bad = initConnectionsConfig();
  assert.equal(bad.fatal.length, 1);
  assert.match(bad.fatal[0], /softPercent 80 and hardPercent 75/);
  assert.match(bad.fatal[0], /Jarvis does not start\.$/);
});

// The reserved @login id of contextPrompts: a valid key under it boots clean, and a malformed prompt value
// behaves exactly like one on a stored connection: no boot crash, one warning, recoverable by a hand fix.
const SQUAD = { id: 's1', name: 'Main', roles: [{ id: 'coder', description: 'writes code', model: 'sonnet' }] };
test('a corrupted context prompt under the @login id warns exactly like a stored connection one; the boot recovers', () => {
  homes();
  write(squadsConfigFile(), JSON.stringify({ version: 1, contextPrompts: { '@login': 'Be terse.' }, squads: [SQUAD] }));
  assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: ['haiku', 'sonnet', 'opus'] }); // the reserved key is valid
  write(squadsConfigFile(), JSON.stringify({ version: 1, contextPrompts: { '@login': 5 }, squads: [SQUAD] }));
  const bad = initSquadsConfig();
  assert.deepEqual(bad.fatal, []); // a malformed value never stops the boot
  assert.equal(bad.warnings.length, 1);
  assert.match(bad.warnings[0], /contextPrompts\.@login \(context prompt\) is 5\. Allowed: up to 4000 characters of prompt text\. Ignoring it\./);
  // the same malformed value under a stored connection id: one warning of the very same shape
  write(connectionsConfigFile(), JSON.stringify({ version: 1, connections: [{ id: 'c1', name: 'C', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'm', capabilities: { vision: false } }] }] }));
  write(squadsConfigFile(), JSON.stringify({ version: 1, contextPrompts: { c1: 5 }, squads: [SQUAD] }));
  const stored = initSquadsConfig();
  assert.deepEqual(stored.fatal, []);
  assert.equal(stored.warnings.length, 1);
  assert.equal(stored.warnings[0].replace('c1', 'K'), bad.warnings[0].replace('@login', 'K')); // parity: only the id differs
  // recoverable: a hand fix boots clean again
  write(squadsConfigFile(), JSON.stringify({ version: 1, contextPrompts: { '@login': 'Be terse.' }, squads: [SQUAD] }));
  assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: [] });
});
