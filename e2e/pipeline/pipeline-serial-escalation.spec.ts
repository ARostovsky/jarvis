import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';

// A serial step whose head escalates: the step keeps working the items behind it, the escalated item keeps its slot
// and its place at the head of the line, and a resolve counts the pool the way refill does.
const SPEC = (name: string, steps: string, extra = '') => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
escalate: {open_escalations: 3}
start: a
steps:
  a:
    agent: {name: ${name}w, role: coder, reuse: true, serial: true}
    workdir: none
    prompt: say working on {{item.id}}
    ${steps}
${extra}`;
const SERIAL_ONLY = 'max_attempts: 1\n    on: {verified: done, failed: escalate}';
const WITH_PLAIN_B = `max_attempts: 1
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: finish {{item.id}}
    max_attempts: 1
    on: {verified: done}`;
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item) || (e.type === 'pipeline_dispatched' && e.item === item) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string | undefined;
const row = (page: Page, pid: string, item: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"] li.pi[data-item="${item}"]`);

test.afterEach(({ page }) => archivePolling(page));

test('a resolve of the escalated head succeeds on a full pool (its held slot becomes its in-flight slot) and unblocks the queue', async ({ page }) => {
  const name = uniq('pse'), ws = await createWs(page, name), pid = 'pse' + name.slice(4, 10);
  const file = join(tmp('pipeSE'), 'q.yaml');
  writeFileSync(file, SPEC(pid, SERIAL_ONLY));
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: file })).toContain(`started ${pid}`);
  const first = agentOf(ws, 'i1')!;
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'partial', agent: first })).toContain('ESCALATE');
  const second = agentOf(ws, 'i2');
  expect(second).toBeTruthy(); // the step works the items behind the escalated head
  // the pool is full: 1 in progress, 1 held by the escalated head
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0, escalated 1/);
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', resolve: 'step:a' })).toContain('i1 is queued at a (head of the queue)');
  await expect(row(page, pid, 'i1').locator('.pst')).toHaveText('In line for a');
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === second)).toBe(true); // idle: it may be parked
  await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'verified', agent: second });
  expect(agentOf(ws, 'i1')).toBeTruthy(); // the queue goes on: item 1 is back at work before item 3
  await expect(row(page, pid, 'i1')).toHaveClass(/\bst-running\b/);
  await expect(row(page, pid, 'i3').locator('.pst')).toHaveText('In line for a');
});

test('the serial step works item 2 and then item 3 while item 1 sits escalated at the head', async ({ page }) => {
  const name = uniq('psd'), ws = await createWs(page, name), pid = 'psd' + name.slice(4, 10);
  const file = join(tmp('pipeSE'), 'q.yaml');
  writeFileSync(file, SPEC(pid, SERIAL_ONLY));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  const first = agentOf(ws, 'i1')!;
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'partial', agent: first })).toContain('ESCALATE');
  const second = agentOf(ws, 'i2');
  expect(second).toBeTruthy();
  await expect(row(page, pid, 'i2')).toHaveClass(/\bst-running\b/);
  await expect(row(page, pid, 'i1')).toHaveClass(/\bst-waiting\b/); // the head stays escalated, its place kept
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === second)).toBe(true);
  await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'verified', agent: second });
  expect(agentOf(ws, 'i3')).toBeTruthy(); // item 3 goes next, the escalated head keeps only its slot
  await expect(row(page, pid, 'i3')).toHaveClass(/\bst-running\b/);
  expect(await call('pipeline_status', { pid })).toMatch(/escalated 1/);
});

test('a resolve that needs a new slot is refused while the pool is truly full; the escalated serial item still resolves into its own slot', async ({ page }) => {
  const name = uniq('psf'), ws = await createWs(page, name), pid = 'psf' + name.slice(4, 10);
  const file = join(tmp('pipeSE'), 'q.yaml');
  writeFileSync(file, SPEC(pid, WITH_PLAIN_B));
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: file });
  const first = agentOf(ws, 'i1')!;
  await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: first }); // i1 moves to the plain step b, i2 is dispatched
  const second = agentOf(ws, 'i2')!;
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'failed', agent: second })).toContain('ESCALATE'); // escalated at the serial step a: holds its slot
  const atB = agentOf(ws, 'i1')!;
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'partial', agent: atB })).toContain('ESCALATE'); // escalated at the plain step b: holds nothing, i3 enters and takes the free step
  expect(await call('pipeline_status', { pid })).toMatch(/in progress 1, retrying 0, escalated 2/);
  const third = agentOf(ws, 'i3')!;
  expect(third).toBeTruthy(); // the plain-step escalation freed a slot: item 3 works while the head sits escalated
  await expect(row(page, pid, 'i3')).toHaveClass(/\bst-running\b/);
  // the pool is truly full for item 1: 1 in progress, 1 held by item 2, and item 1 holds no slot of its own
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', resolve: 'retry' })).toContain('pool is full (2 of 2 slots taken)');
  expect(await call('pipeline_status', { pid })).toMatch(/\| i1 \| b \| 1\/1 \| escalated \|/); // the refusal changed nothing
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i2', resolve: 'retry' })).toContain('i2 is queued at a (head of the queue)'); // its own held slot, back at the head behind the item at work
  await expect(row(page, pid, 'i2').locator('.pst')).toHaveText('In line for a');
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === third)).toBe(true);
  await call('pipeline_advance', { pipeline: pid, item: 'i3', verdict: 'verified', agent: third });
  expect(agentOf(ws, 'i2')).toBeTruthy(); // the resolved head works next, before any later item
  await expect(row(page, pid, 'i2')).toHaveClass(/\bst-running\b/);
});
