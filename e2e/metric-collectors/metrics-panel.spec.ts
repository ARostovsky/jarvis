import { test, expect, patch, fakeMetricCollector, metricsWorkspace, metricsCleanup, metricsBlock, metricCard, uniq, createWs, metricsUiOn, metricsUiOf, open, type Page } from '../helpers.ts';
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
  // every collector failed, so no card is left: the body names the collector and the error instead of staying blank
  const why = blk.locator('.ms-fail');
  await expect(why.locator('p')).toHaveCount(1);
  await expect(why).toContainText(src.name);
  await expect(why).toContainText('Last poll failed: fake metric collector: backend refused the request');
  await why.getByRole('button', { name: 'Open collectors dialog' }).click();
  await expect(page.locator('#collectors .md-row.sel')).toHaveAttribute('data-name', src.name);
  await page.keyboard.press('Escape');
  await expect(page.locator('#collectors')).not.toBeVisible();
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
  await expect(why).toHaveCount(0);
});

test('the graphs switch lives in the gear popover, not the head; the Panel metrics button opens the panel-layout tab, no hidden count anywhere', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hidden one', value: 2, default: false }]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(blk.locator('.ms .mt')).toHaveCount(1, { timeout: 15_000 }); // the default:false metric starts hidden
  await expect(blk.getByRole('button', { name: 'Graphs' })).toHaveCount(0); // the leftover head button is gone: the gear's Show graphs is the only switch
  const settings = blk.getByRole('button', { name: 'Panel metrics' }); // Q11/S5: the button names the tab it opens
  await expect(settings).toHaveAttribute('title', 'Metrics settings');
  await settings.click();
  await expect(page.locator('#wsSetup')).toBeVisible();
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#wsSetup .dtab[data-tab="metrics"]')).toHaveText('Panel metrics'); // Q11: the tab configures the panel, not the collectors
  await page.keyboard.press('Escape');
  // a folded section is its header row: no Panel metrics, no gear and no hidden count in it, and the hover fill sits on the whole header
  await blk.locator('.pn-tog').click();
  await expect(settings).toHaveCount(0);
  await expect(blk.getByRole('button', { name: 'Metrics panel settings' })).toHaveCount(0);
  await expect(blk.locator('.ms-hide')).toHaveCount(0); // the hidden count appears nowhere
  await expect(blk.locator('.pn-h')).not.toContainText('hidden');
  await blk.locator('.pn-tog').click();
  await expect(blk.locator('.pn-h')).not.toContainText('hidden'); // expanded either: no "N hidden" line
});

// The graphs switch is a tier change, not a vanish: off, the tiles drop the sparkline and land on
// the fixed 40px graphs-off tier; on, the plots draw again on the fixed 91px tier.
test('Show graphs narrows the tiles to the 40px tier and back, the plots visible on the fixed tier', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'two', label: 'Two', value: 2 }]);
  await page.setViewportSize({ width: 1400, height: 900 });
  const { ws } = await metricsWorkspace(page, src);
  const blk = metricsBlock(page), card = metricCard(page, src.name);
  await expect(card.locator('.mt', { hasText: 'Up' }).locator('.sp svg')).toHaveCount(1, { timeout: 15_000 }); // two polls in: the history exists, the plot is final
  await panelW(page, 1000);
  await expect.poll(async () => (await blk.boundingBox())!.width).toBeGreaterThan(900); // the wide tile grid
  const gear = blk.getByRole('button', { name: 'Metrics panel settings' }), cfg = page.locator('.ms-cfg');
  // the whole tier in one read: the panel re-renders on every poll round, and two separate reads can straddle a rebuild
  const tier = () => card.locator('.mt').evaluateAll((els) => ({
    hs: els.map((e) => Math.round(e.getBoundingClientRect().height)),
    sp: els.map((e) => { const s = e.querySelector('.sp')!; return [getComputedStyle(s).display, Math.round(s.getBoundingClientRect().height)] as [string, number]; }),
  }));
  const on = await tier();
  expect(on.hs).toHaveLength(2);
  expect(on.hs.every((h) => Math.abs(h - 91) <= 1)).toBe(true); // the fixed tier, both tiles
  for (const [d, h] of on.sp) { expect(d).not.toBe('none'); expect(h).toBeGreaterThanOrEqual(30); } // the plot draws in its slot
  await gear.click();
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).uncheck();
  await expect(blk.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect.poll(async () => {
    const t = await tier();
    return t.hs.length === 2 && t.hs.every((h) => Math.abs(h - 40) <= 1) && t.sp.every(([d]) => d === 'none');
  }, { message: 'the tiles narrowed to the 40px graphs-off tier, the sparkline gone' }).toBe(true);
  await expect.poll(() => metricsUiOf(ws).graphs).toBe(false);
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).check();
  await expect.poll(async () => {
    const t = await tier();
    return t.hs.every((h) => Math.abs(h - 91) <= 1) && t.sp.every(([, h]) => h >= 30);
  }, { message: 'the fixed tier back, the plots drawing again' }).toBe(true);
  await expect.poll(() => metricsUiOf(ws).graphs).toBe(true);
  await page.keyboard.press('Escape');
});

