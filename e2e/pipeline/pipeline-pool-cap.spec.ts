import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';

// The pool is a hard cap on running items in every start path: a resolve of an escalated item at or above the
// lowered pool answers the escalation as a skip, waits as a rerun and starts before the fresh items when a slot
// frees, and a lowered pool starts nothing new and refills no freed slot over the new cap.
const SPEC = (name: string, pool: number, items: string) => `pipeline: ${name}
version: 2
source: {kind: list, items: [${items}]}
goal: {done: all}
pool: ${pool}
escalate: {open_escalations: 3}
start: a
steps:
  a:
    agent: {name: ${name}w, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: finish {{item.id}}
    on: {verified: done}
`;
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string | undefined;
const runs = (ws: string, pid: string) => events(ws).filter((e) => e.type === 'spawned' && (e.agent.name === `${pid}w` || e.agent.name === 'wb')).length;
const row = (page: Page, pid: string, item: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"] li.pi[data-item="${item}"]`);

test.afterEach(({ page }) => archivePolling(page));

test('a resolve of an escalated item at the lowered cap is answered as a skip, waits as a rerun and starts before the fresh items', async ({ page }) => {
  const name = uniq('ppc'), ws = await createWs(page, name), pid = 'ppc' + name.slice(3, 9);
  const file = join(tmp('pipePC'), 'q.yaml');
  writeFileSync(file, SPEC(pid, 3, '{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}, {id: i4, title: Four}'));
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: file })).toContain(`started ${pid}`);
  const one = agentOf(ws, 'i1')!, two = agentOf(ws, 'i2')!, three = agentOf(ws, 'i3')!;
  await expect.poll(() => runs(ws, pid)).toBe(3); // the pool is full: i1 to i3 run, i4 stays out
  expect(agentOf(ws, 'i4')).toBeFalsy();
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === three)).toBe(true); // idle: it may be parked
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'failed', agent: one })).toContain('ESCALATE');
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'failed', agent: two })).toContain('ESCALATE');
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0, escalated 2/); // both escalated items hold their slots, i4 stays out
  expect(await call('pipeline_pool', { pid, pool: 1 })).toContain(`pool of ${pid} set to 1`); // lowered to the running items: the cap
  const atCap = runs(ws, pid);
  // the resolve is refused at the cap: the escalation is answered as a skip and the rerun waits, no new run starts
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', resolve: 'retry' })).toContain('i1 is skipped and the pool is full (1 of 1): it is rerun (retry) before the queued items as soon as a slot is free');
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i2', resolve: 'step:b' })).toContain('i2 is skipped and the pool is full (1 of 1): it is rerun (step:b) before the queued items as soon as a slot is free');
  expect(runs(ws, pid)).toBe(atCap); // nothing starts above the cap
  const log = events(ws);
  for (const [item, resolve] of [['i1', 'retry'], ['i2', 'step:b']] as const) {
    const skipped = log.findIndex((e) => e.type === 'pipeline_moved' && e.item === item && e.to === 'skip');
    const queuedRerun = log.findIndex((e) => e.type === 'pipeline_rerun_queued' && e.item === item && e.resolve === resolve);
    expect(skipped).toBeGreaterThanOrEqual(0); // the escalation is answered
    expect(queuedRerun).toBeGreaterThan(skipped); // the resolve is queued behind the skip that answers it
  }
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0, escalated 0, pool 1, rerun waiting 2/);
  const waiting = await call('pipeline_status', { pid });
  expect(waiting).toContain('1. rerun i1 (retry)'); // both deferred resolves sit ahead of the fresh source item
  expect(waiting).toContain('2. rerun i2 (step:b)');
  expect(waiting).toContain('3. source: i4');
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === three)).toBe(true);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i3', verdict: 'verified', agent: three })).toContain('i3 a -> b'); // i3 moves on: still one in flight, the reruns keep waiting
  expect(await call('pipeline_status', { pid })).toMatch(/rerun waiting 2/);
  await expect(row(page, pid, 'i3')).toHaveClass(/\bst-running\b/); // i3 runs on, the skipped reruns wait outside the panel
  const atB = agentOf(ws, 'i3')!;
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === atB)).toBe(true);
  const freed = await call('pipeline_advance', { pipeline: pid, item: 'i3', verdict: 'verified', agent: atB });
  expect(freed).toContain('i3 b -> done');
  expect(freed).toContain('ok: i1 a -> a, agent '); // the freed slot goes to the waiting rerun, not to the fresh item 4
  expect(agentOf(ws, 'i4')).toBeFalsy(); // i4 stays below the cap
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0, escalated 0, pool 1, rerun waiting 1/);
  const beforeRaise = events(ws).length;
  expect(await call('pipeline_pool', { pid, pool: 3 })).toContain(`pool of ${pid} set to 3`); // a raised pool settles at once
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 3, retrying 0, escalated 0/); // the second rerun starts, then item 4
  expect(await call('pipeline_status', { pid })).not.toMatch(/rerun waiting/);
  expect(runs(ws, pid)).toBe(7); // 3 at start, i3 at b, the rerun of i1, the rerun of i2 at b, the fresh i4
  const tail = events(ws).slice(beforeRaise);
  const rerunOfTwo = tail.findIndex((e) => e.type === 'pipeline_moved' && e.item === 'i2' && e.to === 'b' && e.agent);
  const freshFour = tail.findIndex((e) => e.type === 'pipeline_item_added' && e.item.id === 'i4');
  expect(rerunOfTwo).toBeGreaterThanOrEqual(0);
  expect(freshFour).toBeGreaterThan(rerunOfTwo); // the waiting rerun starts before the fresh item
});

test('a lowered pool starts nothing new and a freed slot is not refilled over the new cap', async ({ page }) => {
  const name = uniq('ppd'), ws = await createWs(page, name), pid = 'ppd' + name.slice(3, 9);
  const file = join(tmp('pipePD'), 'q.yaml');
  writeFileSync(file, SPEC(pid, 2, '{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}'));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  const one = agentOf(ws, 'i1')!;
  await expect.poll(() => runs(ws, pid)).toBe(2); // the pool of 2 is full, i3 stays out
  expect(await call('pipeline_pool', { pid, pool: 1 })).toContain(`pool of ${pid} set to 1`);
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === one)).toBe(true);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: one })).toContain('i1 a -> b'); // i1 moves on: still 2 in flight, nothing starts
  expect(agentOf(ws, 'i3')).toBeFalsy();
  expect(runs(ws, pid)).toBe(3); // only the agent of item 1 at step b: nothing starts over the lowered pool
  const atB = agentOf(ws, 'i1')!;
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === atB)).toBe(true);
  const done = await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: atB });
  expect(done).toContain('i1 b -> done'); // a slot frees below the lowered pool
  expect(agentOf(ws, 'i3')).toBeFalsy(); // the freed slot is not refilled over the new cap
  expect(runs(ws, pid)).toBe(3); // the freed slot starts nothing: no run above the lowered pool
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0/);
  expect(await call('pipeline_status', { pid })).not.toMatch(/\| i3 \|/);
});
