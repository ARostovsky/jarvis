// The board log filter: a removed note and an "all" note past its 2h window leave no line in any agent's log fetch
// (`agentLog`), while a fresh "all" note and a note addressed to a specific agent stay at any age. The state batch
// never carries log lines (the chat tail comes from the log fetch), so no board line can reach a fresh UI through it.
// The `board_removed` events stay in the log for audit. Fake SDK, no API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-board-log-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const restart = (id: string) => (workspaces.clear(), loadWorkspaces(), workspaces.get(id)!);
// The board lines one agent's log fetch serves, and the state batch carrying no board line at all.
const fetched = async (w: ReturnType<typeof addWorkspace>, id: string) => (JSON.parse(await w.agentLog(id)).events as any[]).filter((e) => e.type === 'board').map((e) => e.text);
const batchHasBoard = (w: ReturnType<typeof addWorkspace>) => w.snapshot().includes('"type":"board"');

test('a removed note leaves no line in any agent log fetch or the snapshot, across partial removals and a restart', async () => {
  const w = addWorkspace('bl remove'), id = w.meta.id;
  w.postNote('user', ['all'], 'one'); // #1
  w.postNote('user', ['all'], 'two'); // #2
  w.postNote('user', [ARBITER], 'direct'); // #3
  w.removeNotes([1]); // two board_removed events, one number each: the set is rebuilt from both
  w.removeNotes([2]);
  assert.deepEqual(await fetched(w, ARBITER), ['direct']);
  assert.deepEqual(await fetched(w, 'agent-that-never-existed'), []); // "all" lines used to reach every fetch
  assert.equal(batchHasBoard(w), false);
  assert.ok(log(id).filter((e) => e.type === 'board_removed').length === 2, 'the removals stay in the log for audit');
  const w2 = restart(id);
  assert.deepEqual(await fetched(w2, ARBITER), ['direct'], 'the rebuilt set drops both removed numbers');
  assert.equal(batchHasBoard(w2), false);
});

test('an "all" note past its window leaves no line; a fresh one and an aged direct note stay', async () => {
  const w = addWorkspace('bl ttl'), id = w.meta.id;
  w.postNote('user', ['all'], 'stale for all');
  w.postNote('user', [ARBITER], 'stale direct');
  w.postNote('user', ['all'], 'pre-feature note');
  const file = join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl');
  // Ages one all note past the window, one direct note just as old, and strips `at` from the third, as a log written before the feature looks.
  const age = (e: any) => {
    if (e.type !== 'board') return e;
    if (e.text === 'stale for all' || e.text === 'stale direct') return { ...e, at: Date.now() - 25 * 60 * 60 * 1000 };
    if (e.text === 'pre-feature note') { const { at, ...rest } = e; return rest; }
    return e;
  };
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.stringify(age(JSON.parse(l)))).join('\n') + '\n');

  const w2 = restart(id);
  w2.postNote('user', ['all'], 'fresh for all');
  assert.deepEqual(await fetched(w2, ARBITER), ['stale direct', 'fresh for all']);
  assert.deepEqual(await fetched(w2, 'agent-that-never-existed'), ['fresh for all']);
  assert.equal(batchHasBoard(w2), false);
});

test('a note posted after a removal gets a number above the removed ones, so the filter keeps it', async () => {
  const w = addWorkspace('bl reuse'), id = w.meta.id;
  w.postNote('user', ['all'], 'one'); // #1
  w.removeNotes([1]); // the board is empty and nothing was seen: without topping the removed numbers the next note would reuse #1
  w.postNote('user', ['all'], 'two');
  assert.equal(log(id).find((e) => e.type === 'board' && e.text === 'two').n, 2);
  assert.deepEqual(await fetched(w, 'agent-that-never-existed'), ['two']);
  const w2 = restart(id); // the rebuilt set keeps the rule across a restart
  assert.deepEqual(await fetched(w2, 'agent-that-never-existed'), ['two']);
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
