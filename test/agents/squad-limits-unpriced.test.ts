// The SDK budget backstop follows the cost accounting (plan 3.7): a connection model without real pricing
// accrues $0, so its session runs without maxBudgetUsd in the SDK options - the SDK's own price table must not
// kill a free session - while maxTurns still passes unchanged. A priced connection model and the built-in
// Anthropic login (whose total_cost_usd is real money) keep the backstop at 50% over the squad limit.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-limunpriced-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-limunpriced-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// c1: m1 is priced, m2 has no pricing block, m3 carries a pricing block with all rates 0 - both free.
mkdirSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis', 'connections.json'), JSON.stringify({
  version: 1,
  connections: [{ id: 'c1', name: 'C1', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [
    { id: 'm1', capabilities: { vision: false }, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 2, cacheReadUsdPerMtok: 0.1 } },
    { id: 'm2', capabilities: { vision: false } },
    { id: 'm3', capabilities: { vision: false }, pricing: { inputUsdPerMtok: 0, outputUsdPerMtok: 0, cacheReadUsdPerMtok: 0 } },
  ] }],
}));

const role = (id: string, over: Record<string, unknown> = {}) => ({ id, description: `the ${id} role`, ...over });
writeSquadsFile(data, {
  squads: [
    testSquad({ id: 'priced', limits: { maxTurns: 7, maxBudgetUsd: 4 }, roles: [role('p', { connection: 'c1', model: 'm1' })] }),
    testSquad({ id: 'free', limits: { maxTurns: 7, maxBudgetUsd: 4 }, roles: [role('f', { connection: 'c1', model: 'm2' })] }),
    testSquad({ id: 'zero', limits: { maxTurns: 7, maxBudgetUsd: 4 }, roles: [role('z', { connection: 'c1', model: 'm3' })] }),
    testSquad({ id: 'login', limits: { maxTurns: 7, maxBudgetUsd: 4 }, roles: [role('l')] }),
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

const spawnSay = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, role: string, task: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, role })}`);
  await wait(() => spawned(ws, name), `agent ${name} spawned`);
  const a = spawned(ws, name);
  await wait(() => texts(ws, a.id).some((t) => t.includes('done')), `agent ${name} said done`);
  return a;
};

test('a connection model without a pricing block runs without the SDK budget, maxTurns unchanged', async () => {
  const w = ws9('free', 'limits unpriced free');
  const a = await spawnSay(w.meta.id, w, 'free1', 'f', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=7')), 'maxTurns still reaches the SDK options');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=undefined')), 'no SDK budget for an unpriced model entry');
});

test('a pricing block with all rates 0 is unpriced: no SDK budget either', async () => {
  const w = ws9('zero', 'limits unpriced zero');
  const a = await spawnSay(w.meta.id, w, 'zero1', 'z', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=undefined')), 'no SDK budget for an all-zero pricing block');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=7')), 'maxTurns still reaches the SDK options');
});

test('a priced connection model keeps the SDK backstop at 50% over the squad limit', async () => {
  const w = ws9('priced', 'limits priced');
  const a = await spawnSay(w.meta.id, w, 'priced1', 'p', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=6')), 'the SDK backstop is 4 + 50%');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=7')), 'maxTurns as set');
});

test('the built-in Anthropic login keeps the SDK budget: its total_cost_usd is real money', async () => {
  const w = ws9('login', 'limits login');
  const a = await spawnSay(w.meta.id, w, 'login1', 'l', 'option maxTurns\noption maxBudgetUsd\nsay done');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxBudgetUsd=6')), 'the login keeps the 4 + 50% backstop');
  assert.ok(texts(w.meta.id, a.id).some((t) => t.includes('maxTurns=7')), 'maxTurns as set');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
