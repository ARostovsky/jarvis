// Workspace setup: one dialog, four tabs, each with its own Cancel and Save tab (C8), the warn dot per dirty
// tab, the one ask on close that lists the dirty tabs, the Metrics tab in place of the old filter popover and
// the Cost ceiling tab in place of the old #ceilDlg. The tab menu opens below the tab (R24) and the dialog
// stays bound to the workspace that opened it (M4).
import { test, expect, uniq, createWs, open, tab, patch, post, fakeRunnerSource, fakeMetricCollector, metricsCleanup, metricsUiOf, metricsUiOn, openSetup, metricCard, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const dlg = (page: Page) => page.locator('#wsSetup');
const tabsBar = (page: Page) => dlg(page).locator('.ws-tabs');
const dot = (page: Page, name: string) => tabsBar(page).locator('.dtab', { hasText: name }).locator('.wsdot');
// dragover fires only on pointer moves: nudge the pointer over `target` until it carries the drop mark
const overUntil = (target: any, cls: RegExp, x = 10, y = 12) => expect.poll(async () => { await target.hover({ position: { x: x + Math.floor(Math.random() * 6), y } }); return target.getAttribute('class'); }).toMatch(cls);

test('the tab menu opens Workspace setup below the tab, with the subtitle of that workspace and the four tabs', async ({ page }) => {
  const r = fakeRunnerSource();
  await r.approve(page);
  const c = fakeMetricCollector();
  await c.approve(page);
  const name = uniq('setup');
  const ws = await createWs(page, name);
  await open(page, name);
  const t = tab(page, name);
  await t.click({ button: 'right' });
  const menu = page.locator('#menu.open');
  const [tb, mb] = await Promise.all([t.boundingBox(), menu.boundingBox()]);
  expect(mb!.y).toBeGreaterThanOrEqual(tb!.y + tb!.height + 3); // below the tab, never over it
  await menu.getByRole('menuitem', { name: 'Workspace setup…' }).click();
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(page.locator('#wsSetupSub')).toHaveText(`Workspace ${name}`); // the name exactly as written
  for (const n of ['Runners', 'Metric collectors', 'Metrics', 'Cost ceiling']) await expect(tabsBar(page).getByRole('tab', { name: n })).toBeVisible();
  await page.keyboard.press('Escape'); // clean: it closes at once
  await expect(dlg(page)).not.toBeVisible();
  // the old menu items are gone: the workspace scope of the dialogs and the ceiling live here now
  await t.click({ button: 'right' });
  for (const n of ['Runners…', 'Metric collectors…', 'Cost ceiling…']) await expect(page.locator('#menu.open').getByRole('menuitem', { name: n })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('each tab saves alone: the footer counts the active tab, the warn dot marks the dirty ones, Cancel reverts, the close ask lists them', async ({ page }) => {
  const r = fakeRunnerSource();
  await r.approve(page);
  const name = uniq('tabsave');
  const ws = await createWs(page, name);
  await open(page, name);
  const sources = async () => (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((p: any) => p.name === r.name);
  const info = async () => (await (await page.request.get('/workspaces')).json()).workspaces.find((w: any) => w.id === ws);

  // Poll every in Runners, the ceiling in Cost ceiling: two dirty tabs
  await openSetup(page, ws, 'runners');
  await dlg(page).locator(`.md-row[data-name="${r.name}"]`).click();
  const poll = dlg(page).locator('input[aria-label="Poll every"]');
  await expect(poll).toHaveValue('1');
  await poll.fill('60');
  await tabsBar(page).getByRole('tab', { name: 'Cost ceiling' }).click();
  const ceil = dlg(page).locator('input[aria-label="Cost ceiling"]');
  await ceil.fill('30');
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Cost ceiling: 1 unsaved change'); // the footer counts the active tab only
  await expect(dlg(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(dlg(page).getByRole('button', { name: 'Save tab' })).toBeVisible();
  await expect(dot(page, 'Runners')).toHaveCount(1); // both dirty tabs carry the warn dot
  await expect(dot(page, 'Cost ceiling')).toHaveCount(1);

  // Save tab saves only the Cost ceiling tab and the dialog stays open
  await dlg(page).getByRole('button', { name: 'Save tab' }).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect((await info()).ceiling).toBe(30);
  expect((await sources()).pollSOverride).toBeNull(); // the Runners change is untouched
  await expect(dlg(page)).toBeVisible();
  await expect(dot(page, 'Cost ceiling')).toHaveCount(0); // saved: the dot is gone

  // Cancel on the Runners tab reverts its field and its dot
  await tabsBar(page).getByRole('tab', { name: 'Runners' }).click();
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Runners: 1 unsaved change');
  await dlg(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(poll).toHaveValue('1');
  await expect(dot(page, 'Runners')).toHaveCount(0);

  // Both dirty again: Escape asks once and lists the tabs
  await poll.fill('61');
  await tabsBar(page).getByRole('tab', { name: 'Cost ceiling' }).click();
  await ceil.fill('31');
  await page.keyboard.press('Escape');
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.dlg-dirty-t')).toHaveText('Unsaved changes in Runners and Cost ceiling.');
  await dlg(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(poll).toHaveValue('61'); // both edits kept
  await expect(ceil).toHaveValue('31');
  await page.keyboard.press('Escape');
  await dlg(page).getByRole('button', { name: 'Discard' }).click();
  await expect(dlg(page)).not.toBeVisible(); // Discard closes and saves nothing
  expect((await info()).ceiling).toBe(30);
  expect((await sources()).pollSOverride).toBeNull();
});

test('the Metrics tab: shown checkboxes, always rows without a box, the drag order, search, saved by the Save tab', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  a.set([
    { id: 'running', label: 'Running', value: 41, always: true },
    { id: 'queued', label: 'Queued', value: 7 },
    { id: 'hit', label: 'Hit rate', value: 72.5, default: false },
  ]);
  b.set([{ id: 'x', label: 'Alpha', value: 1 }]);
  await a.approve(page); await b.approve(page);
  const name = uniq('mtab');
  const ws = await createWs(page, name);
  for (const n of [a.name, b.name]) expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, name);
  await openSetup(page, ws, 'metrics');
  const left = dlg(page).locator('.mt-crow');
  await expect(left).toHaveCount(2);
  await expect(dlg(page).locator('.mt-left .md-cap')).toHaveText('Collectors, in panel order');
  const aRow = dlg(page).locator(`.mt-crow[data-name="${a.name}"]`);
  await expect(aRow.locator('.mt-csub')).toHaveText('2 of 3 shown'); // hit is off by default
  await aRow.click();
  const right = dlg(page).locator('.mt-rpane');
  await expect(right.locator('.mt-rname')).toHaveText(a.name);
  await expect(right.locator('.mt-rhead small')).toHaveText('3 metrics');
  const mrow = (l: string) => right.locator('.mt-mrow', { hasText: l });
  await expect(mrow('Running').locator('input')).toHaveCount(0); // always: no checkbox at all
  await expect(mrow('Running')).toHaveAttribute('title', 'Always shown, set in Metric collectors');
  await expect(mrow('Hit rate').locator('.mt-moff')).toHaveText('the collector says off');
  await expect(mrow('Hit rate').locator('input')).not.toBeChecked();

  // hide a metric: the row is marked, the footer counts the Metrics tab
  await mrow('Queued').locator('input').uncheck();
  await expect(mrow('Queued')).toHaveClass(/chg/);
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Metrics: 1 unsaved change');

  // drag the second collector above the first: the group order changes
  const bRow = dlg(page).locator(`.mt-crow[data-name="${b.name}"]`);
  await bRow.hover();
  await page.mouse.down();
  await overUntil(aRow, /mo-before/);
  await page.mouse.up();
  await expect(dlg(page).locator('.mt-crow .mt-cname').first()).toHaveText(b.name);

  await dlg(page).getByRole('button', { name: 'Save tab' }).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  const ui = await metricsUiOf(ws);
  expect(ui.over).toEqual({ [`${a.name}/queued`]: false });
  expect(ui.order.s).toEqual([b.name, a.name]);

  // the search narrows every group, and a miss says so
  const search = dlg(page).locator('.mt-search');
  await search.fill('Alpha');
  await expect(right.locator('.mt-rname')).toHaveText(`1 metric match "Alpha"`);
  await search.fill('zzz');
  await expect(right.locator('.mt-rname')).toHaveText(`0 metrics match "zzz"`);
  await expect(right.locator('.mt-nomatch')).toContainText('No metric matches');
  await expect(right.locator('.mt-nomatch')).toContainText('Clear the search to see all groups again');
  await dlg(page).locator('.mt-clear').click();
  await expect(right.locator('.mt-mrow')).toHaveCount(3); // the selected collector again

  // the panel follows the save at once
  await expect(metricCard(page, a.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await page.keyboard.press('Escape'); // clean since the save: it closes at once
  await expect(dlg(page)).not.toBeVisible();
});

test('the dialog is bound to the workspace that opened it, also from a background tab, and closes when it disappears', async ({ page }) => {
  const r = fakeRunnerSource();
  await r.approve(page);
  const n1 = uniq('fg'), n2 = uniq('bg');
  const fg = await createWs(page, n1);
  const bg = await createWs(page, n2);
  await open(page, n1);
  await tab(page, n2).click({ button: 'right' });
  await page.locator('#menu.open').getByRole('menuitem', { name: 'Workspace setup…' }).click();
  await expect(page.locator('#wsSetupSub')).toHaveText(`Workspace ${n2}`); // the background workspace, not the open one
  await expect(dlg(page).locator(`.md-row[data-name="${r.name}"]`)).toHaveCount(1); // its runner list, not the foreground's
  // the workspace disappears (archived): the dialog closes without asking
  expect((await post(page, '/workspaces/archive', { ws: bg })).ok()).toBe(true);
  await expect(dlg(page)).not.toBeVisible({ timeout: 15_000 });
});
