import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, uniq, say, events, post, DATA } from '../helpers.ts';

test('agents (not Jarvis) get hard turn and budget limits', async ({ page }) => {
  const id = await createWs(page, uniq('limits'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name)!.id;
    return events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')!;
  };
  const limits = await run('limits', 'option maxTurns\noption maxBudgetUsd');
  // the finish event carries the header alone (no preview of the body); the session limits the body named show as its own text events
  const said = events(id).filter((e) => e.type === 'text' && e.agentId === limits.from).map((e) => e.text as string);
  expect(said).toContain('maxTurns=1000');
  expect(said).toContain('maxBudgetUsd=75'); // the squad limit 50 plus the 50% SDK backstop
  expect(limits.text).toBe(`[agent ${limits.from} finished, status idle, report 29 chars]`);
  expect(limits.finish).toBe(true);
  expect(await (await page.request.get(`/api/report-text?ws=${id}&from=${limits.from}&pos=0`)).json()).toEqual({ text: 'maxBudgetUsd=75' }); // the sender's latest text event, what read_agent serves
  await say(page, id, 'option maxTurns');
  await expect.poll(() => events(id).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('maxTurns=undefined'))).toBe(true);

  const hit = await run('hit', 'fail error_max_budget_usd');
  expect(hit.text).toContain('status error, report ');
  expect(hit.text).toContain('stopped by the budget limit, maxBudgetUsd $75 = the squad\'s $50 + 50%'); // the server note rides the event; the report body does not
});

