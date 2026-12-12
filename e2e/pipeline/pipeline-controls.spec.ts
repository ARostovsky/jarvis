import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, open, panelsOf, post, tmp, uniq, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';

// Pause, Resume and the pool stepper in the head of a pipeline panel: panel actions, no turn for the arbiter.
const SPEC = (pool: number) => `pipeline: ctl
version: 1
source: {kind: list, items: [{id: c1, title: One}, {id: c2, title: Two}, {id: c3, title: Three}, {id: c4, title: Four}, {id: c5, title: Five}]}
goal: {done: all}
pool: ${pool}
start: a
steps:
  a:
    agent: {name: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
const data = async (page: Page, ws: string) => (await panelsOf(page, ws)).find((p) => p.panelId === 'pipeline:ctl')?.data;
const act = (page: Page, ws: string, action: string, args: object = {}) => post(page, '/panels/action', { ws, panelId: 'pipeline:ctl', action, ...args });
const arbiterTexts = (ws: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').length;
const running = (page: Page) => block(page, 'ctl').locator('li.pi[data-state="running"]');

test.afterEach(({ page }) => archivePolling(page));

test('panel actions: pause, resume and pool change the panel data, refuse a bad value or state, and never wake the arbiter', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('ctl', SPEC(2)) })).toContain('started ctl');
  expect(await data(page, ws)).toMatchObject({ status: 'running', pool: 2, poolMax: 20 });
  const texts = arbiterTexts(ws), log = events(ws).length;
  expect((await act(page, ws, 'pause')).status()).toBe(200);
  expect((await data(page, ws)).status).toBe('paused');
  expect((await act(page, ws, 'pause')).status()).toBe(409);
  expect((await act(page, ws, 'pool', { pool: 3 })).status()).toBe(200);
  expect((await data(page, ws)).pool).toBe(3);
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(2); // paused: the bigger pool starts nothing
  for (const bad of [0, 21, 2.5, '3', null]) expect((await act(page, ws, 'pool', { pool: bad })).status(), String(bad)).toBe(400);
  expect((await act(page, ws, 'bogus')).status()).toBe(400);
  expect((await act(page, ws, 'resume')).status()).toBe(200);
  expect((await data(page, ws)).status).toBe('running');
  expect((await act(page, ws, 'resume')).status()).toBe(409);
  await expect.poll(() => events(ws).filter((e) => e.type === 'pipeline_item_added').length).toBe(3); // the third pool slot fills
  expect(arbiterTexts(ws)).toBe(texts); // no turn
  expect(events(ws).slice(log).filter((e) => e.type === 'user' || e.type === 'message')).toEqual([]);
  expect(await call('pipeline_stop', { pid: 'ctl' })).toContain('stopped ctl');
  expect((await act(page, ws, 'pause')).status()).toBe(409);
  expect((await act(page, ws, 'pool', { pool: 2 })).status()).toBe(409);
});

test('the controls: Pause holds the line, Resume continues, the stepper grows and shrinks the pool and stops at 1 and 20', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('ctl', SPEC(2)) });
  const b = block(page, 'ctl'), sum = b.locator('.pn-sum'), pause = b.getByRole('button', { name: 'Pause pipeline ctl' });
  await expect(sum).toHaveText('pool 2 · 2 in progress · 3 queued · 5 total');
  await expect(b.locator('.pn-step-n')).toHaveText('2');
  await expect(b).toHaveAttribute('data-status', 'running');
  // keyboard: Tab to Pause, Enter pauses and the focus stays on the toggle button
  await pause.focus();
  await page.keyboard.press('Enter');
  await expect(b).toHaveAttribute('data-status', 'paused');
  const resume = b.getByRole('button', { name: 'Resume pipeline ctl' });
  await expect(resume).toBeFocused();
  await expect(sum).toHaveText('paused · pool 2 · 2 in progress · 3 queued · 5 total');
  await expect(sum.locator('.sc-open')).toHaveText('paused');
  // an item ends while paused: no new item starts, the other agent keeps running
  await call('pipeline_advance', { pipeline: 'ctl', item: 'c1', verdict: 'verified', agent: agentOf(ws, 'c1') });
  await expect(running(page)).toHaveCount(1);
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(2);
  await resume.click();
  await expect(b).toHaveAttribute('data-status', 'running');
  await expect(running(page)).toHaveCount(2);
  // the stepper: clicks change the shown number at once and send nothing; one request goes out after the last click
  const up = b.getByRole('button', { name: 'Pool: increase' }), down = b.getByRole('button', { name: 'Pool: decrease' }), num = b.locator('.pn-step-n');
  const poolEvents = () => events(ws).filter((e) => e.type === 'pipeline_pool').map((e) => e.pool);
  const applied = () => expect(num).not.toHaveClass(/\bpend\b/); // the debounce fired and the panel shows the server value
  await up.click();
  await expect(num).toHaveText('3');
  await expect(num).toHaveClass(/\bpend\b/);
  expect(poolEvents()).toEqual([]);
  await expect(running(page)).toHaveCount(3);
  await applied();
  expect(poolEvents()).toEqual([3]);
  // a burst of clicks, each from the number shown: one event with the final value
  await up.click(); await up.click(); await up.click();
  await expect(num).toHaveText('6');
  await expect(running(page)).toHaveCount(4);
  await applied();
  expect(poolEvents()).toEqual([3, 6]);
  // shrink below the items in flight: nothing stops, the summary says draining
  const added = events(ws).filter((e) => e.type === 'pipeline_item_added').length;
  for (let i = 0; i < 5; i++) await down.click();
  await expect(num).toHaveText('1');
  await expect(down).toBeDisabled();
  await expect(down).toHaveAttribute('title', 'At the minimum (1)');
  await expect(sum).toContainText('pool 1 (draining)');
  await expect(b.locator('.pn-step')).toHaveAttribute('title', /4 running now, draining to 1/);
  await applied();
  await expect(running(page)).toHaveCount(4);
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(added);
  expect(poolEvents()).toEqual([3, 6, 1]);
  // up and down again ends on the value the server has: nothing is sent
  await up.click(); await down.click();
  await expect(num).toHaveText('1');
  await applied();
  expect(poolEvents()).toEqual([3, 6, 1]);
  // the maximum
  await act(page, ws, 'pool', { pool: 20 });
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toBeDisabled();
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toHaveAttribute('title', 'At the maximum (20)');
  // folded: Pause stays, the stepper goes, the summary keeps the pool
  await b.locator('.pn-tog').click();
  await expect(b.locator('.pn-step')).toHaveCount(0);
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeVisible();
  await expect(sum).toContainText('pool 20');
  await b.locator('.pn-tog').click();
  // ended: no controls, no pool in the summary
  await call('pipeline_stop', { pid: 'ctl' });
  await expect(b).toHaveAttribute('data-status', 'stopped');
  await expect(b.locator('.pn-btn, .pn-step')).toHaveCount(0);
  await expect(sum).toHaveText(/^stopped/);
  await expect(sum).not.toContainText('pool');
});

test('a refused request shows the server text in a toast and leaves the control usable; the buttons are locked while it runs', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  await caller(page, ws)('pipeline_start', { spec: specFile('ctl', SPEC(2)) });
  const b = block(page, 'ctl');
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeEnabled();
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await page.route('**/panels/action', async (route) => { await gate; await route.fulfill({ status: 409, body: 'pipeline ctl is paused, not running' }); });
  await b.getByRole('button', { name: 'Pause pipeline ctl' }).click();
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeDisabled();
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toBeDisabled();
  release();
  await expect(page.locator('#toast')).toContainText('Could not pause: 409 pipeline ctl is paused, not running');
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeEnabled();
  await expect(b).toHaveAttribute('data-status', 'running');
});

test.describe('restart', () => {
  const PORT = MAIN_PORT + 1500, URL = `http://127.0.0.1:${PORT}`, dir = tmp('pipe-ctl-restart');
  let server: ChildProcess | undefined;
  const start = async () => {
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: dir, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  const send = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('the pool and the pause set in the panel survive a restart, and resume works after it', async () => {
    await start();
    const ws = (await (await send('/workspaces', { name: uniq('pipectlr') })).json()).id as string;
    const mark = uniq('mk');
    const panel = async () => ((await (await fetch(`${URL}/panels?ws=${ws}`)).json()) as any[]).find((p) => p.panelId === 'pipeline:ctl')?.data;
    await send('/say', { ws, text: [`tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: specFile('ctl', SPEC(2)) })}`, 'result', `say ${mark}`].join('\n') });
    await expect.poll(panel).toMatchObject({ status: 'running', pool: 2 });
    expect((await send('/panels/action', { ws, panelId: 'pipeline:ctl', action: 'pool', pool: 3 })).status).toBe(200);
    expect((await send('/panels/action', { ws, panelId: 'pipeline:ctl', action: 'pause' })).status).toBe(200);
    await expect.poll(panel).toMatchObject({ status: 'paused', pool: 3 });
    await stop();
    await start();
    await expect.poll(panel).toMatchObject({ status: 'paused', pool: 3 });
    expect((await send('/panels/action', { ws, panelId: 'pipeline:ctl', action: 'resume' })).status).toBe(200);
    await expect.poll(panel).toMatchObject({ status: 'running', pool: 3 });
  });
});
