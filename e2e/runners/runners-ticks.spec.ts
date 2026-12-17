// Editable ticks: the queue tick of a runner type (server-wide) and the tick of one runner, through the endpoints the Runners dialog uses.
import { test, expect, post, patch, callTool, jobsWorkspace, archivePolling, type Page } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const typeInfo = async (page: Page, name: string) => (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((p: any) => p.name === name);
const runners = async (page: Page, ws: string): Promise<any[]> => (await page.request.get(`/api/runners?ws=${ws}`)).json();

test('queue tick: bad values 400, valid 204 and visible in the list (effective and override), null resets', async ({ page }) => {
  const p = await jobsWorkspace(page);
  const base = (await typeInfo(page, p.name)).queueTickS;
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickOverride: null });
  for (const v of [0, 0.01, 4000, 'fast']) {
    const r = await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: v });
    expect(r.status(), String(v)).toBe(400);
    expect(await r.text()).toMatch(/^runner settings: queueTickS \(queue tick\) is .*Allowed: a number of seconds from 0\.1 to 3600\.$/);
  }
  expect((await patch(page, '/api/runner-sources/settings', { name: 'no-such-type', queueTickS: 2 })).status()).toBe(404);
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: 2.5 })).status()).toBe(204);
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickS: 2.5, queueTickOverride: 2.5 });
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: null })).status()).toBe(204);
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickS: base, queueTickOverride: null });
});

test('queue tick change applies on the next dispatch without a restart', async ({ page }) => {
  const p = await jobsWorkspace(page, { pollS: 1 });
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: 3 })).status()).toBe(204);
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['a', 'b'] });
  const t0 = Date.now();
  await expect.poll(async () => (await runners(page, p.ws)).length).toBe(2);
  p.set('a', { state: 'done' }); p.set('b', { state: 'done' });
  // two runners share one queue: with a 3 s tick the two polls are at least 3 s apart, so both are not final within 2 s
  await expect.poll(async () => (await runners(page, p.ws)).filter((r) => r.state === 'done').length, { timeout: 15_000 }).toBe(2);
  expect(Date.now() - t0).toBeGreaterThan(2500);
  await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: null });
});

test('runner tick: listed with its shape, set, reset, refused for bad values and unknown runners; a daemon keeps its pid', async ({ page }) => {
  const p = await jobsWorkspace(page, { mode: 'daemon', restart_policy: 'kill_on_stop', pollS: 5 });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['d1'] });
  await expect.poll(async () => (await runners(page, p.ws))[0]?.pid, { timeout: 15_000 }).toEqual(expect.any(Number));
  const [row] = await runners(page, p.ws);
  expect(Object.keys(row).sort()).toEqual(['id', 'mode', 'pid', 'pollS', 'pollSOverride', 'queued', 'runnerId', 'source', 'state']);
  expect(row).toMatchObject({ source: p.name, id: 'd1', mode: 'daemon', pollS: 5, pollSOverride: null });
  const set = (pollS: unknown, runnerId = row.runnerId) => patch(page, '/api/runners', { ws: p.ws, runnerId, pollS });
  for (const v of [0, 'x', 99999]) expect((await set(v)).status(), String(v)).toBe(400);
  expect((await set(10, 'ffffffffffffffff')).status()).toBe(404);
  expect((await set(10)).status()).toBe(204);
  expect((await runners(page, p.ws))[0]).toMatchObject({ runnerId: row.runnerId, pollS: 10, pollSOverride: 10 });
  expect((await runners(page, p.ws))[0].pid).toBe(row.pid); // not restarted
  expect((await set(null)).status()).toBe(204);
  expect((await runners(page, p.ws))[0]).toMatchObject({ pollS: 5, pollSOverride: null, pid: row.pid });
  expect((await post(page, '/api/runners', { ws: p.ws, runnerId: row.runnerId, pollS: 5 })).status()).toBe(404); // PATCH only
});

test('Runners dialog: queue tick and runner tick fields save, show again on reopen, empty + Save resets, errors toast', async ({ page }) => {
  const p = await jobsWorkspace(page, { pollS: 5 });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['t1'] });
  await expect.poll(async () => (await runners(page, p.ws)).length).toBe(1);
  await page.goto('/');
  await page.waitForFunction('typeof openRunnerSources === "function" && es.readyState === 1');
  const open = () => page.evaluate(async (id) => { const W = window as any; await W.loadRunnerSources(); W.openRunnerSources((await (await fetch('/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, p.ws);
  await open();
  const q = page.locator(`#runnerList > div`, { hasText: p.name }).locator('input[data-tick]');
  await q.fill('2.5');
  await page.locator(`#runnerList button[data-tick-save="q:${p.name}"]`).click();
  await expect.poll(async () => (await typeInfo(page, p.name)).queueTickOverride).toBe(2.5);
  const line = page.locator('#runnerList .runner-line');
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('t1');
  await line.locator('input[data-tick]').fill('9');
  await line.locator('button[data-tick-save]').click();
  await expect.poll(async () => (await runners(page, p.ws))[0].pollSOverride).toBe(9);
  await page.locator('#runners .dlg-x').click();
  await open();
  await expect(page.locator(`#runnerList > div`, { hasText: p.name }).locator('input[data-tick]')).toHaveValue('2.5');
  await expect(page.locator('#runnerList .runner-line input[data-tick]')).toHaveValue('9');
  await page.locator('#runnerList .runner-line input[data-tick]').fill('');
  await page.locator('#runnerList .runner-line button[data-tick-save]').click();
  await expect.poll(async () => (await runners(page, p.ws))[0].pollSOverride).toBe(null);
  await page.locator(`#runnerList > div`, { hasText: p.name }).locator('input[data-tick]').fill('0');
  await page.locator(`#runnerList button[data-tick-save="q:${p.name}"]`).click();
  await expect(page.locator('#toastText')).toContainText('queueTickS');
  await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: null });
});