test('the head gear opens the settings popover: Group headers and Show graphs with their hints, one box per source; the View menu keeps only the panel checkboxes', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  a.set([{ id: 'l', label: 'Load one', group: 'Load', value: 1 }, { id: 'x', label: 'Free one', value: 2 }]);
  b.set([{ id: 'u', label: 'Up', value: 3 }]);
  const { ws } = await metricsWorkspace(page, a);
  await b.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  const blk = metricsBlock(page);
  await expect(metricCard(page, b.name).locator('.mt')).toHaveCount(1, { timeout: 15_000 }); // both sources render as cards
  const gear = blk.getByRole('button', { name: 'Metrics panel settings' });
  await expect(gear).toHaveAttribute('aria-haspopup', 'dialog');
  await gear.click();
  const cfg = page.locator('.ms-cfg');
  await expect(cfg).toBeVisible();
  await expect(cfg.getByRole('checkbox', { name: 'Group headers' })).not.toBeChecked(); // off by default
  await expect(cfg).toContainText('a dragged tile stays inside its group'); // the one-line hint under the toggle
  await expect(cfg.getByRole('checkbox', { name: 'Show graphs' })).toBeChecked(); // on by default, the per-workspace graphs setting
  await expect(cfg.locator('label[data-src]', { hasText: a.name })).toHaveCount(1); // one box per source, the section that moved out of the View menu
  await expect(cfg.locator('label[data-src]', { hasText: b.name })).toHaveCount(1);
  // the source boxes sit flush with the toggles above: no indent carries over from the old View-menu subgroup list
  const srcX = (await cfg.locator('label[data-src]', { hasText: a.name }).locator('input').boundingBox())!.x;
  expect(srcX).toBe((await cfg.getByRole('checkbox', { name: 'Group headers' }).boundingBox())!.x);
  // the hint under a toggle starts at the label text's left edge, not left of it
  const hintX = (await cfg.locator('.hint').first().boundingBox())!.x;
  expect(Math.round(hintX)).toBe(Math.round((await cfg.getByText('Group headers', { exact: true }).boundingBox())!.x));
  // the gear glyph sits in its button: base.css fixes every bare svg to the viewport as the graph canvas, so the pin must hold.
  // One atomic read of the persistent section: the head rebuilds on every collector poll (two collectors poll every
  // second here), and a locator evaluate can straddle a rebuild and measure the detached old svg.
  const gearSvg = await blk.evaluate((el) => { const s = el.querySelector('.ms-gear svg')!, b = s.getBoundingClientRect(), r = s.closest('button')!.getBoundingClientRect(); return { w: b.width, in: b.x >= r.x && b.y >= r.y && b.right <= r.right && b.bottom <= r.bottom, off: b.x + b.width / 2 - (r.x + r.width / 2) }; });
  expect(gearSvg.w).toBe(14); // body.panel-open svg (graph.css) would flatten it to 0 without the .pn-btn specificity
  expect(gearSvg.in).toBe(true);
  expect(Math.abs(gearSvg.off)).toBeLessThanOrEqual(0.5); // the glyph centres in its square: the .pn-btn side padding would leave a 6px content box and bias it 4px right
  // toggling Group headers regroups the cards at once, and the popover stays open across the redraw
  await cfg.getByRole('checkbox', { name: 'Group headers' }).check();
  await expect(metricCard(page, a.name).locator('.grp span')).toHaveText(['Load']);
  await expect.poll(() => metricsUiOf(ws).groups).toBe(true);
  await expect(cfg).toBeVisible();
  // Show graphs writes the per-workspace setting: the sparklines hide at once
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).uncheck();
  await expect(blk.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect.poll(() => metricsUiOf(ws).graphs).toBe(false);
  await expect(cfg).toBeVisible();
  // a source box hides that collector's card in this workspace only
  await cfg.locator('label[data-src]', { hasText: b.name }).locator('input').uncheck();
  await expect(metricCard(page, b.name)).toHaveCount(0);
  await expect.poll(() => metricsUiOf(ws).hidden).toContain(b.name);
  await page.keyboard.press('Escape');
  await expect(cfg).toBeHidden();
  await expect(gear).toBeFocused();
  // the View menu keeps the panel on/off checkboxes only: the whole nested Metrics section is gone
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu.getByRole('checkbox', { name: 'Metrics' })).toBeVisible();
  await expect(menu.locator('label[data-opt="groups"]')).toHaveCount(0);
  await expect(menu.locator('label[data-src]')).toHaveCount(0);
  // a workspace switch closes the open popover: its toggles and source boxes belong to the workspace it opened on
  await page.mouse.click(5, 5); // the view menu closes on an outside press, not on Escape
  await expect(menu).not.toHaveClass(/open/);
  await gear.click();
  await expect(cfg).toBeVisible();
  const otherName = uniq('mx'), other = await createWs(page, otherName);
  await metricsUiOn(page, other);
  await open(page, otherName);
  await expect(cfg).toBeHidden();
});

