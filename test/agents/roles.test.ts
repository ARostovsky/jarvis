// Roles (plan 3.4/6): what a spawn may use (resolveSpawn), the effort word a session sends (effortFor), the
// role list line, the squad of a workspace (setWorkspaceSquad) and the quick probe (askQuick).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-roles-test-')); // squads.json lives under it
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;
writeSquadsFile(data); // one squad "default": searcher/haiku/low, coder/sonnet/medium, reviewer/opus/high
const { resolveSpawn, effortFor, roleLines, rolePromptOf, BASE_HINT } = await import('../../src/agents/agents-roles.ts');
type SpawnChoice = Awaited<ReturnType<typeof resolveSpawn>>;
const { addWorkspace, workspaces, setWorkspaceSquad, askQuick } = await import('../../src/agents/agents.ts');
type Squad = Parameters<typeof resolveSpawn>[0];
const log = (id: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

// The squad of the resolveSpawn tests: one role per base plus one without a base (spawnable by anyone).
const squad = (over: Partial<NonNullable<Squad>> = {}): NonNullable<Squad> => ({ id: 's', name: 'S', roles: [
  { id: 'seek', description: 'finds things', model: 'haiku', base: 'searcher', effort: 'low' },
  { id: 'write', description: 'writes code', model: 'sonnet', base: 'coder' },
  { id: 'judge', description: 'judges work', model: 'opus', base: 'reviewer' },
  { id: 'free', description: 'no base at all', model: 'sonnet' },
], ...over });

test('an unknown role is refused with the role list of the squad', () => {
  const r = resolveSpawn(squad(), 'nope', undefined) as Extract<SpawnChoice, { ok: false }>;
  assert.equal(r.ok, false);
  assert.match(r.error, /unknown role "nope"/);
  assert.ok(r.error.includes('- seek: finds things (effort low)'), r.error);
  assert.ok(r.error.includes('- judge: judges work'), r.error);
  assert.ok(!r.error.includes('[sees images]'), r.error);
  const none = resolveSpawn(undefined, 'x', undefined) as Extract<SpawnChoice, { ok: false }>;
  assert.match(none.error, /The squad of this workspace defines no roles\.$/);
});

test('roleLines marks a vision base, its label and effort', () => {
  const lines = roleLines(squad({ roles: [
    { id: 'seek', description: 'finds things', model: 'haiku', base: 'searcher', effort: 'low' },
    { id: 'eyes', label: 'Eyes', description: 'reads images', model: 'haiku', base: 'vision' },
  ] }));
  assert.deepEqual(lines, ['- seek: finds things (effort low)', '- eyes (Eyes): reads images [sees images]']);
});

test('rolePromptOf: a set prompt is the full prompt, an empty one falls back to the base hint', () => {
  assert.equal(rolePromptOf({ id: 'write', description: 'writes code', model: 'sonnet', base: 'coder' }), BASE_HINT.coder);
  assert.equal(rolePromptOf({ id: 'write', description: 'writes code', model: 'sonnet', base: 'coder', prompt: 'House rules.' }), 'House rules.'); // nothing appended
  assert.equal(rolePromptOf({ id: 'free', description: 'no base', model: 'sonnet', prompt: 'Own text.' }), 'Own text.');
  assert.equal(rolePromptOf({ id: 'free', description: 'no base', model: 'sonnet' }), '');
  assert.equal(rolePromptOf(undefined), '');
});

test('a lead cannot spawn a role above its base rank: it spawns its own role instead, with a note', () => {
  const r = resolveSpawn(squad(), 'judge', undefined, 'write', 'medium') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([r.role?.id, r.effort], ['write', undefined]);
  assert.equal(r.note, 'role "judge" is above your base rank: spawned under your own role "write" instead');
});

test('a role without a base, and a lead without a base role, spawn any role', () => {
  const r = resolveSpawn(squad(), 'free', undefined, 'seek', 'low') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([r.role?.id, r.note], ['free', undefined]);
  const r2 = resolveSpawn(squad(), 'judge', undefined, 'free', 'high') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([r2.role?.id, r2.note], ['judge', undefined]); // the lead's own role has no rank
});

test('a sub-agent effort is capped at the lead effort and at squad.leadMaxEffort, with a note; the arbiter is never clamped', () => {
  const r = resolveSpawn(squad(), 'write', 'high', 'write', 'low') as Extract<SpawnChoice, { ok: true }>;
  assert.equal(r.effort, 'low');
  assert.equal(r.note, 'effort lowered to low (your own effort low)');
  const r2 = resolveSpawn(squad({ leadMaxEffort: 'low' }), 'write', 'high', 'write', 'high') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([r2.effort, r2.note], ['low', "effort lowered to low (the squad's leadMaxEffort low)"]);
  const arbiter = resolveSpawn(squad(), 'judge', 'high', undefined, undefined) as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([arbiter.role?.id, arbiter.effort, arbiter.note], ['judge', 'high', undefined]);
  const roleless = resolveSpawn(squad(), undefined, 'high', 'write', 'medium') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([roleless.role, roleless.effort], [undefined, 'medium']); // a lead with no role still gets the effort cap
  assert.deepEqual(resolveSpawn(undefined, undefined, 'high'), { ok: true, effort: 'high' }); // no squad: only the effort override
});

test('effortFor maps each effort through the connection map, unmapped and connectionless ones pass through', () => {
  const c = { effortMap: { high: 'max' } } as never;
  assert.deepEqual([effortFor(c, 'high'), effortFor(c, 'low'), effortFor(undefined, 'high'), effortFor(c, undefined), effortFor({} as never, 'medium')], ['max', 'low', 'high', undefined, 'medium']);
});

test('setWorkspaceSquad: the squad event is the record, a same squad is a no-op, an unknown id is refused', async () => {
  assert.throws(() => addWorkspace('nosuch', undefined, {}, undefined, undefined, undefined, undefined, 'nope'), /no squad nope/);
  const w = addWorkspace('roles ws');
  await w.setSquad('default');
  const events = log(w.meta.id);
  assert.deepEqual([events.find((e) => e.type === 'squad').squadId, w.meta.squadId], ['default', 'default']);
  assert.ok(log(w.meta.id).filter((e) => e.type === 'text' && e.agentId === 'arbiter').some((e) => /Squad is now "Default"/.test(e.text)));
  const count = log(w.meta.id).filter((e) => e.type === 'squad').length;
  await w.setSquad('default'); // unchanged: no event, no restart
  assert.equal(log(w.meta.id).filter((e) => e.type === 'squad').length, count);
  await assert.rejects(() => w.setSquad('nope'), /no squad nope/);
  await w.setSquad(undefined); // cleared
  const last = log(w.meta.id).filter((e) => e.type === 'squad').at(-1);
  assert.deepEqual([last.squadId, w.meta.squadId], [null, undefined]);
  assert.equal(typeof (await import('../../src/agents/agents.ts')).setWorkspaceSquad, 'function'); // the server-facing wrapper exists
  await setWorkspaceSquad(w.meta.id, 'default');
  assert.equal(w.meta.squadId, 'default');
});

test('askQuick runs through the squad searcher role (else its first role): model and effort of the role', async () => {
  assert.equal(await askQuick('', 'option model'), 'model="haiku"');
  assert.equal(await askQuick('', 'option effort'), 'effort="low"');
  writeSquadsFile(data, { squads: [testSquad({ roles: [
    { id: 'coder', description: 'writes code', model: 'sonnet', base: 'coder' }, // no searcher base: the first role answers
    { id: 'other', description: 'spare', model: 'opus' },
  ] })] });
  assert.equal(await askQuick('', 'option model'), 'model="sonnet"');
  assert.equal(await askQuick('', 'option effort'), 'effort=undefined'); // no own effort: none is forced on the probe
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
