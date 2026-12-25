// Live shots of the Metrics panel variant B restyle and the universal dock-panel header tier against a
// RUNNING Jarvis instance (SHOTS_BASE_URL), for a human to look at: the collector identity as the
// overlay tag on the block's top rule (no name row, no axis footer), every panel head on one 24px
// control tier, and a scrolled-down body that holds its place across the poll redraws. Read-only
// like the sibling panel-ux-live-shots.spec.ts, with the same allowance that
// spec records: clicking a section head to unfold it, which is pure UI state (a localStorage pref of
// the browser the spec drives), never a server change. One further allowance the graphs cases below
// record: clicking the Show graphs checkbox of the gear's settings popover, which writes the
// workspace's metrics-ui.json graphs flag through the panel's own setter - each case restores the
// flag it found before it ends. Run against a
// throwaway instance seeded with a Metrics panel. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7811 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts scripts/shots/metrics-panel-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the live data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance. Only '@playwright/test', node builtins and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('metrics-panel');
needShotsDir();
// One running instance, one browser: the tests never race each other's panels.
test.describe.configure({ mode: 'serial' });

const wssOf = (page: Page) => getJson(page, '/api/workspaces') as Promise<{ workspaces: any[] }>;
const hasPanel = (w: any, kind: string) => w.panels?.some((p: any) => (kind === 'pipeline' ? String(p.panelId).startsWith('pipeline:') : p.panelId === kind));
const metricsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="metrics"]');

// ---- the variant B body: the collector identity is the overlay tag on the block's top rule (name
// + last-poll time); the name row and the axis footer are gone from the DOM; a wide block is a pure
// tile grid whose tiles never shrink under the 180px minimum.
test('variant B: the overlay identity tag, no name row, no axis footer, tiles never under 180px', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x: any) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the variant B state is not held by the live data');
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // pure UI state of this browser
  const card = sec.locator('.ms').first();
  test.skip(!(await card.count()), 'no collector card is shown (failed or hidden collectors only): the tag state is not held');
  await expect(card).toBeVisible();
  // the name row and the axis footer are gone; the tag carries the name and the poll time
  await expect(sec.locator('.ms-h, .ms-name, .ms-time, .ft, .ax')).toHaveCount(0);
  const tag = card.locator('.ms-tag');
  await expect(tag).toBeVisible();
  expect(((await tag.textContent()) ?? '').trim().length).toBeGreaterThan(0); // the collector name
  await expect(tag.locator('.tm')).toHaveText(/\d\d:\d\d/); // the last-poll time rides on the tag
  // the tag straddles the block's top rule: half above, half over the first tile
  const tb = (await tag.boundingBox())!, cb = (await card.boundingBox())!;
  expect(Math.abs(cb.y - tb.y - 9)).toBeLessThanOrEqual(1);
  // the reorder grip overlays the same rule, centered and hover-only
  await expect(card.locator('.mo-s')).toBeAttached();
  // a wide block is a pure tile grid with the 180px minimum
  if ((await card.evaluate((e) => getComputedStyle(e).display)) === 'grid') {
    const min = await card.evaluate((e) => Math.min(...[...(e as HTMLElement).querySelectorAll('.mt')].map((t) => t.getBoundingClientRect().width)));
    expect(min, 'the tile minimum width is 180px, the hard rule').toBeGreaterThanOrEqual(180);
  }
  await bk.shoot(page, 'metrics-variant-b', sec);
});

