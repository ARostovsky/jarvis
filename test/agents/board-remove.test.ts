// board_remove: the arbiter clears notes off the board for every recipient, the removal rides the log and survives
// a restart, unknown numbers are reported while the rest are still removed, and no removed number is reused below a
// recipient's seen mark. Fake SDK, no API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-board-remove-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const texts = (id: string) => log(id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string);
const until = async (f: () => boolean, n = 200) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
const settled = (id: string, before: number) => until(() => log(id).slice(before).some((e) => e.type === 'result' && e.agentId === ARBITER));
const idle = async (...ws: ReturnType<typeof addWorkspace>[]) => { for (let i = 0; i < 200 && ws.some((w) => w.summary().running); i++) await new Promise((r) => setTimeout(r, 50)); };
const restart = (id: string) => (workspaces.clear(), loadWorkspaces(), workspaces.get(id)!);
const noteN = (id: string, text: string) => log(id).find((e) => e.type === 'board' && e.text === text)?.n;

test('removeNotes drops a note for every recipient, reports unknown ids, and the removal survives a restart', async () => {
  const w = addWorkspace('br storage'), id = w.meta.id;
  w.postNote('user', ['all'], 'one'); // #1
  w.postNote('user', [ARBITER], 'two'); // #2
  w.postNote('user', ['all'], 'three'); // #3
  assert.deepEqual(w.removeNotes([2, 99]), { removed: [2], unknown: [99] }, 'the unknown id is reported, the rest still removed');
  assert.deepEqual(log(id).filter((e) => e.type === 'board_removed').map((e) => e.ns), [[2]]);
  const w2 = restart(id);
  w2.postNote('user', ['all'], 'four'); // the numbers of removed notes stay used up
  assert.equal(noteN(id, 'four'), 4);
  await w2.tellArbiter('echo'); // the send is chained: only a resolved send has delivered the board notes
  await idle(w2);
  const echo = texts(id).find((t) => t.includes('echo')) ?? '';
  assert.ok(echo.includes('- from user: one') && echo.includes('- from user: three') && echo.includes('- from user: four'), echo);
  assert.ok(!echo.includes('two'), echo); // gone for the recipient it was addressed to, also across the restart
});

test('removing all does not let the next note reuse a number the arbiter has already seen', async () => {
  const w = addWorkspace('br all'), id = w.meta.id;
  w.postNote('user', [ARBITER], 'first'); // #1
  await w.tellArbiter('echo'); // delivers #1 and marks it seen (boardSeen: 1)
  await idle(w);
  assert.deepEqual(w.removeNotes('all'), { removed: [1], unknown: [] });
  w.postNote('user', [ARBITER], 'after');
  assert.equal(noteN(id, 'after'), 2, 'a reused #1 would read as already seen and never be delivered');
  const w2 = restart(id);
  await w2.tellArbiter('echo');
  await idle(w2);
  assert.ok((texts(id).at(-1) ?? '').includes('after'), 'the note after a full clear still reaches the arbiter');
});

test('board_remove is an arbiter-only tool; the tool result names removed and unknown ids', async () => {
  const w = addWorkspace('br tool'), id = w.meta.id;
  w.postNote('user', ['all'], 'note one');
  w.postNote('user', ['all'], 'note two');
  w.postNote('user', ['all'], 'note three');
  let n = log(id).length;
  w.tellArbiter('option allowedTools\ntool mcp__jarvis__board_remove {"ids":[2,99]}\nresult');
  await settled(id, n);
  const said = log(id).slice(n).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string).join('\n');
  assert.ok(said.includes('mcp__jarvis__board_remove'), 'the arbiter allow list carries the tool');
  assert.ok(said.includes('removed #2'), said);
  assert.ok(said.includes('unknown') && said.includes('#99'), said);
  assert.deepEqual(log(id).filter((e) => e.type === 'board_removed').map((e) => e.ns), [[2]]);
  n = log(id).length;
  w.tellArbiter('tool mcp__jarvis__spawn_agent {"name":"sub","task":"option allowedTools"}\nresult');
  await settled(id, n);
  await until(() => log(id).some((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)));
  const sub = log(id).find((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)).text as string;
  assert.ok(!sub.includes('mcp__jarvis__board_remove'), 'a plain agent does not get the tool');
  assert.ok(sub.includes('mcp__jarvis__board_post'), sub); // its board tools are all still there
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
