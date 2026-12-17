import { test, expect, say, events, uniq, createWs, open, tab, jobsBlock, jobsWorkspace, watchRunners, archivePolling } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const gap = (page: any) => page.locator('#log').evaluate((l: HTMLElement) => l.scrollHeight - l.scrollTop - l.clientHeight);

// Fills the log until it scrolls, and waits for the last line.
async function longLog(page: any, ws: string) {
  const mark = uniq('end');
  await say(page, ws, ...Array.from({ length: 60 }, (_, i) => `say line ${i}`), `say ${mark}`);
  await expect.poll(() => events(ws).some((e) => e.type === 'text' && e.text === mark)).toBe(true);
}
// Same as the panel growing after layout: a body that changes height shrinks the log.
const growPanel = (page: any, px: number) => jobsBlock(page).locator('.pn-body').evaluate((b: HTMLElement, h: number) => { b.style.height = `${h}px`; }, px);

test('the chat stays at the bottom when a panel above it changes height after a workspace switch', async ({ page }) => {
  const p = await jobsWorkspace(page);
  const ids = ['s1', 's2', 's3', 's4'];
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, startedAt: new Date().toISOString() });
  await watchRunners(page, p.ws, p.name, ids);
  await longLog(page, p.ws);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(4);
  const other = uniq('other');
  await createWs(page, other);
  await page.reload();
  await tab(page, other).click();
  await expect(tab(page, other)).toHaveClass('active');
  await tab(page, p.wsName).click();
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(4);
  await expect.poll(() => gap(page)).toBeLessThan(2);
  await growPanel(page, 260);
  await expect.poll(() => gap(page)).toBeLessThan(2);
  await page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/chat-pinned.png` : undefined });
});

test('a chat the user scrolled up stays there when a panel above it changes height', async ({ page }) => {
  const p = await jobsWorkspace(page);
  const ids = ['s1', 's2'];
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, startedAt: new Date().toISOString() });
  await watchRunners(page, p.ws, p.name, ids);
  await longLog(page, p.ws);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(2);
  await page.locator('#log').evaluate((l: HTMLElement) => { l.scrollTop = 200; });
  await expect.poll(() => page.locator('#log').evaluate((l: HTMLElement) => l.scrollTop)).toBe(200);
  await growPanel(page, 260);
  await page.waitForTimeout(300);
  expect(await page.locator('#log').evaluate((l: HTMLElement) => l.scrollTop)).toBe(200);
});
