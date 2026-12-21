import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';

// A script start step: the command's exit code routes the item before any classification (exit 4 goes to skip, not to the failed escalate), and no step agent starts.
const SPEC = (name: string) => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: ${name}-0, title: Zero}, {id: ${name}-4, title: Four}]}
goal: {done: all}
pool: 2
start: s
steps:
  s:
    kind: script
    workdir: none
    command: [node, -e, 'process.exit(Number(process.argv[1].split("-").at(-1)))', "{{item.id}}"]
    on: {'0': done, '4': skip, verified: escalate, failed: escalate}
`;
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};

test.afterEach(({ page }) => archivePolling(page));

test('a script start step routes by exit code before the classification, with no agent', async ({ page }) => {
  const name = uniq('psc'), ws = await createWs(page, name), pid = 'sc' + name.slice(3, 9);
  const file = join(tmp('pipes'), 's.yaml');
  writeFileSync(file, SPEC(pid));
  await open(page, name);
  const call = caller(page, ws);
  const spawnedBefore = events(ws).filter((e) => e.type === 'spawned').length;
  expect(await call('pipeline_start', { spec: file })).toContain(`started ${pid}`);
  const moved = () => events(ws).filter((e) => e.type === 'pipeline_moved' && e.from === 's');
  await expect.poll(() => moved().length).toBe(2);
  const zero = moved().find((e) => e.item === `${pid}-0`)!, four = moved().find((e) => e.item === `${pid}-4`)!;
  expect(zero.to).toBe('done'); // on.'0' routes before the classification: verified would escalate
  expect(zero.exit).toBe(0);
  expect(four.to).toBe('skip'); // on.'4' routes before the classification: failed would escalate
  expect(four.exit).toBe(4);
  expect(events(ws).filter((e) => e.type === 'spawned')).toHaveLength(spawnedBefore); // a script step starts no agent
  const advanced = () => events(ws).filter((e) => e.type === 'pipeline_advanced' && e.step === 's');
  await expect.poll(() => advanced().length).toBe(2);
  for (const e of advanced()) expect(e.source).toBe('auto');
  await expect.poll(() => events(ws).some((e) => e.type === 'pipeline_stopped' && e.reason === 'goal')).toBe(true);
});

// An exit code no on key matches escalates, and the arbiter hears it in the same turn: the same system note a dirty watch auto-move gets.
test('an unmatched exit code escalates and wakes the arbiter', async ({ page }) => {
  const name = uniq('psc'), ws = await createWs(page, name), pid = 'sc' + name.slice(3, 9);
  const file = join(tmp('pipes'), 'e.yaml');
  writeFileSync(file, `pipeline: ${pid}
version: 2
source: {kind: list, items: [{id: ${pid}-3, title: Three}]}
goal: {done: all}
pool: 1
start: s
steps:
  s:
    kind: script
    workdir: none
    command: [node, -e, 'process.exit(Number(process.argv[1].split("-").at(-1)))', "{{item.id}}"]
    on: {'0': done}
`);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: file })).toContain(`started ${pid}`);
  await expect.poll(() => events(ws).some((e) => e.type === 'pipeline_moved' && e.from === 's' && e.to === 'escalate')).toBe(true);
  const wake = () => events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && e.to === 'arbiter').map((e) => String(e.text)).find((t) => t.includes('ESCALATE'));
  await expect.poll(() => wake()).toBeTruthy();
  expect(wake()).toContain(`[pipeline ${pid}] "${pid}-3" step s: the command ended with exit 3`);
  expect(wake()).toContain(`ESCALATE: ${pid}-3 s step s exit 3: no transition`);
});
