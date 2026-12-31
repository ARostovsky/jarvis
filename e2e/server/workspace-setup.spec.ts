// Workspace setup: one dialog, six tabs (Squad, Runners, Metric collectors, Panel metrics, Crons, Settings; the
// Cost ceiling tab is gone, the ceiling lives on the squad), each with its own footer: one Close while the tab
// is clean, Cancel and Save & Close once it holds changes
// (C8: the footer's save writes the active tab, then the dialog closes; the close ask holds it while another
// tab is still dirty), the
// warn dot per dirty tab and the one ask on close that lists the dirty tabs. The Settings tab (Workspace
// before the rename, first before the reorder) holds the
// Notes folder row, changed through the house CHANGE box that replaced the old native prompt. The tab menu
// opens below the tab (R24) and the dialog stays bound to the workspace that opened it (M4).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test, expect, uniq, tmp, createWs, open, tab, patch, post, fakeRunnerSource, fakeMetricCollector, metricsCleanup, metricsUiOf, metricsUiOn, openSetup, metricCard, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const dlg = (page: Page) => page.locator('#wsSetup');
const tabsBar = (page: Page) => dlg(page).locator('.ws-tabs');
const dot = (page: Page, name: string) => tabsBar(page).locator('.dtab', { hasText: name }).locator('.wsdot');
// dragover fires only on pointer moves: nudge the pointer over `target` until it carries the drop mark
const overUntil = (target: any, cls: RegExp, x = 10, y = 12) => expect.poll(async () => { await target.hover({ position: { x: x + Math.floor(Math.random() * 6), y } }); return target.getAttribute('class'); }).toMatch(cls);

