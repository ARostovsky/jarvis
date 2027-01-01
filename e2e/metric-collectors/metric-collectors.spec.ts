import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, tmp, DATA, events, post, patch, createWs, open, uniq, fakeMetricCollector, metricsCleanup, metricsUiOf, metricsUiOn, metricsWorkspace, panelsOf, metricsBlock, metricCard, openSetup, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const METRICS = [
  { id: 'running', label: 'Running', group: 'Load', value: 41, always: true },
  { id: 'queued', label: 'Queued', group: 'Load', value: 7 },
  { id: 'hit', label: 'Hit rate', group: 'Load', value: 72.5, unit: '%', range: [0, 100], default: false },
  { id: 'verdict', label: 'Verdict', value: 'hold', state: 'warn', always: true },
  { id: 'reason', label: 'Reason', value: 'queue is growing', text: true },
  { id: 'gone', label: 'Missing', value: null },
  { id: 'cused', label: 'Cache used', group: 'Cache', value: 1234.56, unit: '%', hint: 'Share of the cache in use.' },
  { id: 'cfree', label: 'Cache free', group: 'Cache', value: 3 },
];
const metricsLoaded = (page: Page) => page.waitForFunction(() => [...(window as any).panelMap.values()].some((p: any) => p.panel.panelId === 'metrics')); // the browser has the panel data: a missing block now means off, not not yet
// dragover fires only on pointer moves and the page may take a moment to start the drag: nudge the pointer over `target` until it carries the drop mark `cls`
const overUntil = (target: Locator, cls: RegExp, x = 40, y = 3) => expect.poll(async () => { await target.hover({ position: { x: x + Math.floor(Math.random() * 20), y } }); return target.getAttribute('class'); }).toMatch(cls);

