// The agent log fetch is incremental: the client sends the log position it already holds, and the answer
// carries only the lines after it plus the new position. The log is append-only, so positions are stable:
// rotation only drops the RAM head (`base`), the disk file keeps everything. The client's first fetch asks
// for a bounded tail (`tail`); a `from` inside the rotated-out head is served from disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'jarvis-agent-log-test-'));
process.env.XDG_DATA_HOME = home; // read when agents.ts loads
const { createWorkspace } = await import('../../src/agents/agents.ts');

test('a fetch from the position the client holds returns only the newer lines', () => {
  const w = createWorkspace({ id: 'w-alog', name: 'Alog' });
  w.receive('other', 'Other', 'first');
  const full = JSON.parse(w.agentLog('arbiter'));
  assert.ok(full.pos > 0);
  assert.equal(full.events.filter((e: any) => e.type === 'intercom').length, 1);
  const same = JSON.parse(w.agentLog('arbiter', full.pos)); // nothing new since: no lines
  assert.equal(same.pos, full.pos);
  assert.equal(same.events.length, 0);
  w.receive('other', 'Other', 'second');
  const inc = JSON.parse(w.agentLog('arbiter', full.pos));
  assert.equal(inc.pos, full.pos + 1);
  assert.deepEqual(inc.events.map((e: any) => e.text), ['second']);
});

test('a fetch without a position returns the whole log, as before', () => {
  const w = createWorkspace({ id: 'w-alog2', name: 'Alog2' });
  w.receive('other', 'Other', 'one');
  w.receive('other', 'Other', 'two');
  const full = JSON.parse(w.agentLog('arbiter'));
  assert.deepEqual(full.events.filter((e: any) => e.type === 'intercom').map((e: any) => e.text), ['one', 'two']);
});

// A workspace whose log crossed the rotation bound: the RAM tail is capped, the disk file keeps all events,
// and positions stay `disk count` however much was rotated out.
test('rotation caps the RAM tail, the disk serves the whole log, and the tail fetch bounds the answer', () => {
  const id = 'w-rotate';
  mkdirSync(join(home, 'jarvis', 'workspaces', id), { recursive: true });
  const n = 21_000; // past HISTORY_MAX_EVENTS (20k), under the byte bound: the count bound rotates
  const lines = [JSON.stringify({ type: 'spawned', at: 1, agent: { id: 'arbiter', name: 'Jarvis', task: '', cwd: '', status: 'idle', lastText: '', costUsd: 0 } })];
  for (let i = 0; i < n; i++) lines.push(JSON.stringify({ type: 'text', at: 2 + i, agentId: 'arbiter', text: `line ${i}` }));
  writeFileSync(join(home, 'jarvis', 'workspaces', id, 'events.jsonl'), lines.join('\n') + '\n');
  const w = createWorkspace({ id, name: 'Rotate' });

  const full = JSON.parse(w.agentLog('arbiter'));
  assert.equal(full.pos, n + 2); // the seeded spawned line, every text, and the fresh spawned line boot adds for the moved arbiter home
  assert.equal(full.events.length, n); // the agent's filtered log: the texts, exactly as many as were written
  assert.equal(full.more, false);
  assert.equal(full.start, 2); // the position of the answer's first event: the first text, right after the seeded spawned line

  const tail = JSON.parse(w.agentLog('arbiter', 0, 600)); // the client's first fetch: the bounded tail
  assert.equal(tail.pos, full.pos);
  assert.equal(tail.more, true); // older events exist on the server, "earlier lines" fetches them
  assert.equal(tail.events.length, 600); // the last 600 text events: the window is the same whatever the history
  assert.equal(tail.start, tail.pos - 600); // the window's first text: live lines the client queued below this stay in front of the answer
  assert.equal(tail.events[0].text, `line ${n - 600}`);
  assert.deepEqual(tail.events.slice(-2).map((e: any) => e.text), [`line ${n - 2}`, `line ${n - 1}`]);

  const inc = JSON.parse(w.agentLog('arbiter', tail.pos)); // a delta fetch from the frontier: nothing new
  assert.equal(inc.pos, tail.pos);
  assert.equal(inc.events.length, 0);
  assert.equal(inc.start, tail.pos + 1); // an empty answer starts right after what the client holds
});
