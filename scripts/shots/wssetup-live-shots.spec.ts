// Live screenshots of the Workspace setup dialog tabs other than Metric collectors (Settings with its
// CHANGE box, the Squad tab, Runners, Metrics, the footer, a narrow viewport) of a RUNNING Jarvis
// instance (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at.
// The sibling metrics-dialog-live-shots.spec.ts covers the Metric collectors dialog and its tab, and
// connections-squads-live-shots.spec.ts the Connections and Squads dialogs; this
// one captures only the states the real data already holds, and is strictly read-only: it navigates,
// opens dialogs through the app's own openers, selects rows and view tabs, scrolls and resizes the
// viewport. No switch is toggled, no checkbox or field is touched, nothing is typed, saved, tested,
// approved, rejected or deleted. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 scripts/shots/ui-live-shots.sh <folder>
//   (or: SHOTS_BASE_URL=... SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts wssetup-live-shots.spec.ts)
// Every capture is preceded by DOM assertions of the state it names; the afterAll self-check of the
// lib fails the run unless every png written exists and is non-trivially sized, and merges the state ->
// png mapping into manifest-live.json. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance, whose env and data are the user's real ones. Only '@playwright/test' and the shared
// scripts/shots/live-shots-lib.ts are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('wssetup');
needShotsDir();
// One running instance, one browser: the tests never race each other's dialogs.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
const wssOf = (page: Page) => getJson(page, '/api/workspaces').then((j) => j.workspaces as any[]);
// A workspace whose metrics panel really holds collector sources, for the tabs that need content.
const metricsWs = async (page: Page) => {
  for (const w of await wssOf(page)) {
    const panels = (await getJson(page, `/api/panels?ws=${encodeURIComponent(w.id)}`)) as any[];
    const sources = panels?.find((p) => p.panelId === 'metrics')?.data?.sources;
    if (Array.isArray(sources) && sources.length) return { w, sources };
  }
  return { w: null, sources: [] as any[] };
};

// ---- the Runners tab: the tab bar plus the embedded master-detail of the runner sources ----
test('the Runners tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const rs = ((await getJson(page, '/api/runner-sources')).runnerSources ?? []) as any[];
  const run = rs.find((p) => p.status === 'approved') ?? rs[0];
  test.skip(!run, 'no runner source: the real data holds no Runners tab state');
  const wss = await wssOf(page);
  const ws = wss.find((x) => x.panels?.some((p: any) => p.panelId === 'jobs')) ?? wss[0]; // a jobs workspace shows the richer rows
  const w = await openLive(page, ws.id);
  // read-only GET refresh: the tab bar offers the Runners tab only once the source list is loaded
  await page.evaluate(() => (window as any).loadRunnerSources());
  await page.evaluate((x) => (window as any).openWsSetup(x, 'runners'), w);
  const setup = page.locator('#wsSetup');
  await expect(setup).toBeVisible();
  const tb = setup.locator('.dtab');
  await expect(tb.filter({ hasText: 'Runners' })).toHaveAttribute('aria-selected', 'true');
  await expect(tb.filter({ hasText: 'Runners' })).toHaveText('Runners');
  await expect(tb.filter({ hasText: 'Panel metrics' })).toHaveText('Panel metrics');
  // the Metric collectors tab exists only when the instance has collectors; the Cost ceiling tab does not
  // exist in the current markup at all (asserted by its own test below)
  if ((await getJson(page, '/api/metric-collectors')).metricCollectors?.length)
    await expect(tb.filter({ hasText: 'Metric collectors' })).toHaveText('Metric collectors');
  const host = setup.locator('.ws-host:not(.off)'); // another tab renders its own caption, so scope to the active host
  await expect(host.locator('.md-cap').first()).toHaveText('Runner'); // the active host can also hold a sublist caption ("Not running here")
  await host.locator(`.md-row[data-name="${run.name}"]`).click(); // row selection only
  await expect(host.locator('.md-detail .rd-name')).toHaveText(run.label ?? run.name); // a labelled source shows its label, the id sits in the title
  await bk.shoot(page, 'wssetup-runners', setup);
});

