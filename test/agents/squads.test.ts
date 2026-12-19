import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readStore, listSquads, resolveSquad, createSquad, updateSquad, deleteSquad, setDefaultSquad, connectionReferrers, guardConnectionDelete, squadsFile, type Role } from '../../src/agents/squads.ts';
import { initSquadsConfig } from '../../src/agents/squads-config.ts';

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
    assert.deepEqual([boot.fatal, boot.warnings, boot.created], [[], [], true]);
    const example = JSON.parse(readFileSync(new URL('../../templates/squads/squads.example.json', import.meta.url), 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(squadsFile(), 'utf8')), example); // verbatim copy of the template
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
    assert.deepEqual(sq.logists?.map((g) => [g.id, g.model, g.effort, g.scope]), [['git-ops', 'sonnet', 'low', 'workspace'], ['browser', 'sonnet', 'low', 'server']]);
    assert.ok(sq.logists?.[0].prompt?.includes('git housekeeping only')); // today's templates/agents/git-ops.md text
    assert.deepEqual(sq.logists?.[1].tools, ['playwright']);
    assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false }); // present now: not recreated, still valid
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

test('CRUD round trip: create makes an id, update replaces and clears, a refused write never touches the file', () => {
  const d = home();
  try {
    const sq = createSquad(squad());
    assert.ok(/^s-[0-9a-f]{8}$/.test(sq.id), sq.id);
    assert.equal(resolveSquad(sq.id)?.name, 'Main');
    const before = readFileSync(squadsFile(), 'utf8');
    assert.throws(() => createSquad({ name: '' }), /name is empty/);
    assert.throws(() => createSquad(squad({ roles: [] })), /roles is empty/);
    assert.throws(() => createSquad(squad({ roles: [ROLE, { ...ROLE, description: 'second' }] })), /is already used by role item 1/);
    assert.throws(() => createSquad(squad({ roles: [{ ...ROLE, id: 'UPPER' }] })), /is "UPPER"/);
    assert.throws(() => updateSquad(sq.id, squad({ roles: [{ ...ROLE, connection: 'gone' }] })), /names "gone" which is not in connections.json/);
    assert.throws(() => updateSquad('nope', squad()), /no squad nope/);
    assert.equal(readFileSync(squadsFile(), 'utf8'), before);
    const u = updateSquad(sq.id, squad({ name: 'Renamed', costCeilingUsd: 10, leadMaxEffort: 'high', arbiter: { model: 'sonnet' }, limits: { maxTurns: 5 }, reset: { saveTimeoutMs: 1000 }, logists: [{ id: 'git-ops', description: 'git', model: 'sonnet' }] }));
    assert.equal(u.name, 'Renamed');
    const stored = readStore().squads.find((q) => q.id === sq.id)!;
    assert.deepEqual([stored.costCeilingUsd, stored.leadMaxEffort, stored.arbiter, stored.limits, stored.reset?.saveTimeoutMs, stored.logists?.length], [10, 'high', { model: 'sonnet' }, { maxTurns: 5 }, 1000, 1]);
    const cleared = updateSquad(sq.id, squad({ name: 'Bare' })); // optional fields left out are cleared, not kept
    assert.deepEqual([cleared.costCeilingUsd, cleared.leadMaxEffort, cleared.arbiter, cleared.limits, cleared.reset, cleared.logists], [undefined, undefined, undefined, undefined, undefined, undefined]);
    setDefaultSquad(sq.id);
    assert.equal(readStore().defaultSquadId, sq.id);
    createSquad(squad({ name: 'Other' }));
    deleteSquad(sq.id, []);
    assert.deepEqual(readStore().squads.map((q) => q.name), ['Other']);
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
