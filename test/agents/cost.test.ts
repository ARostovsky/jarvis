// Cost accounting and the graceful session budget stop (plan 3.7, decision 16), fake-sdk driven: a priced model
// accrues from the SDK token counts (input, output, cache-read at cacheReadUsdPerMtok) and ignores the SDK total,
// an unpriced gateway model accrues $0 while the SDK reports a total, the built-in login accrues the SDK's
// total_cost_usd, 80% of the session budget injects the wrap-up notice exactly once, 100% grants exactly one
// wrap-up turn and then stops the session at the boundary, an unpriced model never trips, a restart resets.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-cost-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-cost-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// c1: m1 is priced (input 1, output 2, cache-read 0.1 USD per Mtok), m2 is an unpriced gateway model.
mkdirSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis', 'connections.json'), JSON.stringify({
  version: 1,
  connections: [{ id: 'c1', name: 'C1', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [
    { id: 'm1', capabilities: { vision: false }, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 2, cacheReadUsdPerMtok: 0.1 } },
    { id: 'm2', capabilities: { vision: false } },
  ] }],
}));

// Every squad carries limits.maxBudgetUsd 1: 80% is $0.80, 100% is $1.
const role = (id: string, over: Record<string, unknown> = {}) => ({ id, description: `the ${id} role`, model: 'haiku', ...over });
writeSquadsFile(data, {
  squads: [
    testSquad(),
    testSquad({ id: 'priced', limits: { maxBudgetUsd: 1 }, roles: [role('p', { connection: 'c1', model: 'm1' })] }),
    testSquad({ id: 'free', limits: { maxBudgetUsd: 1 }, roles: [role('f', { connection: 'c1', model: 'm2' })] }),
    testSquad({ id: 'login', limits: { maxBudgetUsd: 1 }, roles: [role('l')] }),
  ],
});

