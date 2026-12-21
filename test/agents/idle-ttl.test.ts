// The idle-TTL sweep of the regular agents: the knob (the squads store) and the selection, over a fake clock.
// Nothing real runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readStore, squadsFile } from '../../src/agents/squads.ts';
import { DEFAULT_IDLE_TTL_MINUTES, MAX_STOPS_PER_TICK, agentIdleTtlMinutes, idleToStop, type IdleCandidate } from '../../src/agents/idle-ttl.ts';

const MIN = 60_000;
const cand = (over: Partial<IdleCandidate> = {}): IdleCandidate => ({ id: 'worker-x', status: 'idle', idleSinceMs: 0, ...over });

test('the knob defaults to 90 minutes, 0 disables, and junk or out-of-range falls back to the default', () => {
  assert.equal(agentIdleTtlMinutes(undefined), DEFAULT_IDLE_TTL_MINUTES); // absent from the store
  assert.equal(agentIdleTtlMinutes(undefined), 90);
  assert.equal(agentIdleTtlMinutes(0), 0); // explicit 0: the sweep is off
  assert.equal(agentIdleTtlMinutes(1), 1);
  assert.equal(agentIdleTtlMinutes(5), 5);
  assert.equal(agentIdleTtlMinutes(10080), 10080);
  assert.equal(agentIdleTtlMinutes(10081), 90); // out of range
  assert.equal(agentIdleTtlMinutes(-3), 90);
  assert.equal(agentIdleTtlMinutes(0.5), 90);
});

test('the store carries the knob and is re-read live: an edit applies with no restart', () => {
  const d = mkdtempSync(join(tmpdir(), 'jarvis-idle-ttl-test-'));
  const prev = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = d;
  try {
    const write = (over: Record<string, unknown>) => {
      const f = squadsFile();
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, JSON.stringify({ version: 1, squads: [{ id: 'default', name: 'Default', roles: [{ id: 'coder', description: 'writes code', model: 'sonnet' }] }], ...over }));
    };
    write({ agentIdleTtlMinutes: 5 });
    assert.equal(agentIdleTtlMinutes(readStore().agentIdleTtlMinutes), 5);
    write({ agentIdleTtlMinutes: 0 });
    assert.equal(agentIdleTtlMinutes(readStore().agentIdleTtlMinutes), 0); // the next sweep sees the change, no cache
    write({}); // junk never reaches the resolver: the tolerant parse drops a non-number, so it reads as absent
    assert.equal(agentIdleTtlMinutes(readStore().agentIdleTtlMinutes), 90);
    write({ agentIdleTtlMinutes: 20000 });
    assert.equal(agentIdleTtlMinutes(readStore().agentIdleTtlMinutes), 90); // out of range, caught by the resolver
  } finally {
    process.env.XDG_DATA_HOME = prev;
    rmSync(d, { recursive: true, force: true });
  }
});

test('an idle or error agent past the TTL is selected; a recent one is not', () => {
  const now = 90 * MIN;
  assert.deepEqual(idleToStop([cand()], 90, now), ['worker-x']); // exactly at the TTL
  assert.deepEqual(idleToStop([cand()], 90, now - 1), []);
  assert.deepEqual(idleToStop([cand({ status: 'error' })], 90, now), ['worker-x']);
  for (const status of ['running', 'waiting', 'stopped'] as const)
    assert.deepEqual(idleToStop([cand({ status })], 90, now), []);
  assert.deepEqual(idleToStop([cand({ idleSinceMs: undefined })], 90, 10 * 365 * 24 * 60 * MIN), []); // the age is unknown
});

test('the arbiter, logists, pipeline pool agents and parents of live children are never selected', () => {
  const now = 90 * MIN;
  const pick = (over: Partial<IdleCandidate>) => idleToStop([cand(over)], 90, now);
  assert.deepEqual(pick({ arbiter: true }), []);
  assert.deepEqual(pick({ logist: true }), []);
  assert.deepEqual(pick({ pipelineManaged: true }), []);
  assert.deepEqual(pick({ liveChildren: true }), []);
  assert.deepEqual(pick({ id: 'parent', liveChildren: false }), ['parent']); // only stopped children: safe
});

test('a TTL of 0 selects nothing, whatever the age', () => {
  assert.deepEqual(idleToStop([cand()], 0, 10 * 365 * 24 * 60 * MIN), []);
});

test('more eligible than the cap: only the oldest MAX_STOPS_PER_TICK are returned, the rest the next tick', () => {
  const now = 120 * MIN; // every idle-since below is at least 95 min old, so all are eligible
  const cands: IdleCandidate[] = Array.from({ length: MAX_STOPS_PER_TICK + 5 }, (_, i) =>
    cand({ id: `worker-${String(i).padStart(3, '0')}`, idleSinceMs: (i + 1) * MIN })); // index order = oldest first
  const first = idleToStop(cands, 90, now);
  assert.equal(first.length, MAX_STOPS_PER_TICK);
  assert.deepEqual(first, cands.slice(0, MAX_STOPS_PER_TICK).map((c) => c.id)); // the oldest idle first
  const second = idleToStop(cands.filter((c) => !first.includes(c.id)), 90, now); // eligibility recomputed next tick
  assert.deepEqual(second, cands.slice(MAX_STOPS_PER_TICK).map((c) => c.id)); // the backlog drains, no starvation
});

test('equal idle-since ties break deterministically by id', () => {
  assert.deepEqual(idleToStop([cand({ id: 'worker-c' }), cand({ id: 'worker-a' }), cand({ id: 'worker-b' })], 90, 90 * MIN),
    ['worker-a', 'worker-b', 'worker-c']); // stable across runs
});

test('fewer eligible than the cap: all are stopped in one tick', () => {
  const now = 150 * MIN; // ages 150, 120 and 90 min: all past the TTL
  const cands = [cand({ id: 'a', idleSinceMs: 0 }), cand({ id: 'b', idleSinceMs: 30 * MIN }), cand({ id: 'c', idleSinceMs: 60 * MIN })];
  assert.deepEqual(idleToStop(cands, 90, now), ['a', 'b', 'c']);
});

test('the cap never selects an exempt agent, whatever the backlog size', () => {
  const now = 200 * MIN;
  const cands: IdleCandidate[] = Array.from({ length: MAX_STOPS_PER_TICK + 3 }, (_, i) =>
    cand({ id: `w-${String(i).padStart(3, '0')}`, idleSinceMs: i * MIN }));
  cands.push(cand({ id: 'pipeline', idleSinceMs: 0, pipelineManaged: true })); // the oldest idle of all, yet exempt
  const ids = idleToStop(cands, 90, now);
  assert.equal(ids.length, MAX_STOPS_PER_TICK);
  assert.deepEqual(ids, cands.slice(0, MAX_STOPS_PER_TICK).map((c) => c.id));
  assert.ok(!ids.includes('pipeline')); // never selected, even pushed out of the cap by the flood
});
