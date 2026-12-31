// A poll redraw of the Jobs panel reuses the row elements whose data did not change and rebuilds
// only the changed ones. A full rebuild would drop the :hover of the row under a stationary
// pointer in a browser that updates hover only on mouse moves (Firefox does), and it breaks a
// press in progress in every browser, so the untouched rows must keep their elements.
import { test, expect, jobsWorkspace, jobsBlock, watchRunners, archivePolling, type Page } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const block = jobsBlock;
const row = (page: Page, key: string) => block(page).locator(`li.jr[data-key="${key}"]`);
const sel = (key: string) => `#panels section.pn[data-panel="jobs"] li.jr[data-key="${key}"]`;
const bgOf = (page: Page, key: string) => page.evaluate((s) => {
  const li = document.querySelector(s);
  return li ? getComputedStyle(li).backgroundColor : null;
}, sel(key));

test('a poll redraw keeps the hovered job row element and its hover styling', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('h1', { state: 'done', label: 'Hovered row' });
  p.set('h2', { state: 'running', label: 'Ticking row', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['h1', 'h2']);
  const h1 = `${p.name}:h1`, h2 = `${p.name}:h2`;
  await expect(block(page).locator('li.jr')).toHaveCount(2);
  expect(await row(page, h2).locator('.prog .bar i').evaluate((e) => e.style.width)).toBe('25%');
  const plain = await bgOf(page, h1);
  // The row's exact center sits on the name column's resize handle for some runner-name widths
  // (the handle's x follows the auto-width runner column), so hover the Job cell: clear of every
  // handle regardless of the resolved column widths.
  await row(page, h1).locator('.lab').hover();
  const hovered = await bgOf(page, h1);
  expect(hovered, 'the row under the pointer shows its hover styling').not.toBe(plain);
  // The live row nodes, remembered before the tick.
  await page.evaluate(([a, b]) => { (window as any).__rows = [document.querySelector(a), document.querySelector(b)]; }, [sel(h1), sel(h2)]);
  // A poll tick: another row's progress changed, so the panel redraws; the hovered row's data is the same.
  p.set('h2', { state: 'running', label: 'Ticking row', progress: { done: 3, total: 4 } });
  await page.waitForFunction((s) => {
    const bar = document.querySelector(`${s} .prog .bar i`) as HTMLElement | null;
    return !!bar && bar.style.width === '75%';
  }, sel(h2), { timeout: 15_000 });
  expect(await page.evaluate((s) => document.querySelector(s) === (window as any).__rows[0], sel(h1)),
    'the untouched row keeps its element through the redraw').toBe(true);
  expect(await page.evaluate((s) => document.querySelector(s) !== (window as any).__rows[1], sel(h2)),
    'the row whose data changed is rebuilt').toBe(true);
  expect(await bgOf(page, h1), 'the same row still paints the hover styling after the redraw').toBe(hovered);
});
