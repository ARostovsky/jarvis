import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, open, panelsOf, post, tmp, uniq, archivePolling, DATA, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';

// Pause, Resume and the pool stepper in the head of a pipeline panel: /api/pipelines routes, no turn for the arbiter.
const SPEC = (pool: number, extra = '') => `pipeline: ctl
version: 2
source: {kind: list, items: [{id: c1, title: One}, {id: c2, title: Two}, {id: c3, title: Three}, {id: c4, title: Four}, {id: c5, title: Five}]}
goal: {done: all}
pool: ${pool}${extra}
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
const data = async (page: Page, ws: string) => (await panelsOf(page, ws)).find((p) => p.panelId === 'pipeline:ctl')?.data;
const act = (page: Page, ws: string, action: string, args: object = {}) => post(page, `/api/pipelines/ctl/${action}`, { ws, ...args });
const arbiterTexts = (ws: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').length;
const running = (page: Page) => block(page, 'ctl').locator('li.pi[data-state="running"]');

test.afterEach(({ page }) => archivePolling(page));

test('the /api/pipelines routes: pause, resume and pool change the panel data, refuse a bad value or state, and never wake the arbiter; the old panel actions answer 404', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('ctl', SPEC(2)) })).toContain('started ctl');
  expect(await data(page, ws)).toMatchObject({ status: 'running', pool: 2, poolMax: 50 });
  const texts = arbiterTexts(ws), log = events(ws).length;
  expect((await act(page, ws, 'pause')).status()).toBe(200);
  expect((await data(page, ws)).status).toBe('paused');
  expect((await act(page, ws, 'pause')).status()).toBe(409);
  expect((await act(page, ws, 'pool', { value: 3 })).status()).toBe(200);
  expect((await data(page, ws)).pool).toBe(3);
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(2); // paused: the bigger pool starts nothing
  for (const bad of [0, 51, 2.5, '3', null]) expect((await act(page, ws, 'pool', { value: bad })).status(), String(bad)).toBe(400);
  expect((await act(page, ws, 'bogus')).status()).toBe(404); // no such route
  expect((await act(page, ws, 'reload')).status()).toBe(404); // the reload route is gone: the drift tick applies spec changes
  for (const a of ['pause', 'resume', 'pool', 'reload']) expect((await post(page, '/api/panels/action', { ws, panelId: 'pipeline:ctl', action: a })).status(), a).toBe(404); // the panel actions moved
  expect((await act(page, ws, 'resume')).status()).toBe(200);
  expect((await data(page, ws)).status).toBe('running');
  expect((await act(page, ws, 'resume')).status()).toBe(409);
  await expect.poll(() => events(ws).filter((e) => e.type === 'pipeline_item_added').length).toBe(3); // the third pool slot fills
  expect(arbiterTexts(ws)).toBe(texts); // no turn
  expect(events(ws).slice(log).filter((e) => e.type === 'user' || e.type === 'message')).toEqual([]);
  expect(await call('pipeline_stop', { pid: 'ctl' })).toContain('stopped ctl');
  expect((await act(page, ws, 'pause')).status()).toBe(409);
  expect((await act(page, ws, 'pool', { value: 2 })).status()).toBe(409);
});

test('the controls: Pause holds the line, Resume continues, the stepper grows and shrinks the pool and stops at 1 and 50', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('ctl', SPEC(2)) });
  const b = block(page, 'ctl'), sum = b.locator('.pn-sum .chip'), pause = b.getByRole('button', { name: 'Pause pipeline ctl' });
  await expect(sum).toHaveText(['2 running', '3 queued', '5 total']);
  await expect(b.locator('.pn-step-n')).toHaveValue('2');
  await expect(b).toHaveAttribute('data-status', 'running');
  // keyboard: Tab to Pause, Enter pauses and the focus stays on the toggle button
  await pause.focus();
  await page.keyboard.press('Enter');
  await expect(b).toHaveAttribute('data-status', 'paused');
  const resume = b.getByRole('button', { name: 'Resume pipeline ctl' });
  await expect(resume).toBeFocused();
  await expect(b.locator('.pn-note')).toHaveText('Paused by you'); // the pause note names who paused
  await expect(sum).toHaveText(['2 running', '3 queued', 'paused', '5 total']); // paused after the counts, the totals render too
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
  await expect(num).toHaveValue('3');
  await expect(num).toHaveClass(/\bpend\b/);
  expect(poolEvents()).toEqual([]);
  await expect(running(page)).toHaveCount(3);
  await applied();
  expect(poolEvents()).toEqual([3]);
  // a burst of clicks, each from the number shown: one event with the final value
  await up.click(); await up.click(); await up.click();
  await expect(num).toHaveValue('6');
  await expect(running(page)).toHaveCount(4);
  await applied();
  expect(poolEvents()).toEqual([3, 6]);
  // shrink below the items in flight: nothing stops, the summary says draining
  const added = events(ws).filter((e) => e.type === 'pipeline_item_added').length;
  for (let i = 0; i < 5; i++) await down.click();
  await expect(num).toHaveValue('1');
  await expect(down).toBeDisabled();
  await expect(down).toHaveAttribute('title', 'At the minimum (1)');
  await expect(b.locator('.pn-sum')).not.toContainText('pool'); // the stepper carries the value, the summary does not
  await expect(b.locator('.pn-step')).toHaveAttribute('title', /4 running now, draining to 1/);
  await applied();
  await expect(running(page)).toHaveCount(4);
  expect(events(ws).filter((e) => e.type === 'pipeline_item_added')).toHaveLength(added);
  expect(poolEvents()).toEqual([3, 6, 1]);
  // up and down again ends on the value the server has: nothing is sent
  await up.click(); await down.click();
  await expect(num).toHaveValue('1');
  await applied();
  expect(poolEvents()).toEqual([3, 6, 1]);
  // the maximum
  await act(page, ws, 'pool', { value: 50 });
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toBeDisabled();
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toHaveAttribute('title', 'At the maximum (50)');
  // folded: Pause stays, the stepper goes, the summary carries no pool chip
  await b.locator('.pn-tog').click();
  await expect(b.locator('.pn-step')).toHaveCount(0);
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeVisible();
  await expect(b.locator('.pn-sum')).not.toContainText('pool');
  await b.locator('.pn-tog').click();
  // ended: no controls, no pool in the summary
  await call('pipeline_stop', { pid: 'ctl' });
  await expect(b).toHaveAttribute('data-status', 'stopped');
  await expect(b.locator('.pn-btn, .pn-step')).toHaveCount(0);
  await expect(b.locator('.pn-sum')).toHaveText(/^stopped/);
  await expect(b.locator('.pn-sum')).not.toContainText('pool');
});

test('auto-reload applies a changed spec file within one tick, logs pipeline_reloaded with reason auto and wakes no arbiter', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const file = specFile('ctl', SPEC(2));
  await caller(page, ws)('pipeline_start', { spec: file });
  const b = block(page, 'ctl');
  await expect(b.locator('[data-fk="b:reload"]')).toHaveCount(0); // the Reload button is gone
  const texts = arbiterTexts(ws), reloaded = () => events(ws).filter((e) => e.type === 'pipeline_reloaded');
  await page.waitForTimeout(6000); // one drift tick over an unchanged file
  expect(reloaded()).toHaveLength(0);
  writeFileSync(file, SPEC(3));
  await expect.poll(() => reloaded().map((e) => (e as { reason?: string }).reason), { timeout: 15000 }).toEqual(['auto']);
  await expect.poll(async () => (await data(page, ws)).pool).toBe(3);
  expect(arbiterTexts(ws)).toBe(texts); // no turn
  await b.getByRole('button', { name: 'Pause pipeline ctl' }).click();
  await expect(b).toHaveAttribute('data-status', 'paused');
  writeFileSync(file, SPEC(2));
  await expect.poll(() => reloaded().length, { timeout: 15000 }).toBe(2); // a paused pipeline reloads too
  expect(arbiterTexts(ws)).toBe(texts);
  await caller(page, ws)('pipeline_stop', { pid: 'ctl' });
  await expect(b).toHaveAttribute('data-status', 'stopped');
});

test('auto-reload keeps the old snapshot for an invalid file, shows the drift note and applies the fixed file', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws), file = specFile('ctl', SPEC(2));
  await call('pipeline_start', { spec: file });
  writeFileSync(file, 'pipeline: [');
  await expect.poll(async () => String(await call('pipeline_status', { pid: 'ctl' })), { timeout: 15000 }).toContain('file changed but is invalid, running the old snapshot');
  expect(events(ws).filter((e) => e.type === 'pipeline_reloaded')).toHaveLength(0);
  expect((await data(page, ws)).pool).toBe(2); // the running snapshot stays
  writeFileSync(file, SPEC(3));
  await expect.poll(() => events(ws).filter((e) => e.type === 'pipeline_reloaded').length, { timeout: 15000 }).toBe(1);
  await expect.poll(async () => (await data(page, ws)).pool).toBe(3);
});

test('/api/pipelines/<pid>/next starts the head queue item while running and while paused; an empty queue is a 409', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('ctl', SPEC(2, '\nescalate: {open_escalations: 1}')) });
  expect((await act(page, ws, 'next')).status()).toBe(409); // nothing waits yet
  await call('pipeline_advance', { pipeline: 'ctl', item: 'c1', verdict: 'failed', agent: agentOf(ws, 'c1') }); // c1 escalates and holds its slot; the cap of one open escalation holds every new item
  await call('pipeline_advance', { pipeline: 'ctl', item: 'c2', verdict: 'verified', agent: agentOf(ws, 'c2') }); // c2 done: a slot frees, the cap still holds c3
  await call('pipeline_advance', { pipeline: 'ctl', item: '@add', new_item: { id: 'x1', title: 'Extra' } }); // so it waits in the queue
  const r = await act(page, ws, 'next');
  expect(r.status()).toBe(200);
  expect(await r.text()).toContain('ok: item x1 of pipeline ctl started');
  await expect(line(page, 'ctl', 'x1')).toHaveAttribute('data-state', 'running');
  expect((await act(page, ws, 'next')).status()).toBe(409); // the queue is empty again
  await act(page, ws, 'pause');
  await call('pipeline_advance', { pipeline: 'ctl', item: '@add', new_item: { id: 'x2', title: 'Also' } }); // queues while paused
  await call('pipeline_advance', { pipeline: 'ctl', item: 'x1', verdict: 'verified', agent: agentOf(ws, 'x1') }); // done while paused: the slot frees, the queue is held
  const p2 = await act(page, ws, 'next');
  expect(p2.status()).toBe(200);
  expect(await p2.text()).toContain('ok: item x2 of pipeline ctl started');
  expect((await data(page, ws)).status).toBe('paused'); // the pipeline stays paused
  expect((await act(page, ws, 'next')).status()).toBe(409); // the queue is empty again
});

test('a refused request shows the server text in a toast and leaves the control usable; the buttons are locked while it runs', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  await caller(page, ws)('pipeline_start', { spec: specFile('ctl', SPEC(2)) });
  const b = block(page, 'ctl');
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeEnabled();
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await page.route('**/api/pipelines/ctl/pause', async (route) => { await gate; await route.fulfill({ status: 409, body: 'pipeline ctl is paused, not running' }); });
  await b.getByRole('button', { name: 'Pause pipeline ctl' }).click();
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeDisabled();
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toBeDisabled();
  release();
  await expect(page.locator('#toast')).toContainText('Could not pause: 409 pipeline ctl is paused, not running');
  await expect(b.getByRole('button', { name: 'Pause pipeline ctl' })).toBeEnabled();
  await expect(b).toHaveAttribute('data-status', 'running');
});

test('pool autoscale: the panel data says who owns the pool, a manual set suspends it and {auto: true} hands it back; a spec without the section refuses', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const AUTO = SPEC(1, '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('ctl', AUTO) })).toContain('started ctl');
  expect(await data(page, ws)).toMatchObject({ pool: 1, autoscale: 'active' });
  expect((await act(page, ws, 'pool', { value: 2 })).status()).toBe(200);
  expect(await data(page, ws)).toMatchObject({ pool: 2, autoscale: 'suspended' });
  expect(events(ws).filter((e) => e.type === 'pipeline_pool')).toHaveLength(1); // the manual set, no source
  expect((await act(page, ws, 'pool', { auto: true })).status()).toBe(200);
  expect(await data(page, ws)).toMatchObject({ pool: 2, autoscale: 'active' });
  expect(events(ws).filter((e) => e.type === 'pipeline_autoscale')).toHaveLength(1);
  expect((await act(page, ws, 'pool', { auto: true })).status()).toBe(200); // already auto: nothing to hand back, still ok
  expect(events(ws).filter((e) => e.type === 'pipeline_autoscale')).toHaveLength(1);
  await call('pipeline_stop', { pid: 'ctl' });
  const MANUAL = SPEC(2).replace('pipeline: ctl', 'pipeline: manual');
  expect(await call('pipeline_start', { spec: specFile('manual', MANUAL) })).toContain('started manual');
  expect(await (async () => (await panelsOf(page, ws)).find((p) => p.panelId === 'pipeline:manual')?.data)()).not.toHaveProperty('autoscale');
  expect((await post(page, '/api/pipelines/manual/pool', { ws, auto: true })).status()).toBe(409);
  await call('pipeline_stop', { pid: 'manual' });
});

test('the AUTO tag: cyan on the head while autoscale owns the pool, gone while a value is pending or suspended or the spec has no autoscale section, and it grows no head row', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const AUTO = SPEC(1, '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('ctl', AUTO) })).toContain('started ctl');
  const b = block(page, 'ctl'), tag = b.locator('.pn-auto');
  await expect(tag).toHaveText('AUTO', { timeout: 15_000 });
  await expect(tag).toHaveAttribute('title', 'Autoscale owns the pool');
  // one atomic read: the head rebuilds on every pipeline event while the items run, and a locator evaluate can straddle a rebuild and hit the detached old tag
  expect(await b.evaluate((el) => getComputedStyle(el.querySelector('.pn-auto')!).color)).toBe('rgb(79, 216, 255)'); // --cyan
  const headH = async () => (await b.locator('.pn-h').boundingBox())!.height;
  const withTag = await headH();
  // a pending stepper value hides the tag at once, before the server has suspended anything
  await b.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(b.locator('.pn-step-n')).toHaveClass(/pend/);
  await expect(tag).toHaveCount(0);
  await expect.poll(async () => (await data(page, ws)).autoscale).toBe('suspended');
  await expect(b.locator('.pn-step')).toHaveClass(/manual/); // amber until Auto hands the pool back
  await expect(tag).toHaveCount(0);
  expect(await headH()).toBe(withTag); // the tag never grows the head row
  expect((await act(page, ws, 'pool', { auto: true })).status()).toBe(200);
  await expect(tag).toHaveText('AUTO'); // handed back: the tag returns
  await call('pipeline_stop', { pid: 'ctl' });
  expect(await call('pipeline_start', { spec: specFile('manual', SPEC(2).replace('pipeline: ctl', 'pipeline: manual')) })).toContain('started manual');
  const m = block(page, 'manual');
  await expect(m.locator('.pn-auto')).toHaveCount(0, { timeout: 15_000 }); // no autoscale section: today's look
  await call('pipeline_stop', { pid: 'manual' });
});

test('the manage route: override fields write the workspace file (never the spec), the overview carries the entry and the spec defaults, revert clears it, and a bad value is refused with the bound', async ({ page }) => {
  const name = uniq('pipectl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const file = specFile('ctl', SPEC(1, '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}'));
  const text = readFileSync(file, 'utf8');
  expect(await call('pipeline_start', { spec: file })).toContain('started ctl');
  const overview = async () => (await (await page.request.get(`/api/pipelines?ws=${ws}`)).json()).pipelines[0];
  await expect(overview()).resolves.toMatchObject({ autoscale: { min: 1, max: 3 }, defaults: { every: 3600, min: 1, max: 3, onShrink: 1, onGrow: 1, metrics: [{ name: 'load', actionRow: 'action' }] } });
  expect(await overview()).not.toHaveProperty('overrides'); // no entry yet: nothing overrides the spec
  const r = await act(page, ws, 'manage', { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2 });
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ overrides: { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2 } });
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', ws, 'pipeline-overrides.json'), 'utf8'))).toEqual({ ctl: { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2 } }); // the workspace file, keyed by spec name
  expect(readFileSync(file, 'utf8')).toBe(text); // the spec yaml is never written
  await expect(overview()).resolves.toMatchObject({ overrides: { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2 }, autoscale: { min: 2, max: 4 }, defaults: { every: 3600, min: 1, max: 3 } }); // effective + the diff side by side
  expect((await act(page, ws, 'manage', { every: 30 })).status()).toBe(400); // the bound is named
  expect(await (await act(page, ws, 'manage', { every: 30 })).text()).toContain('every must be a whole number of seconds from 60 to 86400');
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', ws, 'pipeline-overrides.json'), 'utf8'))).toEqual({ ctl: { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2 } }); // the stored entry is untouched
  expect((await act(page, ws, 'manage', { pool: 3 })).status()).toBe(400); // pool keeps the /pool route
  const tick = await act(page, ws, 'manage', { tickEvery: 240 }); // tickEvery is the alias of every
  expect(await tick.json()).toEqual({ overrides: { every: 240, min: 2, max: 4, onShrink: 0, onGrow: 2 } });
  const rev = await act(page, ws, 'manage', { revert: true });
  expect(rev.status()).toBe(200);
  expect(await rev.json()).toEqual({}); // no entry left
  await expect(overview()).resolves.not.toHaveProperty('overrides');
  await expect(overview()).resolves.toMatchObject({ autoscale: { min: 1, max: 3 } }); // effective values return to the spec defaults
  await call('pipeline_stop', { pid: 'ctl' });
  expect((await act(page, ws, 'manage', { every: 120 })).status()).toBe(409); // an ended pipeline is not managed
});

test.describe('restart', () => {
  const PORT = MAIN_PORT + 1500, URL = `http://127.0.0.1:${PORT}`, dir = tmp('pipe-ctl-restart');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeServerConfigs(dir); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: dir, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  const send = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('the pool and the pause set in the panel survive a restart, and resume works after it', async () => {
    await start();
    const ws = (await (await send('/api/workspaces', { name: uniq('pipectlr') })).json()).id as string;
    const mark = uniq('mk');
    const panel = async () => ((await (await fetch(`${URL}/api/panels?ws=${ws}`)).json()) as any[]).find((p) => p.panelId === 'pipeline:ctl')?.data;
    await send('/api/say', { ws, text: [`tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: specFile('ctl', SPEC(2)) })}`, 'result', `say ${mark}`].join('\n') });
    await expect.poll(panel).toMatchObject({ status: 'running', pool: 2 });
    expect((await send('/api/pipelines/ctl/pool', { ws, value: 3 })).status).toBe(200);
    expect((await send('/api/pipelines/ctl/pause', { ws })).status).toBe(200);
    await expect.poll(panel).toMatchObject({ status: 'paused', pool: 3 });
    await stop();
    await start();
    await expect.poll(panel).toMatchObject({ status: 'paused', pool: 3 });
    expect((await send('/api/pipelines/ctl/resume', { ws })).status).toBe(200);
    await expect.poll(panel).toMatchObject({ status: 'running', pool: 3 });
  });
});
