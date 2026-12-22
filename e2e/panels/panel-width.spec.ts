import { test, expect, createWs, open, tab, uniq, archivePolling, type Page } from '../helpers.ts';

// Panel geometry per workspace: the default width steps with the viewport (650 under 1600, 774 at
// 1600-2199, 962 from 2200: whole columns of metric tiles), each workspace remembers its own dragged
// geometry under jarvis.panel.<ws>, a switch re-applies it, and the old global jarvis.panel key seeds
// only the workspace open at the upgrade.

const widthOf = (page: Page) => expect.poll(async () => Math.round((await page.locator('#panel').boundingBox())?.width ?? 0));
const stored = (page: Page, ws: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), `jarvis.panel.${ws}`);

test.afterEach(({ page }) => archivePolling(page));

test('a fresh workspace starts at the stepped default: 774 at a 1920 viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const name = uniq('sw1920');
  await createWs(page, name);
  await open(page, name);
  await widthOf(page).toBe(774);
});

test('the stepped default follows the viewport across workspaces: 650 at 1440, 962 at 2300', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = uniq('sw1440');
  await createWs(page, name);
  await open(page, name);
  await widthOf(page).toBe(650);
  await page.setViewportSize({ width: 2300, height: 1200 });
  const other = uniq('sw2300');
  await createWs(page, other);
  await tab(page, other).click(); // a switch re-applies the new workspace's geometry: no key, the stepped default at 2300
  await expect(tab(page, other)).toHaveClass('active');
  await widthOf(page).toBe(962);
});

test('a drag stores the width under the workspace key, never the old global one', async ({ page }) => {
  const name = uniq('swdrag');
  const ws = await createWs(page, name);
  await open(page, name);
  const g = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 - 200, g.y + g.height / 2, { steps: 5 }); // the left grip out: the panel widens by 200
  await page.mouse.up();
  await widthOf(page).toBe(850); // 650 stepped default + 200
  expect(await stored(page, ws)).toMatchObject({ w: 850 });
  expect(await page.evaluate(() => localStorage.getItem('jarvis.panel'))).toBe(null); // the app writes only per-workspace keys
});

test('switching workspaces re-applies each one own stored width', async ({ page }) => {
  const nameA = uniq('swa'), nameB = uniq('swb');
  const a = await createWs(page, nameA), b = await createWs(page, nameB);
  await open(page, nameA);
  await page.evaluate(([ka, kb]) => { localStorage.setItem(ka, JSON.stringify({ w: 700, x: 16, t: 56, b: 16 })); localStorage.setItem(kb, JSON.stringify({ w: 960, x: 16, t: 56, b: 16 })); }, [`jarvis.panel.${a}`, `jarvis.panel.${b}`]);
  await tab(page, nameB).click();
  await expect(tab(page, nameB)).toHaveClass('active');
  await widthOf(page).toBe(960);
  await tab(page, nameA).click();
  await expect(tab(page, nameA)).toHaveClass('active');
  await widthOf(page).toBe(700);
  await tab(page, nameB).click(); // back and forth: every switch re-reads the key
  await widthOf(page).toBe(960);
});

test('the old global jarvis.panel key seeds the open workspace once, other workspaces start fresh', async ({ page }) => {
  const name = uniq('swmigrate');
  const ws = await createWs(page, name);
  await open(page, name);
  await page.evaluate(() => localStorage.setItem('jarvis.panel', JSON.stringify({ w: 820, x: 16, t: 56, b: 16 })));
  await page.reload();
  await open(page, name);
  await widthOf(page).toBe(820); // the dragged width the user had survives the upgrade
  expect(await stored(page, ws)).toEqual({ w: 820, x: 16, t: 56, b: 16 }); // seeded under the workspace key
  expect(await page.evaluate(() => localStorage.getItem('jarvis.panel'))).toBe(null); // the global key is consumed
  const other = uniq('swfresh');
  await createWs(page, other);
  await tab(page, other).click();
  await expect(tab(page, other)).toHaveClass('active');
  await widthOf(page).toBe(650); // no seeded key: the stepped default at 1280
});
