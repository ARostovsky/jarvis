import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readStore, listSquads, resolveSquad, createSquad, updateSquad, deleteSquad, setDefaultSquad, connectionReferrers, guardConnectionDelete, loginModelReferrers, memberEnabled, swapLoginModels, squadModelChanges, squadsFile, contextPromptFor, type Role, type Squad, type SquadModelChanges } from '../../src/agents/squads.ts';
import { LOGIN_ID, updateLoginSettings } from '../../src/agents/connections.ts';
import { initSquadsConfig, readSquadsConfig } from '../../src/agents/squads-config.ts';

const ROLE: Role = { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' };
const squad = (over: Record<string, unknown> = {}) => ({ name: 'Main', roles: [ROLE], ...over });

// A throwaway data home for the squads store and a throwaway config home for the connections store the write validation reads.
function home() { const d = mkdtempSync(join(tmpdir(), 'jarvis-squads-test-')); process.env.XDG_DATA_HOME = d; process.env.XDG_CONFIG_HOME = join(d, 'config'); return d; }
function writeFile(text: string) { const f = squadsFile(); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; }

test('resolution: the squad of the workspace, else the default, else the first; an unknown id counts as no choice', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, defaultSquadId: 'b', squads: [{ id: 'a', name: 'A', roles: [ROLE] }, { id: 'b', name: 'B', roles: [ROLE] }] }));
    assert.equal(resolveSquad('a')?.name, 'A'); // the workspace's own id wins
    assert.equal(resolveSquad('gone')?.name, 'B'); // unknown id: the default squad, same as connections today
    assert.equal(resolveSquad(undefined)?.name, 'B');
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'A', roles: [ROLE] }, { id: 'b', name: 'B', roles: [ROLE] }] }));
    assert.equal(resolveSquad('gone')?.name, 'A'); // no default: the first squad
    writeFile(JSON.stringify({ version: 1, squads: [] })); // a hand edit emptied the file
    assert.equal(resolveSquad('a'), undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a missing squads.json is created from the example, and the canonical squad is complete', () => {
  const d = home();
  try {
    const boot = initSquadsConfig();
    assert.deepEqual([boot.fatal, boot.warnings, boot.created, boot.seeded], [[], [], true, ['haiku', 'sonnet', 'opus']]); // the boot also seeded the login catalog
    const example = JSON.parse(readFileSync(new URL('../../templates/squads/squads.example.json', import.meta.url), 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(squadsFile(), 'utf8')), example); // verbatim copy of the template: the seed touches connections.json only
    const s = readStore();
    assert.equal(s.defaultSquadId, 'default');
    assert.equal(s.mcpServers?.playwright.command, 'npx');
    assert.equal(s.plugins?.length, 6);
    assert.equal(resolveSquad('gone')?.id, 'default');
    const sq = resolveSquad()!;
    assert.deepEqual(sq.roles.map((r) => [r.id, r.effort, r.base]), [
      ['searcher', 'low', 'searcher'], ['coder', 'medium', 'coder'], ['reviewer', 'high', 'reviewer'], ['vision', 'high', 'vision'], ['planner', 'high', 'planner'], ['advisor', 'high', 'reviewer'],
    ]);
    assert.ok(sq.roles.find((r) => r.id === 'reviewer')?.prompt?.includes('read-only reviewer'));
    assert.deepEqual(sq.logists?.map((g) => [g.id, g.model, g.effort, g.scope, g.mode]), [
      ['git-ops', 'sonnet', 'low', 'workspace', 'default'],
      ['counsel', 'opus', 'high', 'server', 'fresh'],
      ['browser', 'sonnet', 'low', 'server', 'default'],
    ]);
    assert.ok(sq.logists?.[0].prompt?.includes('git housekeeping only')); // today's templates/agents/git-ops.md text
    assert.ok(sq.logists?.[1].prompt?.includes('independent, fresh question')); // the counsel template ports the advisor rules
    assert.deepEqual(sq.logists?.[2].tools, ['playwright']);
    assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: [] }); // present now: not recreated, still valid
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('an old alwaysOn logist file reads as mode and still boots; a write stores the new field only', () => {
  const d = home();
  try {
    const old = { version: 1, squads: [{ id: 'a', name: 'A', roles: [ROLE], logists: [
      { id: 'keep', description: 'd', model: 'sonnet', alwaysOn: true },
      { id: 'plain', description: 'd', model: 'sonnet' },
      { id: 'off', description: 'd', model: 'sonnet', alwaysOn: false },
    ] }] };
    writeFile(JSON.stringify(old));
    assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: ['haiku', 'sonnet', 'opus'] }); // the old file still boots; this fresh home adopts the triple on its first boot
    const s = readStore();
    assert.deepEqual(s.squads[0].logists?.map((g) => [g.id, g.mode]), [['keep', 'alwaysOn'], ['plain', 'default'], ['off', 'default']]);
    assert.ok(s.squads[0].logists?.every((g) => !('alwaysOn' in g)), 'the read store carries mode only');
    updateSquad('a', squad({ logists: [{ id: 'keep', description: 'd', model: 'sonnet', mode: 'alwaysOn' }] }));
    const raw = JSON.parse(readFileSync(squadsFile(), 'utf8'));
    assert.ok(raw.squads[0].logists.every((g: Record<string, unknown>) => !('alwaysOn' in g) && typeof g.mode === 'string'), 'the write stored the new field only');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('delete guards: a squad in use, an unknown id and the last squad are refused with plain messages', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, defaultSquadId: 'a', squads: [{ id: 'a', name: 'A', roles: [ROLE] }, { id: 'b', name: 'B', roles: [ROLE] }] }));
    assert.throws(() => deleteSquad('a', ['Alpha', 'Beta']), (e: Error) => e.message === 'Cannot delete squad A. Used by workspaces:\n- Alpha\n- Beta\nSwitch them to another squad first.');
    assert.throws(() => deleteSquad('a', ['Alpha']), (e: Error) => e.message === 'Cannot delete squad A. Used by workspaces:\n- Alpha\nSwitch them to another squad first.');
    assert.throws(() => deleteSquad('nope', []), /no squad nope/);
    assert.throws(() => setDefaultSquad('gone'), /no squad gone/);
    setDefaultSquad('b');
    deleteSquad('b', []); // the default can go: the mark clears with it, the first squad is the default then
    assert.equal(readStore().defaultSquadId, undefined);
    assert.deepEqual(readStore().squads.map((q) => q.id), ['a']);
    assert.throws(() => deleteSquad('a', []), (e: Error) => e.message === 'Cannot delete the last squad. Every workspace needs one.');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a connection delete is refused while a squad arbiter, role or logist names it, with the referrers as bullets', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'Main', arbiter: { connection: 'gw', model: 'qwen' }, roles: [{ ...ROLE, connection: 'gw' }], logists: [{ id: 'git-ops', description: 'git', model: 'qwen', connection: 'gw' }] }] }));
    assert.deepEqual(connectionReferrers('gw'), ['Main: arbiter, role coder, logist git-ops']);
    assert.deepEqual(connectionReferrers('other'), []);
    assert.throws(() => guardConnectionDelete('gw'), (e: Error) => e.message === '1 squad uses this connection:\n- Main: arbiter, role coder, logist git-ops\nPoint them to another connection first.');
    guardConnectionDelete('other'); // no referrer: passes
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The REMOVE guards of the login catalog: only explicit no-connection names count (the implicit arbiter default
// is guarded by the catalog refusal at spawn time), a named model stays, and the last id never leaves.
test('a login model remove is refused while a squad names it, and the last id cannot leave the catalog', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'Main', arbiter: { model: 'sonnet' }, roles: [{ ...ROLE, model: 'sonnet' }], logists: [{ id: 'git-ops', description: 'git', model: 'sonnet' }] }] }));
    assert.deepEqual(loginModelReferrers('sonnet'), ['Main: arbiter, role coder, logist git-ops']);
    assert.deepEqual(loginModelReferrers('haiku'), []);
    const cap = () => ({ capabilities: { vision: true, websearch: true } });
    const HAIKU = { id: 'haiku', ...cap() }, SONNET = { id: 'sonnet', ...cap() }, OPUS = { id: 'opus', ...cap() };
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [], login: { models: [HAIKU, SONNET, OPUS] } }));
    assert.throws(() => updateLoginSettings({ models: [HAIKU, OPUS] }, { referrersOf: loginModelReferrers }),
      (e: Error) => e.message === '1 squad uses model "sonnet" of the Anthropic login:\n- Main: arbiter, role coder, logist git-ops\nPoint them to another model first.');
    updateLoginSettings({ models: [SONNET, OPUS] }, { referrersOf: loginModelReferrers }); // haiku unnamed: the remove passes
    assert.equal(readStore().squads.length, 1); // the refused write left the squads store alone
    // nobody names anything under the login any more: the last id is the only remaining guard
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'Main', arbiter: { connection: 'gw', model: 'qwen' }, roles: [{ ...ROLE, connection: 'gw', model: 'qwen' }] }] }));
    updateLoginSettings({ models: [OPUS] }, { referrersOf: loginModelReferrers }); // sonnet free to go
    assert.throws(() => updateLoginSettings({ models: [] }, { referrersOf: loginModelReferrers }), /Cannot remove the last model of the login catalog\. Every role that runs under no connection needs one\./);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// The login model swap (the Connections dialog): the catalog write keeps the new id, swapLoginModels rewrites
