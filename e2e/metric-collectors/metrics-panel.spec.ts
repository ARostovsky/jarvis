import { test, expect, patch, fakeMetricCollector, metricsWorkspace, metricsCleanup, metricsBlock, metricCard, uniq, createWs, metricsUiOn, open, type Page } from '../helpers.ts';
import { expectNoHOverflow } from '../ux-support.ts';

// Phase: the Metrics panel content and header. One 640px breakpoint on the #panels container, the header chips
// (the failed collector opens the collectors dialog), verdict tints without stripes, the tile grid, the
// sparkline tooltip and the narrow "N issues" chip.
test.afterEach(({ page }) => metricsCleanup(page));

const panelW = (page: Page, px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);

test('tiles are never under 180px; the flat sparkline runs through the vertical middle', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: 10 })));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await expect(card.locator('.mt').first().locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  await panelW(page, 1500);
  await expect.poll(async () => (await metricsBlock(page).boundingBox())!.width).toBeGreaterThan(1400);
  const rows = await card.locator('.mt').evaluateAll((els) => {
    const tiles = els.map((e) => e.getBoundingClientRect().width);
    return { min: Math.min(...tiles) };
  });
  expect(rows.min).toBeGreaterThanOrEqual(180);
  // a series with no spread sits in the vertical middle of the plot, not on its bottom line
  const y = await card.locator('.mt').first().locator('.sp path.ln').evaluate((e) => (e as SVGPathElement).getBBox().y);
  expect(y).toBeGreaterThan(8);
  expect(y).toBeLessThan(18);
});

test('the wide header: a failed collector is a "1 failed" chip with the error in its tooltip that opens the collectors dialog on it', async ({ page }) => {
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
  await expect(chip).toHaveAttribute('title', /Last poll failed: fake metric collector: backend refused the request/); // the error line in the tooltip (M8)
  await chip.click();
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row.sel')).toHaveAttribute('data-name', src.name); // the failing collector, preselected
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  src.mode('ok');
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/, { timeout: 30_000 });
  await expect(blk.locator('.pn-sum-w .chip')).toHaveText(['1 collector']); // nothing wrong: the neutral total
});

test('Graphs is a pressed toggle, folds away with the section; the Panel metrics button opens the panel-layout tab, no hidden count anywhere', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hidden one', value: 2, default: false }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(blk.locator('.ms .mt')).toHaveCount(1, { timeout: 15_000 }); // the default:false metric starts hidden
  const graphs = blk.getByRole('button', { name: 'Graphs' });
  await expect(graphs).toHaveAttribute('aria-pressed', 'true');
  expect(await graphs.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(79, 216, 255, 0.18)');
  const settings = blk.getByRole('button', { name: 'Panel metrics' }); // Q11/S5: the button names the tab it opens
  await expect(settings).toHaveAttribute('title', 'Metrics settings');
  await settings.click();
  await expect(page.locator('#wsSetup')).toBeVisible();
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveText('Panel metrics'); // Q11: the tab configures the panel, not the collectors
  await page.keyboard.press('Escape');
  // a folded section is its header row: no Graphs, no Panel metrics and no hidden count in it, and the hover fill sits on the whole header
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
  await expect(blk.getByRole('button', { name: 'Panel metrics' })).toBeVisible();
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
  await expect(page.locator('.sp-tip')).toBeVisible();
  await expect(page.locator('.sp-tip')).toHaveText(/ at \d\d:\d\d$/);
  await expect(sp.locator('.sp-guide')).toBeVisible();
  await sp.hover({ position: { x: 4, y: 12 } });
  await expect(page.locator('.sp-tip')).toBeVisible();
  await card.locator('.ms-tag').hover(); // the pointer leaves the plot: the tooltip goes
  await expect(page.locator('.sp-tip')).toHaveCount(0);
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
  // both tiles in one polled read: the panel re-renders on every poll round, and two separate reads can straddle a rebuild
  await expect.poll(async () => {
    const ws = await card.locator('.mt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    return ws.length === 2 && ws[0] > 0 && ws[0] === ws[1];
  }, { message: 'one column, like every tile' }).toBe(true);
  await expect.poll(() => txt.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // clamped
  const more = card.getByRole('button', { name: 'More' });
  await expect(more).toBeVisible();
  await expect(card.locator('.mt', { hasText: 'the queue is growing' })).toHaveAttribute('title', new RegExp('^Reason: the queue is growing')); // the title holds the full text
  const pop = page.locator('.ms-pop');
  // the whole open-close cycle, retried: the panel re-renders on every poll round (the collector polls every
  // second here), and a rebuild inside the open popover detaches the trigger, so the close guard skips the
  // refocus and no wait can ever see the button focused; the next cycle opens on the live node again
  let focused = false;
  for (let i = 0; i < 15 && !focused; i++) {
    await more.click();
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('before the evening peak');
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    focused = await more.evaluate((e) => document.activeElement === e);
  }
  expect(focused).toBe(true);
  // a short text tile clamps nothing: no button
  src.set([{ id: 'reason', label: 'Reason', text: true, value: 'all good' }, { id: 'n', label: 'Plain number', value: 3 }]);
  await expect(card.locator('.mt .more')).toHaveCount(0, { timeout: 15_000 });
});


test('variant B: no collector name row and no axis footer, the identity is the overlay tag with the name and the poll time', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'two', label: 'Two', value: 2 }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  await expect(card.locator('.mt').first()).toBeVisible({ timeout: 15_000 });
  await panelW(page, 900); // the wide tile grid the mockup measured
  // the name row and the axis footer are gone from the DOM, in both layouts
  await expect(card.locator('.ms-h, .ms-name, .ms-time, .ft, .ax')).toHaveCount(0);
  const tag = card.locator('.ms-tag');
  await expect(tag).toBeVisible();
  await expect(tag).toContainText(src.name);
  await expect(tag.locator('.tm')).toHaveText(/^\d\d:\d\d$/); // the last-poll time rides on the tag
  await expect(card.locator('.mo-s')).toBeAttached(); // the reorder grip overlays the block's top rule
  // the tag straddles the block's top rule: half above it, half over the first tile. One poll over both
  // boxes: a rebuild between two reads detaches the tag mid-measure.
  await expect.poll(async () => {
    const tb = await tag.boundingBox(), cb = await card.boundingBox();
    return !!tb && !!cb && Math.abs(cb.y - tb.y - 9) <= 1 && Math.abs(tb.y + tb.height - (cb.y + 9)) <= 1;
  }).toBe(true);
  // the frame is a pseudo-element that stops exactly at the rule
  expect(await tag.evaluate((e) => getComputedStyle(e, '::before').borderBottomWidth)).toBe('0px');
  // narrow panel: the list rows keep the same tag, still no name row
  await panelW(page, 440);
  await expect(tag).toBeVisible();
  await expect(card.locator('.ms-h, .ms-name, .ms-time, .ft, .ax')).toHaveCount(0);
  await expectNoHOverflow(blk.locator('.pn-body'));
});

