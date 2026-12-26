// The background-run wake path: an agent starts a command with run_in_background, parks, the trailing
// system task_notification (a frame the pump knows no branch for) is dropped without a crash and the
// wake turn it causes runs like the `later` one: follow-up turn, BashOutput call and report all land.
import { test, expect, say, events, createWs, open, uniq } from '../helpers.ts';

test('a parked agent survives the task_notification wake: the follow-up turn, its BashOutput call and the report all land', async ({ page }) => {
  const name = uniq('bgw'), ws = await createWs(page, name);
  await open(page, name);
  // The helper's first turn starts the background task and parks; bgwake arms the notification and the
  // follow-up script (the \n is the fake's line separator inside a bgwake argument, as with later).
  const task = ['bg npm test', 'bgwake 300 bashoutput bg-1\\nsay background output read'].join('\n');
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'helper', task })}`)).ok()).toBe(true);
  const spawned = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent;
  await expect.poll(() => spawned()?.id).toBeTruthy();
  const id = spawned()!.id;

  // The background call returns at once: the tool_done wall time is small, like any instant call.
  const bgTool = () => events(ws).find((e) => e.type === 'tool' && e.agentId === id && (e.input as { run_in_background?: boolean })?.run_in_background === true);
  await expect.poll(() => bgTool()?.toolUseId).toBeTruthy();
  const bgDone = () => events(ws).find((e) => e.type === 'tool_done' && e.toolUseId === bgTool()!.toolUseId);
  await expect.poll(() => bgDone()?.ms, { timeout: 15_000 }).toBeDefined();
  expect(bgDone()!.ms).toBeLessThan(2000); // no fake tool delay is set: the call is instant

  // The first turn's result parks the agent; nothing else is sent to it.
  const statuses = () => events(ws).filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status);
  await expect.poll(() => statuses().includes('idle'), { timeout: 15_000 }).toBe(true);

  // The notification wakes the parked agent: a second turn runs with no push (a wake turn sets no running
  // status, only a sent message does), and its follow-up result lands in the log.
  const results = () => events(ws).filter((e) => e.type === 'result' && e.agentId === id);
  await expect.poll(() => results().length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(results().at(-1)!.text).toContain('background output read');

  // The wake turn's BashOutput call is recorded like any tool call, with its own small wall time.
  const outTool = () => events(ws).find((e) => e.type === 'tool' && e.agentId === id && e.name === 'BashOutput');
  await expect.poll(() => outTool()?.toolUseId).toBeTruthy();
  const outDone = events(ws).find((e) => e.type === 'tool_done' && e.toolUseId === outTool()!.toolUseId);
  expect(outDone).toBeTruthy();
  expect(outDone!.ms).toBeLessThan(2000);

  // The wake turn's report reaches the arbiter (the helpers fail the test on any page or console error,
  // so the dropped task_notification frame caused no crash and no unhandled frame error). The finish
  // event carries the header only; the report body reads through the unfold route.
  await expect.poll(() => events(ws).filter((e) => e.type === 'routed' && e.from === id).some((e) => e.finish === true), { timeout: 15_000 }).toBe(true);
  expect((await (await page.request.get(`/api/report-text?ws=${ws}&from=${id}&pos=0`)).json()).text).toContain('background output read');
});