// ---- the Panel metrics tab: the left collector list and the right metric rows with the Shown column.
// The checkboxes, the search box and the drag handles are never touched ----
test('the Panel metrics tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const { w: ws, sources } = await metricsWs(page);
  test.skip(!ws, 'no workspace holds a metrics panel with sources: the real data holds no Metrics tab state');
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'metrics'), w);
  const setup = page.locator('#wsSetup');
  await expect(setup.locator('.dtab').filter({ hasText: 'Metrics' })).toHaveAttribute('aria-selected', 'true');
  const host = setup.locator('.ws-host:not(.off)');
  await expect(host.locator('.mt-crow').first()).toBeVisible({ timeout: 30_000 }); // the tab builds its panes from two fetches
  await expect(host.locator('.md-cap')).toHaveText('Collectors, in panel order');
  const first = await host.locator('.mt-crow .mt-cname').first().textContent(); // a collector of the live panel, in panel order
  expect(sources.map((s) => s.label ?? s.name), 'the row names the display label of its collector').toContain(first);
  await expect(host.locator('.mt-cols').filter({ hasText: 'Shown' }).first()).toBeVisible();
  await expect(host.locator('.mt-mbox input').first()).toBeVisible(); // a Shown checkbox; never touched
  await bk.shoot(page, 'wssetup-metrics', setup);
});

// ---- the Settings tab (Workspace before the rename): the workspace's own facts, the Notes folder row.
// Read-only like every test here: the path is read, never changed ----
test('the Settings tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = await wssOf(page);
  const ws = wss.find((x) => x.notes) ?? null; // a workspace whose notes folder is set: the row shows its path
  test.skip(!ws, 'no workspace with a notes folder: the real data holds no Settings tab state');
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'workspace'), w);
  const setup = page.locator('#wsSetup');
  await expect(setup.locator('.dtab').filter({ hasText: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  const host = setup.locator('.ws-host:not(.off)');
  const row = host.locator('.ms-row', { hasText: 'Notes folder' });
  await expect(row.locator('.wk-label')).toHaveText('Notes folder');
  await expect(row.locator('.wk-path')).toHaveText(ws.notes); // the full path in mono, never edited here
  await expect(row.locator('.wk-path')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await bk.shoot(page, 'wssetup-workspace', setup);
});

// ---- the open CHANGE box: opened through the app's own opener with the input prefilled and
// focused, nothing typed, nothing saved; the page-level shot shows the dark backdrop dimming the
// dialog under the box ----
test('the open CHANGE box of the Notes folder row', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = await wssOf(page);
  const ws = wss.find((x) => x.notes) ?? null;
  test.skip(!ws, 'no workspace with a notes folder: the real data holds no CHANGE box state');
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'workspace'), w);
  const setup = page.locator('#wsSetup');
  await expect(setup.locator('.dtab').filter({ hasText: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate((x) => (window as any).openNotesBox(x), w);
  const box = page.locator('#notesBox');
  await expect(box).toBeVisible();
  await expect(box.locator('.dlg-title')).toHaveText('Notes folder');
  const inp = box.locator('#notesPath');
  await expect(inp).toBeFocused();
  await expect(inp).toHaveValue(ws.notes); // prefilled with the current path, never edited here
  await bk.shoot(page, 'wssetup-notesbox'); // the page: the box centered over the dimmed dialog
});

// ---- the Squad tab (Members before the rename): the "Cost ceiling" head with the squad's own number
// and, under it, the "Override, USD" row above the member rows. Read-only like every test here: the
// override input is never typed into, saved or cleared ----
test('the Squad tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = await wssOf(page);
  const ws = wss.find((x) => x.squadId) ?? wss[0]; // a workspace with a squad: the ceiling head names its number
  test.skip(!ws, 'no workspace: the real data holds no Squad tab state');
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'members'), w);
  const setup = page.locator('#wsSetup');
  await expect(setup.locator('.dtab').filter({ hasText: 'Squad' })).toHaveAttribute('aria-selected', 'true');
  const host = setup.locator('.ws-host:not(.off)');
  await expect(host.locator('.ms-head').first()).toContainText('Cost ceiling'); // the head above the member rows
  await expect(host.locator('.ms-head').first().locator('.ms-count')).toHaveText(/squad says (\$[\d.]+|off)/);
  const over = host.locator('.ms-row', { hasText: 'Override, USD' });
  await expect(over).toBeVisible();
  await expect(over.locator('input')).toBeVisible(); // the override input is read, never edited
  await expect(over.locator('.ms-sub')).toHaveText('Replaces the squad\'s ceiling until removed. Empty removes the override.');
  await bk.shoot(page, 'wssetup-members', setup);
});