// ---- the universal header tier, every dock panel kind the live data shows: one 24px border-box for
// every control (buttons, the runner filter, the spec chip, the pool stepper), the summary chips at
// 22px on the same centerline, the head row 29px.
test('the universal header tier on every panel head the live data shows', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x: any) => x.panels?.some((p: any) => p.panelId));
  test.skip(!w, 'no workspace shows a panel: the header tier state is not held by the live data');
  await openLive(page, w.id);
  await expect(page.locator('#panels')).toBeVisible({ timeout: 30_000 });
  const heads = page.locator('#panels section.pn:not(.collapsed) .pn-h');
  await expect(heads.first()).toBeVisible();
  const n = await heads.count();
  for (let i = 0; i < n; i++) {
    const head = heads.nth(i);
    const hh = await head.boundingBox();
    expect(Math.round(hh!.height), 'the head row is 29px').toBe(29);
    const box = async (sel: string) => (await head.locator(sel).all())[0] ? (await head.locator(sel).first().boundingBox())! : null;
    for (const sel of ['.pn-btn', '.jf', '.pn-ver', '.pn-step']) {
      const b = await box(sel);
      if (b) expect(Math.round(b.height), `${sel} joins the 24px tier`).toBe(24);
    }
    const chip = await box('.pn-sum .chip');
    if (chip) expect(Math.round(chip.height), 'the summary chips sit at 22px').toBe(22);
    const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
    const first = (await box('.pn-btn')) ?? (await box('.jf')) ?? (await box('.pn-step')) ?? chip;
    if (first && chip) expect(Math.abs(mid(chip) - mid(first))).toBeLessThanOrEqual(1); // one centerline
  }
  await bk.shoot(page, 'panel-headers-tier', page.locator('#panels'));
});

// ---- the scroll hold: a metrics body the live data makes scrollable stays where the viewer parked
// it across the poll redraws (a redraw must not move the view, whatever the collectors report).
test('a scrolled-down metrics body holds its scroll across the poll redraws', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x: any) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the scroll state is not held by the live data');
  await openLive(page, w.id);
  const body = metricsBlock(page).locator('.pn-body');
  await expect(body).toBeVisible({ timeout: 30_000 });
  const room = await body.evaluate((e) => e.scrollHeight - e.clientHeight);
  test.skip(room < 100, 'the metrics body fits its zone: nothing scrolls');
  const top = await body.evaluate((e) => { e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); return e.scrollTop; });
  await page.waitForTimeout(4000); // a few poll ticks redraw the zone with fresh values
  expect(await body.evaluate((e) => e.scrollTop)).toBe(top);
  await bk.shoot(page, 'metrics-scrolled', metricsBlock(page));
});

// ---- an upward card drag with its drop strip visible: the surface of the reported dead-strip bug
// (the strip painted outside the card boxes, over list margin no drop accepted). The drag is cancelled
// with Escape before any drop, so the order is never written and the run stays read-only. The live
// layout can cover a grip with foreign content, so every card pair is tried until one drags.
test('an upward card drag paints its drop strip on the card above', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x: any) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the drag state is not held by the live data');
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // pure UI state of this browser
  const cards = sec.locator('.ms');
  // the wide layout can cover the top-rule grips with foreign content: the list-mode width of this
  // browser (a localStorage panel pref, the same class of state as the unfold click) clears them
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ w: 440 })), `jarvis.panel.${w.id}`);
  await openLive(page, w.id);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  const n = await cards.count();
  test.skip(n < 2, 'fewer than two collector cards: no upward card drag is held by the live data');
  let shot = false;
  for (let i = 1; i < n && !shot; i++) {
    const target = cards.nth(i - 1), dragged = cards.nth(i);
    const grip = await dragged.locator('.mo-s').boundingBox();
    const free = grip && await page.evaluate(([x, y, src]) => { const e = document.elementFromPoint(x, y); const own = e ? (e as HTMLElement).closest<HTMLElement>('.ms') : null; return !!own && own.dataset.src === src; }, [grip.x + grip.width / 2, grip.y + grip.height / 2, (await dragged.getAttribute('data-src')) ?? ''] as [number, number, string]);
    if (!free) continue; // a foreign element covers this grip on the live layout: the press would not reach it
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    const tb = (await target.boundingBox())!;
    let marked = '';
    for (let k = 0; k < 10 && !marked; k++) {
      await page.mouse.move(tb.x + 60 + (k % 3) * 7, tb.y + 3 + (k % 2) * 5, { steps: 3 });
      marked = (await target.getAttribute('class')) ?? '';
      if (/mo-(before|after)/.test(marked)) break;
    }
    if (/mo-/.test(marked)) {
      await bk.shoot(page, 'metrics-card-drag-strip', sec);
      shot = true;
    }
    await page.keyboard.press('Escape'); // the drag cancels: no drop, no save, read-only kept
    await expect(page.locator('#panels .mo-before, #panels .mo-after')).toHaveCount(0);
  }
  if (!shot) { // every card grip is covered or clipped on this layout: a tile of the first card still drags
    const card = cards.first();
    const tiles = card.locator('.mt');
    test.skip((await tiles.count()) < 2, 'no card drags and no tile pair: the drag state is not held by the live data');
    const tile = tiles.last(), top = tiles.first();
    const tb = (await tile.boundingBox())!;
    await page.mouse.move(tb.x + 60, tb.y + tb.height / 2);
    await page.mouse.down();
    const ub = (await top.boundingBox())!;
    let marked = '';
    for (let k = 0; k < 10 && !/mo-/.test(marked); k++) {
      await page.mouse.move(ub.x + 60 + (k % 3) * 7, ub.y + 12 + (k % 2) * 5, { steps: 3 });
      marked = (await top.getAttribute('class')) ?? '';
    }
    test.skip(!/mo-/.test(marked), 'no drag marked a zone: the drag state is not held by the live data');
    await bk.shoot(page, 'metrics-card-drag-strip', sec);
    await page.keyboard.press('Escape'); // the drag cancels: no drop, no save, read-only kept
    await expect(page.locator('#panels .mo-before, #panels .mo-after')).toHaveCount(0);
    shot = true;
  }
});