test('the universal header tier: the controls share one 24px line, the chips 22px, the row 29px', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(blk.locator('.ms .mt')).toHaveCount(1, { timeout: 15_000 });
  await panelW(page, 900);
  // the whole tier in one evaluate: the panel re-renders on every poll round, and separate reads can straddle a rebuild
  const g = await blk.evaluate((el) => {
    const mid = (e: Element) => { const b = e.getBoundingClientRect(); return b.y + b.height / 2; };
    const title = el.querySelector('.pn-title')!, chip = el.querySelector('.pn-sum .chip')!;
    return { head: Math.round(el.querySelector('.pn-h')!.getBoundingClientRect().height), title: Math.round(title.getBoundingClientRect().height),
      chip: Math.round(chip.getBoundingClientRect().height), btns: [...el.querySelectorAll('.pn-btn')].map((b) => [Math.round(b.getBoundingClientRect().height), Math.abs(mid(b) - mid(title))]),
      chipMid: Math.abs(mid(chip) - mid(title)) };
  });
  expect(g.head).toBe(29); // +1px under the top frame
  // every header control sits in the 24px tier, on one vertical centerline with the title
  for (const [h, d] of g.btns) { expect(h).toBe(24); expect(d).toBeLessThanOrEqual(1); }
  expect(g.title).toBe(24); // the title line box joins the tier
  expect(g.chip).toBe(22); // the summary chips sit 2px under the tier
  expect(g.chipMid).toBeLessThanOrEqual(1);
  await expect(blk.locator('.pn-tog')).toHaveCSS('padding-top', '2px'); // padding 3px to 2px: the row stays one tier high
});

test('the stub: a workspace the panel payload shows with no collectors says "No collectors yet." and opens the dialog (Q5)', async ({ page }) => {
  const wsName = uniq('mx'), ws = await createWs(page, wsName);
  await metricsUiOn(page, ws); // no collector exists at all: the feature-on panel publishes empty sources, the stub state
  await open(page, wsName);
  const stub = metricsBlock(page).locator('.ms-empty');
  await expect(stub).toBeVisible({ timeout: 15_000 });
  await expect(stub).toContainText('No collectors yet.');
  await stub.getByRole('button', { name: 'Open collectors dialog' }).click();
  await expect(page.locator('#collectors')).toBeVisible(); // the dialog opens on the same empty state
  await page.keyboard.press('Escape');
  await expect(page.locator('#collectors')).not.toBeVisible();
});

test('the stub: collectors exist but none are enabled in the workspace says so, not "No collectors yet."', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await src.approve(page); // the collector exists and is approved machine-wide
  const wsName = uniq('mx'), ws = await createWs(page, wsName);
  // the workspace list names another collector: nothing runs here, but the server still counts the approved one
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [uniq('off')] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, wsName);
  const stub = metricsBlock(page).locator('.ms-empty');
  await expect(stub).toBeVisible({ timeout: 15_000 });
  await expect(stub).toContainText('No collector is enabled in this workspace.');
  await expect(stub).not.toContainText('No collectors yet.');
});