// ---- the Cost ceiling tab: captured only when the markup has it. The current wssetup TABS list holds
// Runners, Metric collectors and Panel metrics only - the ceiling field lives in the squad edit dialog -
// so on this instance the test skips itself ----
test('the Cost ceiling tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const { w: ws } = await metricsWs(page);
  const w = await openLive(page, (ws ?? (await wssOf(page))[0]).id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'metrics'), w);
  const setup = page.locator('#wsSetup');
  const tab = setup.locator('.dtab').filter({ hasText: 'Cost ceiling' });
  test.skip(!(await tab.count()), 'the current markup has no Cost ceiling tab in Workspace setup (the ceiling field lives in the squad edit dialog)');
  await tab.click(); // tab selection only
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(setup.getByLabel(/cost ceiling/i).first()).toHaveValue(/\S/); // the value is read, never edited
  await bk.shoot(page, 'wssetup-ceiling', setup);
});

// ---- the footer of a clean tab: one active Close, no Cancel, no Save & Close. A tab with content
// is opened so the footer sits under a real pane; the live instance is read-only, so the dirty
// footer (Cancel + Save & Close) is never staged here. The buttons are asserted by their accessible
// names and never clicked ----
test('the footer of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const { w: ws } = await metricsWs(page);
  const w = await openLive(page, (ws ?? (await wssOf(page))[0]).id);
  await page.evaluate((x) => (window as any).openWsSetup(x, 'metrics'), w);
  const setup = page.locator('#wsSetup');
  const host = setup.locator('.ws-host:not(.off)');
  await expect(host.locator('.mt-left')).toBeVisible({ timeout: 30_000 }); // built even for the empty pane, so the footer has a pane above it
  const foot = setup.locator('.dlg-foot');
  await expect(foot).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Close', exact: true })).toBeVisible(); // never clicked
  await expect(foot.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await expect(foot.getByRole('button', { name: 'Save & Close', exact: true })).toHaveCount(0);
  await bk.shoot(page, 'wssetup-footer', setup); // the whole dialog: the pane and the footer share the frame
});

// ---- a narrow viewport: below a 900px container the embedded master-detail folds into a horizontal
// list strip and the row sub-lines hide (dlgkit.css @container dlg (max-width: 900px)) ----
test('Workspace setup at a narrow viewport', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 900, height: 700 });
  const rs = ((await getJson(page, '/api/runner-sources')).runnerSources ?? []) as any[];
  test.skip(!rs.some((p) => p.status === 'approved'), 'no approved runner source: the real data holds no narrow-viewport state');
  const wss = await wssOf(page);
  const ws = wss.find((x) => x.panels?.some((p: any) => p.panelId === 'jobs')) ?? wss[0];
  const w = await openLive(page, ws.id);
  await page.evaluate(() => (window as any).loadRunnerSources());
  await page.evaluate((x) => (window as any).openWsSetup(x, 'runners'), w);
  const setup = page.locator('#wsSetup');
  const host = setup.locator('.ws-host:not(.off)');
  await expect(host.locator('.md-row').first()).toBeVisible();
  const [dir, sub] = await page.evaluate(() => {
    const list = document.querySelector('#wsSetup .ws-host:not(.off) .md-list');
    const sub = document.querySelector('#wsSetup .ws-host:not(.off) .md-row .md-sub');
    return [list ? getComputedStyle(list).flexDirection : '', sub ? getComputedStyle(sub).display : ''];
  });
  expect(dir, 'the list folds into a horizontal strip').toBe('row');
  expect(sub, 'the strip rows drop their sub-lines').toBe('none');
  await bk.shoot(page, 'wssetup-900', setup);
});

// The self-check of the lib: every png written exists and is non-trivially sized, the mapping lands in
// manifest-live.json.
test.afterAll(() => bk.done());
