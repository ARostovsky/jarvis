// The plan 3.4 limits defaults: a squad without a limits block (or with a field omitted) runs maxTurns 1000 and
// maxBudgetUsd 50; the SDK still gets its maxBudgetUsd backstop 50% over the squad limit (decision 16). A squad with
// explicit limits keeps them, and the turn-limit stop note prints the applied value.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-limdefaults-test-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

const role = (id: string) => ({ id, description: `the ${id} role`, model: 'haiku' });
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'nolim', name: 'No limits', roles: [role('w')] }), // no limits block: the defaults
    testSquad({ id: 'few', name: 'Few', limits: { maxTurns: 7, maxBudgetUsd: 4 }, roles: [role('f')] }),
    testSquad({ id: 'half', name: 'Half', limits: { maxTurns: 30 }, roles: [role('h')] }), // one field omitted
  ],
});

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, n: string) => addWorkspace(n, undefined, {}, undefined, undefined, undefined, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);

// Spawns an agent under the squad's first role and returns its event texts.
const spawnSay = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, task: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
  await wait(() => spawned(ws, name), `agent ${name} spawned`);
  const a = spawned(ws, name);
  await wait(() => texts(ws, a.id).some((t) => t.includes('done')), `agent ${name} said done`);
  return a;
};

test('a squad without a limits block runs maxTurns 1000 and maxBudgetUsd 50, the SDK gets the 75 backstop', async () => {
  const w = ws9('nolim', 'limits defaults');
  const a = await spawnSay(w.meta.id, w, 'defaults', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=1000')), 'maxTurns 1000 reached the SDK options');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=75')), 'the SDK backstop is the default 50 + 50%');
});

test('a squad with explicit limits keeps them, an omitted field falls to its default', async () => {
  const w = ws9('few', 'limits explicit');
  const a = await spawnSay(w.meta.id, w, 'explicit', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=7')), 'maxTurns 7 as set');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=6')), 'the SDK backstop is 4 + 50%');
  const h = ws9('half', 'limits half');
  const b = await spawnSay(h.meta.id, h, 'half', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(h.meta.id, b.id).some((t) => t.includes('maxTurns=30')), 'maxTurns 30 as set');
  assert.ok(texts(h.meta.id, b.id).some((t) => t.includes('maxBudgetUsd=75')), 'the omitted maxBudgetUsd falls to 50, backstop 75');
});

test('the turn-limit stop note prints the applied maxTurns, the default included', async () => {
  const w = ws9('nolim', 'limits note');
  tell(w, 'tool mcp__jarvis__spawn_agent {"name":"hit","task":"fail error_max_turns"}');
  await wait(() => spawned(w.meta.id, 'hit'), 'agent hit spawned');
  const a = spawned(w.meta.id, 'hit');
  await wait(() => events(w.meta.id).some((e) => e.type === 'routed' && e.from === a.id), 'the failure reached the arbiter');
  const note = events(w.meta.id).find((e) => e.type === 'routed' && e.from === a.id)?.text;
  assert.ok(note.includes('[server: stopped by the turn limit, maxTurns 1000; the squad\'s limits]'), note);
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
