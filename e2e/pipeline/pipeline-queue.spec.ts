import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, panelsOf, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';

// A serial step: its items wait in line, one agent works them one at a time, and an escalated item keeps its place at the head while the step goes on.
const SPEC = (name: string, extra = '') => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 3
start: a
steps:
  a:
    agent: {name: ${name}w, role: coder, reuse: true, serial: true}
    workdir: none
    prompt: say working on {{item.id}}
    ${extra || 'on: {verified: done, failed: escalate}'}
`;
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item) || (e.type === 'pipeline_dispatched' && e.item === item) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string | undefined;
const agents = (ws: string, name: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.name === name);
const row = (page: Page, pid: string, item: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"] li.pi[data-item="${item}"]`);

test.afterEach(({ page }) => archivePolling(page));

test('a serial step: one agent, two items in line (gray bars), and the same agent takes item 2 after item 1', async ({ page }) => {
  const name = uniq('pqa'), ws = await createWs(page, name), pid = 'qa' + name.slice(3, 9);
  const file = join(tmp('pipeq'), 'q.yaml');
  writeFileSync(file, SPEC(pid));
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: file })).toContain(`started ${pid}`);
  expect(agents(ws, `${pid}w`)).toHaveLength(1);
  const first = agentOf(ws, 'i1')!;
  expect(first).toBeTruthy();
  for (const id of ['i2', 'i3']) {
    await expect(row(page, pid, id).locator('.pst')).toHaveText('In line for a');
    await expect(row(page, pid, id)).toHaveClass(/\bst-queued\b/);
  }
  await expect(row(page, pid, 'i1')).toHaveClass(/\bst-running\b/);
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === first)).toBe(true); // idle: it may be parked
  await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: first });
  expect(agentOf(ws, 'i2')).toBe(first);
  expect(agents(ws, `${pid}w`)).toHaveLength(1);
  await expect(row(page, pid, 'i2')).toHaveClass(/\bst-running\b/);
  await expect(row(page, pid, 'i3').locator('.pst')).toHaveText('In line for a');
});

test('an escalated item keeps the head of the line; the step works item 2 and a resolve puts item 1 back before item 3', async ({ page }) => {
  const name = uniq('pqb'), ws = await createWs(page, name), pid = 'qb' + name.slice(3, 9);
  const file = join(tmp('pipeq'), 'q.yaml');
  writeFileSync(file, SPEC(pid, 'max_attempts: 1\n    on: {verified: done}'));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  const first = agentOf(ws, 'i1')!;
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'partial', agent: first })).toContain('ESCALATE');
  const second = agentOf(ws, 'i2');
  expect(second).toBeTruthy(); // dispatched behind the escalated head, which no longer blocks the line
  expect(agents(ws, `${pid}w`)).toHaveLength(2);
  await expect(row(page, pid, 'i2')).toHaveClass(/\bst-running\b/);
  await expect(row(page, pid, 'i3').locator('.pst')).toHaveText('In line for a');
  await expect(row(page, pid, 'i3')).toHaveClass(/\bst-queued\b/);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', resolve: 'step:a' })).toContain('i1 is queued at a (head of the queue)');
  await expect(row(page, pid, 'i1').locator('.pst')).toHaveText('In line for a'); // the head of the line, before i3
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === second)).toBe(true); // idle: it may be parked
  await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'verified', agent: second });
  expect(agentOf(ws, 'i1')).toBeTruthy(); // item 1 is dispatched before item 3
  await expect(row(page, pid, 'i1')).toHaveClass(/\bst-running\b/);
  await expect(row(page, pid, 'i3').locator('.pst')).toHaveText('In line for a');
});

test('pipeline_status lists the waiting items in start order and what a resume would start', async ({ page }) => {
  const name = uniq('pqc'), ws = await createWs(page, name), pid = 'qc' + name.slice(3, 9);
  const file = join(tmp('pipeq'), 'q.yaml');
  writeFileSync(file, SPEC(pid));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  expect(await call('pipeline_status', { pid })).toContain('waiting, in start order:\n1. in line for step a: i2\n2. in line for step a: i3');
  await call('pipeline_stop', { pid, pause: true });
  expect(await call('pipeline_status', { pid })).toMatch(/2\. in line for step a: i3\nresume would start: nothing$/); // i1 still holds the serial step
});

test('resolve skip removes a waiting @add item and an item in line, with no agent for either', async ({ page }) => {
  const name = uniq('pqd'), ws = await createWs(page, name), pid = 'qd' + name.slice(3, 9);
  const file = join(tmp('pipeq'), 'q.yaml');
  writeFileSync(file, SPEC(pid));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  expect(await call('pipeline_advance', { pipeline: pid, item: '@add', new_item: { id: 'x1', title: 'Extra' } })).toContain('ok: item x1 queued');
  expect(await call('pipeline_status', { pid })).toContain('1. queued x1 (@add)');
  const panel = async () => ((await panelsOf(page, ws)).find((p) => p.panelId === `pipeline:${pid}`)?.data) as { queued: number; total: number };
  await expect.poll(async () => (await panel()).total).toBe(4); // 3 list items and x1
  expect((await panel()).queued).toBe(1);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'x1', resolve: 'skip' })).toContain('ok: item x1 removed from the queue');
  await expect.poll(async () => (await panel()).total).toBe(3);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i3', resolve: 'skip' })).toContain('ok: i3 a -> skip');
  const status = await call('pipeline_status', { pid });
  expect(status).toContain('waiting, in start order:\n1. in line for step a: i2');
  expect(status).not.toMatch(/\bx1\b/); // exact token: a random pid can carry "x1" as a substring
  expect(status).toContain('| i3 | skipped |');
  await expect(row(page, pid, 'i3')).toHaveCount(0); // not in the active list; it shows among the finished items
  expect(agents(ws, `${pid}w`)).toHaveLength(1);
});
