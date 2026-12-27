// The snapshot of a freshly connected UI is one state batch: the current agents with their live state, the current
// panels, the pending asks and proposals. No log line rides in it (the chat tail is the client's own bounded log
// fetch), so a switch never transfers the history. Fake SDK, no API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'jarvis-state-batch-test-'));
process.env.XDG_DATA_HOME = home; // read when agents.ts loads
const { createWorkspace } = await import('../../src/agents/agents.ts');

test('the batch carries the agents and their state, never a log line', () => {
  const id = 'w-batch';
  mkdirSync(join(home, 'jarvis', 'workspaces', id), { recursive: true });
  const at = Date.now() - 60_000;
  const agent = { id: 'arbiter', name: 'Jarvis', task: '', cwd: '', status: 'idle', lastText: 'kept server-side', costUsd: 0 };
  const lines = [JSON.stringify({ type: 'spawned', at, agent }), JSON.stringify({ type: 'status', at: at + 1, agentId: 'arbiter', status: 'idle' })];
  writeFileSync(join(home, 'jarvis', 'workspaces', id, 'events.jsonl'), lines.join('\n') + '\n');
  const w = createWorkspace({ id, name: 'Batch' });
  w.receive('other', 'Other', 'hello'); // an intercom line of Jarvis's log: must stay out of the batch
  const b = JSON.parse(w.snapshot());
  assert.equal(b.type, 'state');
  assert.ok(b.pos > 0, 'the log position rides along, so live events after the batch dedupe');
  const arb = b.agents.find((a: any) => a.id === 'arbiter');
  assert.ok(arb, 'the arbiter is a plain agent entry');
  assert.equal(arb.status, 'idle');
  assert.equal(arb.since, at + 1, 'the last status event seeds the idle clock');
  assert.equal(arb.squadSeen, undefined); // server-side state never reaches the wire
  assert.equal(arb.lastText, undefined);
  for (const k of ['panels', 'asks', 'proposals']) assert.ok(Array.isArray(b[k]), `${k} is a list`);
  for (const e of [b, ...b.agents, ...b.panels, ...b.asks, ...b.proposals]) assert.doesNotMatch(JSON.stringify(e), /"type":"(text|tool|tool_done|result|compacted|routed|board|intercom)"/, 'no log line anywhere in the batch');
});

test('the batch carries when each agent last turned busy, so a hand hide from before it lifts', () => {
  const id = 'w-busy-at';
  mkdirSync(join(home, 'jarvis', 'workspaces', id), { recursive: true });
  const at = Date.now() - 60_000;
  const arb = { id: 'arbiter', name: 'Jarvis', task: '', cwd: '', status: 'idle', lastText: '', costUsd: 0 };
  const agent = { id: 'x1', name: 'x', task: '', cwd: '', status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
  const lines = [
    JSON.stringify({ type: 'spawned', at, agent: arb }),
    JSON.stringify({ type: 'spawned', at, agent }),
    JSON.stringify({ type: 'status', at: at + 1, agentId: 'arbiter', status: 'idle' }),
    JSON.stringify({ type: 'status', at: at + 2, agentId: 'x1', status: 'running' }),
    JSON.stringify({ type: 'status', at: at + 3, agentId: 'x1', status: 'idle' }),
  ];
  writeFileSync(join(home, 'jarvis', 'workspaces', id, 'events.jsonl'), lines.join('\n') + '\n');
  const w = createWorkspace({ id, name: 'BusyAt' });
  const b = JSON.parse(w.snapshot());
  const x = b.agents.find((a: any) => a.id === 'x1');
  assert.ok(x, 'the agent is in the batch');
  assert.equal(x.status, 'idle');
  assert.equal(x.since, at + 3, 'the idle stretch started at the last status event');
  assert.equal(x.busyAt, at + 2, 'the last turn into a working status rides along');
});
