import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, tmp, uniq, createWs, open, events, callTool, fakeMetricCollector, metricsCleanup, tab, type Page } from '../helpers.ts';

// The Metric collectors settings dialog (T6): gear and tab menu entry, list with screenshots,
// approve/reject of proposals, per-workspace enable boxes. Mirrors e2e/runners/runners.spec.ts.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const gearOpen = async (page: Page) => { await page.getByRole('button', { name: 'Settings' }).click(); await page.getByRole('menuitem', { name: 'Metric collectors…' }).click(); };
const wsOf = async (page: Page, ws: string) => (await (await page.request.get('/workspaces')).json()).workspaces.find((x: any) => x.id === ws);
const decided = (ws: string, text: string) => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.includes(text));

test.afterEach(({ page }) => metricsCleanup(page));

test('the gear menu opens the dialog: name, description, screenshot, approve of a not-approved folder', async ({ page }) => {
  const desc = 'Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json';
  const plain = fakeMetricCollector({ description: desc });
  const shot = fakeMetricCollector({ description: 'Carries a screenshot', screenshot: 'screenshot.png' }, undefined, uniq('shot'));
  writeFileSync(join(shot.dir, 'screenshot.png'), PNG);
  await page.goto('/');
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await gearOpen(page);
  const row = page.locator('#collectorList > div', { hasText: plain.name });
  await expect(row).toContainText(desc);
  await expect(page.locator('#collectorList > div', { hasText: shot.name }).locator('img.pthumb')).toBeVisible();
  await expect(row.locator('img.pthumb')).toHaveCount(0); // no screenshot: the failed img is removed
  await expect(row.getByRole('button', { name: 'APPROVE', exact: true })).toBeEnabled(); // the files are shown
  await row.getByRole('button', { name: 'APPROVE', exact: true }).click();
  await expect.poll(async () => (await plain.info(page))?.status).toBe('approved');
});

test('a proposal shows in the dialog, Approve installs it and the arbiter is told', async ({ page }) => {
  const name = uniq('prop');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'metric-collector-check OK' });
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await gearOpen(page);
  const row = page.locator('#collectorList .proposal', { hasText: draft.name });
  await expect(row).toBeVisible();
  await expect(row.locator('pre', { hasText: '── manifest.json' })).toContainText('manifest.json'); // the files are on screen before Approve works
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(async () => (await draft.info(page))?.status).toBe('approved');
  await expect.poll(() => decided(ws, `[metric collectors] The user approved metric collector ${draft.name}`)).toBe(true);
  await expect(page.locator('#collectorList .proposal', { hasText: draft.name })).toHaveCount(0);
});

test('Reject sends the reason to the arbiter and installs nothing', async ({ page }) => {
  const name = uniq('rej');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'ok' });
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await gearOpen(page);
  const row = page.locator('#collectorList .proposal', { hasText: draft.name });
  await row.getByPlaceholder('Reason (optional)').fill('polls too often');
  await row.getByRole('button', { name: 'Reject' }).click();
  await expect(page.locator('#collectorList .proposal', { hasText: draft.name })).toHaveCount(0);
  await expect.poll(() => decided(ws, `rejected metric collector ${draft.name}`) && decided(ws, 'polls too often')).toBe(true);
  expect(await draft.info(page)).toBeUndefined();
});

test('the tab menu opens the per-workspace dialog and the boxes save the collector list', async ({ page }) => {
  const name = uniq('wsdlg');
  const ws = await createWs(page, name);
  const [a, b] = [fakeMetricCollector(), fakeMetricCollector()];
  await a.approve(page); await b.approve(page);
  await open(page, name);
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await tab(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  await expect(page.locator('#collectorTitle')).toHaveText(`Metric collectors FOR ${name.toUpperCase()}`);
  const boxA = page.locator(`#collectorList input[data-name="${a.name}"]`);
  await expect(boxA).toBeChecked(); // default: every approved collector
  await boxA.uncheck();
  await page.locator('#collectorSave').click();
  await expect(page.locator('#collectors')).not.toHaveAttribute('open', '');
  expect((await wsOf(page, ws)).metricCollectors).toEqual([b.name]);
  await tab(page, name).click({ button: 'right' }); // the saved choice survives a reopen, all ticked again saves []
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  await expect(page.locator(`#collectorList input[data-name="${a.name}"]`)).not.toBeChecked();
  await page.locator(`#collectorList input[data-name="${a.name}"]`).check();
  await page.locator('#collectorSave').click();
  expect((await wsOf(page, ws)).metricCollectors ?? []).toEqual([]);
});
