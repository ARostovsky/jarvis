// The squad cost ceiling (plan 6.2, T8): the squad's costCeilingUsd enforced per workspace. At 80% the arbiter gets
// one warning, at 100% a new spawn is refused with a plain message naming the squad, running agents are never
// stopped, each workspace of the squad gets its own full ceiling, and a squad without costCeilingUsd (or 0) has none.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadceiling-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadceiling-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// capped: ceiling 10 (80% is $8, 100% is $10). free: no costCeilingUsd. off: explicit 0.
const role = (id: string) => ({ id, description: `the ${id} role`, model: 'haiku' });
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'capped', name: 'Capped', costCeilingUsd: 10, roles: [role('w')] }),
    testSquad({ id: 'free', roles: [role('f')] }),
    testSquad({ id: 'off', costCeilingUsd: 0, roles: [role('o')] }),
  ],
});

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const warnings = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && /^\[workspace cost /.test(e.text));
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const status = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, n: string) => addWorkspace(n, undefined, {}, undefined, undefined, undefined, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const spawn = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, task: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
  for (let i = 0; i < 200; i++) {
    const hit = spawned(ws, name);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`agent ${name} never spawned`);
};

test('at 80% of the squad ceiling the arbiter is warned once; a later result warns no more', async () => {
  const w = ws9('capped', 'squad ceiling warn');
  const a = await spawn(w.meta.id, w, 'eighty', 'cost 8\nsay eighty done'); // 80% of the $10 ceiling
  await wait(() => texts(w.meta.id, a.id).includes('eighty done'), 'the agent said eighty done');
  await wait(() => warnings(w.meta.id).length === 1, 'the one 80% warning went out');
  assert.ok(warnings(w.meta.id)[0].text.includes('80% of the $10 cost ceiling of squad "Capped"'), warnings(w.meta.id)[0].text);
  const b = await spawn(w.meta.id, w, 'ninety', 'cost 1\nsay ninety done'); // 90%: no second warning
  await wait(() => texts(w.meta.id, b.id).includes('ninety done'), 'the agent said ninety done');
  assert.equal(warnings(w.meta.id).length, 1, 'no second warning');
});

test('at 100% a new spawn is refused with a plain message naming the squad; running agents go on', async () => {
  const w = ws9('capped', 'squad ceiling refuse');
  const a = await spawn(w.meta.id, w, 'slow', 'sleep 30000\nsay never'); // running while the ceiling hits
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'filler', task: 'cost 10\nsay filled' })}`);
  await wait(() => spawned(w.meta.id, 'filler') && texts(w.meta.id, spawned(w.meta.id, 'filler').id).includes('filled'), 'the filler spent the full ceiling');
  await wait(() => warnings(w.meta.id).length === 1, 'one warning at 80%');
  tell(w, 'tool mcp__jarvis__spawn_agent {"name":"blocked","task":"say no"}\nresult');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.includes('squad "Capped" cost ceiling reached: $10.00 spent, ceiling $10.')), 'the refusal named the squad');
  assert.equal(spawned(w.meta.id, 'blocked'), undefined, 'nothing was spawned');
  assert.equal(status(w.meta.id, a.id), 'running', 'the running agent was not stopped');
  tell(w, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: a.id })}`);
  await wait(() => status(w.meta.id, a.id) === 'stopped', 'the running agent was stopped by hand');
});

test('the ceiling is per workspace: every workspace of the squad gets its own full ceiling', async () => {
  const w1 = ws9('capped', 'squad ceiling own one');
  const w2 = ws9('capped', 'squad ceiling own two');
  const a = await spawn(w1.meta.id, w1, 'full', 'cost 10\nsay full done');
  await wait(() => texts(w1.meta.id, a.id).includes('full done'), 'w1 spent its whole ceiling');
  tell(w1, 'tool mcp__jarvis__spawn_agent {"name":"nore","task":"say no"}\nresult');
  await wait(() => texts(w1.meta.id, 'arbiter').some((t) => t.includes('squad "Capped" cost ceiling reached')), 'w1 refuses a new spawn');
  assert.equal(spawned(w1.meta.id, 'nore'), undefined);
  const b = await spawn(w2.meta.id, w2, 'fresh', 'say fresh done'); // w2 starts at $0 of the same $10
  await wait(() => texts(w2.meta.id, b.id).includes('fresh done'), 'w2 still spawns');
  assert.equal(warnings(w2.meta.id).length, 0, 'w2 has nothing to warn about yet');
});

test('a squad without costCeilingUsd, and one with 0, never warn and never refuse', async () => {
  for (const [squad, name] of [['free', 'ceiling free'], ['off', 'ceiling off']] as const) {
    const w = ws9(squad, name);
    const a = await spawn(w.meta.id, w, 'big', 'cost 100\nsay big done');
    await wait(() => texts(w.meta.id, a.id).includes('big done'), `${squad}: the agent said big done`);
    assert.equal(warnings(w.meta.id).length, 0, `${squad}: no warning`);
    const b = await spawn(w.meta.id, w, 'next', 'say next done');
    await wait(() => texts(w.meta.id, b.id).includes('next done'), `${squad}: the next spawn went through`);
  }
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
