import { test, expect, patch, fakeMetricCollector, metricsWorkspace, metricsCleanup, metricsBlock } from '../helpers.ts';

// A poll tick redraws the zone from scratch, and the redraw only ends after the section is placed (the More
// buttons of cut text tiles land then, taller than a fresh redraw): the scroll of a scrolled-down panel
// must survive the whole redraw, not just the render half of it.
test.afterEach(({ page }) => metricsCleanup(page));

test('a metric update does not move the scroll of a scrolled-down metrics panel', async ({ page }) => {
  const a = fakeMetricCollector(), t = fakeMetricCollector();
  a.set(Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  t.set([{ id: 'reason', label: 'Reason', text: true, value: 'the queue is growing faster than the workers drain it, which has happened every afternoon this week and needs a bigger pool before the evening peak' }, { id: 'n', label: 'Plain number', value: 3 }]);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const { ws } = await metricsWorkspace(page, a);
  await t.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, t.name] })).ok()).toBe(true);
  const body = metricsBlock(page).locator('.pn-body');
  await expect(body.locator('.ms')).toHaveCount(2, { timeout: 15_000 });
  await page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), 1000);
  // a dragged-tall zone: the wide tile grid caps itself at two tile rows, a stored height shows more and scrolls
  await page.evaluate((w) => localStorage.setItem(`jarvis.panels.${w}`, JSON.stringify({ metrics: { h: 430 } })), ws);
  // the stored height applies at the next poll render after the write: a scroll set against the still-auto
  // two-row zone is legal then clamps when the zone grows under it, so wait for the third tile row to show
  await expect.poll(async () => body.evaluate((e) => {
    const rows = [...new Set([...e.querySelectorAll('.mt')].map((m) => Math.round(m.getBoundingClientRect().bottom - e.getBoundingClientRect().top)))].filter((y) => y > 0).sort((a, b) => a - b);
    return rows.length > 2 && e.clientHeight >= rows[2] - 1;
  }), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => body.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(100);
  await expect(body.locator('.ms .mt .more')).toHaveCount(1); // the cut text tile has its More button: the placed content is taller than a fresh redraw
  const top = await body.evaluate((e) => { e.scrollTop = Math.round(e.scrollHeight / 2); return e.scrollTop; });
  // a poll with new values redraws the zone; two more poll ticks follow with only a new poll time
  a.set(Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: 100 + i })));
  t.set([{ id: 'reason', label: 'Reason', text: true, value: 'the pool was raised and the queue drained before the evening peak came anywhere near it again' }, { id: 'n', label: 'Plain number', value: 3 }]);
  await expect(body.locator('.mt').first()).toContainText('100', { timeout: 15_000 });
  await page.waitForTimeout(2500);
  expect(await body.evaluate((e) => e.scrollTop)).toBe(top);
});
