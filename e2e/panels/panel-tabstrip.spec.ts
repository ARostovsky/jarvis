import { test, expect, createWs, open, tab, uniq, archivePolling } from '../helpers.ts';

// The chat window above the tab strip: dragged to the top of the viewport the panel sits over the
// strip band (fixed at the top, z 2) and the SETTINGS head (z 3), and its own header buttons keep
// their clicks; the strip keeps its clicks on the surface that stays visible beside the panel.

test.afterEach(({ page }) => archivePolling(page));

test('the chat header buttons stay clickable when the window top covers the tab strip', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const name = uniq('topclick');
  await createWs(page, name);
  await open(page, name);
  const g = (await page.locator('#pgripT').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, 0, { steps: 5 }); // the top grip to the viewport top: the panel top edge rises above the strip band
  await page.mouse.up();
  await expect(page.locator('#panel')).toHaveCSS('top', '0px');
  await page.locator('#pview').click(); // under the strip band before the fix: the click died on #tabs
  await expect(page.locator('#viewMenu')).toHaveClass(/open/);
  await page.locator('#pview').click(); // the menu toggles both ways through the band
  await expect(page.locator('#viewMenu')).not.toHaveClass(/open/);
  await page.locator('#pclose').click(); // the corner cross sits under the SETTINGS head
  await expect(page.locator('#panel')).not.toHaveClass('open');
});

test('the tab strip keeps its clicks on the surface that stays visible beside the overlapped panel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const nameA = uniq('stripa'), nameB = uniq('stripb');
  await createWs(page, nameA);
  await open(page, nameA);
  const g = (await page.locator('#pgripT').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, 0, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#panel')).toHaveCSS('top', '0px');
  // The strip is a shared global list: other suites leave tabs at its left end, and a new tab lands at the right end.
  // The panel moves to the left edge, so its own overlap hides the left tabs and the new tab stays on the visible strip.
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, x: innerWidth - (window as any).panelBox.w }));
  await createWs(page, nameB);
  await tab(page, nameB).click();
  await expect(tab(page, nameB)).toHaveClass('active');
});
