// POST /api/pipelines/<pid>/resolve: the endpoint serves the UI's escalation dialog, so a spec whose escalations go to the arbiter alone is refused there; the arbiter's own pipeline_advance resolve and a user-routed spec keep working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-pipeline-resolve-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, pipelineResolve } = await import('../../src/agents/agents.ts');

const spec = (name: string, to: string) => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
escalate: {to: ${to}}
start: a
steps:
  a:
    agent: {name: wa, role: coder, effort: low}
    workdir: none
    prompt: work {{item.id}}
    on: {verified: done, failed: escalate}
`;
const file = (name: string, to: string) => { const f = join(tmp, `${name}.yaml`); writeFileSync(f, spec(name, to)); return f; };

test('resolve endpoint: an arbiter-routed escalation is refused with a plain message, the arbiter and a user-routed spec still answer', async () => {
  const w = addWorkspace('resolve');
  const p = w.pipelines;
  await p.start({ spec: file('arb', 'arbiter') });
  const agentOf = (pid: string) => p.views().find((v) => v.data.pid === pid)!.data.items.map((i) => i.agent).find(Boolean)!; // the first agent the pipeline started
  await p.start({ spec: file('arb', 'arbiter') });
  await p.advance({ pipeline: 'arb', item: 'i1', verdict: 'failed', agent: agentOf('arb') }); // escalates
  await assert.rejects(pipelineResolve(w.meta.id, 'arb', { item: 'i1', action: 'retry' }), { status: 400, message: /^pipeline arb sends the escalation of item i1 to the arbiter: the user does not answer it here$/ });
  assert.match(p.status('arb'), /i1 .*escalated/, 'the item stays escalated');
  assert.match(await p.advance({ pipeline: 'arb', item: 'i1', resolve: 'retry' }), /^ok: i1 a -> a, agent /, 'the arbiter answers the same escalation through pipeline_advance');
  await p.start({ spec: file('usr', 'user') });
  await p.advance({ pipeline: 'usr', item: 'i1', verdict: 'failed', agent: agentOf('usr') });
  assert.match(await pipelineResolve(w.meta.id, 'usr', { item: 'i1', action: 'skip', note: 'not needed' }), /i1/, 'a user-routed escalation is answered through the endpoint');
});

test('resolve endpoint: escalate.rules route one item to the user and another to the arbiter; the endpoint answers only the user-routed one', async () => {
  const w = addWorkspace('resolve-rules');
  const p = w.pipelines;
  const text = `pipeline: routed
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
escalate:
  to: arbiter
  rules: [{signature: "pay-*", to: user}]
start: a
steps:
  a:
    agent: {name: wa, role: coder, effort: low}
    workdir: none
    prompt: work {{item.id}}
    on: {verified: done, failed: escalate}
`;
  const f = join(tmp, 'routed.yaml');
  writeFileSync(f, text);
  await p.start({ spec: f });
  const agents = Object.fromEntries(p.views().find((v) => v.data.pid === 'routed')!.data.items.map((i) => [i.id, i.agent]));
  await p.advance({ pipeline: 'routed', item: 'i2', verdict: 'failed', agent: agents.i2, signature: 'image-missing' }); // no rule matches: the arbiter answers
  await assert.rejects(pipelineResolve(w.meta.id, 'routed', { item: 'i2', action: 'retry' }), { status: 400, message: /^pipeline routed sends the escalation of item i2 to the arbiter: the user does not answer it here$/ });
  assert.match(await p.advance({ pipeline: 'routed', item: 'i2', resolve: 'retry' }), /^ok: i2 a -> a, agent /, 'the arbiter answers the arbiter-routed one through pipeline_advance');
  await p.advance({ pipeline: 'routed', item: 'i1', verdict: 'failed', agent: agents.i1, signature: 'pay-limit' }); // a rule routes it to the user
  assert.match(await pipelineResolve(w.meta.id, 'routed', { item: 'i1', action: 'skip', note: 'no budget' }), /i1/, 'the user answers the user-routed one through the endpoint');
});

// The retry-slot ruling: an escalated item holds its pool slot the whole time it waits, so its resolve retry reuses that slot at a full pool, skip releases it and refill() starts a queued item on the same settle, and a rerun of a skipped item keeps its place before the queued items.
const slotSpec = (name: string, serial: boolean) => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
escalate: {to: arbiter, open_escalations: 3}
start: a
steps:
  a:
    agent: {name: ${name}w, role: coder${serial ? ', serial: true' : ''}}
    workdir: none
    prompt: work {{item.id}}
    max_attempts: 1
    on: {verified: done, failed: escalate}
`;
const slotFile = (name: string, serial: boolean) => { const f = join(tmp, `${name}-slot.yaml`); writeFileSync(f, slotSpec(name, serial)); return f; };

test('resolve retry reuses the held slot at a full pool (serial and plain), skip releases it, a skipped rerun keeps its priority', async () => {
  const w = addWorkspace('retry-slot');
  const p = w.pipelines;
  const agentOf = (pid: string, item: string) => p.views().find((v) => v.data.pid === pid)!.data.items.find((i) => i.id === item)!.agent!;

  await p.start({ spec: slotFile('plain', false) });
  await p.advance({ pipeline: 'plain', item: 'i1', verdict: 'failed', agent: agentOf('plain', 'i1') });
  await p.advance({ pipeline: 'plain', item: 'i2', verdict: 'failed', agent: agentOf('plain', 'i2') }); // both escalated: they hold both slots
  assert.match(await p.advance({ pipeline: 'plain', item: 'i1', resolve: 'retry' }), /^ok: i1 a -> a, agent /, 'the pool is full (2 of 2 slots held) and the retry still moves');
  assert.match(p.status('plain'), /\| i1 \| a \| 1\/1 \| running \|/, 'back in flight, its own slot');
  assert.match(await p.advance({ pipeline: 'plain', item: '@add', new_item: { id: 'x1', title: 'X' } }), /queued/, 'the pool is full again: the added item waits');
  await p.advance({ pipeline: 'plain', item: 'i2', resolve: 'skip' });
  assert.match(p.status('plain'), /\| x1 \| a \| 1\/1 \| running \|/, 'skip released the held slot: the queued item starts on the same settle');
  const rerun = await p.advance({ pipeline: 'plain', item: 'i2', resolve: 'retry' }); // skipped, no free slot
  assert.match(rerun, /^ok: i2 is skipped and the pool is full \(2 of 2\): it is rerun \(retry\) before the queued items as soon as a slot is free$/, 'the rerun waits with today\'s priority message');
  await p.advance({ pipeline: 'plain', item: 'i1', verdict: 'verified', agent: agentOf('plain', 'i1') }); // done: a slot frees
  assert.match(p.status('plain'), /\| i2 \| a \| 1\/1 \| running, rerun 1 \|/, 'the rerun starts ahead of the waiting items');

  await p.start({ spec: slotFile('serial', true) });
  await p.advance({ pipeline: 'serial', item: 'i1', verdict: 'failed', agent: agentOf('serial', 'i1') }); // the escalated head holds its serial slot
  assert.match(await p.advance({ pipeline: 'serial', item: 'i1', resolve: 'retry' }), /head of the queue/, 'the serial retry needs no slot either: back at the head of the line');
  assert.match(p.status('serial'), /i1 .*in line/, 'back in line, its place kept');
});
