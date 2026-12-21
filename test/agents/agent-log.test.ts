// The agent log fetch is incremental: the client sends the log position it already holds, and the answer
// carries only the lines after it plus the new position. The history is append-only, so indices are stable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-agent-log-test-')); // read when agents.ts loads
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
