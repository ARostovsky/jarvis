// Live shots of the Metrics panel variant B restyle and the universal dock-panel header tier against a
// RUNNING Jarvis instance (SHOTS_BASE_URL), for a human to look at: the collector identity as the
// overlay tag on the block's top rule (no name row, no axis footer), every panel head on one 24px
// control tier, and a scrolled-down body that holds its place across the poll redraws. Read-only
// like the sibling panel-ux-live-shots.spec.ts, with the same allowance that
// spec records: clicking a section head to unfold it, which is pure UI state (a localStorage pref of
// the browser the spec drives), never a server change. Run against a throwaway instance seeded with a
// Metrics panel. Not part of `npm run e2e`.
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

// The self-check: every png written exists and is non-trivially sized; the mapping lands in manifest-live.json.
test.afterAll(() => bk.done());