// every no-connection reference in one validated write (a gateway-bound entry never moves), and the diff of a
// squads edit names exactly what a re-lift must restart.
test('a login model swap rewrites the no-connection references; the squads diff names the re-lift targets', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, squads: [
      { id: 'a', name: 'Main', arbiter: { model: 'sonnet' }, roles: [ROLE, { id: 'gw', description: 'gateway bound', model: 'sonnet', connection: 'gw' }], logists: [{ id: 'git-ops', description: 'git', model: 'sonnet' }, { id: 'gwops', description: 'git', model: 'sonnet', connection: 'gw' }] },
      { id: 'b', name: 'Other', roles: [{ ...ROLE, id: 'reviewer' }] },
    ] }));
    const cap = () => ({ capabilities: { vision: true, websearch: true } });
    const HAIKU = { id: 'haiku', ...cap() }, SONNET = { id: 'sonnet', ...cap() }, OPUS = { id: 'opus', ...cap() }, QWEN = { id: 'qwen', ...cap() };
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'gw', name: 'Gateway', baseUrl: 'https://gw.example.com', apiKey: 'k', harness: 'claude-code', models: [SONNET] }], login: { models: [HAIKU, SONNET, OPUS] } }));
    // the swap save: the guard exempts the swapped id, the catalog write lands first so the rewrite validates
    updateLoginSettings({ models: [HAIKU, QWEN, OPUS] }, { referrersOf: loginModelReferrers, swaps: [{ from: 'sonnet', to: 'qwen' }] });
    swapLoginModels([{ from: 'sonnet', to: 'qwen' }]);
    const s = readStore();
    assert.equal(s.squads[0].arbiter!.model, 'qwen');
    assert.deepEqual(s.squads[0].roles.map((r) => [r.id, r.model]), [['coder', 'qwen'], ['gw', 'sonnet']]); // the gateway-bound role stays
    assert.deepEqual(s.squads[0].logists!.map((g) => [g.id, g.model]), [['git-ops', 'qwen'], ['gwops', 'sonnet']]);
    assert.equal(s.squads[1].roles[0].model, 'qwen'); // the other squad's no-connection name moved too
    assert.deepEqual(loginModelReferrers('qwen'), ['Main: arbiter, role coder, logist git-ops', 'Other: role reviewer']);
    // the pure diff: a role, logist or arbiter whose model id changed; the arbiter through its ARBITER_MODEL fallback
    const base = (over: Partial<Squad>): Squad => ({ id: 'a', name: 'Main', roles: [{ ...ROLE, model: 'qwen' }], logists: [{ id: 'git-ops', description: 'git', model: 'qwen' }], ...over });
    const diff = squadModelChanges(base({ arbiter: { model: 'qwen' } }), base({ arbiter: { model: 'qwen' }, roles: [{ ...ROLE, model: 'opus' }], logists: [{ id: 'git-ops', description: 'git', model: 'haiku' }] }));
    assert.deepEqual(diff, { roles: [{ id: 'coder', from: 'qwen', to: 'opus' }], logists: [{ id: 'git-ops', from: 'qwen', to: 'haiku' }] }); // the arbiter did not move: no key
    assert.equal(squadModelChanges(base({}), base({})), undefined); // nothing moved at all
    assert.deepEqual(squadModelChanges(base({}), base({ arbiter: { model: 'opus' } })), { roles: [], logists: [], arbiter: { from: 'sonnet', to: 'opus' } }); // absent block: the implicit default moved
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('CRUD round trip: create makes an id, update replaces and clears, a refused write never touches the file', () => {
  const d = home();
  try {
    const sq = createSquad(squad());
    assert.ok(/^s-[0-9a-f]{8}$/.test(sq.id), sq.id);
    assert.equal(resolveSquad(sq.id)?.name, 'Main');
    const before = readFileSync(squadsFile(), 'utf8');
    assert.throws(() => createSquad({ name: '' }), /name is empty/);
    assert.throws(() => createSquad(squad({ roles: [] })), /roles is empty/);
    assert.throws(() => createSquad(squad({ roles: [ROLE, { ...ROLE, description: 'second' }] })), /is "coder", already used by role item 1/);
    assert.throws(() => createSquad(squad({ roles: [{ ...ROLE, id: 'UPPER' }] })), /is "UPPER"/);
    assert.throws(() => updateSquad(sq.id, squad({ roles: [{ ...ROLE, connection: 'gone' }] })), /names "gone" which is not in connections.json/);
    assert.throws(() => updateSquad('nope', squad()), /no squad nope/);
    assert.equal(readFileSync(squadsFile(), 'utf8'), before);
    const u = updateSquad(sq.id, squad({ name: 'Renamed', costCeilingUsd: 10, arbiter: { model: 'sonnet' }, limits: { maxTurns: 5 }, reset: { saveTimeoutMs: 1000 }, logists: [{ id: 'git-ops', description: 'git', model: 'sonnet' }] }));
    assert.equal(u.name, 'Renamed');
    const stored = readStore().squads.find((q) => q.id === sq.id)!;
    assert.deepEqual([stored.costCeilingUsd, stored.arbiter, stored.limits, stored.reset?.saveTimeoutMs, stored.logists?.length], [10, { model: 'sonnet' }, { maxTurns: 5 }, 1000, 1]);
    const cleared = updateSquad(sq.id, squad({ name: 'Bare' })); // optional fields left out are cleared, not kept
    assert.deepEqual([cleared.costCeilingUsd, cleared.arbiter, cleared.limits, cleared.reset, cleared.logists], [undefined, undefined, undefined, undefined, undefined]);
    // the catalog is store-level and travels in the create/update body: a present body replaces it,
    // an absent key leaves the shared catalog alone, and a logist naming a catalog entry that is not
    // there any more is refused, so a half-edited catalog never lands in the file
    updateSquad(sq.id, squad({ mcpServers: { ui: { command: 'node', args: ['s.js'] } } }));
    assert.deepEqual(readStore().mcpServers, { ui: { command: 'node', args: ['s.js'] } });
    assert.throws(() => updateSquad(sq.id, squad({ logists: [{ id: 'g', description: 'd', model: 'sonnet', tools: ['gone'] }] })), /which is not in the MCP server catalog/);
    updateSquad(sq.id, squad({ name: 'Bare 2' })); // no catalog key in the body: the catalog stays as it is
    assert.deepEqual(readStore().mcpServers, { ui: { command: 'node', args: ['s.js'] } });
    setDefaultSquad(sq.id);
    assert.equal(readStore().defaultSquadId, sq.id);
    createSquad(squad({ name: 'Other', mcpServers: { seeded: { command: 'run' } } })); // the create body carries the catalog too
    assert.deepEqual(readStore().mcpServers, { seeded: { command: 'run' } });
    deleteSquad(sq.id, []);
    assert.deepEqual(readStore().squads.map((q) => q.name), ['Other']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// A catalog write that drops a server cascades: the name leaves the tools list of every logist of
// every squad (not only the squad whose dialog deleted it), so the checked write never sees a
// dangling reference and the save lands (user report: the delete was refused at the save).
test('a catalog write that drops an MCP server prunes the name from every logist of every squad', () => {
  const d = home();
  try {
    const cat = { pw: { command: 'npx' }, ui: { command: 'node', args: ['s.js'] } };
    const a = createSquad(squad({ logists: [{ id: 'g', description: 'd', model: 'sonnet', tools: ['pw', 'ui'] }], mcpServers: cat }));
    const b = createSquad(squad({ name: 'Other', logists: [{ id: 'h', description: 'd', model: 'sonnet', tools: ['ui'] }] }));
    // the update body drops 'ui' while its own logist still names it: the cascade prunes both
    updateSquad(a.id, squad({ logists: [{ id: 'g', description: 'd', model: 'sonnet', tools: ['pw', 'ui'] }], mcpServers: { pw: { command: 'npx' } } }));
    const s = readStore();
    assert.deepEqual(Object.keys(s.mcpServers ?? {}), ['pw']);
    assert.deepEqual(s.squads.find((q) => q.id === a.id)!.logists![0].tools, ['pw']); // the edited squad's own list pruned
    assert.equal(s.squads.find((q) => q.id === b.id)!.logists![0].tools, undefined); // the other squad's too, unset when nothing survives
    // a catalog emptied entirely unsets every logist's list
    updateSquad(a.id, squad({ logists: [{ id: 'g', description: 'd', model: 'sonnet' }], mcpServers: {} }));
    assert.deepEqual(readStore().mcpServers, undefined);
    assert.equal(readStore().squads.find((q) => q.id === a.id)!.logists![0].tools, undefined);
    // a body without a catalog key never prunes: the edited squad's own dangling name is still refused
    assert.throws(() => updateSquad(b.id, squad({ logists: [{ id: 'h', description: 'd', model: 'sonnet', tools: ['nope'] }] })), /which is not in the MCP server catalog/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the file is read at every call, not cached', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'A', roles: [ROLE] }] }));
    assert.equal(listSquads().squads.length, 1);
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'A', roles: [ROLE] }, { id: 'b', name: 'B', roles: [ROLE] }] }));
    assert.equal(listSquads().squads.length, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a hand edit with junk fields never crashes a read: junk is dropped, defaults fall away', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({
      version: 1, defaultSquadId: 5, plugins: ['a', 7],
      squads: [{ id: 'a', name: 'A', colour: 'red', roles: [ROLE, 5], logists: [{ id: 'g', description: 'git', model: 'm', scope: 'everywhere', tools: ['pw', 9] }] }],
    }));
    const s = readStore();
    assert.deepEqual(s.squads[0].roles, [{ id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' }]);
    const g = s.squads[0].logists![0];
    assert.deepEqual([g.scope, g.tools], [undefined, ['pw']]);
    assert.deepEqual([s.defaultSquadId, s.plugins], [undefined, ['a']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the disabled flag of a role and logist roundtrips through create and update; false and junk drop away', () => {
  const d = home();
  try {
    const sq = createSquad(squad({ logists: [{ id: 'g', description: 'git', model: 'sonnet', disabled: true }] }));
    assert.equal(sq.roles[0].disabled, undefined); // absent on a plain role
    assert.equal(sq.logists![0].disabled, true);
    const u = updateSquad(sq.id, squad({ roles: [{ ...ROLE, disabled: true }], logists: [{ id: 'g', description: 'git', model: 'sonnet', disabled: false }] }));
    assert.equal(u.roles[0].disabled, true); // the whole-body update replaces the flag
    assert.equal(u.logists![0].disabled, undefined); // false is the default: stored as unset
    writeFile(JSON.stringify({ version: 1, squads: [{ id: 'a', name: 'A', roles: [{ ...ROLE, disabled: 'yes' }], logists: [{ id: 'g', description: 'git', model: 'sonnet', disabled: 1 }] }] }));
    assert.equal(readStore().squads[0].roles[0].disabled, undefined); // only boolean true survives a read
    assert.equal(readStore().squads[0].logists![0].disabled, undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('memberEnabled: the workspace override wins over the squad flag, no override follows it', () => {
  const m = { id: 'coder', disabled: true };
  assert.equal(memberEnabled(m), false); // the squad flag alone
  assert.equal(memberEnabled({ id: 'seek' }), true); // no flag: enabled
  assert.equal(memberEnabled(m, {}), false); // an empty override map changes nothing
  assert.equal(memberEnabled(m, { coder: 'on' }), true); // on beats the flag
  assert.equal(memberEnabled({ id: 'seek' }, { seek: 'off' }), false); // off beats an absent flag
  assert.equal(memberEnabled(m, { other: 'off' }), false); // an override of another member is ignored
});

// The per-connection context prompts (store-level, shared by every squad): the tolerant read, the lookup the
// server's one assembly site uses (agents.ts agentOptions), and the survival of an API write round trip.
test('contextPrompts: the tolerant read keeps one text per connection id, the lookup resolves by connection, a write keeps the map', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({ version: 1, contextPrompts: { gw: '  Be terse.  ', '@login': 'Login words.', empty: '', junk: 5 }, squads: [{ id: 'a', name: 'A', roles: [ROLE] }] }));
    const s = readStore();
    assert.deepEqual(s.contextPrompts, { gw: 'Be terse.', '@login': 'Login words.' }); // trimmed; empty and non-string values drop away
    assert.equal(contextPromptFor(s, 'gw'), 'Be terse.');
    assert.equal(contextPromptFor(s, LOGIN_ID), 'Login words.'); // the reserved login key: what a no-connection role reads
    assert.equal(contextPromptFor(s, 'other'), ''); // a connection with no prompt of its own
    assert.equal(contextPromptFor(s, undefined), ''); // no id still means no prompt: the login reads the @login key
    assert.equal(contextPromptFor({ version: 1, squads: [] }, 'gw'), ''); // a store without the map
    // an API write validates against connections.json, so the gateway must exist there, and the map survives the round trip
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'gw', name: 'Gateway', baseUrl: 'https://gw.example.com', apiKey: 'k', harness: 'claude-code', models: [{ id: 'm', capabilities: { vision: true, websearch: true } }] }] }));
    createSquad(squad({ name: 'Second', roles: [{ ...ROLE, connection: 'gw', model: 'm' }] }));
    assert.equal(readStore().contextPrompts?.gw, 'Be terse.');
    assert.equal(readStore().squads.length, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Squad.skills (the Skills tab's attached list) and Role.skills (a role's own allow-set): the tolerant
// read keeps trimmed non-empty strings, an API write keeps both, and a body without them clears them.
test('skills: the tolerant read of squad and role skills, the write round trip, the clear on a body without them', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({
      version: 1,
      squads: [{
        id: 'a', name: 'A', skills: ['caveman:caveman', '', 7, 'fakeplug:alpha'], skillsDisabled: ['', 7, 'ghost:gone', 'fakeplug:alpha'],
        roles: [{ ...ROLE, skills: ['fakeplug:alpha', ''] }, { ...ROLE, id: 'plain', description: 'd' }],
      }],
    }));
    const store = readStore();
    assert.deepEqual(store.squads[0].skills, ['caveman:caveman', 'fakeplug:alpha']); // non-strings and blanks drop away
    assert.deepEqual(store.squads[0].skillsDisabled, ['ghost:gone', 'fakeplug:alpha']); // same tolerant read
    assert.deepEqual(store.squads[0].roles[0].skills, ['fakeplug:alpha']);
    assert.equal(store.squads[0].roles[1].skills, undefined); // a role without its own set follows the squad's
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [] }));
    const body = squad({ name: 'Renamed', skills: ['fakeplug:alpha', 'gamma'], skillsDisabled: ['ghost:gone'], roles: [{ ...ROLE, skills: ['fakeplug:alpha'] }, { ...ROLE, id: 'plain', description: 'd', skills: [] }] });
    const u = updateSquad('a', body);
    assert.deepEqual(u.skills, ['fakeplug:alpha', 'gamma']);
    assert.deepEqual(u.skillsDisabled, ['ghost:gone']); // the central disabled set rides the same round trip
    assert.deepEqual(readStore().squads[0].roles[0].skills, ['fakeplug:alpha']);
    assert.deepEqual(readStore().squads[0].roles[1].skills, []); // an explicit empty set survives: it is not "unset"
    const bare = updateSquad('a', squad({ name: 'Bare' })); // no skills keys in the body: all three clear
    assert.deepEqual([bare.skills, bare.skillsDisabled, bare.roles[0].skills, bare.roles.length], [undefined, undefined, undefined, 1]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Role.tools (the role's allow-list of built-in session tools): the tolerant read keeps trimmed non-empty
// strings, an empty array means the full default set and normalizes away, an API write keeps the list, and
// a body without the key clears it.
test('role tools: the tolerant read, the empty array as unset, the write round trip, the clear on a body without it', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({
      version: 1,
      squads: [{
        id: 'a', name: 'A',
        roles: [{ ...ROLE, tools: ['Read', ' ', 7, 'Bash'] }, { ...ROLE, id: 'empty', description: 'd', tools: [] }, { ...ROLE, id: 'plain', description: 'd' }],
      }],
    }));
    const store = readStore();
    assert.deepEqual(store.squads[0].roles[0].tools, ['Read', 'Bash']); // non-strings and blanks drop away
    assert.equal(store.squads[0].roles[1].tools, undefined); // an empty array is the default set: unset
    assert.equal(store.squads[0].roles[2].tools, undefined); // a role without the field
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [] }));
    const body = squad({ name: 'Renamed', roles: [{ ...ROLE, tools: ['Read'] }, { ...ROLE, id: 'plain', description: 'd', tools: [] }] });
    const u = updateSquad('a', body);
    assert.deepEqual(u.roles[0].tools, ['Read']);
    assert.equal(u.roles[1].tools, undefined); // an explicit empty set saves as unset, never []
    const bare = updateSquad('a', squad({ name: 'Bare' })); // no tools key in the body: it clears
    assert.deepEqual([bare.roles[0].tools, bare.roles.length], [undefined, 1]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Logist.agentTools (the logist's allow-list of built-in session tools, the sibling of role.tools;
// its `tools` field is the MCP server list, a different thing): the tolerant read keeps trimmed
// non-empty strings, an empty array means the full default set and normalizes away, an API write
// keeps the list, and a body without the key clears it.
test('logist agentTools: the tolerant read, the empty array as unset, the write round trip, the clear on a body without it', () => {
  const d = home();
  try {
    writeFile(JSON.stringify({
      version: 1,
      squads: [{
        id: 'a', name: 'A', roles: [ROLE],
        logists: [
          { id: 'narrow', description: 'd', model: 'sonnet', agentTools: ['Read', ' ', 7, 'Bash'] },
          { id: 'empty', description: 'd', model: 'sonnet', agentTools: [] },
          { id: 'plain', description: 'd', model: 'sonnet' },
        ],
      }],
    }));
    const store = readStore();
    assert.deepEqual(store.squads[0].logists![0].agentTools, ['Read', 'Bash']); // non-strings and blanks drop away
    assert.equal(store.squads[0].logists![1].agentTools, undefined); // an empty array is the default set: unset
    assert.equal(store.squads[0].logists![2].agentTools, undefined); // a logist without the field
    mkdirSync(join(d, 'config', 'jarvis'), { recursive: true });
    writeFileSync(join(d, 'config', 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [] }));
    const body = squad({ name: 'Renamed', logists: [{ id: 'narrow', description: 'd', model: 'sonnet', agentTools: ['Read'] }, { id: 'plain', description: 'd', model: 'sonnet', agentTools: [] }] });
    const u = updateSquad('a', body);
    assert.deepEqual(u.logists![0].agentTools, ['Read']);
    assert.equal(u.logists![1].agentTools, undefined); // an explicit empty set saves as unset, never []
    const bare = updateSquad('a', squad({ name: 'Bare' })); // no agentTools key in the body: it clears
    assert.deepEqual([bare.logists, bare.roles.length], [undefined, 1]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
