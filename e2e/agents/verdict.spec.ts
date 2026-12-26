import { test, expect, createWs, uniq, say, events } from '../helpers.ts';

test('agents (not Jarvis) get hard turn and budget limits', async ({ page }) => {
  const id = await createWs(page, uniq('limits'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name).id;
    return events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')?.text as string;
  };
  const limits = await run('limits', 'option maxTurns\noption maxBudgetUsd');
  expect(limits).toContain('maxTurns=1000');
  expect(limits).toContain('maxBudgetUsd=75'); // the squad limit 50 plus the 50% SDK backstop
  await say(page, id, 'option maxTurns');
  await expect.poll(() => events(id).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('maxTurns=undefined'))).toBe(true);

  const hit = await run('hit', 'fail error_max_budget_usd');
  expect(hit).toContain('status error, report ');
  expect(hit).toContain('stopped by the budget limit, maxBudgetUsd $75 = the squad\'s $50 + 50%');
});

test('the server parses the VERDICT of a finished agent', async ({ page }) => {
  const id = await createWs(page, uniq('verdict'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name).id;
    return { result: events(id).find((e) => e.type === 'result' && e.agentId === a), report: events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')?.text as string, id: a };
  };
  for (const v of ['verified', 'partial', 'failed']) {
    const text = `VERDICT: ${v}\nall done`;
    const r = await run(`v-${v}`, `say VERDICT: ${v}\nsay all done`);
    expect(r.result.verdict).toBe(v);
    // green: only the header line, no body and no note; non-green: the header plus the preview (the whole short report)
    expect(r.report).toBe(`[agent ${r.id} finished, VERDICT: ${v}, report ${text.length} chars]${v === 'verified' ? '' : `\n${text}`}`);
  }
  const none = await run('v-none', 'say all done');
  expect(none.result.verdict).toBe('none');
  expect(none.report).toBe(`[agent ${none.id} finished, status idle, report 8 chars]\nall done`); // no verdict parsed: the header names the status
  // a long non-green report carries only the first 500 chars as a preview, with no truncation marker
  const long = `VERDICT: partial\n${'y'.repeat(600)}`;
  const r = await run('v-long', `say VERDICT: partial\nsay ${'y'.repeat(600)}`);
  expect(r.report).toBe(`[agent ${r.id} finished, VERDICT: partial, report ${long.length} chars]\n${long.slice(0, 500)}`);
  expect(r.report).not.toContain('y'.repeat(484)); // the cut is silent: the header's "report N chars" names the full size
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
  expect(events(id).find((e) => e.type === 'routed' && e.from === chat)!.text).toBe(`[agent ${chat} finished, status idle, report 7 chars]\nwaiting`);

  // No reply text: the work is parked in the background, so no finish message now; bgwake completes the task 2 s later and runs the wake turn.
  const task = 'bg npm test\nbgwake 2000 say VERDICT: verified\\nsay all done';
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'bgfin', task })}`)).ok()).toBe(true);
  const agentOf = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'bgfin')?.agent;
  await expect.poll(() => agentOf()?.id).toBeTruthy();
  const a = agentOf()!.id;
  const results = () => events(id).filter((e) => e.type === 'result' && e.agentId === a);
  const routed = () => events(id).filter((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter');
  // The parked turn: idle, but no finish message (the idle status and the would-be report are emitted together).
  await expect.poll(() => results().length, { timeout: 15_000 }).toBe(1);
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === a && e.status === 'idle'), { timeout: 15_000 }).toBe(true);
  expect(routed()).toHaveLength(0);
  // The task completes, the wake turn ends with nothing pending: exactly one finish message, the real one.
  await expect.poll(() => routed().length, { timeout: 15_000 }).toBe(1);
  expect(routed()[0].text).toBe(`[agent ${a} finished, VERDICT: verified, report 26 chars]`);
  expect(results()).toHaveLength(2);
  expect(routed().some((e) => (e.text as string).includes('waiting'))).toBe(false); // the parked turn itself reported nothing
});