test('the server parses the VERDICT of a finished agent', async ({ page }) => {
  const id = await createWs(page, uniq('verdict'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name)!.id;
    return { result: events(id).find((e) => e.type === 'result' && e.agentId === a), ev: events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')!, id: a };
  };
  for (const v of ['verified', 'partial', 'failed']) {
    const text = `VERDICT: ${v}\nall done`;
    const r = await run(`v-${v}`, `say VERDICT: ${v}\nsay all done`);
    expect(r.result.verdict).toBe(v);
    // the routed event shows the header only, no preview of the body, on every verdict: the unfold affordance rides the finish flag
    expect(r.ev.text).toBe(`[agent ${r.id} finished, VERDICT: ${v}, report ${text.length} chars]`);
    expect(r.ev.finish).toBe(true);
  }
  const none = await run('v-none', 'say all done');
  expect(none.result.verdict).toBe('none');
  expect(none.ev.text).toBe(`[agent ${none.id} finished, status idle, report 8 chars]`); // no verdict parsed: the header names the status
  expect(none.ev.finish).toBe(true);
  // a long non-green report: the event still carries the header alone, no slice of the body
  const long = `VERDICT: partial\n${'y'.repeat(600)}`;
  const r = await run('v-long', `say VERDICT: partial\nsay ${'y'.repeat(600)}`);
  expect(r.ev.text).toBe(`[agent ${r.id} finished, VERDICT: partial, report ${long.length} chars]`);
  expect(r.ev.text).not.toContain('y'.repeat(20)); // the cut is silent: nothing of the body rides the event
  // the route serves the sender's latest non-notice text event at or before the finish position (the unfold fetch)
  const pos = events(id).findIndex((e) => e.type === 'routed' && e.from === r.id && e.to === 'arbiter') + 1; // the event's own line number in the log is its position
  const route = (p: number, from = r.id) => page.request.get(`/api/report-text?ws=${id}&from=${from}&pos=${p}`).then((x) => x.json());
  expect(await route(pos)).toEqual({ text: 'y'.repeat(600) });
  expect(await route(0)).toEqual({ text: 'y'.repeat(600) }); // 0 or junk: unbounded, the sender's latest text
  expect((await page.request.get(`/api/report-text?ws=nope&from=${r.id}&pos=${pos}`)).status()).toBe(404);
  expect(await route(pos, 'nosuch')).toEqual({ text: '' }); // a sender with no text event answers an empty body, not an error
  expect(await route(1)).toEqual({ text: '' }); // before the spawn the sender said nothing
  // a text event newer than the finish position changes the unbounded answer, never the positioned one
  expect((await say(page, id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: r.id, message: 'say after the finish' })}`)).ok()).toBe(true);
  await expect.poll(() => events(id).some((e) => e.type === 'text' && e.agentId === r.id && e.text === 'after the finish')).toBe(true);
  expect(await route(pos)).toEqual({ text: 'y'.repeat(600) }); // the report the finish line names, not the newer text
  expect(await route(0)).toEqual({ text: 'after the finish' });
});

test('the route serves the report behind an anchor in the rotated-out head', async ({ page }) => {
  // Past HISTORY_MAX_EVENTS (20k) the boot replay rotates the RAM tail down to 15k (the workspace-switch.spec.ts
  // seeding pattern): the first log positions live only in the disk file, and a finish line anchored there still
  // unfolds the full report through the disk walk, the same two paths agentLog serves.
  test.setTimeout(90_000);
  const id = await createWs(page, uniq('rotrep'));
  const first = events(id).length + 1; // the log position of the first seeded line
  expect((await post(page, '/api/workspaces/archive', { ws: id })).ok()).toBe(true);
  const n = 20_100;
  const lines: string[] = [];
  for (let i = 0; i < n; i++) lines.push(JSON.stringify({ type: 'text', at: 1 + i, agentId: 'reviewer', text: `rot report ${i}` }));
  appendFileSync(join(DATA, 'archive', id, 'events.jsonl'), lines.join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id })).ok()).toBe(true);
  const route = (p: number) => page.request.get(`/api/report-text?ws=${id}&from=reviewer&pos=${p}`).then((x) => x.json());
  const anchor = first + 3_999; // well below the rotation base: a disk-only answer
  expect(await route(anchor)).toEqual({ text: 'rot report 3999' });
  expect(await route(first)).toEqual({ text: 'rot report 0' }); // the sender's first text, the deep end of the disk head
  expect(await route(0)).toEqual({ text: `rot report ${n - 1}` }); // unbounded: the RAM tail answers the sender's latest text
});

test('live background work: a turn with a reply reports at once, a turn without one waits for the wake', async ({ page }) => {
  const id = await createWs(page, uniq('bgfin'));
  // A real reply routes its finish even while the live background task holds (a logist that permanently runs a
  // background process, a browser, still reports every turn).
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'bgchat', task: 'bg npm test\nsay waiting' })}`)).ok()).toBe(true);
  const chatOf = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'bgchat')?.agent;
  await expect.poll(() => chatOf()?.id).toBeTruthy();
  const chat = chatOf()!.id;
  await expect.poll(() => events(id).filter((e) => e.type === 'routed' && e.from === chat && e.to === 'arbiter').length, { timeout: 15_000 }).toBe(1);
  const chatEv = events(id).find((e) => e.type === 'routed' && e.from === chat)!;
  expect(chatEv.text).toBe(`[agent ${chat} finished, status parked, report 7 chars]`); // header only: the body waits behind the unfold; the live task parks the agent
  expect(chatEv.finish).toBe(true);

  // No reply text: the work is parked in the background, so no finish message now; bgwake completes the task 2 s later and runs the wake turn.
  const task = 'bg npm test\nbgwake 2000 say VERDICT: verified\\nsay all done';
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'bgfin', task })}`)).ok()).toBe(true);
  const agentOf = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'bgfin')?.agent;
  await expect.poll(() => agentOf()?.id).toBeTruthy();
  const a = agentOf()!.id;
  const results = () => events(id).filter((e) => e.type === 'result' && e.agentId === a);
  const routed = () => events(id).filter((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter');
  // The parked turn: parked on the live task, and no finish message (the parked status and the would-be report are emitted together).
  await expect.poll(() => results().length, { timeout: 15_000 }).toBe(1);
  await expect.poll(() => events(id).filter((e) => e.type === 'status' && e.agentId === a).at(-1)?.status, { timeout: 15_000 }).toBe('parked');
  expect(events(id).some((e) => e.type === 'status' && e.agentId === a && e.status === 'idle')).toBe(false); // never idle while the task is live
  expect(routed()).toHaveLength(0);
  // The task completes, the wake turn ends with nothing pending: exactly one finish message, the real one.
  await expect.poll(() => routed().length, { timeout: 15_000 }).toBe(1);
  expect(routed()[0].text).toBe(`[agent ${a} finished, VERDICT: verified, report 26 chars]`);
  expect(routed()[0].finish).toBe(true); // a green report carries the flag too: its unfold is the only read of the body
  expect(results()).toHaveLength(2);
  expect(routed().some((e) => (e.text as string).includes('parked'))).toBe(false); // the parked turn itself reported nothing
  expect(events(id).filter((e) => e.type === 'status' && e.agentId === a).at(-1)?.status).toBe('idle'); // the wake turn's end left nothing live
});