// A poll that changes only values updates the changed block in place (the keepRows reuse): the other
// blocks keep their DOM nodes - a marker on an untouched row survives -, the mid scroll does not move,
// the open gear popover stays open, and the same holds with the gear focused after its popover closes.
// The generic scrollTop capture in body.js stays for the structural redraws; this pin is the finer
// one the reuse owes.
test('a value-only poll updates its block in place: the others keep their DOM, the scroll and the popover', async ({ page }) => {
  const a = fakeMetricCollector(), b = fakeMetricCollector();
  const rows = (v: number) => Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i} of the overflow set`, group: `Group ${Math.floor(i / 8)}`, value: i + v, unit: 'ms' }));
  a.set(rows(0));
  b.set([{ id: 'u', label: 'Up', value: 3 }]);
  const { ws } = await metricsWorkspace(page, a, { groups: true });
  await b.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true);
  await page.setViewportSize({ width: 1400, height: 900 });
  const blk = metricsBlock(page), cardA = metricCard(page, a.name), cardB = metricCard(page, b.name);
  await expect(cardB).toBeVisible({ timeout: 15_000 });
  await expect(cardB.locator('.sp svg')).toHaveCount(1, { timeout: 15_000 }); // two polls in: the once-per-metric presence flip is past, the node below is final
  const body = blk.locator('.pn-body');
  expect(await body.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(100); // the scene overflows: a mid scroll exists
  await body.evaluate((e) => { e.scrollTop = Math.floor((e.scrollHeight - e.clientHeight) / 2); });
  const top = await body.evaluate((e) => e.scrollTop);
  await cardB.locator('.mt').first().evaluate((e) => e.dataset.mark = 'x'); // a node the value-only poll must not touch
  const gear = blk.getByRole('button', { name: 'Metrics panel settings' });
  await gear.click(); // the popover stays open across the poll below
  const cfg = page.locator('.ms-cfg');
  await expect(cfg).toBeVisible();
  a.set(rows(100)); // the next poll lands new values in A only
  await expect.poll(() => cardA.locator('.mt .vl').first().textContent()).toContain('100'); // the changed block updated in place
  await expect(cardB.locator('.mt').first()).toHaveAttribute('data-mark', 'x'); // the untouched block kept its node
  expect(Math.abs((await body.evaluate((e) => e.scrollTop)) - top)).toBeLessThanOrEqual(1); // the view did not move
  await expect(cfg).toBeVisible(); // the popover lived through the poll
  await page.keyboard.press('Escape'); // the close refocuses the gear: the poll below runs with the focus in the section
  await expect(gear).toBeFocused();
  a.set(rows(200));
  await expect.poll(() => cardA.locator('.mt .vl').first().textContent()).toContain('200');
  await expect(cardB.locator('.mt').first()).toHaveAttribute('data-mark', 'x');
  expect(Math.abs((await body.evaluate((e) => e.scrollTop)) - top)).toBeLessThanOrEqual(1);
});

// A structural poll rebuilds what changed: an added collector's block appears with its own group line,
// a removed one leaves the list. The section may rebuild here; the value-only pin above is the finer one.
test('a membership poll: an added collector appears with its groups, a removed one goes', async ({ page }) => {
  const a = fakeMetricCollector(), c = fakeMetricCollector();
  a.set([{ id: 'l', label: 'Load', group: 'Alpha', value: 1 }, { id: 'x', label: 'Free', group: 'Alpha', value: 2 }, { id: 'n', label: 'No group', value: 3 }]);
  c.set([{ id: 'u', label: 'Up', group: 'Beta', value: 3 }, { id: 'd', label: 'Down', group: 'Beta', value: 1 }]);
  const { ws } = await metricsWorkspace(page, a, { groups: true });
  await expect(metricCard(page, a.name).locator('.grp')).toHaveText(['Alpha'], { timeout: 15_000 }); // the no-group metric renders no heading
  await c.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, c.name] })).ok()).toBe(true);
  await expect(metricCard(page, c.name).locator('.grp')).toHaveText(['Beta'], { timeout: 15_000 }); // the added block, its own group line
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name] })).ok()).toBe(true);
  await expect(metricCard(page, c.name)).toHaveCount(0, { timeout: 15_000 }); // the removed block goes
  await expect(metricCard(page, a.name).locator('.grp')).toHaveText(['Alpha']);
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
  await expect(blk.locator('.ms-fail')).toHaveCount(0); // a card is left: the failure stays on the header chip
  await panelW(page, 440);
  const one = blk.locator('.pn-sum .pn-sum-1');
  await expect(one).toHaveText('3 issues');
  await expect(one).toHaveClass(/crit/); // a failed part is present, so the worst colour wins
  await expect(one).toHaveAttribute('title', '1 failed, 2 warning, 1 ok'); // the parts in the title
  await expect(blk.locator('.ms-hide')).toHaveCount(0); // the hidden metric of the failed collector shows no count
  await expect(blk.getByRole('button', { name: 'Panel metrics' })).toBeVisible();
  await expect(blk.getByRole('button', { name: 'Metrics panel settings' })).toBeVisible();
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

test('a text tile takes one grid column like the others, wraps and clamps in two lines on the fixed tile tier, and opens its full text in a popover', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([
    { id: 'reason', label: 'Reason', text: true, value: `the queue is growing faster than the workers drain it, which has happened every afternoon this week and needs a bigger pool before the evening peak, and the percentile latencies have started to creep up as well` },
    { id: 's', label: 'Short text', text: true, value: 'all good here' },
    { id: 'n', label: 'Plain number', value: 3 },
    { id: 'ch', label: 'State', value: 'running' },
    { id: 'nd', label: 'No data', value: null },
  ]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await panelW(page, 1000);
  await expect.poll(async () => (await metricsBlock(page).boundingBox())!.width).toBeGreaterThan(900);
  const txt = card.locator('.mt', { hasText: 'the queue is growing' }).locator('.txt');
  await expect(txt).toBeVisible();
  // every tile in one polled read: the panel re-renders on every poll round, and two separate reads can straddle a rebuild
  await expect.poll(async () => {
    const ws = await card.locator('.mt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    return ws.length === 5 && ws[0] > 0 && ws.every((w) => w === ws[0]);
  }, { message: 'one column, like every tile' }).toBe(true);
  await expect.poll(() => txt.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // clamped
  await expect(card.locator('.mt', { hasText: 'Plain number' }).locator('.sp svg')).toHaveCount(1, { timeout: 15_000 }); // two polls in: the history exists, the plot is final
  // the fixed tile tier: every variant (long text, short text, number, chip, no data) lands on one height, none grows with its content
  const tier = await card.locator('.mt').evaluateAll((els) => {
    const hs = els.map((e) => e.getBoundingClientRect().height);
    return { hs, sp: els.filter((e) => e.querySelector('.sp svg')).map((e) => { const t = e.getBoundingClientRect(), s = e.querySelector('.sp')!.getBoundingClientRect(); return [s.height, s.bottom <= t.bottom + 0.5]; }) };
  });
  expect(tier.hs.length).toBe(5);
  expect(Math.max(...tier.hs) - Math.min(...tier.hs)).toBeLessThanOrEqual(1); // one tier whatever the text length
  for (const [h, inTile] of tier.sp) { expect(h).toBeGreaterThanOrEqual(30); expect(inTile).toBe(true); } // the sparkline keeps its slot inside the fixed tier
  // a text that would take more lines clamps to exactly two lines with an ellipsis, the full text in the title
  await expect(txt).toHaveCSS('-webkit-line-clamp', '2');
  const lines = await txt.evaluate((e) => e.clientHeight / parseFloat(getComputedStyle(e).lineHeight));
  expect(lines).toBeCloseTo(2, 1); // exactly two rendered lines
  await expect(card.locator('.mt', { hasText: 'the queue is growing' })).toHaveAttribute('title', /^Reason: the queue is growing[\s\S]*creep up as well$/); // the title holds the full text
  const more = card.getByRole('button', { name: 'More' });
  await expect(more).toBeVisible();
  // the More button keeps its whole frame: the #panels button rule drops border-left, the tile rule sets it back
  const frame = await more.evaluate((e) => { const s = getComputedStyle(e); return { w: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat), c: [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor] }; });
  expect(frame.w.length).toBe(4);
  expect(frame.w.every((w) => w > 0)).toBe(true); // all four sides draw
  expect(Math.max(...frame.w) - Math.min(...frame.w)).toBeLessThanOrEqual(1); // equally thick within 1px
  expect(new Set(frame.c).size).toBe(1); // one frame colour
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
  // the graphs-off twin of the tier: the same variants on the fixed 40px row, the text single-line in the head row's value slot
  await metricsBlock(page).getByRole('button', { name: 'Metrics panel settings' }).click();
  const cfg = page.locator('.ms-cfg');
  await cfg.getByRole('checkbox', { name: 'Show graphs' }).uncheck();
  await expect(metricsBlock(page).locator('.ms-list')).toHaveClass(/no-spark/);
  await expect.poll(async () => {
    const hs = await card.locator('.mt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    return hs.length === 5 && hs.every((h) => Math.abs(h - 40) <= 1);
  }, { message: 'the 40px graphs-off tier, every variant' }).toBe(true);
  await expect(txt).toHaveCSS('text-overflow', 'ellipsis'); // one line, the cut marked
  await expect(txt).toHaveCSS('white-space', 'nowrap');
  const spill = await txt.evaluate((t) => { const tile = t.closest('.mt')!.getBoundingClientRect(), b = t.getBoundingClientRect(); return Math.max(0, b.right - tile.right - 1, tile.left - b.left - 1); });
  expect(spill, 'the single-line text stays inside the tile frame').toBe(0);
  await expect(card.locator('.mt .more')).toHaveCount(0); // the value slot the single-line text owns: the button never shows, the full text stays in the title
  await page.keyboard.press('Escape');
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
