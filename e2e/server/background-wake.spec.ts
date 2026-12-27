// The background-run wake path: an agent starts a command with run_in_background, parks, the trailing
// system task_notification (a frame the pump knows no branch for) is dropped without a crash and the
// wake turn it causes runs like the `later` one: follow-up turn, BashOutput call and report all land.
// The status follows the same arc: the parked turn ends as parked (the live task keeps the agent in the
// working list), the wake turn runs as running with no message sent, and only the last turn end is idle.
import { test, expect, say, events, createWs, open, uniq } from '../helpers.ts';

test('a parked agent survives the task_notification wake: the follow-up turn, its BashOutput call and the report all land', async ({ page }) => {
  const name = uniq('bgw'), ws = await createWs(page, name);
  await open(page, name);
  // The helper's first turn starts the background task and parks; bgwake arms the notification and the
  // follow-up script (the \n is the fake's line separator inside a bgwake argument, as with later).
  // The 4 s arm leaves a stable window for the parked-style assertions below before the wake turn runs.
  const task = ['bg npm test', 'bgwake 4000 bashoutput bg-1\\nsay background output read'].join('\n');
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

  // The first turn's result parks the agent on its live background task: parked, never idle, and nothing
  // else is sent to it.
  const statuses = () => events(ws).filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status);
  await expect.poll(() => statuses().at(-1), { timeout: 15_000 }).toBe('parked');

  // The Q22-E parked look on the live node: the ring carries the full running cyan but dashed 4 4 and
  // static, no breathe and none of the amber blink of a waiting agent; the sub caption stays solid cyan.
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(node).toHaveClass(/\bparked\b/);
  const style = await node.evaluate((el) => {
    const s = getComputedStyle(el.querySelector('.ring')!);
    return { stroke: s.stroke, dash: s.strokeDasharray.split(',').map((x) => parseFloat(x)), anim: s.animationName, sub: getComputedStyle(el.querySelector('.sub')!).fill };
  });
  expect(style.stroke).toBe('rgb(79, 216, 255)'); // var(--cyan), the work family
  expect(style.dash).toEqual([4, 4]); // the dashed ring, the parked device
  expect(style.anim).toBe('none'); // static: no breathe, no blink
  expect(style.sub).toBe('rgb(79, 216, 255)'); // the caption keeps the solid cyan

  // The working list keeps it: even a busy stretch aged past the idle-hide line leaves a parked agent in
  // the bright orbit, not the gray pool of the long-idle (the idle->parked flips carry an old `at`, like
  // the hidden-agents spec's stopOld, so only the status keeps the node fresh).
  const inWorkingList = await page.evaluate((k) => {
    const old = Date.now() - 20 * 60 * 1000;
    (window as any).handlers.status({ agentId: k, status: 'idle', at: old });
    (window as any).handlers.status({ agentId: k, status: 'parked', at: old });
    const a = (window as any).agents.get(k);
    return { status: a.agent.status, gray: a.g.classList.contains('gray') };
  }, id);
  expect(inWorkingList).toEqual({ status: 'parked', gray: false });

  // The notification wakes the parked agent: a second turn runs with no push and sets running itself, and
  // its follow-up result lands in the log.
  const results = () => events(ws).filter((e) => e.type === 'result' && e.agentId === id);
  await expect.poll(() => results().length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(results().at(-1)!.text).toContain('background output read');
  const afterWait = statuses().slice(statuses().indexOf('parked') + 1);
  expect(afterWait).toContain('running'); // the wake turn is a real turn: no message was sent, running came from the turn itself
  await expect.poll(() => statuses().at(-1)).toBe('idle'); // its end left nothing live (the status event trails the result)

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
