// The global round budget of the idle-TTL sweep (sweepIdleAgents): one round stops at most
// MAX_STOPS_PER_TICK agents across ALL workspaces (a per-workspace cap would scale with the workspace count
// and re-create the one-round event-loop lag), draining oldest idle first within each workspace and in map
// order across them, the rest next round. The per-workspace selection (cap slicing, tiebreak, exemptions) is
// test/agents/idle-ttl.test.ts; nothing real runs here beyond the fake SDK.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';
import { MAX_STOPS_PER_TICK } from '../../src/agents/idle-ttl.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-idle-sweep-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-idle-sweep-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// The max TTL (a week): the background 30 s interval sweeps with the real clock, so its age check never
// passes during the test; the rounds below inject a clock a week ahead instead.
writeSquadsFile(data, { agentIdleTtlMinutes: 10080, squads: [testSquad({ id: 'default' })] });

const { addWorkspace, sweepIdleAgents } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const agentId = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 600 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};

test('one round stops at most MAX_STOPS_PER_TICK across all workspaces, oldest first, the rest next round', async () => {
  const A = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'];
  const B = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9'];
  const w1 = addWorkspace('sweep one', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const w2 = addWorkspace('sweep two', undefined, {}, undefined, undefined, undefined, undefined, 'default');
  const tell = (w: { tellArbiter: (t: string) => void }, name: string) =>
    w.tellArbiter(`tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: 'say done' })}`);
  // 21 eligible agents total: 11 in w1, 10 in w2, spawned oldest first within each workspace.
  for (const n of A) tell(w1, n);
  for (const n of B) tell(w2, n);
  await wait(() => A.every((n) => lastStatus(w1.meta.id, agentId(w1.meta.id, n)!) === 'idle'), 'the w1 agents went idle');
  await wait(() => B.every((n) => lastStatus(w2.meta.id, agentId(w2.meta.id, n)!) === 'idle'), 'the w2 agents went idle');

  const stopped = (ws: string, names: string[]) => names.filter((n) => {
    const id = agentId(ws, n);
    return id && lastStatus(ws, id) === 'stopped';
  });
  const future = Date.now() + 10080 * 60_000 + 5_000; // a week ahead: every agent is past the TTL
  await sweepIdleAgents(future);
  // The whole round is capped: 20 of 21 stopped, w1 (first in map order) fully drained plus the 9 oldest of w2.
  assert.equal(stopped(w1.meta.id, A).length + stopped(w2.meta.id, B).length, MAX_STOPS_PER_TICK);
  assert.deepEqual(stopped(w1.meta.id, A), A);
  assert.deepEqual(stopped(w2.meta.id, B), ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8']); // oldest first, b9 waits
  assert.equal(lastStatus(w2.meta.id, agentId(w2.meta.id, 'b9')!), 'idle');

  await sweepIdleAgents(future + 30_000); // the next round drains the backlog
  assert.equal(lastStatus(w2.meta.id, agentId(w2.meta.id, 'b9')!), 'stopped');
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
