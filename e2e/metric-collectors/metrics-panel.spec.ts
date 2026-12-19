import { test, expect, patch, fakeMetricCollector, metricsWorkspace, metricsCleanup, metricsBlock, metricCard, type Page } from '../helpers.ts';
import { expectNoHOverflow } from '../ux-support.ts';

// Phase: the Metrics panel content and header. One 640px breakpoint on the #panels container, the header chips
// (the failed collector opens it in Workspace setup), verdict tints without stripes, the tile grid, the
// sparkline tooltip and the narrow "N issues" chip.
test.afterEach(({ page }) => metricsCleanup(page));

const panelW = (page: Page, px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);

test('tiles are never under 240px and at most five sit in one row; the flat sparkline runs through the vertical middle', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: 10 })));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await expect(card.locator('.mt').first().locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  await panelW(page, 1500);
  await expect.poll(async () => (await metricsBlock(page).boundingBox())!.width).toBeGreaterThan(1400);
  const rows = await card.locator('.mt').evaluateAll((els) => {
    const tiles = els.map((e) => { const r = e.getBoundingClientRect(); return { w: r.width, top: Math.round(r.top) }; });
    const perRow = new Map<number, number>();
    for (const t of tiles) perRow.set(t.top, (perRow.get(t.top) ?? 0) + 1);
    return { min: Math.min(...tiles.map((t) => t.w)), maxPerRow: Math.max(...perRow.values()) };
  });
  expect(rows.min).toBeGreaterThanOrEqual(240);
  expect(rows.maxPerRow).toBeLessThanOrEqual(5);
  // a series with no spread sits in the vertical middle of the plot, not on its bottom line
  const y = await card.locator('.mt').first().locator('.sp path.ln').evaluate((e) => (e as SVGPathElement).getBBox().y);
  expect(y).toBeGreaterThan(8);
  expect(y).toBeLessThan(18);
});

test('the wide header: a failed collector is a "1 failed" chip that opens Workspace setup on it; a stale one warns', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  await panelW(page, 900); // a wide panel keeps the separate count chips (C5 collapses them only under 520px)
  src.mode('exit');
  await expect(metricCard(page, src.name)).toHaveCount(0, { timeout: 15_000 });
  const chip = blk.locator('.pn-sum-w .chip.crit');
  await expect(chip).toHaveText('1 failed');
  await expect(chip).toHaveAttribute('role', 'button');
  await chip.click();
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.dtab[data-tab="collectors"]')).toHaveAttribute('aria-selected', 'true');
  await expect(dlg.locator('.dtab[data-tab="collectors"]')).toHaveText('Metric collectors');
  await expect(dlg.locator('.md-row.sel')).toHaveAttribute('data-name', src.name);
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  src.mode('ok');
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/, { timeout: 30_000 });
  await expect(blk.locator('.pn-sum-w .chip')).toHaveText(['1 collector']); // nothing wrong: the neutral total
});

test('Graphs is a pressed toggle, folds away with the section; the Settings button and the "N hidden" link open the Metrics tab', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hidden one', value: 2, default: false }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(blk.locator('.ms .mt')).toHaveCount(1, { timeout: 15_000 }); // the default:false metric starts hidden
  const graphs = blk.getByRole('button', { name: 'Graphs' });
  await expect(graphs).toHaveAttribute('aria-pressed', 'true');
  expect(await graphs.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(79, 216, 255, 0.18)');
  const hid = blk.locator('.ms-hide');
  await expect(hid).toHaveText('1 hidden');
  await hid.click();
  await expect(page.locator('#wsSetup')).toBeVisible();
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveText('Metrics');
  await page.keyboard.press('Escape');
  const settings = blk.getByRole('button', { name: 'Settings' });
  await expect(settings).toHaveAttribute('title', 'Metrics settings');
  await settings.click();
  await expect(page.locator('#wsSetup')).toBeVisible();
<<<<<<< /tmp/xm.ours
=======
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveText('Panel metrics'); // Q11: the tab configures the panel, not the collectors
>>>>>>> /tmp/xm.theirs
  await page.keyboard.press('Escape');
  // a folded section is its header row: no Graphs and no Settings in it, and the hover fill sits on the whole header
  await blk.locator('.pn-tog').click();
  await expect(graphs).toHaveCount(0);
  await expect(settings).toHaveCount(0);
  await expect(blk.locator('.ms-hide')).toHaveCount(0); // the hidden count appears nowhere
  await expect(blk.locator('.pn-h')).not.toContainText('hidden');
  await blk.locator('.pn-tog').click();
  await expect(graphs).toHaveAttribute('aria-pressed', 'true');
  await expect(blk.locator('.pn-h')).not.toContainText('hidden'); // expanded either: no "N hidden" line
});

