// Live shots of the two user-reported panel-reorder defects, fixed on the reorder-fixes lane: the
// drag-reorder of tall zones (a drop onto the neighbour's head must swap at any height distribution)
// and the drag cursor (the default arrow at rest, the grabbing hand only while a drag is armed).
// Read-only against a RUNNING instance (SHOTS_BASE_URL) with one exception, sanctioned like the
// section-head folds of panel-ux-live-shots.spec.ts: the armed-drag case cancels with Escape (no
// server write), but the tall-swap case drops for real, which writes panel-order.json of the
// workspace - so the swap case is for throwaway instances only, never the real port 7777. The zone
// heights it seeds are a localStorage pref of this spec's own browser, like the fold clicks.
// Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7811 SHOTS_DIR=<folder> npx playwright test -c scripts/live-shots.config.ts scripts/panel-reorder-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the live data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone like the sibling live specs: only '@playwright/test',
// node builtins and './live-shots-lib' are imported (never e2e/helpers.ts, whose import would pull
// in playwright.config.ts and its throwaway env).
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('panel-reorder');
needShotsDir();
// One running instance, one browser: the tests never race each other's panels.
test.describe.configure({ mode: 'serial' });

const sec = (page: Page, id: string) => page.locator(`#panels section.pn[data-panel="${id}"]`);
const strip = (page: Page) => page.locator('#panels section.pn').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.panel).filter((x): x is string => typeof x === 'string'));
// The first workspace that shows two or more panel zones; the reorder states need a neighbour.
const pickWs = async (page: Page) => (await getJson(page, '/api/workspaces')).workspaces.find((w: any) => (w.panels?.length ?? 0) >= 2);

// ---- the armed drag: the grabbing hand over the whole document, the dimmed source, the lit drop rule ----
test('panel-reorder-drag: the armed drag carries the grabbing hand, the source dims and the drop rule lights up', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = await pickWs(page);
  test.skip(!w, 'no workspace shows two or more panels: the reorder states are not held by the live data');
  await openLive(page, w.id);
  const ids = await strip(page);
  expect(ids.length).toBeGreaterThanOrEqual(2);
  // at rest the header row is a plain title row: the default arrow, never the hand (the button UA default is the hand)
  const tog = sec(page, ids[0]).locator('.pn-tog');
  await expect(tog).toBeVisible();
  expect(await tog.evaluate((e) => getComputedStyle(e).cursor)).toBe('default');
  expect(await page.evaluate(() => document.documentElement.classList.contains('po-drag'))).toBe(false);
  // past the 4px threshold the drag arms: the hand everywhere (the pointer rides the other zones and the log), the source dims, a drop rule lights
  const t = (await tog.boundingBox())!;
  await page.mouse.move(t.x + 40, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + 40, t.y + t.height / 2 + 6);
  expect(await page.evaluate(() => document.documentElement.classList.contains('po-drag'))).toBe(true);
  expect(await tog.evaluate((e) => getComputedStyle(e).cursor)).toBe('grabbing');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#log')!).cursor)).toBe('grabbing');
  await expect(sec(page, ids[0])).toHaveClass(/po-src/);
  await expect.poll(() => page.locator('#panels .pn.drop-before, #panels .pn.drop-after').count()).toBeGreaterThan(0);
  await bk.shoot(page, 'panels-reorder-drag');
  await page.keyboard.press('Escape'); // the drag cancels: nothing is written, the instance stays as it was
  await expect(page.locator('#panels .pn.drop-before, #panels .pn.drop-after')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.classList.contains('po-drag'))).toBe(false);
});

// ---- the tall swap: two zones as tall as the stack allows, and a drop onto the neighbour's head swaps ----
test('panel-reorder-tall-swap: a header dropped onto the neighbour head swaps two tall zones', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = await pickWs(page);
  test.skip(!w, 'no workspace shows two or more panels: the reorder states are not held by the live data');
  await openLive(page, w.id);
  const ids = await strip(page);
  expect(ids.length).toBeGreaterThanOrEqual(2);
  // seed tall zones (a localStorage pref of this spec's browser): heights far past the cap, the fit squeezes both as tall as the stack allows
  await page.evaluate(([k, a, b]) => localStorage.setItem(k, JSON.stringify({ [a]: { h: 3000 }, [b]: { h: 3000 } })), [`jarvis.panels.${w.id}`, ids[0], ids[1]] as [string, string, string]);
  await openLive(page, w.id); // the reload paints the seeded heights
  // the tall precondition: the two zones fill more than half the room the stack grants
  expect(await page.evaluate(() => [...document.querySelectorAll('#panels > .pn')].reduce((s, e) => s + e.getBoundingClientRect().height, 0) / (document.querySelector('#panels') as HTMLElement).clientHeight)).toBeGreaterThan(0.5);
  const before = (await getJson(page, `/api/panels/ui?ws=${w.id}`)).order ?? null;
  const paintedBefore = await strip(page);
  // the natural gesture: the first header dragged onto the neighbour's head (the old no-op upper half of a tall zone)
  const a = (await sec(page, ids[0]).locator('.pn-tog').boundingBox())!, b = (await sec(page, ids[1]).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 6);
  await page.mouse.move(b.x + b.width / 2, b.y + 14, { steps: 4 });
  await page.mouse.up();
  // the drop reorders: the dragged zone leaves the first slot (with a much taller dragged zone the closed gap can carry it past the neighbour too, so the exact slot is the live data's to say)
  await expect.poll(() => strip(page)).not.toEqual(paintedBefore);
  expect((await strip(page))[0]).not.toBe(ids[0]);
  await expect(sec(page, ids[0])).not.toHaveClass(/collapsed/); // the release click after an armed drag folds nothing
  const after = (await getJson(page, `/api/panels/ui?ws=${w.id}`)).order;
  expect(after).not.toBeNull(); // the drop wrote the file even when the strip had none before
  expect(after.join(',')).not.toBe((before ?? paintedBefore).join(',')); // a real change, whatever the strip held before
  await bk.shoot(page, 'panels-reorder-tall-swap', page.locator('#panels'));
});
test.afterAll(() => bk.done());
