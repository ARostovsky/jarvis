import { test, expect, createWs, post, say, uniq, events, open, tab } from '../helpers.ts';

const wsList = async (page: any) => (await (await page.request.get('/workspaces')).json()).workspaces;
const info = async (page: any, id: string) => (await wsList(page)).find((w: any) => w.id === id);

test('the create API takes a ceiling, refuses an invalid one and logs the value', async ({ page }) => {
  const own = await createWs(page, uniq('ceilapi'), { ceiling: 12.5 });
  expect(await info(page, own)).toMatchObject({ ceilingUsd: 12.5, ceiling: 12.5 });
  expect(events(own).find((e) => e.type === 'ceiling')).toMatchObject({ usd: 12.5 });
  const none = await createWs(page, uniq('ceilapi'), { ceiling: 0 });
  expect(await info(page, none)).toMatchObject({ ceilingUsd: 0, ceiling: 0 });
  const dflt = await createWs(page, uniq('ceilapi'));
  expect(await info(page, dflt)).toMatchObject({ ceilingUsd: null, ceiling: 50 });
  const names = [uniq('ceilbad'), uniq('ceilbad')];
  for (const [i, bad] of [-1, 'abc'].entries()) expect((await post(page, '/workspaces', { name: names[i], ceiling: bad })).ok()).toBe(false);
  expect((await wsList(page)).filter((w: any) => names.includes(w.name))).toEqual([]);
});

test('the create dialog and the cost ceiling dialog set the ceiling and reject a bad value', async ({ page }) => {
  const other = uniq('ceilui');
  await createWs(page, other);
  await open(page, other);
  const name = uniq('ceilnew');
  await page.locator('#tabs button[title="New workspace"]').click();
  await page.locator('#wsName').fill(name);
  await page.locator('#wsCeil').fill('-3');
  await page.getByRole('button', { name: 'CREATE' }).click();
  await expect(page.locator('#wsCeilErr')).toHaveText('Must be a number >= 0 (0 = no ceiling); leave empty for the default.');
  await page.locator('#wsCeil').fill('20');
  await page.getByRole('button', { name: 'CREATE' }).click();
  await expect(tab(page, name)).toHaveClass(/active/);
  const id = (await wsList(page)).find((w: any) => w.name === name).id;
  expect((await info(page, id)).ceiling).toBe(20);

  // Spend 85% of it: the tab shows the percent and its tooltip the exact amounts.
  await say(page, id, 'cost 17\nsay ok');
  await expect(tab(page, name).locator('.tcost')).toHaveText('85%');
  await expect(tab(page, name)).toHaveAttribute('title', /\$17\.00 \/ \$20/);
  await expect(page.locator('#pmeta span.warn')).toHaveText('/ $20'); // only Jarvis spent: no second copy of the same number
  // Another workspace stays without a badge.
  await expect(tab(page, other).locator('.tcost')).toHaveCount(0);

  // Raise it in the Cost ceiling tab of Workspace setup: applied by the Save tab of its tab, the badge goes away at once.
  await tab(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Workspace setup…' }).click();
  await page.getByRole('tab', { name: 'Cost ceiling' }).click();
  const ceil = page.locator('#wsSetup input[aria-label="Cost ceiling"]');
  await ceil.fill('abc');
  await page.getByRole('button', { name: 'Save tab' }).click();
  await expect(page.locator('#wsSetup .ceil-err')).toHaveText('Must be a number >= 0 (0 = no ceiling); leave empty for the default.');
  await expect((await info(page, id)).ceiling).toBe(20); // a bad value saves nothing
  await ceil.fill('100');
  await page.getByRole('button', { name: 'Save tab' }).click();
  await expect(tab(page, name).locator('.tcost')).toHaveCount(0);
  expect((await info(page, id)).ceiling).toBe(100);
  expect(events(id).filter((e) => e.type === 'ceiling').map((e) => e.usd)).toEqual([20, 100]);
  await page.keyboard.press('Escape'); // clean since the save: it closes at once
});

test('a tab at the ceiling shows a red 100% badge, a long name gives way to it', async ({ page }) => {
  const name = uniq('ceilfull') + 'x'.repeat(60);
  const id = await createWs(page, name, { ceiling: 5 });
  await say(page, id, 'cost 6\nsay ok');
  await page.goto('/');
  const t = tab(page, name);
  await expect(t.locator('.tcost')).toHaveText('120%');
  await expect(t.locator('.tcost')).toHaveClass(/full/);
  const [tb, bb] = await Promise.all([t.locator('.tn').boundingBox(), t.locator('.tcost').boundingBox()]);
  expect(tb!.width).toBeLessThan(300); // the name is cut ...
  expect(bb!.width).toBeGreaterThan(20); // ... the badge is whole
  expect(await t.locator('.tn').evaluate((e: HTMLElement) => e.scrollWidth > e.clientWidth)).toBe(true);
});

test('the chat panel has a minimum width and its header keeps title and buttons on one row, the info items whole', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  const name = uniq('ceilhdr');
  const id = await createWs(page, name, { ceiling: 50 });
  await say(page, id, 'cost 1\nsay ok');
  await open(page, name);
  await page.evaluate('setPanel({ ...panelBox, w: 100 })'); // far below the minimum
  const w = (await page.locator('#panel').boundingBox())!.width;
  expect(w).toBeGreaterThanOrEqual(440);
  const row1 = await page.locator('#panel header').evaluate((h) => { const kids = [...h.children].filter((c) => c.id !== 'pmeta' && !(c as HTMLElement).hidden).map((c) => c.getBoundingClientRect()); return { top: Math.min(...kids.map((r) => r.top)), bottom: Math.max(...kids.map((r) => r.bottom)), meta: h.querySelector('#pmeta')!.getBoundingClientRect().top }; });
  expect(row1.bottom - row1.top).toBeLessThan(50); // name and buttons share one row ...
  expect(row1.meta).toBeGreaterThanOrEqual(row1.bottom); // ... and the info items sit below it
  // Each info item is one line of text (two lines would be twice as tall), whatever the width.
  const lines = await page.locator('#pmeta > span').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height < 24 ? 1 : 2));
  expect(lines).toEqual(lines.map(() => 1));
});

test('dragging the right edge of the panel in a 600px window does not push the panel sideways', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 700 });
  const name = uniq('ceilgrip');
  await createWs(page, name);
  await open(page, name);
  const before = (await page.locator('#panel').boundingBox())!;
  await page.mouse.move(before.x + before.width, before.y + 300);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 10, before.y + 300, { steps: 3 });
  await page.mouse.up();
  const after = (await page.locator('#panel').boundingBox())!;
  expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(10); // it jumped 80px before the bound allowed for the minimum width
  expect(after.width).toBeGreaterThanOrEqual(440);
});
