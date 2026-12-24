import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, say, tmp, uniq } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// Runs a tool through the fake SDK and returns its result text. A marker line ends the script.
type Say = (...lines: string[]) => Promise<unknown>;
const caller = (say_: Say, log: () => any[]) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say_(`tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result', `say ${mark}`);
  const texts = () => log().filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const named = (log: any[], name: string) => log.filter((e) => e.type === 'spawned' && e.agent.name === name);
const itemAgent = (log: any[], item: string) => ([...log].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string;
// The intake agent now at work: the last pipeline_source event that names one.
const intakeAgent = (log: any[]) => ([...log].reverse().find((e) => e.type === 'pipeline_source' && e.agent))?.agent as string;
const stoppedReasons = (log: any[]) => log.filter((e) => e.type === 'pipeline_stopped').map((e) => e.reason);
const specFile = (name: string, text: string) => { const f = join(tmp('pipesrc'), `${name}.yaml`); writeFileSync(f, text); return f; };
const STEP = `start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: say work {{item.id}}
    on: {verified: done, failed: escalate}
`;
const COUNTER = `pipeline: cnt
version: 2
source: {kind: counter, title: "attempt {{n}}"}
goal: {done: 3}
pool: 2
${STEP}`;
const INTAKE = `pipeline: tk
version: 2
source:
  kind: agent
  agent: {name: intake, role: coder}
  prompt: say fetch, taken {{seen}}
goal: {done: all}
pool: 2
${STEP}`;

test('a counter pipeline with done 3 and pool 2 refills the pool, creates exactly 3 items and stops', async ({ page }) => {
  const ws = await createWs(page, uniq('pipecnt'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: specFile('cnt', COUNTER) })).toContain('started cnt');
  expect(named(events(ws), 'wa')).toHaveLength(2); // the pool of 2 is filled
  expect(await call('pipeline_status', { pid: 'cnt' })).toMatch(/\| cnt-1 \|[^]*\| cnt-2 \|/);
  const done = (item: string) => call('pipeline_advance', { pipeline: 'cnt', item, verdict: 'verified', agent: itemAgent(events(ws), item) });
  await done('cnt-1');
  expect(named(events(ws), 'wa')).toHaveLength(3); // the freed slot is refilled
  await done('cnt-2');
  expect(named(events(ws), 'wa')).toHaveLength(3); // never past the goal
  expect(await done('cnt-3')).toContain('pipeline cnt finished: 3 done');
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added').map((e) => e.item.id)).toEqual(['cnt-1', 'cnt-2', 'cnt-3']);
  expect(stoppedReasons(events(ws))).toEqual(['goal']);
  expect(await call('pipeline_status', { pid: 'cnt' })).toMatch(/^cnt \[done\]: done 3 of 3/);
});

test('an agent source: the intake agent adds 2 items, a repeated id is refused, exhausted ends the pipeline only after the items in flight finish', async ({ page }) => {
  const ws = await createWs(page, uniq('pipeint'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: specFile('tk', INTAKE) })).toContain('started tk');
  await expect.poll(() => named(events(ws), 'intake')).toHaveLength(1);
  const first = intakeAgent(events(ws));
  // the intake agent's report reaches the arbiter with the exact call to make
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === first && e.text.includes('[pipeline tk] source:'))).toBe(true);
  expect(events(ws).find((e) => e.type === 'routed' && e.from === first)?.text).toContain(`pipeline_advance("tk","@source",verdict, new_item: {id, title, link?, payload?, ticket?} or exhausted: true, agent: "${first}")`);
  const source = (input: object, agent = intakeAgent(events(ws))) => call('pipeline_advance', { pipeline: 'tk', item: '@source', agent, ...input });
  expect(await source({ verdict: 'verified', new_item: { id: 'T-1', title: 'one' } })).toContain('item T-1 added');
  expect(named(events(ws), 'wa')).toHaveLength(1);
  await expect.poll(() => named(events(ws), 'intake')).toHaveLength(2); // a slot is free: the next fetch starts, told what is taken
  expect(events(ws).find((e) => e.type === 'spawned' && e.agent.id === intakeAgent(events(ws)))?.agent.task).toContain('taken "T-1"');
  expect(await source({ verdict: 'verified', new_item: { id: 'T-1', title: 'again' } })).toMatch(/item "T-1" already exists in pipeline tk/); // a repeated id is refused
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(1);
  expect(await source({ verdict: 'verified', new_item: { id: 'T-2', title: 'two' } })).toContain('item T-2 added');
  await expect.poll(() => named(events(ws), 'wa')).toHaveLength(2);
  expect(named(events(ws), 'intake')).toHaveLength(2); // the pool is full: no third fetch
  const status = await call('pipeline_status', { pid: 'tk' });
  expect(status).toContain('in progress 2');
  // one item ends: a slot frees and the third fetch starts; it finds nothing
  const done = (item: string) => call('pipeline_advance', { pipeline: 'tk', item, verdict: 'verified', agent: itemAgent(events(ws), item) });
  await done('T-1');
  await expect.poll(() => named(events(ws), 'intake')).toHaveLength(3);
  expect(await source({ verdict: 'verified', exhausted: true })).toContain('source is exhausted');
  expect(stoppedReasons(events(ws))).toEqual([]); // T-2 is still in flight: the pipeline goes on
  expect(await call('pipeline_status', { pid: 'tk' })).toContain('no more items');
  expect(named(events(ws), 'intake')).toHaveLength(3); // and fetches no more
  expect(await done('T-2')).toContain('pipeline tk finished: 2 done');
  expect(stoppedReasons(events(ws))).toEqual(['goal']);
});

test('@add queues an item when the pool is full: it starts when a slot frees, a duplicate and a missing new_item are refused, the pipeline waits for it', async ({ page }) => {
  const ws = await createWs(page, uniq('pipeadd'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  const spec = specFile('addl', `pipeline: addl
version: 2
source: {kind: list, items: [{id: L-1, title: one}]}
goal: {done: all}
pool: 1
${STEP}`);
  expect(await call('pipeline_start', { spec })).toContain('started addl');
  expect(await call('pipeline_advance', { pipeline: 'addl', item: '@add', new_item: { id: 'X-1', title: 'extra' } })).toContain('item X-1 queued');
  expect(named(events(ws), 'wa')).toHaveLength(1); // the pool of 1 is full: X-1 waits
  expect(await call('pipeline_advance', { pipeline: 'addl', item: '@add', new_item: { id: 'X-1', title: 'again' } })).toMatch(/item "X-1" already exists in pipeline addl/);
  expect(await call('pipeline_advance', { pipeline: 'addl', item: '@add' })).toContain('needs new_item');
  const add = (id: string, position?: number | string) => call('pipeline_advance', { pipeline: 'addl', item: '@add', new_item: { id, title: id }, position });
  await add('X-2'); // end
  await add('X-3', 'front');
  await add('X-4', 1); // middle: after X-3, before X-1
  await add('X-5', 99); // past the end counts as end
  expect(await add('X-6', -1)).toMatch(/Input validation error|position must be/);
  const finish = async (id: string) => { await call('pipeline_advance', { pipeline: 'addl', item: id, verdict: 'verified', agent: itemAgent(events(ws), id) }); };
  await finish('L-1');
  const order = () => events(ws).filter((e) => e.type === 'pipeline_item_added').map((e) => e.item.id);
  expect(order()).toEqual(['L-1', 'X-3']); // front first, and the source is not done while items wait
  for (const [id, next] of [['X-3', 'X-4'], ['X-4', 'X-1'], ['X-1', 'X-2'], ['X-2', 'X-5']]) { await finish(id); expect(order().at(-1)).toBe(next); }
  expect(await call('pipeline_advance', { pipeline: 'addl', item: 'X-5', verdict: 'verified', agent: itemAgent(events(ws), 'X-5') })).toContain('pipeline addl finished: 6 done');
});

test('an intake agent that fails pauses the pipeline; resume fetches again', async ({ page }) => {
  const ws = await createWs(page, uniq('pipeintf'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile('tk', INTAKE) });
  await expect.poll(() => intakeAgent(events(ws))).toBeTruthy();
  expect(await call('pipeline_advance', { pipeline: 'tk', item: '@source', verdict: 'failed', agent: intakeAgent(events(ws)) })).toContain('ESCALATE: the intake agent failed');
  expect(await call('pipeline_status', { pid: 'tk' })).toMatch(/^tk \[Paused after the intake agent failed/);
  expect(named(events(ws), 'intake')).toHaveLength(1);
  expect(await call('pipeline_start', { pid: 'tk', resume: true })).toContain('resumed tk');
  expect(named(events(ws), 'intake')).toHaveLength(2);
});

test('the tickets template starts and runs to its goal with the fake SDK', async ({ page }) => {
  const ws = await createWs(page, uniq('pipetpl'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  const tpl = readFileSync(new URL('../../templates/pipelines/tickets.yaml', import.meta.url), 'utf8');
  expect(await call('pipeline_start', { spec: specFile('tickets', tpl) })).toContain('started tickets');
  await expect.poll(() => intakeAgent(events(ws))).toBeTruthy();
  const first = intakeAgent(events(ws));
  expect(events(ws).find((e) => e.type === 'spawned' && e.agent.id === first)?.agent.task).toContain('that is not one of: none.');
  await call('pipeline_advance', { pipeline: 'tickets', item: '@source', verdict: 'verified', agent: first, new_item: { id: 'APP-1', title: 'First', link: 'https://example.com/APP-1' } });
  const second = intakeAgent(events(ws));
  await call('pipeline_advance', { pipeline: 'tickets', item: '@source', verdict: 'verified', agent: second, new_item: { id: 'APP-2', title: 'Second' } });
  // every step of both items: open, plan, code, review, test
  for (const item of ['APP-1', 'APP-2']) for (let i = 0; i < 5; i++) await call('pipeline_advance', { pipeline: 'tickets', item, verdict: 'verified', agent: itemAgent(events(ws), item) });
  await expect.poll(() => intakeAgent(events(ws)) !== second).toBe(true); // the pool freed: the next fetch has started
  expect(await call('pipeline_advance', { pipeline: 'tickets', item: '@source', verdict: 'verified', exhausted: true, agent: intakeAgent(events(ws)) })).toContain('pipeline tickets finished: 2 done');
  expect(stoppedReasons(events(ws))).toEqual(['goal']);
});

test.describe('restart', () => {
  const PORT = MAIN_PORT + 1300, URL = `http://127.0.0.1:${PORT}`, data = tmp('pipe-src-restart');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  test.use({ baseURL: URL });
  const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('a restart keeps the counter, the taken ids and the exhausted flag of a source', async () => {
    await start();
    const mk = async (name: string) => { const ws = (await (await post('/api/workspaces', { name: uniq(name) })).json()).id as string; return { ws, log: (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) }; };
    const c = await mk('pipercnt'), t = await mk('piperint');
    const callC = caller((...l) => post('/api/say', { ws: c.ws, text: l.join('\n') }), c.log), callT = caller((...l) => post('/api/say', { ws: t.ws, text: l.join('\n') }), t.log);
    await callC('pipeline_start', { spec: specFile('cnt', COUNTER) });
    await callC('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', agent: itemAgent(c.log(), 'cnt-1') });
    await callT('pipeline_start', { spec: specFile('tk', INTAKE) });
    await expect.poll(() => intakeAgent(t.log())).toBeTruthy();
    await callT('pipeline_advance', { pipeline: 'tk', item: '@source', verdict: 'verified', agent: intakeAgent(t.log()), new_item: { id: 'T-1', title: 'one' } });
    await expect.poll(() => named(t.log(), 'intake')).toHaveLength(2);
    await callT('pipeline_advance', { pipeline: 'tk', item: '@source', verdict: 'verified', agent: intakeAgent(t.log()), exhausted: true });
    const before = [await callC('pipeline_status', { pid: 'cnt' }), await callT('pipeline_status', { pid: 'tk' })];
    expect(before[0]).toContain('done 1 of 3');
    expect(before[1]).toContain('no more items');
    await stop();
    await start();
    expect([await callC('pipeline_status', { pid: 'cnt' }), await callT('pipeline_status', { pid: 'tk' })]).toEqual(before);
    // the counter goes on from 2 (not 1 again) and the exhausted source stays exhausted: T-1 ends the pipeline
    await callC('pipeline_advance', { pipeline: 'cnt', item: 'cnt-2', verdict: 'verified', agent: itemAgent(c.log(), 'cnt-2') });
    expect(c.log().filter((e) => e.type === 'pipeline_item_added').map((e) => e.item.id)).toEqual(['cnt-1', 'cnt-2', 'cnt-3']);
    expect(await callT('pipeline_advance', { pipeline: 'tk', item: 'T-1', verdict: 'verified', agent: itemAgent(t.log(), 'T-1') })).toContain('pipeline tk finished: 1 done');
    expect(named(t.log(), 'intake')).toHaveLength(2); // no new intake agent after the restart
  });
});