test('the real panel data renders: numbers, chips, text, null, hidden by default, no panel event in the log, one shared sample file', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.ms-script')).toHaveCount(0);
  await expect(card.locator('.ms-tag')).toHaveAttribute('title', 'fake.ts'); // the script file is only a tooltip, on the identity tag
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  // buckets by group in order of first use: the ungrouped metrics sit between the groups with no header of their own
  await expect(card.locator('.grp span, .mt .lb')).toHaveText(['Load', 'Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache', 'Cache used', 'Cache free']);
  const row = (label: string) => card.locator('.mt', { hasText: label });
  await expect(row('Running').locator('.vl')).toHaveText('41');
  await expect(row('Cache used').locator('.vl')).toHaveText('1,235%');
  await expect(row('Verdict').locator('.chip')).toHaveText('hold');
  await expect(row('Verdict').locator('.chip')).toHaveClass(/warn/);
  await expect(row('Reason').locator('.txt')).toHaveText('queue is growing');
  await expect(row('Missing').locator('.vl.nil')).toHaveText('no data');
  await expect(row('Missing').locator('.vl.nil')).toHaveAttribute('title', 'No value in the last poll');
  await expect(card.locator('.mt', { hasText: 'Hit rate' })).toHaveCount(0); // default: false
  await expect(blk.locator('.pn-sum .pn-sum-1')).toHaveText('1 issue'); // the fixture has a warn verdict metric: narrow panel, the counts collapse (C5)
  await expect(blk.locator('.pn-sum .pn-sum-1')).toHaveAttribute('title', '1 warning, 1 ok');
  // a sparkline needs two points: the source is polled every second
  await expect(row('Queued').locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  // the panel is never logged, the samples are not in the event log; they have their own file
  const file = join(DATA, 'metric-collector-samples.jsonl');
  await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8').split('\n').filter(Boolean).length).toBeGreaterThan(1);
  const log = events(ws);
  expect(log.filter((e) => e.type === 'panel' && e.panelId === 'metrics')).toEqual([]);
  expect(log.filter((e) => e.type === 'metrics_sample')).toEqual([]);
  // the server holds the decided shape, with hist only for numbers
  const panel = (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics');
  const s = panel.data.sources[0];
  expect([panel.kind, panel.title, s.name, s.script, s.state]).toEqual(['metrics', 'Metrics', src.name, 'fake.ts', 'ok']);
  const m = Object.fromEntries(s.metrics.map((x: any) => [x.id, x]));
  expect(m.running.hist.length).toBeGreaterThan(0);
  expect(m.verdict.hist).toBeUndefined();
  expect(m.gone.hist).toBeUndefined();
  expect(m.hit).toMatchObject({ unit: '%', range: [0, 100], default: false });
});

test('the list payload carries the live rows and verdict of the workspace view: the picker needs no per-collector fetch', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  const live = async () => (await (await page.request.get(`/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === src.name)?.live;
  await expect.poll(async () => (await live())?.state, { timeout: 15_000 }).toBe('ok');
  const l: any = await live();
  expect(l.verdict).toBe('warn'); // the fixture's warn verdict metric: the worst row state, the reading pool autoscale takes
  const byId = Object.fromEntries(l.rows.map((r: any) => [r.id, r]));
  expect(Object.keys(byId).sort()).toEqual(METRICS.map((m) => m.id).sort()); // every row the collector prints, even the card's hidden ones
  expect(byId.running).toMatchObject({ label: 'Running', value: 41, state: 'ok' });
  expect(byId.verdict).toMatchObject({ value: 'hold', state: 'warn' });
  expect(byId.gone).toMatchObject({ value: null, state: 'ok' });
  // a workspace that shows no such collector carries no live view at all, so no rows either
  const other = await createWs(page, uniq('mx'));
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: other, metricCollectors: ['not-this-one'] })).ok()).toBe(true);
  expect((await (await page.request.get(`/api/metric-collectors?ws=${other}`)).json()).metricCollectors.find((p: any) => p.name === src.name)?.live).toBe(null);
});

test('a failed collector has no card and shows as a chip that opens it in the collectors dialog; a stale one keeps its card; a good poll heals both', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await metricsWorkspace(page, src);
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 440 })); // the narrow panel collapses the count chips into one (C5): below the stepped default
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  await expect(card).toHaveClass(/st-ok/);
  src.mode('exit');
  await expect(card).toHaveCount(0, { timeout: 15_000 }); // a failed collector has no card at all, its values disappear
  const one = blk.locator('.pn-sum .pn-sum-1'); // the narrow panel collapses the count chips into one (C5)
  await expect(one).toHaveClass(/crit/);
  await expect(one).toHaveText('1 issue');
  await one.click(); // the chip carries the failed collector: it opens the collectors dialog on it, and only it (Q6/M8)
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row.sel')).toHaveAttribute('data-name', src.name);
  await expect(blk).not.toHaveClass(/collapsed/); // the chip is a button inside the fold toggle: the click does not fold
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  src.mode('ok');
  await expect(card).toHaveClass(/st-ok/, { timeout: 30_000 });
  // the files changed after the approval: stale, the card stays with its last values
  appendFileSync(join(src.dir, 'fake.ts'), '\n// edited\n');
  await expect(card).toHaveClass(/st-stale/, { timeout: 15_000 });
  await expect(card.locator('.ms-err')).toHaveCount(0); // the failure detail lives in the collectors dialog, not on the card
  await expect(card.locator('.ms-tag')).toHaveAttribute('title', /Showing last values/); // the stale note rides on the identity tag
  await expect(one).toHaveClass(/warn/); // no failed or critical part: the collapsed chip is warn
  await expect(one).toHaveText('1 issue');
  await expect(card.locator('.mt', { hasText: 'Running' }).locator('.vl')).toHaveText('41');
  expect((await post(page, '/api/metric-collectors/approve', { name: src.name, hash: (await src.info(page)).hash })).ok()).toBe(true);
  await expect(card).toHaveClass(/st-ok/, { timeout: 15_000 });
});

test('Show graphs hides every sparkline, is kept per workspace across a reload and brings them back', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { wsName } = await metricsWorkspace(page, src);
  const blk = metricsBlock(page), gear = blk.getByRole('button', { name: 'Metrics panel settings' }), cfg = page.locator('.ms-cfg');
  await expect(blk.locator('.sp svg').first()).toBeVisible({ timeout: 15_000 });
  await gear.click();
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).uncheck();
  await expect(blk.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect(blk.locator('.sp svg:visible')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#tabs button.active .tn')).toHaveText(wsName);
  await expect(metricsBlock(page).locator('.ms-list')).toHaveClass(/no-spark/); // the per-workspace layout survived the reload
  await metricsBlock(page).getByRole('button', { name: 'Metrics panel settings' }).click();
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).check();
  await expect(metricsBlock(page).locator('.sp svg').first()).toBeVisible();
});

test('the Panel metrics tab of Workspace setup: checkboxes, always, off by default, search, Show all and Reset defaults, stored per workspace as overrides only, kept over a reload', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), over = () => metricsUiOf(ws).over;
  await expect(card).toHaveClass(/st-ok/);
  await expect.poll(over).toEqual({}); // the layout file of this workspace holds no override
  const openTab = async () => { await openSetup(page, ws, 'metrics'); await expect(page.locator('#wsSetup .mt-crow')).toHaveCount(1); };
  await openTab();
  const dlg = page.locator('#wsSetup'), right = dlg.locator('.mt-rpane');
  const box = (l: string) => right.locator('.mt-mrow', { hasText: l }).locator('input');
  const save = async () => { await dlg.getByRole('button', { name: 'Save & Close' }).click(); await expect(page.locator('#note')).toHaveText('Saved'); await expect(dlg).not.toBeVisible(); };
  // always: no checkbox at all; the reason of an off-by-default metric says who says off
  await expect(right.locator('.mt-mrow', { hasText: 'Running' }).locator('input')).toHaveCount(0);
  await expect(right.locator('.mt-mrow', { hasText: 'Running' })).toHaveAttribute('title', 'Always shown, set in Metric collectors');
  await expect(right.locator('.mt-mrow', { hasText: 'Hit rate' }).locator('.mt-moff')).toHaveText('the collector says off');
  await expect(box('Hit rate')).not.toBeChecked();
  // a click shows the hidden one: nothing saves before Save, then only a difference from the default is stored
  await box('Hit rate').check();
  await expect(right.locator('.mt-mrow', { hasText: 'Hit rate' })).toHaveClass(/chg/);
  await expect(dlg.locator('.dlg-count')).toHaveText('Panel metrics: 1 unsaved change');
  await expect(card.locator('.mt', { hasText: 'Hit rate' })).toHaveCount(0);
  await save();
  await expect(card.locator('.mt', { hasText: 'Hit rate' })).toHaveCount(1); // the panel follows the save at once
  await expect.poll(over).toEqual({ [`${src.name}/hit`]: true });
  // hide one: only a difference from the default is stored
  await openTab(); // Save & Close closed the dialog: reopen for the next edit
  await box('Queued').uncheck();
  await save();
  await expect(card.locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect.poll(over).toEqual({ [`${src.name}/hit`]: true, [`${src.name}/queued`]: false });
  // reload keeps it
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Hit rate' })).toHaveCount(1);
  await openTab();
  // search narrows by label, case-insensitive, across every collector; a miss says so
  const search = dlg.locator('.mt-search');
  await search.fill('cache f');
  await expect(right.locator('.mt-mrow')).toHaveCount(1);
  await expect(right.locator('.mt-mrow', { hasText: 'Cache free' })).toHaveCount(1);
  await search.fill('zzz');
  await expect(right.locator('.mt-nomatch')).toContainText('No metric matches');
  await dlg.locator('.mt-clear').click();
  // Show all clears the hidden ones (the stored value for `hit` equals nothing to hide, `queued` goes back to the default)
  await dlg.getByRole('button', { name: 'Show all' }).click();
  await save();
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  // Reset defaults removes every override, so the default-hidden metric is hidden again
  await openTab(); // Save & Close closed the dialog: reopen for the next edit
  await dlg.getByRole('button', { name: 'Reset defaults' }).click();
  await save();
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Hit rate' })).toHaveCount(0);
  await expect.poll(over).toEqual({});
  // always cannot be hidden: not by an override in the layout file either
  expect((await patch(page, '/api/metric-collectors/ui', { ws, ui: { ...metricsUiOf(ws), over: { [`${src.name}/running`]: false, [`${src.name}/nope`]: true } } })).ok()).toBe(true);
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Running' })).toHaveCount(1);
  // junk in the layout reads as no overrides: the server keeps only booleans
  expect((await patch(page, '/api/metric-collectors/ui', { ws, ui: { ...metricsUiOf(ws), over: { [`${src.name}/queued`]: 'yes' } } })).ok()).toBe(true);
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  await expect(metricsUiOf(ws).over).toEqual({});
  // another workspace has its own layout file: a choice made here is not seen there
  expect((await patch(page, '/api/metric-collectors/ui', { ws, ui: { ...metricsUiOf(ws), over: { [`${src.name}/queued`]: false } } })).ok()).toBe(true);
  const other = uniq('mo'), ws2 = await createWs(page, other);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: ws2, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws2);
  await open(page, other);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  expect(ws2).not.toBe(ws);
  expect(metricsUiOf(ws2).over).toEqual({});
  expect(metricsUiOf(ws).over).toEqual({ [`${src.name}/queued`]: false });
});

test('a collector taken off the workspace collector list leaves the panel; put back, the panel returns', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  const panels = async () => (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).filter((p: any) => p.panelId === 'metrics');
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: ['not-this-one'] })).ok()).toBe(true);
  // the panel is still published with empty sources (the no-collectors stub basis), the card leaves
  await expect.poll(async () => (await panels())[0]?.data?.sources?.length ?? -1).toBe(0);
  await expect(metricCard(page, src.name)).toHaveCount(0);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await expect.poll(async () => (await panels())[0]?.data?.sources?.length, { timeout: 15_000 }).toBe(1);
});

test('metrics of one group stay under one header, ungrouped ones are a bucket of their own', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'a', label: 'A', group: 'Load', value: 1 }, { id: 'b', label: 'B', value: 2 }, { id: 'c', label: 'C', group: 'Load', value: 3 }, { id: 'd', label: 'D', group: 'Cache', value: 4 }]);
  await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.grp span, .mt .lb')).toHaveText(['Load', 'A', 'C', 'B', 'Cache', 'D']);
});

test('the Metrics panel is on by default, the switch lives per workspace in metrics-ui.json, and a new workspace of the project starts with the newest layout of a sibling', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await src.approve(page);
  const p1 = tmp('proj1'), p2 = tmp('proj2'), names = [uniq('pa'), uniq('pb'), uniq('pc')];
  const ids = [await createWs(page, names[0], { project: p1 }), await createWs(page, names[1], { project: p1 }), await createWs(page, names[2], { project: p2 })];
  for (const ws of ids) { expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name] })).ok()).toBe(true); }
  const toggle = async (on: boolean) => { await page.locator('#pview').click(); const box = page.locator('#viewMenu label', { hasText: 'Metrics' }).locator('input'); await box.setChecked(on); };
  await open(page, names[0]);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toBeVisible(); // fresh: on by default
  await expect.poll(() => metricsUiOf(ids[0]).panel).toBe(true);
  await toggle(false);
  await expect(metricCard(page, src.name)).toHaveCount(0);
  await expect.poll(() => metricsUiOf(ids[0]).panel).toBe(false); // the click landed in the layout file
  const later = uniq('pd'), laterId = await createWs(page, later, { project: p1 });
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: laterId, metricCollectors: [src.name] })).ok()).toBe(true);
  await open(page, later);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toHaveCount(0); // same project, created after the switch: seeded at open
  expect(metricsUiOf(laterId).panel).toBe(false);
  await open(page, names[1]);
  await expect(metricCard(page, src.name)).toHaveCount(0); // same project, existing: seeded too
  await open(page, names[2]);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toBeVisible(); // other project: no seed, the default is on
  expect(metricsUiOf(ids[2]).panel).toBe(true);
  await page.reload();
  await open(page, names[1]);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toHaveCount(0); // persisted
  await toggle(true);
  await open(page, names[0]);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toHaveCount(0); // the other workspace keeps its own copy off: no live sync between the two
});

test('each workspace of a project hides sources of its own: default all, kept over a reload, a later source is visible', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  a.set(METRICS); b.set(METRICS);
  await a.approve(page); await b.approve(page);
  const proj = tmp('projsel'), nA = uniq('sa'), nB = uniq('sb');
  const idA = await createWs(page, nA, { project: proj }), idB = await createWs(page, nB, { project: proj });
  for (const ws of [idA, idB]) expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  await metricsUiOn(page, idA);
  await metricsUiOn(page, idB); // each workspace switches its own panel on
  const box = (src: string) => page.locator('.ms-cfg label[data-src]', { hasText: src }).locator('input');
  const menu = async () => { if (!(await page.locator('.ms-cfg').isVisible())) await metricsBlock(page).locator('.ms-gear').click(); };
  await open(page, nA);
  await expect(metricCard(page, a.name)).toBeVisible();
  await expect(metricCard(page, b.name)).toBeVisible(); // default: all
  await menu();
  await box(a.name).uncheck();
  await expect(metricCard(page, a.name)).toHaveCount(0);
  await expect(metricCard(page, b.name)).toBeVisible();
  await open(page, nB);
  await expect(metricCard(page, a.name)).toBeVisible(); // the other workspace is untouched
  await expect(metricCard(page, b.name)).toBeVisible();
  await page.reload();
  await open(page, nA);
  await expect(metricCard(page, b.name)).toBeVisible();
  await expect(metricCard(page, a.name)).toHaveCount(0); // persisted
  const c = fakeMetricCollector(); c.set(METRICS); await c.approve(page);
  for (const ws of [idA, idB]) expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name, c.name] })).ok()).toBe(true);
  await expect(metricCard(page, c.name)).toBeVisible({ timeout: 15_000 }); // a source added later shows by default
  await expect(metricCard(page, a.name)).toHaveCount(0);
});

test('a wide panel lays the metrics out as a grid of tiles, a narrow one as one column; group headers span the width', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name), panelW = (px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);
  await expect.poll(async () => { await panelW(1750); return (await page.locator('#panels').boundingBox())!.width; }).toBeGreaterThan(1200);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.mt', { hasText: 'Queued' }).locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  const cols = () => card.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  await expect(card.locator('.mt', { hasText: 'Cache used' })).toHaveAttribute('title', 'Cache used: 1,235 %\nShare of the cache in use.'); // the hint follows on a new line; a tile may cut its label or value: the title has both
  expect(await cols()).toBeGreaterThan(4); // a 180px tile minimum packs more than the old five columns
  const tileW = () => card.locator('.mt').first().evaluate((e) => e.getBoundingClientRect().width);
  expect(await tileW()).toBeGreaterThanOrEqual(180);
  // a panel of about 800px of cards holds four tiles per row (the 180px minimum wins under 940px)
  const inner = () => page.locator('#panels .ms-list').evaluate((e) => { const cs = getComputedStyle(e); return e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); });
  await panelW(800); await panelW(800 + 800 - (await inner()));
  await expect.poll(inner).toBeCloseTo(800, -1);
  expect(await cols()).toBe(4);
  await panelW(1750); await panelW(1750 + 1750 - (await inner()));
  const w = (sel: string) => card.locator(sel).first().evaluate((e) => e.getBoundingClientRect().width);
  expect(await w('.grp')).toBeGreaterThan(4 * (await w('.mt')));
  // the time axis footer is hidden in the grid: only the card padding is left under the last tile
  expect(await card.evaluate((e) => e.getBoundingClientRect().bottom - [...e.querySelectorAll('.mt')].at(-1)!.getBoundingClientRect().bottom)).toBeLessThan(8);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-wide.png') });
  await expect.poll(async () => { await panelW(400); return cols(); }).toBe(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-narrow.png') });
});

test('group headers are hidden by default, the metrics flow in the script order, and the gear popover brings the headers back and is kept over a reload', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const { ws } = await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), panelW = (px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);
  await expect(card).toHaveClass(/st-ok/);
  const order = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  await expect(card.locator('.grp')).toHaveCount(0);
  await expect(card.locator('.mt .lb')).toHaveText(order);
  await expect.poll(async () => { await panelW(1750); return (await page.locator('#panels').boundingBox())!.width; }).toBeGreaterThan(1200);
  const cols = () => card.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  expect(await cols()).toBeGreaterThan(3);
  // tiles flow across the former groups: no group blocks the grid
  const top = (l: string) => card.locator('.mt', { hasText: l }).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  expect(await top('Verdict')).toBe(await top('Running')); // tiles of former groups share a row: no group blocks the flow
  expect(await top('Cache free')).toBeGreaterThanOrEqual(await top('Running')); // one flow, wrap or not
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-nogroups-wide.png') });
  await expect.poll(async () => { await panelW(400); return cols(); }).toBe(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-nogroups-narrow.png') });
  // switch the headers on in the gear popover of the panel head: they are back, in the grouped order
  await metricsBlock(page).locator('.ms-gear').click();
  await page.locator('.ms-cfg input[data-k="groups"]').setChecked(true);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  await expect.poll(() => metricsUiOf(ws).groups).toBe(true);
  await page.reload();
  await expect(metricCard(page, src.name).locator('.grp span')).toHaveText(['Load', 'Cache']);
  await metricsBlock(page).locator('.ms-gear').click();
  await page.locator('.ms-cfg input[data-k="groups"]').setChecked(false);
  await expect(metricCard(page, src.name).locator('.grp')).toHaveCount(0);
  await expect.poll(() => metricsUiOf(ws).groups).toBe(false);
});

test('a workspace created later shows the full history of a source at once', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  const { ws: a } = await metricsWorkspace(page, src);
  const hist = async (ws: string) => (await panelsOf(page, ws)).find((p) => p.panelId === 'metrics')?.data.sources[0].metrics.find((m: any) => m.id === 'queued')?.hist ?? [];
  await expect.poll(async () => (await hist(a)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const before = (await hist(a)).length;
  const wsName = uniq('mx'), b = await createWs(page, wsName);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: b, metricCollectors: [src.name] })).ok()).toBe(true);
  // no wait for a poll of its own: the history is the one of the source
  await expect.poll(async () => (await hist(b)).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(before);
  expect((await hist(b)).slice(0, before)).toEqual((await hist(a)).slice(0, before));
  await page.goto('/');
  await metricsUiOn(page, b);
  await open(page, wsName);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' }).locator('.sp svg')).toHaveCount(1, { timeout: 5_000 });
});

test('cards and tiles reorder by drag and Alt+Arrow, the order is kept per workspace over a reload, Reset order in the dots menu undoes it', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  const drag = METRICS.map((m) => (m.id === 'cfree' ? { ...m, state: 'bad' } : m)); // a state tile takes part in the drag
  a.set(drag); b.set([{ id: 'x', label: 'Alpha', value: 1 }]);
  await page.setViewportSize({ width: 1400, height: 1800 }); // both cards on screen: no scroll between a hover and the press
  const { ws, wsName } = await metricsWorkspace(page, a);
  await b.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  const names = [a.name, b.name].sort(), [first, second] = names;
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ w: 440, x: 16, t: 56, b: 16 })), `jarvis.panel.${ws}`);
  await page.reload();
  await open(page, wsName); // reloaded at the stored 440: the list-mode single column the drag order below is written for
  const cards = () => page.locator('#panels section.pn[data-panel="metrics"] .ms').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.src));
  const labels = () => metricCard(page, a.name).locator('.mt .lb').allTextContents();
  await expect.poll(cards).toEqual(names);
  await expect(metricCard(page, a.name)).toHaveClass(/st-ok/);
  for (const n of names) await expect(metricCard(page, n).locator('.sp svg').first()).toHaveCount(1, { timeout: 20_000 }); // both cards have history: drag only after that, or the layout moves under the pointer
  const base = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  expect(await labels()).toEqual(base);
  const order = () => metricsUiOf(ws).order;
  expect(order()).toEqual({ s: [], m: {} }); // the layout file of this workspace holds no order

  // a card by its top-rule grip: the drop mark shows over the identity tag, the order is stored and survives a reload
  const hd = (n: string) => metricCard(page, n).locator('.ms-tag');
  await metricCard(page, second).locator('.mo-s').hover();
  await page.mouse.down();
  await hd(first).hover({ position: { x: 40, y: 3 } });
  await expect.poll(async () => { await hd(first).hover({ position: { x: 40 + Math.floor(Math.random() * 20), y: 3 } }); return metricCard(page, first).getAttribute('class'); }).toMatch(/mo-before/);
  await page.mouse.up();
  await expect.poll(cards).toEqual([second, first]);
  await expect(page.locator('#panels .mo-before, #panels .mo-after, #panels .mo-drag')).toHaveCount(0);
  await expect.poll(() => order().s).toEqual([second, first]);
  await page.reload();
  await expect.poll(cards).toEqual([second, first]);

  // a tile of the single column: the last one goes first, even over the former group border
  const tile = (l: string) => metricCard(page, a.name).locator('.mt', { hasText: l });
  await expect(metricCard(page, a.name)).toHaveClass(/st-ok/);
  await expect(tile('Cache free')).toHaveClass(/lv-bad/);
  await tile('Cache free').hover();
  await page.mouse.down();
  await overUntil(tile('Running'), /mo-before/, 60, 12); // y 12: the identity tag straddles the first row's top rule
  await page.mouse.up();
  const moved = ['Cache free', ...base.slice(0, -1)];
  await expect.poll(labels).toEqual(moved);
  await expect.poll(() => order().m[a.name]?.slice(0, 2) ?? []).toEqual(['cfree', 'running']); // the debounced PATCH needs a moment; a throw would end the poll
  await page.reload();
  await expect.poll(labels).toEqual(moved);

  // Alt+Arrow on the focused grip moves the tile and keeps the focus; an edge does nothing; a plain arrow does not move
  const grip = tile('Cache free').locator('.mo');
  await grip.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(labels).toEqual(['Running', 'Cache free', ...base.slice(1, -1)]);
  await expect(grip).toBeFocused();
  await page.keyboard.press('ArrowDown');
  expect(await labels()).toEqual(['Running', 'Cache free', ...base.slice(1, -1)]);
  await metricCard(page, a.name).locator('.mt').first().locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowUp');
  expect((await labels())[0]).toBe('Running');

  // a poll while dragging does not drop the tile; the new value shows after the drop
  a.set(drag.map((m) => (m.id === 'queued' ? { ...m, value: 8 } : m)));
  await tile('Queued').hover();
  await page.mouse.down();
  await tile('Reason').hover({ position: { x: 60, y: 3 } });
  await tile('Reason').hover({ position: { x: 62, y: 3 } });
  await page.waitForTimeout(2500); // the source polls every second
  await expect(tile('Queued')).toHaveClass(/mo-drag/);
  await page.mouse.up();
  await expect(tile('Queued').locator('.vl')).toHaveText('8', { timeout: 10_000 });

  // Reset order in the Panel metrics tab of Workspace setup: the script order is back, the saved order is empty again
  await openSetup(page, ws, 'metrics');
  await expect(page.locator('#wsSetup .mt-crow')).toHaveCount(2); // wait for the tab's own load, or the reset races it
  await page.locator('#wsSetup').getByRole('button', { name: 'Reset order' }).click();
  await page.locator('#wsSetup').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect.poll(cards).toEqual(names);
  await expect.poll(labels).toEqual(base);
  await expect.poll(order).toEqual({ s: [], m: {} });
});

// The card drop lines paint 6px outside the card boxes, in the list margins where no card's own
// dragover reaches: those margins resolve to the edge of the card they belong to, so the strip's own
// spot takes the drop (before this it stayed painted over a refused drop: the pointer on the line
// did nothing, the same drop one row lower worked, a dead zone next to a live one). A tile cannot
// cross cards, so over the gap its mark clears instead of lingering as a dead strip.
test('a drop parked on the card strip\'s own spot in the margin lands there; a tile leaves no strip over the gap', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  a.set(METRICS); b.set([{ id: 'x', label: 'Alpha', value: 1 }]);
  await page.setViewportSize({ width: 1400, height: 1800 });
  const { ws, wsName } = await metricsWorkspace(page, a);
  await b.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ w: 440, x: 16, t: 56, b: 16 })), `jarvis.panel.${ws}`);
  await page.reload();
  await open(page, wsName);
  const cards = () => page.locator('#panels section.pn[data-panel="metrics"] .ms').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.src));
  await expect.poll(async () => (await cards()).length).toBe(2);
  for (const n of [a.name, b.name]) await expect(metricCard(page, n).locator('.sp svg').first()).toHaveCount(1, { timeout: 20_000 }); // history first: the layout must not move under the pointer
  const [first, second] = (await cards()) as [string, string];
  // the lower card dragged up, the pointer parked on the bare margin above the first card, right of the
  // tag and the grip: exactly where its mo-before line paints, outside every drop-target box
  const ub = (await metricCard(page, first).boundingBox())!;
  const spot = { x: ub.x + ub.width - 6, y: ub.y - 6 };
  await metricCard(page, second).locator('.mo-s').hover();
  await page.mouse.down();
  await expect.poll(async () => { await page.mouse.move(spot.x + Math.floor(Math.random() * 4), spot.y, { steps: 2 }); return metricCard(page, first).getAttribute('class'); }).toMatch(/mo-before/);
  expect(await page.locator('#panels .mo-before, #panels .mo-after').count()).toBe(1); // exactly one zone marks the position
  await page.mouse.up();
  await expect.poll(cards).toEqual([second, first]); // the strip's own spot took the drop
  await expect.poll(() => metricsUiOf(ws).order.s).toEqual([second, first]);
  // a tile over the margin between the cards: no strip over the gap, and the drop does nothing
  const [up, down] = (await cards()) as [string, string];
  const tile = metricCard(page, down).locator('.mt').last();
  const fb = (await metricCard(page, up).boundingBox())!;
  await tile.hover();
  await page.mouse.down();
  await page.mouse.move(fb.x + fb.width - 6, fb.y + fb.height + 5, { steps: 6 });
  await expect.poll(() => page.locator('#panels .mo-before, #panels .mo-after').count()).toBe(0);
  await page.mouse.up();
  expect(await cards()).toEqual([up, down]);
});

test('with group headers on a tile moves inside its group, a drop into another group hops the whole group over it, and Alt+arrow stays inside the group', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(METRICS);
  await page.setViewportSize({ width: 1400, height: 1800 });
  const { ws } = await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name);
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 440 })); // the two-tile-column layout the group hops below are written for
  const labels = () => card.locator('.mt .lb').allTextContents();
  const tile = (l: string) => card.locator('.mt', { hasText: l });
  await expect(card).toHaveClass(/st-ok/);
  const base = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  expect(await labels()).toEqual(base);
  const drag = async (from: string, to: string, after = false) => {
    await tile(from).hover();
    await page.mouse.down();
    // dragover fires on moves only: nudge the pointer over the target until the mark shows
    await overUntil(tile(to), after ? /mo-after/ : /mo-before/, 60, after ? 30 : 3);
    await page.mouse.up();
  };
  // a drop on the card's identity tag is not a metric target: the mark of the last target goes away
  await tile('Cache free').hover();
  await page.mouse.down();
  await overUntil(tile('Cache used'), /mo-before/, 60);
  await card.locator('.ms-tag').hover({ position: { x: 60, y: 3 } });
  await expect.poll(async () => { await card.locator('.ms-tag').hover({ position: { x: 60 + Math.floor(Math.random() * 20), y: 3 } }); return card.locator('.mo-before, .mo-after').count(); }).toBe(0);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(metricsUiOf(ws).order).toEqual({ s: [], m: {} }); // a drop nowhere saves nothing
  await drag('Queued', 'Running'); // inside Load
  await expect.poll(labels).toEqual(['Queued', 'Running', ...base.slice(2)]);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  await expect.poll(() => metricsUiOf(ws).order.m[src.name] ?? null).toEqual(['queued', 'running', 'verdict', 'reason', 'gone', 'cused', 'cfree']); // the whole order: the moved ids sit in their slots (inSlots), the other groups keep theirs
  // another group: the Cache group hops above Load, the dragged tile lands at the boundary facing the drop
  await drag('Cache free', 'Running');
  await expect.poll(labels).toEqual(['Cache used', 'Cache free', 'Queued', 'Running', ...base.slice(2, 5)]);
  await expect(card.locator('.grp span')).toHaveText(['Cache', 'Load']);
  await expect.poll(() => metricsUiOf(ws).order.m[src.name] ?? null).toEqual(['cused', 'cfree', 'queued', 'running', 'verdict', 'reason', 'gone']);
  // and back down: the group hops under Load again, the dragged tile lands at its other end
  await drag('Cache free', 'Queued', true);
  await expect.poll(labels).toEqual(['Queued', 'Running', 'Cache free', 'Cache used', ...base.slice(2, 5)]);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  await expect.poll(() => metricsUiOf(ws).order.m[src.name] ?? null).toEqual(['queued', 'running', 'cfree', 'cused', 'verdict', 'reason', 'gone']);
  // Alt+Up on the first tile of its group does nothing, also over the group border: the keyboard stays inside the group
  const saved = metricsUiOf(ws);
  await tile('Cache free').locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await tile('Cache used').locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(300);
  expect(metricsUiOf(ws)).toEqual(saved); // nothing moved, nothing saved
  await page.keyboard.press('Alt+ArrowUp'); // inside Cache: moves
  await expect.poll(labels).toEqual(['Queued', 'Running', 'Cache used', 'Cache free', ...base.slice(2, 5)]);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
});

test('a wide panel tiles the card: every tile takes one grid column, a long text wraps in its tile instead of spanning the row, and a drag reorders the tiles', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([...METRICS, { id: 'long', label: 'Long reason', group: 'Load', value: 'only 3 of 30 samples in the window because the pool was just restarted and the collector is still warming up while the queue drains, so the verdict stays on hold until enough samples have arrived in the rolling window to trust the percentiles again', text: true }]);
  await page.setViewportSize({ width: 1400, height: 1800 });
  const { ws } = await metricsWorkspace(page, src, {});
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 900 })); // the geometry a user who widened the panel gets (the app's own path, testhooks)
  const card = metricCard(page, src.name);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.ft')).toHaveCount(0); // the axis footer is gone, in every layout
  await expect(card).toHaveCSS('display', 'grid');
  // one grid column each: the text tiles are as wide as the number tiles
  const widths = await card.locator('.mt').evaluateAll((ts) => ts.map((t) => Math.round(t.getBoundingClientRect().width)));
  expect(widths.length).toBeGreaterThan(4);
  expect(new Set(widths).size).toBe(1);
  // the long text wraps inside its tile and is cut with a More button, it does not stretch the card
  const txt = card.locator('.mt', { hasText: 'Long reason' }).locator('.txt');
  await expect(txt).toBeVisible();
  await expect(card.locator('.mt', { hasText: 'Long reason' }).locator('.more')).toBeVisible();
  const [scrollWidth, clientWidth] = await card.evaluate((c) => [c.scrollWidth, c.clientWidth]); // both widths from one node state: an SSE event can detach the card between two evaluates
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
  // a drag up a row in the grid reorders the tiles
  const tile = (l: string) => card.locator('.mt', { hasText: l });
  await tile('Cache used').hover();
  await page.mouse.down();
  await overUntil(tile('Queued'), /mo-before/, 30, 20);
  await page.mouse.up();
  await expect.poll(() => card.locator('.mt .lb').allTextContents()).toEqual(['Running', 'Cache used', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache free', 'Long reason']);
  await expect.poll(() => metricsUiOf(ws).order.m[src.name] ?? null).toEqual(['running', 'cused', 'queued', 'verdict', 'reason', 'gone', 'cfree', 'long']);
});

test('a state on a number gives the row a level class, a tint and the level word in its name; no state is neutral; a stale card shows none; text chips are unchanged', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([
    { id: 'a', label: 'Alpha', value: 10, state: 'ok' },
    { id: 'b', label: 'Beta', value: 78, unit: '%', state: 'warn' },
    { id: 'c', label: 'Gamma', value: 6.2, state: 'bad' },
    { id: 'd', label: 'Delta', value: 12 },
    { id: 'e', label: 'Epsilon', value: 'up', state: 'ok' },
  ]);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), row = (l: string) => card.locator('.mt', { hasText: l });
  await expect(row('Alpha')).toHaveClass(/lv-ok/);
  await expect(row('Alpha')).toHaveAttribute('aria-label', /, ok$/);
  await expect(row('Beta')).toHaveClass(/lv-warn/);
  await expect(row('Beta')).toHaveAttribute('aria-label', /, Warning$/);
  await expect(row('Beta')).toHaveAttribute('title', /, Warning$/);
  await expect(row('Beta').locator('.vl')).toHaveClass(/warn/);
  expect(await row('Beta').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(51, 41, 15)'); // var(--warn-bg)
  await expect(row('Gamma')).toHaveClass(/lv-bad/);
  await expect(row('Gamma')).toHaveAttribute('aria-label', /, Critical$/);
  await expect(row('Gamma')).toHaveAttribute('title', /, Critical$/);
  expect(await row('Gamma').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(58, 27, 32)'); // var(--crit-bg)
  await expect(card.locator('.bd')).toHaveCount(0); // no visible badge
  await expect(row('Delta')).not.toHaveClass(/lv-/);
  await expect(row('Delta')).not.toHaveAttribute('aria-label', /.*/);
  await expect(row('Epsilon')).not.toHaveClass(/lv-/);
  await expect(row('Epsilon').locator('.chip')).toHaveClass(/ok/);
  // Graphs off: the level stays
  await page.evaluate(() => document.body.classList.add('no-spark'));
  await expect(row('Gamma')).toHaveClass(/lv-bad/);
  // a failed poll takes the whole card away, a stale one drops the levels
  src.mode('exit');
  await expect(card).toHaveCount(0, { timeout: 20_000 });
});
