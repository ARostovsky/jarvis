// Notes addressed to "all" are delivered only within 2h of posting; notes to a specific agent never expire.
// The log is aged by rewriting `at` in events.jsonl, then the workspace is restarted so `restore()` replays it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-board-ttl-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const idle = async (...ws: ReturnType<typeof addWorkspace>[]) => { for (let i = 0; i < 200 && ws.some((w) => w.summary().running); i++) await new Promise((r) => setTimeout(r, 50)); };

test('a note to all older than a day is not delivered; a direct note and a fresh all note still are', async () => {
  const w = addWorkspace('bt');
  w.postNote('user', ['all'], 'stale for all');
  w.postNote('user', [ARBITER], 'stale direct');
  w.postNote('user', ['all'], 'pre-feature note');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  // Ages one all note past the window and strips `at` from the other, as a log written before the feature looks.
  const age = (e: any) => {
    if (e.type !== 'board') return e;
    if (e.text === 'stale for all') return { ...e, at: Date.now() - 25 * 60 * 60 * 1000 };
    if (e.text === 'pre-feature note') { const { at, ...rest } = e; return rest; }
    return e;
  };
  writeFileSync(log, readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.stringify(age(JSON.parse(l)))).join('\n') + '\n');

  workspaces.clear();
  loadWorkspaces();
  const w2 = workspaces.get(w.meta.id)!;
  w2.postNote('user', ['all'], 'fresh for all');
  await w2.tellArbiter('echo'); // the send is chained: only a resolved send has delivered the board notes, and idle() would see no running turn before that
  await idle(w2);
  const texts = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string);
  const echo = texts.find((t) => t.includes('echo')) ?? '';
  assert.ok(echo.includes('- from user: stale direct'), echo); // direct never expires
  assert.ok(echo.includes('- from user: fresh for all'), echo); // fresh all still delivered
  assert.ok(!echo.includes('stale for all'), echo); // the aged all note is filtered out
  assert.ok(!echo.includes('pre-feature note'), echo); // a note without a timestamp reads as expired
  // Ends the process because the fake session keeps it alive.
  process.exit(0);
});