test('the narrow header: the count chips collapse into one "N issues" chip, the buttons stay, one row, no overflow', async ({ page }) => {
  const bad = fakeMetricCollector(), ok = fakeMetricCollector();
  bad.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hidden one', value: 2, default: false }]);
  ok.set([{ id: 'w1', label: 'Warn one', value: 5, state: 'warn' }, { id: 'w2', label: 'Warn two', value: 6, state: 'warn' }]);
  const { ws } = await metricsWorkspace(page, bad);
  await ok.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [bad.name, ok.name] })).ok()).toBe(true);
  const blk = metricsBlock(page);
  await expect(metricCard(page, ok.name).locator('.mt')).toHaveCount(2, { timeout: 15_000 });
  bad.mode('exit'); // one failed collector, two warning metrics: the parts sum to 3
  await expect(metricCard(page, bad.name)).toHaveCount(0, { timeout: 15_000 });
  await panelW(page, 440);
  const one = blk.locator('.pn-sum .pn-sum-1');
  await expect(one).toHaveText('3 issues');
  await expect(one).toHaveClass(/crit/); // a failed part is present, so the worst colour wins
  await expect(one).toHaveAttribute('title', '1 failed, 2 warning, 1 ok'); // the parts in the title
  await expect(blk.locator('.ms-hide')).toHaveCount(0); // the hidden metric of the failed collector shows no count
  const graphs = blk.getByRole('button', { name: 'Graphs' });
  await expect(graphs).toBeVisible();
  await expect(graphs).toHaveAttribute('aria-pressed', 'true');
  await expect(blk.getByRole('button', { name: 'Settings' })).toBeVisible();
  const head = blk.locator('.pn-h');
  expect((await head.boundingBox())!.height).toBeLessThanOrEqual(40); // everything in one header row
  await expectNoHOverflow(head);
  // wide again: the separate chips are back, the "N issues" chip is gone from the screen
  await panelW(page, 900);
  await expect(blk.locator('.pn-sum-w .chip')).toHaveText(['1 failed', '2 warning', '1 ok']);
  await expect(one).toBeHidden();
});

test('a hovered sparkline shows a tooltip with the value and the time, and a guide line; the label keeps 120px and no text is under 11px', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued', group: 'Load', value: 5 }, { id: 'h', label: 'Hit rate', group: 'Load', value: 72, unit: '%' }, { id: 'n', label: 'No group', value: 1 }]);
  await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  const sp = card.locator('.mt', { hasText: 'Queued' }).locator('.sp');
  await expect(sp.locator('svg')).toHaveCount(1, { timeout: 15_000 });
  await sp.hover();
  await expect(sp.locator('.sp-tip')).toBeVisible();
  await expect(sp.locator('.sp-tip')).toHaveText(/ at \d\d:\d\d$/);
  await expect(sp.locator('.sp-guide')).toBeVisible();
  await sp.hover({ position: { x: 4, y: 12 } });
  await expect(sp.locator('.sp-tip')).toBeVisible();
  await card.locator('.ms-h').hover(); // the pointer leaves the plot: the tooltip goes
  await expect(sp.locator('.sp-tip')).toHaveCount(0);
  // the label column never shrinks below 120px, and no text in the zone is under the 11px floor
  expect(await card.locator('.lb').first().evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThanOrEqual(120);
  const small = await blk.locator('.pn-body').evaluate((e) => [...e.querySelectorAll('*')].filter((x) => parseFloat(getComputedStyle(x).fontSize) < 11).length);
  expect(small).toBe(0);
  // every group heading sits 12px under what is above it
  const tops = await card.locator('.grp').evaluateAll((els) => els.map((e) => getComputedStyle(e).marginTop));
  expect(tops).toEqual(tops.map(() => '12px'));
});

test('a text tile takes one grid column like the others, wraps and clamps in it, and opens its full text in a popover', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([
    { id: 'reason', label: 'Reason', text: true, value: `the queue is growing faster than the workers drain it, which has happened every afternoon this week and needs a bigger pool before the evening peak, and the percentile latencies have started to creep up as well` },
    { id: 'n', label: 'Plain number', value: 3 },
  ]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await panelW(page, 1000);
  await expect.poll(async () => (await metricsBlock(page).boundingBox())!.width).toBeGreaterThan(900);
  const txt = card.locator('.mt', { hasText: 'the queue is growing' }).locator('.txt');
  await expect(txt).toBeVisible();
  const tileW = (l: string) => card.locator('.mt', { hasText: l }).evaluate((e) => Math.round(e.getBoundingClientRect().width));
  expect(await tileW('the queue is growing')).toBe(await tileW('Plain number')); // one column, like every other tile
  expect(await txt.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // clamped
  const more = card.getByRole('button', { name: 'More' });
  await expect(more).toBeVisible();
  await expect(card.locator('.mt', { hasText: 'the queue is growing' })).toHaveAttribute('title', new RegExp('^Reason: the queue is growing')); // the title holds the full text
  await more.click();
  const pop = page.locator('.ms-pop');
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('before the evening peak');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await expect(more).toBeFocused();
  // a short text tile clamps nothing: no button
  src.set([{ id: 'reason', label: 'Reason', text: true, value: 'all good' }, { id: 'n', label: 'Plain number', value: 3 }]);
  await expect(card.locator('.mt .more')).toHaveCount(0, { timeout: 15_000 });
});

