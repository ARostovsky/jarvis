import { test, expect, post, createWs, open, tab, uniq, archivePolling } from '../helpers.ts';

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
  // The panel covers the strip's left end, so the strip keeps its clicks only on the surface to its right. That surface
  // exists only on a busy strip: the shared list may start near empty on a quiet worker, and then the new tab (the row's
  // right end) still sits inside the panel footprint and its click dies on the panel. The seeds make the surface real.
  const seeds: string[] = [];
  for (let i = 0; i < 5; i++) seeds.push(await createWs(page, uniq('seed')));
  const nameA = uniq('stripa'), nameB = uniq('stripb');
  await createWs(page, nameA);
  await open(page, nameA);
  const g = (await page.locator('#pgripT').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, 0, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#panel')).toHaveCSS('top', '0px');
  // The panel moves to the left edge (panelBox.x is the right inset, panel.css `right: var(--panel-x)`): the seeded tabs
  // sit under its overlap and the new tab lands on the strip surface that stays visible beside the panel.
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, x: innerWidth - (window as any).panelBox.w }));
  await createWs(page, nameB);
  await tab(page, nameB).click();
  await expect(tab(page, nameB)).toHaveClass('active');
  for (const ws of seeds) await post(page, '/api/workspaces/archive', { ws }); // the seeds are this test's own: never leak them into the batch's shared server
});
