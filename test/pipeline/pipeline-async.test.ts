// The per-workspace chain: concurrent api calls serialize, a slow spawn never interleaves two advances, and a spawn failure commits its pause before any move event.
// The chain here is the same implementation agents.ts passes as the `chain` dep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines } from '../../src/pipeline/pipeline-wiring.ts';
import type { PipelineEvent } from '../../src/pipeline/pipeline.ts';

const SPEC = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: work {{item.id}}
    on: {verified: done, failed: escalate}
`;
const file = () => { const f = join(mkdtempSync(join(tmpdir(), 'jarvis-async-')), 'demo.yaml'); writeFileSync(f, SPEC); return f; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const index = (log: PipelineEvent[], pred: (e: PipelineEvent) => boolean) => log.findIndex(pred);

// The same chain agents.ts builds per workspace: one promise chain, tasks run in call order, a rejection never breaks it.
function chain() {
  let c: Promise<unknown> = Promise.resolve();
  return <T>(task: () => T | Promise<T>): Promise<T> => { const run = c.then(task, task); c = run.then(() => {}, () => {}); return run; };
}

test('two concurrent advances serialize: the second sees the state the first committed, one agent spawns at a time, the events do not interleave', async () => {
  const log: PipelineEvent[] = [], spawned: string[] = [];
  let busy = 0, maxBusy = 0;
  const p = createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async () => { busy++; maxBusy = Math.max(maxBusy, busy); await sleep(20); busy--; const id = `ag-${spawned.length + 1}`; spawned.push(id); return id; }, // a spawn that takes a real tick: an unserialized second advance would overlap it
    stop: async () => {},
    costOf: () => 0,
    reportsDir: () => '/r',
    data: () => '/r',
    notice: () => {},
    chain: chain(),
  });
  await p.start({ spec: file() });
  assert.equal(spawned.length, 1, 'pool 1 starts one item');
  // i2 is still a source item: only the first advance can add it, so the second call only works if it waits for the first.
  const p1 = p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  const p2 = p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-2' });
  assert.match(await p1, /^ok: i1 a -> done/);
  assert.match(await p2, /^ok: i2 a -> done/, 'the second call ran after the first: item i2 existed by then');
  assert.equal(spawned.length, 2, 'the freed slot refilled exactly once');
  assert.equal(maxBusy, 1, 'the slow spawns never overlapped');
  assert.ok(index(log, (e) => e.type === 'pipeline_moved' && e.item === 'i1') < index(log, (e) => e.type === 'pipeline_item_added' && e.item.id === 'i2'), 'i1 moved before i2 was added: no interleave');
  assert.ok(index(log, (e) => e.type === 'pipeline_item_added' && e.item.id === 'i2') < index(log, (e) => e.type === 'pipeline_moved' && e.item === 'i2'), 'i2 was added before it moved');
});

test('a rejecting spawn commits its pause and no move event, and the result carries the ESCALATE', async () => {
  const log: PipelineEvent[] = [], spawned: string[] = [];
  const p = createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async () => { if (spawned.length) throw new Error('no worktree'); spawned.push('ag-1'); return 'ag-1'; }, // the refill spawn of i2 fails
    stop: async () => {},
    costOf: () => 0,
    reportsDir: () => '/r',
    data: () => '/r',
    notice: () => {},
    chain: chain(),
  });
  await p.start({ spec: file() });
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  assert.match(out, /ESCALATE: Paused after a failed start: could not start item i2: no worktree/);
  assert.ok(index(log, (e) => e.type === 'pipeline_moved' && e.item === 'i1') < index(log, (e) => e.type === 'pipeline_stopped'), 'i1 moved first, the pause followed');
  assert.equal(log.some((e) => e.type === 'pipeline_moved' && e.item === 'i2'), false, 'the failed spawn moved nothing');
  assert.equal(log.some((e) => e.type === 'pipeline_item_added' && e.item.id === 'i2'), false, 'the item whose spawn failed was never committed as added');
  assert.match(p.status('demo'), /\[Paused after a failed start: could not start item i2: no worktree\]/);
});

// The negative control for both tests above: with no chain the same two calls race, and the second runs its
// checks before the first commit, so it fails on an item the first has not added yet. Pins the chain's necessity.
test('without the chain the same two advances race: the second fails on the item the first has not committed', async () => {
  const log: PipelineEvent[] = [], spawned: string[] = [];
  const p = createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async () => { await sleep(20); const id = `ag-${spawned.length + 1}`; spawned.push(id); return id; },
    stop: async () => {},
    costOf: () => 0,
    reportsDir: () => '/r',
    data: () => '/r',
    notice: () => {},
    // no chain dep: the identity default, calls run concurrently
  });
  await p.start({ spec: file() });
  assert.equal(spawned.length, 1);
  const p1 = p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  const p2 = p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-2' }) // i2 is still only a source item until the first advance commits it
    .then(() => { throw new Error('the unserialized second call unexpectedly worked'); }, (e: Error) => e.message); // the catch is attached at once: the rejection is handled in this tick
  assert.match(await p1, /^ok: i1 a -> done/);
  assert.match(await p2, /unknown item "i2" in pipeline demo/, 'the second call did not wait for the first commit');
});