const { addWorkspace } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const results = (ws: string, id: string) => events(ws).filter((e) => e.type === 'result' && e.agentId === id);
const costs = (ws: string, id: string) => results(ws, id).map((e) => e.costUsd);
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const status = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const ws9 = (squad: string, n: string) => addWorkspace(n, undefined, {}, undefined, undefined, undefined, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const spawn = async (ws: string, w: { tellArbiter: (t: string) => void }, name: string, role: string, task: string) => {
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, role })}`);
  for (let i = 0; i < 200; i++) {
    const hit = events(ws).flatMap((e) => e.type === 'spawned' && e.agent.name === name ? [e.agent.id] : []).at(0);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`agent ${name} never spawned`);
};

test('a priced model accrues from the token counts and ignores the SDK total; cache reads are priced at cacheReadUsdPerMtok', async () => {
  const w = ws9('priced', 'cost priced');
  const id = await spawn(w.meta.id, w, 'p1', 'p', 'usage 100000 50000 20000\ncost 5\nsay done');
  await wait(() => costs(w.meta.id, id).length === 1, 'the priced turn was accounted');
  assert.ok(texts(w.meta.id, id).includes('done'), 'the priced agent said done');
  // 100000 * 1 / 1e6 + 50000 * 2 / 1e6 + 20000 * 0.1 / 1e6 = 0.202; the SDK's total_cost_usd 5 is not used.
  assert.ok(Math.abs(costs(w.meta.id, id)[0] - 0.202) < 1e-9, `cost ${costs(w.meta.id, id)[0]}`);
});

test('an unpriced gateway model accrues $0 while the SDK reports a total', async () => {
  const w = ws9('free', 'cost free one');
  const id = await spawn(w.meta.id, w, 'f1', 'f', 'usage 100000\ncost 5\nsay done');
  await wait(() => costs(w.meta.id, id).length === 1, 'the unpriced turn was accounted');
  assert.ok(texts(w.meta.id, id).includes('done'), 'the unpriced agent said done');
  assert.equal(costs(w.meta.id, id)[0], 0);
});

test('a session on the built-in login accrues the SDK total_cost_usd', async () => {
  const w = ws9('login', 'cost login');
  const id = await spawn(w.meta.id, w, 'l1', 'l', 'cost 0.5\nsay done');
  await wait(() => costs(w.meta.id, id).length === 1, 'the login turn was accounted');
  assert.ok(texts(w.meta.id, id).includes('done'), 'the login agent said done');
  assert.equal(costs(w.meta.id, id)[0], 0.5);
});

test('80% injects the wrap-up notice exactly once; 100% grants exactly one wrap-up turn, then the session stops at the boundary', async () => {
  const w = ws9('priced', 'cost stop');
  const id = await spawn(w.meta.id, w, 'w1', 'p', 'usage 850000\nsay one'); // $0.85 of the $1 budget
  await wait(() => texts(w.meta.id, id).some((t) => t.includes('(85%)')), 'the 80% wrap-up notice went out');
  const notice = texts(w.meta.id, id).find((t) => t.includes('(85%)'))!;
  assert.ok(notice.includes('wrap up: commit and report your state, then stop'), notice);
  await wait(() => results(w.meta.id, id).length === 2, 'the notice turn ended'); // the notice starts the wrap-up turn
  // The wrap-up markers are server notices: a finish line's unfold (reportText) and read_agent stay on the
  // agent's own words. The notice turn produced no reply, so its finish line says "no reply text" and its
  // unfold must still serve the stored message, never the marker between the two finish lines.
  assert.equal(events(w.meta.id).find((e) => e.type === 'text' && e.agentId === id && String(e.text).includes('(85%)'))!.notice, true, 'the 80% marker is a notice');
  const fin2 = events(w.meta.id).filter((e) => e.type === 'routed' && e.from === id).at(-1)!;
  assert.match(String(fin2.text), /no reply text, stored message unchanged/);
  assert.equal(await w.reportText(id, events(w.meta.id).indexOf(fin2) + 1), 'one', 'the notice turn finish line unfolds the stored message, not the wrap-up marker');
  assert.equal(await w.reportText(id, 0), 'one');
  tell(w, `tool mcp__jarvis__send_to_agent {"id":"${id}","message":"usage 50000\\nsay two"}`); // $0.90: no second notice
  await wait(() => texts(w.meta.id, id).includes('two'), 'the second turn said two');
  assert.equal(texts(w.meta.id, id).filter((t) => t.includes('wrap up: commit and report your state, then stop')).length, 1, 'no second notice below 100%');
  tell(w, `tool mcp__jarvis__send_to_agent {"id":"${id}","message":"usage 200000\\nsay three"}`); // $1.10: over the budget
  await wait(() => texts(w.meta.id, id).some((t) => t.includes('only wrap-up turn')), 'the wrap-up turn was granted');
  await wait(() => results(w.meta.id, id).length === 5, 'the wrap-up turn ended'); // task, notice turn, two, three, wrap-up
  assert.equal(events(w.meta.id).find((e) => e.type === 'text' && e.agentId === id && String(e.text).includes('only wrap-up turn'))!.notice, true, 'the 100% marker is a notice');
  const fin5 = events(w.meta.id).filter((e) => e.type === 'routed' && e.from === id).at(-1)!;
  assert.equal(await w.reportText(id, events(w.meta.id).indexOf(fin5) + 1), 'three', 'the wrap-up turn finish line unfolds the agent\'s last words, not the marker');
  assert.equal(await w.reportText(id, 0), 'three');
  await wait(() => status(w.meta.id, id) === 'stopped', 'the session stopped at the boundary');
  assert.equal(texts(w.meta.id, id).filter((t) => t.includes('only wrap-up turn')).length, 1, 'exactly one wrap-up turn');
  assert.equal(sessionIds(w.meta.id, id).length, 1, 'no new SDK session: the stop ended the one session');
  assert.equal(costs(w.meta.id, id).length, 5);
  assert.ok(Math.abs(costs(w.meta.id, id).at(-1)! - 1.1) < 1e-9, `total ${costs(w.meta.id, id).at(-1)}`); // the wrap-up turn itself cost nothing
});

test('an unpriced model never trips the session budget', async () => {
  const w = ws9('free', 'cost free two');
  const id = await spawn(w.meta.id, w, 'u1', 'f', 'cost 50\nsay one'); // the SDK reports a huge total; the accrual is $0
  await wait(() => texts(w.meta.id, id).includes('one'), 'the first turn said one');
  tell(w, `tool mcp__jarvis__send_to_agent {"id":"${id}","message":"cost 60\\nsay two"}`);
  await wait(() => results(w.meta.id, id).length === 2, 'the second turn was accounted');
  assert.ok(texts(w.meta.id, id).includes('two'), 'the second turn said two');
  assert.deepEqual(costs(w.meta.id, id), [0, 0]);
  assert.ok(!texts(w.meta.id, id).some((t) => t.includes('wrap up')), 'no wrap-up notice for an unpriced model');
  assert.equal(status(w.meta.id, id), 'idle');
});

test('a restart resets the session counter', async () => {
  const w = ws9('login', 'cost reset');
  const id = await spawn(w.meta.id, w, 'r1', 'l', 'cost 1.2\nsay one'); // over the $1 budget at once: wrap-up, then stop
  await wait(() => status(w.meta.id, id) === 'stopped', 'the first session stopped at the boundary');
  await w.restartSessions('test restart'); // every session id is forgotten: the next send starts a fresh session
  tell(w, `tool mcp__jarvis__send_to_agent {"id":"${id}","message":"cost 0.5\\nsay two"}`);
  await wait(() => results(w.meta.id, id).length === 3, 'the fresh session turn was accounted'); // two results of the first session, one of the fresh
  assert.ok(texts(w.meta.id, id).includes('two'), 'the fresh session said two');
  await wait(() => status(w.meta.id, id) === 'idle', 'the fresh session runs on under the budget');
  assert.equal(sessionIds(w.meta.id, id).length, 2, 'a fresh SDK session');
  assert.ok(Math.abs(costs(w.meta.id, id).at(-1)! - 1.7) < 1e-9, `cost ${costs(w.meta.id, id).at(-1)}`); // the agent total keeps the old spend
  assert.equal(texts(w.meta.id, id).filter((t) => t.includes('only wrap-up turn')).length, 1, 'no second wrap-up after the restart');
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