// ---- the graphs switch narrows the tiles: the reported live bug was that the press only hid the plots
// and left every tile tall and empty, because the fixed tile tier priced the graphs-off tiles too. Off,
// every tile lands on the fixed 40px graphs-off tier and no sparkline track stays; on, the plots draw
// again on the 91px tier. The checkbox of the gear's settings popover writes the workspace's
// metrics-ui graphs flag (the one sanctioned write of this spec); the case ends with the flag back the
// way it found it.
test('the graphs switch narrows the tiles to their fixed 40px tier and the plots draw again on the fixed tier', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the graphs tier state is not held by the live data');
  // the wide dock of the e2e specs' viewer gesture, the same localStorage class as the unfold click:
  // the tile grid (the 640px container) is where the tier lives
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ w: 1000 })), `jarvis.panel.${w.id}`);
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // pure UI state of this browser
  const card = sec.locator('.ms').first();
  test.skip(!(await card.count()) || (await card.evaluate((e) => getComputedStyle(e).display)) !== 'grid', 'no card lays out as the tile grid: the tier state is not held by the live data');
  const gear = sec.getByRole('button', { name: 'Metrics panel settings' }), cfg = page.locator('.ms-cfg');
  const graphsBox = () => cfg.getByRole('checkbox', { name: 'Show graphs' });
  const setGraphs = async (on: boolean) => { await gear.click(); await (on ? graphsBox().check() : graphsBox().uncheck()); await page.keyboard.press('Escape'); };
  await gear.click();
  const wasOn = await graphsBox().isChecked();
  if (!wasOn) { await graphsBox().check(); await page.keyboard.press('Escape'); } // start from graphs on: the fixed tier with the plots
  else await page.keyboard.press('Escape');
  const tier = () => sec.locator('.ms .mt').evaluateAll((els) => ({
    hs: els.map((e) => Math.round(e.getBoundingClientRect().height)),
    plots: els.map((e) => { const s = e.querySelector('.sp'); return s ? [getComputedStyle(s).display, Math.round(s.getBoundingClientRect().height)] : null; }).filter((x): x is [string, number] => !!x),
  }));
  const on = await tier();
  expect(on.hs.length, 'the live data shows metric tiles').toBeGreaterThan(0);
  expect(on.hs.every((h) => Math.abs(h - 91) <= 1), `the fixed tier, every tile: ${on.hs}`).toBe(true);
  expect(on.plots.some(([d, h]) => d !== 'none' && h >= 30), 'at least one plot draws in its slot').toBe(true);
  await bk.shoot(page, 'metrics-graphs-tier', sec);
  await setGraphs(false); // the press the report names: the tiles narrow, the plots do not just vanish
  await expect(sec.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect.poll(async () => {
    const t = await tier();
    return t.hs.length > 0 && t.hs.every((h) => Math.abs(h - 40) <= 1) && (!t.plots.length || t.plots.every(([d]) => d === 'none'));
  }, { message: 'every tile on the 40px graphs-off tier, no sparkline track left' }).toBe(true);
  await bk.shoot(page, 'metrics-graphs-narrowed', sec);
  await setGraphs(true); // back on, then the flag the way this case found it
  await expect.poll(async () => {
    const t = await tier();
    return t.hs.every((h) => Math.abs(h - 91) <= 1) && t.plots.some(([d, h]) => d !== 'none' && h >= 30);
  }, { message: 'the fixed tier back, the plots drawing again' }).toBe(true);
  if (!wasOn) await setGraphs(false); // the live data held graphs off: leave it off
});

