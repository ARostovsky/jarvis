// Q22-E: parked agents (a turn ended while the session's own background commands are still alive) wear
// their own calm device, the full cyan of work on a dashed 4 4 static ring, and the tab strip shows the
// hollow cyan bead; an agent waiting on an ask keeps the amber blink. Stopping a parked agent stays
// clean: it turns stopped at once and the bead leaves with it.
import { test, expect, say, events, createWs, open, tab, uniq, post } from '../helpers.ts';

test('a parked agent shows the cyan dashed static ring and the hollow tab bead; an ask-waiting agent keeps the amber blink', async ({ page }) => {
  const name = uniq('pstyle'), id = await createWs(page, name);
  await open(page, name);
  // sleeper parks: its turn ends with a live background command and no wake is armed. asker blocks on a
  // real permission ask, the one state parked must never borrow the costume of.
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'sleeper', task: 'bg npm test' })}`)).ok()).toBe(true);
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'asker', task: 'perm Bash {"command":"ls"}' })}`)).ok()).toBe(true);
  const agentOf = (n: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === n)?.agent;
  await expect.poll(() => agentOf('asker')?.id).toBeTruthy();
  const sleeper = agentOf('sleeper')!, asker = agentOf('asker')!;
  const statusOf = (a: string) => events(id).filter((e) => e.type === 'status' && e.agentId === a).at(-1)?.status;
  await expect.poll(() => statusOf(sleeper.id), { timeout: 15_000 }).toBe('parked');
  await expect.poll(() => statusOf(asker.id), { timeout: 15_000 }).toBe('waiting');

  const node = (n: string) => page.locator('#nodes .node', { hasText: n });
  const parkedNode = node('sleeper'), waitingNode = node('asker');
  await expect(parkedNode).toHaveClass(/\bparked\b/);
  await expect(waitingNode).toHaveClass(/\bwaiting\b/);
  const ringOf = (n: string) => node(n).first().evaluate((el) => {
    const s = getComputedStyle(el.querySelector('.ring')!);
    return { stroke: s.stroke, dash: s.strokeDasharray.split(',').map((x) => parseFloat(x)), anim: s.animationName };
  });
  // parked: the full cyan of running, but dashed 4 4 and still, none of the waiting alarm
  const parkedRing = await ringOf('sleeper');
  expect(parkedRing.stroke).toBe('rgb(79, 216, 255)');
  expect(parkedRing.dash).toEqual([4, 4]);
  expect(parkedRing.anim).toBe('none');
  expect(await parkedNode.first().evaluate((el) => getComputedStyle(el.querySelector('.sub')!).fill)).toBe('rgb(79, 216, 255)'); // the caption keeps the solid cyan
  // waiting: the amber blink stays the ask's own costume
  const waitingRing = await ringOf('asker');
  expect(waitingRing.stroke).toBe('rgb(240, 180, 90)');
  expect(waitingRing.anim).toBe('blink');

  // the tab strip: the hollow cyan bead of the parked count beside the blinking amber ask dot, no run dot
  const t = tab(page, name);
  const dot = (cls: string) => t.locator(`.dot.${cls}`);
  await expect(dot('park')).toHaveCount(1);
  await expect(dot('wait')).toHaveCount(1);
  await expect(dot('run')).toHaveCount(0);
  await expect(dot('park')).toHaveAttribute('title', '1 parked on background work');
  const bead = await dot('park').evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, w: s.borderTopWidth, c: s.borderTopColor, anim: s.animationName }; });
  expect(bead).toEqual({ bg: 'rgba(0, 0, 0, 0)', w: '2px', c: 'rgb(79, 216, 255)', anim: 'none' });

  // the stopped-parked edge: a stop kills the parked session at once, the node turns stopped and the bead leaves
  expect((await post(page, '/api/stop', { ws: id, id: sleeper.id })).ok()).toBe(true);
  await expect.poll(() => statusOf(sleeper.id), { timeout: 10_000 }).toBe('stopped');
  await expect(parkedNode).toHaveClass(/\bstopped\b/);
  await expect.poll(() => dot('park').count()).toBe(0);
  await expect(dot('wait')).toHaveCount(1); // the asker still waits, its bead keeps blinking
});
