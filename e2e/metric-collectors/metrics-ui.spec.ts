import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { writeCollectorConfig } from '../runners-config-file.ts';
import { test, expect, tmp, uniq, patch, createWs, open, tab, fakeMetricCollector, metricsCleanup, metricsUiFile, metricsUiOf, metricsUiOn, metricCard, metricsBlock, openSetup, COLLECTOR_SOURCES_DIR, type Page } from '../helpers.ts';

// The layout of the Metrics panel lives server side, one metrics-ui.json per workspace: this spec covers the save flow (debounced, diff only), the silence on close, the independent copies of two workspaces and the survival of a server restart plus a fresh browser profile.
test.afterEach(({ page }) => metricsCleanup(page));

const METRICS = [
  { id: 'running', label: 'Running', group: 'Load', value: 41, always: true },
  { id: 'queued', label: 'Queued', group: 'Load', value: 7 },
  { id: 'cused', label: 'Cache used', group: 'Cache', value: 1234.56, unit: '%' },
];
const mtime = (ws: string) => statSync(metricsUiFile(ws)).mtimeMs;

test('every change saves at once, an identical PATCH writes nothing, close writes nothing, two workspaces of one project keep independent copies', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await src.approve(page);
  const proj = tmp('proj');
  const nA = uniq('ua'), nB = uniq('ub');
  const wsA = await createWs(page, nA, { project: proj }), wsB = await createWs(page, nB, { project: proj });
  for (const ws of [wsA, wsB]) {
    expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name] })).ok()).toBe(true);
    await metricsUiOn(page, ws);
  }
  await open(page, nA);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  // hide one metric in the Panel metrics tab of Workspace setup: the Save & Close button writes the file and closes the dialog
  const hide = async (ws: string, id: string) => {
    await openSetup(page, ws, 'metrics');
    const dlg = page.locator('#wsSetup');
    await dlg.locator(`.mt-mrow[data-k="${src.name}/${id}"] input`).uncheck();
    await dlg.getByRole('button', { name: 'Save & Close' }).click();
    await expect(page.locator('#note')).toHaveText('Saved');
    await expect(dlg).not.toBeVisible();
  };
  await hide(wsA, 'queued');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect.poll(() => metricsUiOf(wsA).over).toEqual({ [`${src.name}/queued`]: false });
  // an identical PATCH (the same payload the file already holds) writes nothing: the mtime stays
  const was = mtime(wsA);
  await new Promise((r) => setTimeout(r, 50));
  expect((await patch(page, '/api/metric-collectors/ui', { ws: wsA, ui: metricsUiOf(wsA) })).ok()).toBe(true);
  expect(mtime(wsA)).toBe(was);
  // the other workspace: its own copy, the choice of A is not there
  await open(page, nB);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  await hide(wsB, 'cused');
  await expect.poll(() => metricsUiOf(wsB).over).toEqual({ [`${src.name}/cused`]: false });
  const aBefore = metricsUiOf(wsA);
  // back to A: its own copy is unchanged (no sync between the two) and closing the dialog without saving wrote nothing
  await open(page, nA);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Cache used' })).toHaveCount(1);
  expect(metricsUiOf(wsA)).toEqual(aBefore);
  const closed = mtime(wsA);
  await openSetup(page, wsA, 'metrics'); // open the Panel metrics tab and close it with the cross, unsaved
  await page.locator('#wsSetup .dlg-x').click();
  await open(page, nB);
  await open(page, nA);
  expect(mtime(wsA)).toBe(closed); // opening and closing write nothing (only a first open seeds an absent file)
});

// A restart needs a server of its own: the shared one must keep running for the other specs.
const PORT = MAIN_PORT + 2100;
const URL = `http://127.0.0.1:${PORT}`;
const data = tmp('metrics-ui');
let server: ChildProcess | undefined;

async function start() {
  writeCollectorConfig(data, COLLECTOR_SOURCES_DIR); // the example config points at the real home: give this server the shared test sources dir
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exit = once(server, 'exit');
  server.kill();
  await exit;
}

test.describe('server restart', () => {
  test.use({ baseURL: URL, cutStream: true }); // the test stops the server under the open page
  test.afterEach(stop); // a failed test must not leave the server holding the port for the next run
  test('the layout and the displayed fields survive a server restart and a fresh browser profile', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
    await start();
    // the helpers post with the origin of the worker's server; this server has its own, so the writes go through fetch
    const send = (method: 'POST' | 'PATCH', path: string, body: object) => fetch(`${URL}${path}`, { method, headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const src = fakeMetricCollector();
    src.set(METRICS);
    const p = (await (await fetch(`${URL}/api/metric-collectors`)).json()).metricCollectors.find((x: { name: string }) => x.name === src.name);
    expect(p?.status, p?.error).toBe('not-approved');
    expect((await send('POST', '/api/metric-collectors/approve', { name: src.name, hash: p.hash })).ok).toBe(true);
    const wsName = uniq('ur');
    const ws = (await (await send('POST', '/api/workspaces', { name: wsName })).json()).id;
    expect((await send('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name] })).ok).toBe(true);
    const ui0 = await (await fetch(`${URL}/api/metric-collectors/ui?ws=${ws}`)).json(); // the first GET seeds the file
    expect((await send('PATCH', '/api/metric-collectors/ui', { ws, ui: { ...ui0, panel: true } })).ok).toBe(true);
    const uiOf = () => JSON.parse(readFileSync(join(data, 'jarvis', 'workspaces', ws, 'metrics-ui.json'), 'utf8')); // this workspace lives in the data dir of the extra server, not the worker's
    await open(page, wsName);
    await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
    await openSetup(page, ws, 'metrics');
    await page.locator(`#wsSetup .mt-mrow[data-k="${src.name}/queued"] input`).uncheck();
    await page.locator('#wsSetup').getByRole('button', { name: 'Save & Close' }).click();
    await expect(page.locator('#wsSetup')).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
    await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
    await metricsBlock(page).getByRole('button', { name: 'Metrics panel settings' }).click();
    await page.locator('.ms-cfg').getByRole('checkbox', { name: 'Show graphs' }).uncheck();
    await expect.poll(() => uiOf().over).toEqual({ [`${src.name}/queued`]: false });
    await expect.poll(() => uiOf().graphs).toBe(false);
    expect((await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('jarvis.metrics') || k === 'jarvis.projectPanels')))).toEqual([]); // the layout left the browser

    await page.goto('about:blank'); // no reconnect errors from the open page while the server is down
    await stop();
    await start();
    const fresh = await page.context().browser()!.newContext(); // a new profile: empty localStorage, the layout comes from the server
    const p2 = await fresh.newPage();
    p2.on('pageerror', (e) => errors.push(e.message));
    await p2.goto(`${URL}/`);
    await tab(p2, wsName).click();
    await expect(tab(p2, wsName)).toHaveClass('active');
    await p2.waitForFunction('es.readyState === 1 && !replaying');
    await expect(metricCard(p2, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0); // the displayed fields survived
    await expect(metricsBlock(p2).locator('.ms-list')).toHaveClass(/no-spark/); // the layout did too
    await fresh.close();
    await metricsCleanup(page); // while the server still runs: the afterEach hook finds nothing left to clean
    await stop();
    expect(errors).toEqual([]);
  });
});