// ---- the graphs-off fixed tier: with the sparklines off, every tile variant (number, chip, text,
// no data alike) sits on one 40px row, a text tile's single line in the head row's value slot. The
// same sanctioned write as the graphs case above (the gear's Show graphs checkbox); the case ends
// with the flag back the way it found it.
test('the graphs-off fixed tier: every tile variant at one height', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the graphs-off tier state is not held by the live data');
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ w: 1000 })), `jarvis.panel.${w.id}`);
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // pure UI state of this browser
  test.skip(!(await sec.locator('.ms .mt').count()), 'no collector card is shown: the tier state is not held by the live data');
  const gear = sec.getByRole('button', { name: 'Metrics panel settings' }), cfg = page.locator('.ms-cfg');
  await gear.click();
  const box = cfg.getByRole('checkbox', { name: 'Show graphs' });
  const wasOn = await box.isChecked();
  if (wasOn) await box.uncheck(); // off: the tier the report names
  await page.keyboard.press('Escape');
  await expect(sec.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect.poll(async () => {
    const hs = await sec.locator('.ms .mt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    return hs.length > 0 && Math.max(...hs) - Math.min(...hs) <= 1 && hs.every((h) => Math.abs(h - 40) <= 1);
  }, { message: 'every tile variant on the one 40px graphs-off tier' }).toBe(true);
  const txts = sec.locator('.ms .mt .txt');
  if (await txts.count()) await expect(txts.first()).toHaveCSS('white-space', 'nowrap'); // one line in the value slot, the full text in the tile title
  await bk.shoot(page, 'metrics-graphs-off-tier', sec);
  if (wasOn) { await gear.click(); await cfg.getByRole('checkbox', { name: 'Show graphs' }).check(); await page.keyboard.press('Escape'); } // the flag back the way this case found it
});

// ---- the settings popover alignment: every checkbox on one left edge (the toggles and the source
// boxes alike), and the hint under a toggle starting at its label text's left edge, never left of
// it. Pure UI state: the popover open writes nothing.
test('the settings popover: the checkboxes on one edge, the hint under the label text', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the popover state is not held by the live data');
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // pure UI state of this browser
  await sec.getByRole('button', { name: 'Metrics panel settings' }).click();
  const cfg = page.locator('.ms-cfg');
  await expect(cfg).toBeVisible();
  // one read: the poll redraw rebuilds the popover only on a shape change, but a straddle would flake the edges
  const m = await cfg.evaluate((el) => {
    const rows = [...el.querySelectorAll(':scope > label')];
    return {
      xs: rows.map((l) => Math.round(l.querySelector('input')!.getBoundingClientRect().x)),
      spans: rows.map((l) => Math.round(l.querySelector('span')!.getBoundingClientRect().x)),
      hintX: Math.round(el.querySelector('.hint')!.getBoundingClientRect().x),
    };
  });
  expect(m.xs.length, 'the popover shows toggles or source boxes').toBeGreaterThan(0);
  expect(Math.max(...m.xs) - Math.min(...m.xs), `every checkbox on one left edge: ${m.xs}`).toBeLessThanOrEqual(1);
  expect(Math.abs(m.hintX - m.spans[0]), `the hint starts at the label text's edge: ${m.hintX} against ${m.spans[0]}`).toBeLessThanOrEqual(1);
  await bk.shoot(page, 'metrics-settings-popover', cfg);
  await page.keyboard.press('Escape'); // the popover closes: no state written
  await expect(cfg).toBeHidden();
});

// The self-check: every png written exists and is non-trivially sized; the mapping lands in manifest-live.json.
test.afterAll(() => bk.done());
