import { test, expect, createWs, open, uniq, say, post, events } from '../helpers.ts';

const call = (to: string[], text: string) => `tool mcp__jarvis__board_post ${JSON.stringify({ to, text })}`;
const boards = (id: string) => events(id).filter((e) => e.type === 'board').map((e) => `${e.from}:${e.to}:${e.text}`);
const arbiterTexts = (id: string) => events(id).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);

test('an agent re-posting its last note before it is read sends it once; after delivery and from the user a repeat is posted', async ({ page }) => {
  const name = uniq('dedupe');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"sleep 30000"}');
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'helper')).toBe(true);
  const helper = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;

  // Unread repeat: dropped, and the tool reply names the first note.
  await say(page, id, call(['helper'], 'still blocked'), call(['helper'], 'still blocked'), 'result');
  await expect.poll(() => arbiterTexts(id).some((t) => /^not sent: .*#1$/.test(t))).toBe(true);
  expect(boards(id)).toEqual([`arbiter:${helper}:still blocked`]);

  // The helper receives the note with its next message; the same text is then a new note.
  await say(page, id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: helper, message: 'ping' })}`);
  await expect.poll(() => events(id).some((e) => e.type === 'board_seen' && e.agentId === helper)).toBe(true);
  await say(page, id, call(['helper'], 'still blocked'));
  await expect.poll(() => boards(id).length).toBe(2);

  // The user may repeat on purpose.
  expect((await post(page, '/api/board', { ws: id, to: ['all'], text: 'same' })).ok()).toBe(true);
  expect((await post(page, '/api/board', { ws: id, to: ['all'], text: 'same' })).ok()).toBe(true);
  expect(boards(id).filter((b) => b === 'user:all:same')).toHaveLength(2);
});

test('a fresh note to all carries its posting time in the log and reaches an agent that has read nothing yet', async ({ page }) => {
  const name = uniq('ttl');
  const id = await createWs(page, name);
  await open(page, name);
  const before = Date.now();
  expect((await post(page, '/api/board', { ws: id, to: ['all'], text: 'fresh for all' })).ok()).toBe(true);
  const note = events(id).find((e) => e.type === 'board' && e.text === 'fresh for all');
  expect(note.at).toBeGreaterThanOrEqual(before); // the persisted copy keeps the posting time the 2h delivery window reads
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"reader","task":"sleep 30000"}');
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'reader')).toBe(true);
  const reader = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'reader').agent.id;
  await say(page, id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: reader, message: 'ping' })}`);
  await expect.poll(() => events(id).some((e) => e.type === 'board_seen' && e.agentId === reader)).toBe(true);
});

test('board_remove clears notes for every recipient and reports unknown ids', async ({ page }) => {
  const name = uniq('remove');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say hi"}');
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'helper')).toBe(true);
  const helper = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;
  const helperTexts = () => events(id).filter((e) => e.type === 'text' && e.agentId === helper).map((e) => e.text as string);
  const send = `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: helper, message: 'echo' })}`;

  // One of two notes is removed; the unknown id is reported, the rest still removed, the removal is logged.
  await say(page, id, call([helper], 'one'), call([helper], 'two'), 'tool mcp__jarvis__board_remove {"ids":[2,99]}', 'result');
  await expect.poll(() => events(id).filter((e) => e.type === 'board_removed').length).toBe(1);
  expect(events(id).find((e) => e.type === 'board_removed')!.ns).toEqual([2]);
  await expect.poll(() => arbiterTexts(id).some((t) => t.includes('unknown (not on the board): #99'))).toBe(true);

  // The helper receives the surviving note with its next message, never the removed one.
  await say(page, id, send);
  await expect.poll(() => helperTexts().some((t) => t.includes('- from arbiter: one'))).toBe(true);
  expect(helperTexts().some((t) => t.includes('two'))).toBe(false);

  // "all" clears the whole board, also before a recipient has read it: the next echo carries no note.
  await say(page, id, call([helper], 'three'), 'tool mcp__jarvis__board_remove {"ids":["all"]}', 'result');
  await expect.poll(() => events(id).filter((e) => e.type === 'board_removed').length).toBe(2);
  await say(page, id, send);
  await expect.poll(() => helperTexts().filter((t) => t === 'echo').length).toBe(1);
  expect(helperTexts().some((t) => t.includes('three'))).toBe(false);
});

test('a removed note leaves no line in the log a fresh agent fetches; an addressed note still reaches it', async ({ page }) => {
  const name = uniq('logfilter');
  const id = await createWs(page, name);
  await open(page, name);
  const fetch = (agentId: string) => page.request.get(`/api/agent-log?ws=${id}&id=${agentId}`).then((r) => r.json());
  const boardTexts = async (agentId: string) => (await fetch(agentId)).events.filter((e: any) => e.type === 'board').map((e: any) => e.text);

  // Post to all, then remove it: the board_removed event rides the log, but no fresh agent may see the line.
  await say(page, id, call(['all'], 'gone soon'), 'tool mcp__jarvis__board_remove {"ids":[1]}', 'result');
  await expect.poll(() => events(id).some((e) => e.type === 'board_removed')).toBe(true);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"reader","task":"sleep 30000"}');
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'reader')).toBe(true);
  const reader = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'reader').agent.id;
  expect(await boardTexts(reader)).toEqual([]);

  // A note addressed to the reader stays in its fetch: only removed (and expired "all") notes are filtered.
  expect((await post(page, '/api/board', { ws: id, to: [reader], text: 'kept for you' })).ok()).toBe(true);
  expect(await boardTexts(reader)).toEqual(['kept for you']);
});
