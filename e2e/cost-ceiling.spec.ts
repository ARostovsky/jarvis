import { test, expect, createWs, post, say, uniq, events, open, tab } from './helpers.ts';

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

  // Raise it in the dialog: the badge goes away at once.
  await tab(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Cost ceiling…' }).click();
  await page.locator('#ceilVal').fill('abc');
  await page.getByRole('button', { name: 'SAVE' }).click();
  await expect(page.locator('#ceilErr')).toHaveText('Must be a number >= 0 (0 = no ceiling); leave empty for the default.');
  await page.locator('#ceilVal').fill('100');
  await page.getByRole('button', { name: 'SAVE' }).click();
  await expect(tab(page, name).locator('.tcost')).toHaveCount(0);
  expect((await info(page, id)).ceiling).toBe(100);
  expect(events(id).filter((e) => e.type === 'ceiling').map((e) => e.usd)).toEqual([20, 100]);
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
