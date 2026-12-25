// Roles (plan 3.4/6): what a spawn may use (resolveSpawn, spawnRoleParts), the effort word a session sends (effortFor), the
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
const { spawnRoleParts } = await import('../../src/agents/agents-spawn.ts');
type SpawnChoice = Awaited<ReturnType<typeof resolveSpawn>>;
const { addWorkspace, workspaces, setWorkspaceSquad, askQuick } = await import('../../src/agents/agents.ts');
type Squad = Parameters<typeof resolveSpawn>[0];
const log = (id: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

// The squad of the resolveSpawn tests: one role per base plus one without a base.
const squad = (over: Partial<NonNullable<Squad>> = {}): NonNullable<Squad> => ({ id: 's', name: 'S', roles: [
  { id: 'seek', description: 'finds things', model: 'haiku', base: 'searcher', effort: 'low' },
  { id: 'write', description: 'writes code', model: 'sonnet', base: 'coder' },
  { id: 'judge', description: 'judges work', model: 'opus', base: 'reviewer', effort: 'high' },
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

test('a disabled role is refused at spawn and left out of the role list; the workspace override wins over the flag', () => {
  const s = squad({ roles: [
    { id: 'seek', description: 'finds things', model: 'haiku', base: 'searcher', effort: 'low' },
    { id: 'write', description: 'writes code', model: 'sonnet', base: 'coder', disabled: true },
  ] });
  const refused = resolveSpawn(s, 'write', undefined) as Extract<SpawnChoice, { ok: false }>;
  assert.equal(refused.ok, false);
  assert.match(refused.error, /role "write" is disabled for this workspace/);
  assert.deepEqual(roleLines(s).map((l) => l.split(': ')[0]), ['- seek']); // the list skips it
  assert.deepEqual(roleLines(s, { write: 'on' }).map((l) => l.split(': ')[0]), ['- seek', '- write'], 'an on override restores the line');
  const on = resolveSpawn(s, 'write', undefined, { write: 'on' }) as Extract<SpawnChoice, { ok: true }>;
  assert.equal(on.role?.id, 'write'); // the override beats the squad flag
  const off = resolveSpawn(s, 'seek', undefined, { seek: 'off' }) as Extract<SpawnChoice, { ok: false }>;
  assert.match(off.error, /role "seek" is disabled for this workspace/); // an off override disables an enabled role
  const unknown = resolveSpawn(s, 'nope', undefined, { write: 'on' }) as Extract<SpawnChoice, { ok: false }>;
  assert.match(unknown.error, /unknown role "nope"/); // the override does not invent roles
  assert.ok(unknown.error.includes('- write'), 'the refusal list follows the override too'); // the on override restored its line
});

test('spawnRoleParts refuses a role exactly like resolveSpawn: unknown and disabled, an override restores it', () => {
  const s = squad({ roles: [
    { id: 'seek', description: 'finds things', model: 'haiku', base: 'searcher', effort: 'low' },
    { id: 'write', description: 'writes code', model: 'sonnet', base: 'coder', disabled: true },
  ] });
  assert.throws(() => spawnRoleParts(s, { role: 'nope' }), /unknown role "nope"/);
  assert.throws(() => spawnRoleParts(s, { role: 'write' }), /role "write" is disabled for this workspace/); // the squad flag
  assert.throws(() => spawnRoleParts(s, { role: 'seek' }, { seek: 'off' }), /role "seek" is disabled for this workspace/); // the Members word
  const ok = spawnRoleParts(s, { role: 'write' }, { write: 'on' });
  assert.equal(ok.role?.id, 'write'); // the on override beats the squad flag
  assert.equal(ok.stepPrompt, BASE_HINT.coder); // a role without its own prompt takes the base hint
  assert.equal(spawnRoleParts(s, { stepPrompt: 'Step text.' }).role, undefined); // no role named: nothing resolved, no refusal
  assert.equal(spawnRoleParts(s, { role: 'write', stepPrompt: 'Step text.' }, { write: 'on' }).stepPrompt, 'Step text.'); // the step's own prompt wins
});

test('rolePromptOf: a set prompt is the full prompt, an empty one falls back to the base hint', () => {
  assert.equal(rolePromptOf({ id: 'write', description: 'writes code', model: 'sonnet', base: 'coder' }), BASE_HINT.coder);
  assert.equal(rolePromptOf({ id: 'write', description: 'writes code', model: 'sonnet', base: 'coder', prompt: 'House rules.' }), 'House rules.'); // nothing appended
  assert.equal(rolePromptOf({ id: 'free', description: 'no base', model: 'sonnet', prompt: 'Own text.' }), 'Own text.');
  assert.equal(rolePromptOf({ id: 'free', description: 'no base', model: 'sonnet' }), '');
  assert.equal(rolePromptOf(undefined), '');
});

test('a spawn takes the named role at the role\'s own effort or the passed one: no clamp, no substitution, no note', () => {
  const def = resolveSpawn(squad(), 'judge', undefined) as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([def.role?.id, def.effort, def.note], ['judge', 'high', undefined]); // the reviewer above the coder rank, at its own high, whoever spawns it
  const explicit = resolveSpawn(squad(), 'judge', 'low') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([explicit.role?.id, explicit.effort, explicit.note], ['judge', 'low', undefined]); // an explicitly passed effort is honored as-is
  const free = resolveSpawn(squad(), 'free', undefined) as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([free.role?.id, free.note], ['free', undefined]); // a role without a base spawns like any other
  const roleless = resolveSpawn(squad(), undefined, 'high') as Extract<SpawnChoice, { ok: true }>;
  assert.deepEqual([roleless.role, roleless.effort], [undefined, 'high']);
  assert.deepEqual(resolveSpawn(undefined, undefined, 'high'), { ok: true, effort: 'high' }); // no squad: only the effort override
  assert.ok(!readFileSync(resolve('src/agents/agents-roles.ts'), 'utf8').includes('effort lowered'), 'the effort clamp is gone from the code');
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