test('the tab menu opens Workspace setup below the tab, with the subtitle of that workspace and the three tabs', async ({ page }) => {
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
  await menu.getByRole('menuitem', { name: 'Workspace setup' }).click();
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(page.locator('#wsSetupSub')).toHaveText(`Workspace ${name}`); // the name exactly as written
  // the row reads Squad / Runners / Metric collectors / Panel metrics / Crons / Settings, in this order
  expect(await tabsBar(page).locator('.dtab').allInnerTexts()).toEqual(['Squad', 'Runners', 'Metric collectors', 'Panel metrics', 'Crons', 'Settings']);
  // a plain open lands on the Squad tab, the first of the row
  await expect(tabsBar(page).getByRole('tab', { name: 'Squad' })).toHaveAttribute('aria-selected', 'true');
  await expect(tabsBar(page).getByRole('tab', { name: 'Cost ceiling' })).toHaveCount(0); // the ceiling is squad-wide now
  // the clean footer: one active Close, no Cancel, no Save & Close
  await expect(dlg(page).locator('.dlg-foot').getByRole('button', { name: 'Close' })).toBeEnabled();
  await expect(dlg(page).locator('.dlg-foot').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(dlg(page).locator('.dlg-foot').getByRole('button', { name: 'Save & Close' })).toHaveCount(0);
  await page.keyboard.press('Escape'); // clean: it closes at once
  await expect(dlg(page)).not.toBeVisible();
  // the old menu items are gone: the workspace scope of the dialogs and the ceiling live here now
  await t.click({ button: 'right' });
  for (const n of ['Runners…', 'Metric collectors…', 'Cost ceiling…']) await expect(page.locator('#menu.open').getByRole('menuitem', { name: n })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('each tab saves alone: the footer counts the active tab, the warn dot marks the dirty ones, Cancel reverts, Save & Close closes the dialog, the close ask lists the dirty tabs', async ({ page }) => {
  const r = fakeRunnerSource();
  await r.approve(page);
  const name = uniq('tabsave');
  const ws = await createWs(page, name);
  await open(page, name);
  const sources = async () => (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((p: any) => p.name === r.name);
  const info = async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws);
  const saveClose = () => dlg(page).getByRole('button', { name: 'Save & Close' });

  // one dirty tab: an invalid value keeps the tab's Save & Close off (the wrapped runners model reports valid())
  await openSetup(page, ws, 'runners');
  await dlg(page).locator(`.md-row[data-name="${r.name}"]`).click();
  const poll = dlg(page).locator('input[aria-label="Poll every"]');
  await expect(poll).toHaveValue('1');
  await poll.fill('-1');
  await expect(dlg(page).locator('.f-rule.err')).toHaveText('Poll every must be a number of seconds from 1 to 3600.'); // the rule quotes limits.minPollS of the test runners.json, the bounds the server enforces
  await expect(saveClose()).toBeDisabled();
  await poll.fill('60');
  await expect(saveClose()).toBeEnabled();
  // Save & Close saves the Runners tab and closes the whole dialog
  await saveClose().click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible();
  expect((await sources()).pollSOverride).toBe(60); // the save landed

  // two dirty tabs: Save & Close saves its own tab, the close ask holds the other one
  await openSetup(page, ws, 'runners');
  await dlg(page).locator(`.md-row[data-name="${r.name}"]`).click();
  await poll.fill('61'); // Poll every dirty again
  await tabsBar(page).getByRole('tab', { name: 'Panel metrics' }).click();
  // N6O-2: the graphs checkbox kept its native look when the composer draft rule stopped styling every input
  const graphs = dlg(page).locator('.mt-graphs input');
  await expect(graphs).toHaveCSS('padding', '0px');
  await expect(graphs).toHaveCSS('width', '13px');
  // the checkbox rides the label text's line: both spans share its vertical center, one row
  const mid = (b: any) => b.y + b.height / 2;
  const box = (await graphs.boundingBox())!;
  for (const s of await dlg(page).locator('.mt-graphs span').all()) {
    const sb = (await s.boundingBox())!;
    expect(Math.abs(mid(sb) - mid(box))).toBeLessThanOrEqual(1);
  }
  await dlg(page).locator('.mt-graphs').click(); // the label toggles its wrapped checkbox (graphs are on by default)
  await expect(dlg(page).locator('.mt-graphs input')).not.toBeChecked();
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Panel metrics: 1 unsaved change'); // the footer counts the active tab only
  await expect(dlg(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(dlg(page).getByRole('button', { name: 'Cancel' })).toBeEnabled(); // dirty: both footer buttons are active
  await expect(saveClose()).toBeVisible();
  await expect(dot(page, 'Runners')).toHaveCount(1); // both dirty tabs carry the warn dot
  await expect(dot(page, 'Panel metrics')).toHaveCount(1);

  // Save & Close saves only the Panel metrics tab, then the close ask names the dirty Runners tab
  await saveClose().click();
  await expect(page.locator('#note')).toHaveText('Saved');
  expect((await metricsUiOf(ws)).graphs).toBe(false);
  expect((await sources()).pollSOverride).toBe(60); // the Runners edit is untouched
  await expect(dlg(page).locator('.dlg-dirty-t')).toHaveText('Unsaved changes in Runners.');
  await expect(dot(page, 'Panel metrics')).toHaveCount(0); // saved: the dot is gone
  await dlg(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(dlg(page)).toBeVisible();

  // Cancel on the Runners tab reverts its field and its dot
  await tabsBar(page).getByRole('tab', { name: 'Runners' }).click();
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Runners: 1 unsaved change');
  await dlg(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(poll).toHaveValue('60');
  await expect(dot(page, 'Runners')).toHaveCount(0);

  // Both dirty again: Escape asks once and lists the tabs
  await poll.fill('61');
  await tabsBar(page).getByRole('tab', { name: 'Panel metrics' }).click();
  await dlg(page).locator('.mt-graphs').click(); // back on: the second dirty edit
  await page.keyboard.press('Escape');
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.dlg-dirty-t')).toHaveText('Unsaved changes in Runners and Panel metrics.');
  await dlg(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(poll).toHaveValue('61'); // both edits kept
  await page.keyboard.press('Escape');
  await dlg(page).getByRole('button', { name: 'Discard' }).click();
  await expect(dlg(page)).not.toBeVisible(); // Discard closes and saves nothing
  expect((await metricsUiOf(ws)).graphs).toBe(false);
  expect((await sources()).pollSOverride).toBe(60); // only the first save ever landed
});

test('the Panel metrics tab: shown checkboxes, always rows without a box, the drag order, search, saved by Save', async ({ page }) => {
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

  // hide a metric: the row is marked, the footer counts the Panel metrics tab
  await mrow('Queued').locator('input').uncheck();
  await expect(mrow('Queued')).toHaveClass(/chg/);
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Panel metrics: 1 unsaved change');

  // drag the second collector above the first: the group order changes
  const bRow = dlg(page).locator(`.mt-crow[data-name="${b.name}"]`);
  await bRow.hover();
  await page.mouse.down();
  await overUntil(aRow, /mo-before/);
  await page.mouse.up();
  await expect(dlg(page).locator('.mt-crow .mt-cname').first()).toHaveText(b.name);

  await dlg(page).getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  const ui = await metricsUiOf(ws);
  expect(ui.over).toEqual({ [`${a.name}/queued`]: false });
  expect(ui.order.s).toEqual([b.name, a.name]);

  // the panel follows the save at once
  await expect(metricCard(page, a.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);

  // reopen on the saved state: the search narrows every group, and a miss says so
  await openSetup(page, ws, 'metrics');
  await aRow.click(); // the first row is b since the saved reorder: select a for its three metrics
  const search = dlg(page).locator('.mt-search');
  // the metric search carries the standard input chrome of base.css, with room inside for the clear button
  await expect(search).toHaveCSS('height', '32px');
  await expect(search).toHaveCSS('padding-right', '32px');
  await expect(search).toHaveCSS('background-color', 'rgb(10, 17, 24)');
  await expect(search).toHaveCSS('border-top-width', '1px');
  await expect(search).toHaveCSS('border-top-color', 'rgb(34, 54, 74)');
  await expect(search).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await search.fill('Alpha');
  await expect(right.locator('.mt-rname')).toHaveText(`1 metric match "Alpha"`);
  await search.fill('zzz');
  await expect(right.locator('.mt-rname')).toHaveText(`0 metrics match "zzz"`);
  await expect(right.locator('.mt-nomatch')).toContainText('No metric matches');
  await expect(right.locator('.mt-nomatch')).toContainText('Clear the search to see all groups again');
  await dlg(page).locator('.mt-clear').click();
  await expect(right.locator('.mt-mrow')).toHaveCount(3); // the selected collector again
  await page.keyboard.press('Escape'); // clean since the save: it closes at once
  await expect(dlg(page)).not.toBeVisible();
});

test('the Panel metrics tab drag: one drop mark at a time, and the drop keeps the deep-scrolled list in place', async ({ page }) => {
  const a = fakeMetricCollector();
  a.set(Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, label: `Metric ${String(i).padStart(2, '0')}`, value: i })));
  await a.approve(page);
  const name = uniq('mtdrag');
  const ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, name);
  await openSetup(page, ws, 'metrics');
  const right = dlg(page).locator('.mt-rpane');
  await expect(right.locator('.mt-mrow')).toHaveCount(40);
  const rt = dlg(page).locator('.mt-right');
  expect(await rt.evaluate((el) => { el.scrollTop = 900; return el.scrollTop; })).toBeGreaterThan(500); // deep in the list
  const row = (l: string) => right.locator('.mt-mrow', { hasText: l });
  const marks = () => dlg(page).evaluate((d) => d.querySelectorAll('.mo-before, .mo-after').length);
  const names = () => right.locator('.mt-mname').allTextContents();

  // drag Metric 22 over three other rows: at any moment exactly one row carries the drop mark
  await row('Metric 22').hover();
  await page.mouse.down();
  await overUntil(row('Metric 20'), /mo-before/);
  expect(await marks()).toBe(1); // the mark moved with the pointer: the row it left is cleared
  await overUntil(row('Metric 25'), /mo-before/);
  expect(await marks()).toBe(1);
  await overUntil(row('Metric 18'), /mo-before/);
  expect(await marks()).toBe(1);
  const scroll = await rt.evaluate((el) => el.scrollTop);
  await page.mouse.up();
  const order = await names();
  expect(order.indexOf('Metric 22')).toBeLessThan(order.indexOf('Metric 18')); // the drop moved the row
  expect(await marks()).toBe(0); // no stale underline after the drop
  expect(await rt.evaluate((el) => el.scrollTop)).toBe(scroll); // the rebuilt pane keeps its scroll: no snap to the top
});

test('the Panel metrics tab drag: a spot that is no row shows no mark, and the drop there is inert', async ({ page }) => {
  const a = fakeMetricCollector();
  a.set(Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, label: `Metric ${String(i).padStart(2, '0')}`, value: i })));
  await a.approve(page);
  const name = uniq('mtdead');
  const ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, name);
  await openSetup(page, ws, 'metrics');
  const right = dlg(page).locator('.mt-rpane');
  await expect(right.locator('.mt-mrow')).toHaveCount(6);
  const row = (l: string) => right.locator('.mt-mrow', { hasText: l });
  const marks = () => dlg(page).evaluate((d) => d.querySelectorAll('.mo-before, .mo-after').length);
  const names = () => right.locator('.mt-mname').allTextContents();
  // the last row dragged over the first: the mark lights on it
  await row('Metric 05').hover();
  await page.mouse.down();
  await overUntil(row('Metric 00'), /mo-before/);
  expect(await marks()).toBe(1);
  // the column-head row is not a drop target: the mark goes out there, and the release does nothing
  await right.locator('.mt-cols').hover();
  await expect.poll(marks).toBe(0);
  await page.mouse.up();
  await expect.poll(names).toEqual(['Metric 00', 'Metric 01', 'Metric 02', 'Metric 03', 'Metric 04', 'Metric 05']);
  // a drop back on a row still reorders
  await row('Metric 05').hover();
  await page.mouse.down();
  await overUntil(row('Metric 00'), /mo-before/);
  await page.mouse.up();
  await expect.poll(names).toEqual(['Metric 05', 'Metric 00', 'Metric 01', 'Metric 02', 'Metric 03', 'Metric 04']);
});

test('the Settings tab (Workspace before the rename, first before the reorder): the Notes folder row, and the CHANGE box sets, clears and cancels the path', async ({ page }) => {
  const notes = join(tmp('wssetnotes'), 'a-long-notes-folder-name-so-the-path-tail-matters');
  const name = uniq('wsnotes');
  const ws = await createWs(page, name, { notes });
  const meta = async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws);
  try {
    await open(page, name);
    await openSetup(page, ws, 'workspace');
    await expect(dlg(page).getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
    // the row: the label, the full path in mono, the CHANGE button
    const row = dlg(page).locator('.ms-row', { hasText: 'Notes folder' });
    await expect(row.locator('.wk-label')).toHaveText('Notes folder');
    await expect(row.locator('.wk-path')).toHaveText(notes);
    await expect(row.locator('.wk-path')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
    // CHANGE opens the box over the open dialog: the input focused, prefilled, the caret at the end and the tail scrolled into view
    await row.getByRole('button', { name: 'CHANGE' }).click();
    const box = page.locator('#notesBox');
    const inp = box.locator('#notesPath');
    await expect(box).toBeVisible();
    await expect(dlg(page)).toBeVisible(); // the parent dialog stays under the box
    await expect(box.locator('.dlg-title')).toHaveText('Notes folder'); // the house head
    await expect(box.locator('label[for="notesPath"]')).toHaveText('Path'); // the label of the input
    await expect(box.locator('.hint')).toHaveText('Leave empty to clear the notes folder.');
    await expect(inp).toBeFocused();
    await expect(inp).toHaveValue(notes);
    await expect(inp).toHaveCSS('height', '32px');
    const tail = await inp.evaluate((el) => { const i = el as HTMLInputElement; return { left: i.scrollLeft, max: i.scrollWidth - i.clientWidth, end: i.selectionEnd }; });
    expect(tail.end).toBe(notes.length);
    expect(tail.left).toBe(tail.max); // fully scrolled: the tail of the path shows
    expect(tail.max).toBeGreaterThan(0); // the path really overflows the box
    // the house focus look: the cyan border and the cyan ring
    await expect(inp).toHaveCSS('border-color', 'rgb(79, 216, 255)');
    const shadow = await inp.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).toContain('rgba(79, 216, 255, 0.3)');
    expect(shadow).toContain('3px');
    await expect(box.getByRole('button', { name: 'CANCEL', exact: true })).toHaveCSS('height', '38px');
    await expect(box.getByRole('button', { name: 'SAVE', exact: true })).toHaveClass(/pri/);
    await expect(box.getByRole('button', { name: 'SAVE', exact: true })).toHaveCSS('height', '38px');
    // CANCEL discards: the box closes, the row and the setting are untouched, the parent dialog stays open
    await box.getByRole('button', { name: 'CANCEL', exact: true }).click();
    await expect(box).not.toBeVisible();
    await expect(dlg(page)).toBeVisible();
    await expect(row.locator('.wk-path')).toHaveText(notes);
    expect((await meta()).notes).toBe(notes);
    // a refused path (the home folder) toasts and keeps the box open for a retry; Escape discards
    await row.getByRole('button', { name: 'CHANGE' }).click();
    await inp.fill(homedir());
    await box.getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(page.locator('#toast')).toContainText('notes failed');
    await expect(box).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(box).not.toBeVisible();
    await expect(dlg(page)).toBeVisible();
    // a changed path saves: the box closes, the row re-reads the summary, the tab title follows
    const dir2 = tmp('wssetnotes2');
    await row.getByRole('button', { name: 'CHANGE' }).click();
    await inp.fill(dir2);
    await box.getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(box).not.toBeVisible();
    await expect(row.locator('.wk-path')).toHaveText(dir2);
    await expect(tab(page, name)).toHaveAttribute('title', new RegExp(`notes ${dir2}`));
    expect((await meta()).notes).toBe(dir2);
    // an empty input clears the setting
    await row.getByRole('button', { name: 'CHANGE' }).click();
    await inp.fill('');
    await box.getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(box).not.toBeVisible();
    await expect(row.locator('.wk-path')).toHaveText('');
    await expect.poll(async () => (await meta()).notes).toBeUndefined();
    // the dialog still holds the Settings tab in front
    await expect(dlg(page).getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(dlg(page)).not.toBeVisible();
  } finally { await post(page, '/api/workspaces/archive', { ws }); }
});

test('the Squad tab (Members before the rename) carries the cost ceiling: the head names the squad number, the Override, USD row rides the dirty machinery, empty removes it', async ({ page }) => {
  const sid = ((await (await post(page, '/api/squads/create', { name: uniq('ceilsquad'), costCeilingUsd: 50, roles: [{ id: 'coder', description: 'Writes and edits code.', model: 'haiku', effort: 'low' }] })).json()) as any).id;
  expect(sid).toBeTruthy();
  const name = uniq('ceilws');
  const ws = await createWs(page, name, { squadId: sid });
  const info = async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws);
  try {
    await open(page, name);
    await openSetup(page, ws, 'members');
    const head = dlg(page).locator('.ms-head', { hasText: 'Cost ceiling' });
    await expect(head).toContainText('Cost ceiling');
    await expect(head.locator('.ms-count')).toHaveText('squad says $50');
    const inp = dlg(page).getByLabel('Override, USD');
    await expect(inp).toHaveValue('');
    await expect(dlg(page).locator('.ms-row', { hasText: 'Override, USD' }).locator('.ms-sub')).toHaveText('Replaces the squad\'s ceiling until removed. Empty removes the override.');
    // typing marks the row and the footer; an invalid number keeps Save & Close off
    await inp.fill('25');
    await expect(dlg(page).locator('.ms-row', { hasText: 'Override, USD' })).toHaveClass(/chg/);
    await expect(dlg(page).locator('.dlg-count')).toHaveText('Squad: 1 unsaved change');
    await inp.fill('-3');
    await expect(dlg(page).getByRole('button', { name: 'Save & Close' })).toBeDisabled();
    await inp.fill('25');
    await expect(dlg(page).getByRole('button', { name: 'Save & Close' })).toBeEnabled();
    // Cancel reverts the row and the count; nothing was written
    await dlg(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(inp).toHaveValue('');
    await expect(dlg(page).locator('.dlg-count')).toHaveCount(0);
    expect((await info()).ceiling).toBe(50); // the squad's number still resolves
    // Save & Close writes the override and closes: the success note says it, the summary flows the resolved ceiling
    await inp.fill('25');
    await dlg(page).getByRole('button', { name: 'Save & Close' }).click();
    await expect(page.locator('#note')).toHaveText('Cost ceiling override set: $25'); // note(), not the error toast
    await expect(dlg(page)).not.toBeVisible();
    expect((await info()).ceiling).toBe(25);
    expect((await info()).ceilingOverrideUsd).toBe(25);
    // a reopen shows the stored number, and a members-only save carries it along untouched
    await openSetup(page, ws, 'members');
    await expect(dlg(page).getByLabel('Override, USD')).toHaveValue('25');
    await dlg(page).locator('.ms-row', { hasText: 'coder' }).getByRole('radio', { name: 'Off' }).click();
    await dlg(page).getByRole('button', { name: 'Save & Close' }).click();
    await expect(page.locator('#note')).toHaveText('Saved');
    await expect(dlg(page)).not.toBeVisible();
    expect((await info()).ceilingOverrideUsd).toBe(25);
    // empty saves as removal: the success note says it, the squad number is back
    await openSetup(page, ws, 'members');
    await dlg(page).getByLabel('Override, USD').fill('');
    await expect(dlg(page).locator('.dlg-count')).toHaveText('Squad: 1 unsaved change');
    await dlg(page).getByRole('button', { name: 'Save & Close' }).click();
    await expect(page.locator('#note')).toHaveText('Cost ceiling override removed'); // note(), not the error toast
    await expect(dlg(page)).not.toBeVisible();
    expect((await info()).ceiling).toBe(50);
    expect((await info()).ceilingOverrideUsd).toBeUndefined();
  } finally { await post(page, '/api/workspaces/archive', { ws }); }
});

test('the dialog is bound to the workspace that opened it, also from a background tab, and closes when it disappears', async ({ page }) => {
  const r = fakeRunnerSource();
  await r.approve(page);
  const n1 = uniq('fg'), n2 = uniq('bg');
  const fg = await createWs(page, n1);
  const bg = await createWs(page, n2);
  await open(page, n1);
  await tab(page, n2).click({ button: 'right' });
  await page.locator('#menu.open').getByRole('menuitem', { name: 'Workspace setup' }).click();
  await expect(page.locator('#wsSetupSub')).toHaveText(`Workspace ${n2}`); // the background workspace, not the open one
  await expect(dlg(page).locator(`.md-row[data-name="${r.name}"]`)).toHaveCount(1); // its runner list, not the foreground's
  // the workspace disappears (archived): the dialog closes without asking
  expect((await post(page, '/api/workspaces/archive', { ws: bg })).ok()).toBe(true);
  await expect(dlg(page)).not.toBeVisible({ timeout: 15_000 });
});
