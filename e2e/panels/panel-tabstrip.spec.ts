import { test, expect, createWs, open, say, tab, tmp, uniq, archivePolling } from '../helpers.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The workspace tab band (#tabs, with the SETTINGS #gear on the same fixed band) is the hard
// ceiling of the free windows: the chat panel (panelgeom.js) and the docs dialog (mdview.js)
// clamp their top edge under it on every drag, resize, restore and browser shrink, so no window
// part renders over the band. The z 4 click-through fix (28435b5d) stays: the surfaces beside a
// window keep their clicks, and with the clamp the band keeps all of its own.

test.afterEach(({ page }) => archivePolling(page));

test('the chat panel top clamps below the tab band on a drag, a stored top and a browser shrink', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const name = uniq('topclamp');
  await createWs(page, name);
  await open(page, name);
  const bar = await page.evaluate(() => (window as any).barBottom());
  expect(bar).toBeGreaterThan(0); // the band measures: #tabs and #gear bottoms, whichever sits lower
  const g = (await page.locator('#pgripT').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, 0, { steps: 5 }); // the top grip dragged to the viewport top: the panel stops under the band
  await page.mouse.up();
  await expect(page.locator('#panel')).toHaveCSS('top', `${bar}px`);
  await page.locator('#pview').click(); // the header buttons keep their clicks at the clamped seat
  await expect(page.locator('#viewMenu')).toHaveClass(/open/);
  await page.locator('#pview').click();
  await expect(page.locator('#viewMenu')).not.toHaveClass(/open/);
  await tab(page, name).click(); // the band keeps its clicks: no window part renders over it
  await expect(tab(page, name)).toHaveClass('active');
  await page.locator('#pclose').click();
  await expect(page.locator('#panel')).not.toHaveClass('open');
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, t: 0 })); // a top from before the clamp (or a corrupt store) re-clamps on apply
  await expect(page.locator('#panel')).toHaveCSS('top', `${bar}px`);
  await page.setViewportSize({ width: 1000, height: 500 }); // a browser shrink re-clamps through the resize path
  await expect(page.locator('#panel')).toHaveCSS('top', `${bar}px`);
});

test('the docs dialog top clamps below the tab band on a head drag and a stored box restore', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const dir = tmp('mdclamp'), md = join(dir, `${uniq('c')}.md`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(md, '# Clamp\n');
  const name = uniq('mdclamp');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, `say see ${md}`);
  await page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(md)}"]`).last().click();
  const view = page.locator('#mdview[open]');
  await expect(view).toBeVisible();
  const bar = await page.evaluate(() => (window as any).barBottom());
  const hb = (await view.locator('.dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 8);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, 0, { steps: 5 }); // the head dragged to the viewport top: the dialog stops under the band
  await page.mouse.up();
  await expect(view).toHaveCSS('top', `${bar}px`);
  await page.locator('#mdCollapse').click();
  await expect(view).toBeHidden();
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', JSON.stringify({ x: 40, y: 0, w: 900, h: 400 }))); // a stored box from above the band
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(md)}"]`).last().click(); // the first open after the reload restores through the clamp
  await expect(view).toBeVisible();
  await expect(view).toHaveCSS('top', `${bar}px`);
  expect((await view.boundingBox())!.y).toBeGreaterThanOrEqual(bar);
});
