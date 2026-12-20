import { test, expect, createWs, open, uniq, addFakeAgent } from '../helpers.ts';

// The agent-card fixes of the user report of 20-12-2026: the chat header's metadata line (model, effort,
// cost) never wraps onto a second line, and every agent surface offers a "Copy hash id" right-click item
// that puts the server id in the clipboard.

test('right-click copies the agent hash id on the node, the chat header and the core', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const name = uniq('hash');
  const ws = await createWs(page, name);
  const id = uniq('h'); // short: the graph node label truncates the name to 12 chars
  await addFakeAgent(page, ws, id);
  await open(page, name);
  const node = page.locator('#nodes .node', { hasText: id });
  await expect(node).toBeVisible();

  // The graph node menu, its tooltip previewing the id it will copy.
  await node.dispatchEvent('contextmenu');
  const item = page.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(item).toHaveAttribute('title', id);
  await item.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);

  // The chat header is the selected agent's card: the same item copies the same id.
  await page.evaluate((i) => (window as any).select(i), id);
  await expect(page.locator('#panel')).toHaveClass(/open/);
  await page.locator('#panel header').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Copy hash id' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);

  // The core node (Jarvis) carries the item too. The arbiter's id is the fixed role name shared by
  // every workspace, so its workspace id is what identifies it and what gets copied.
  await page.locator('#core').dispatchEvent('contextmenu');
  const coreItem = page.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(coreItem).toHaveAttribute('title', ws);
  await coreItem.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ws);

  // The arbiter's chat header copies the same workspace id, not the role name.
  await page.evaluate(() => (window as any).select('arbiter'));
  await page.locator('#panel header').dispatchEvent('contextmenu');
  const headerItem = page.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(headerItem).toHaveAttribute('title', ws);
  await headerItem.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ws);
});

test('the chat header metadata stays on one line, the full text in the tooltip', async ({ page }) => {
  const name = uniq('meta');
  await createWs(page, name);
  await open(page, name);
  await page.evaluate(() => (window as any).select('arbiter'));
  // A model string long enough to overflow the chat panel's width.
  const long = `nvidia/qwen3-235b-a22b-nvfp4-${'quantized-'.repeat(4)}preview`;
  await page.evaluate((m) => {
    const a = (window as any).agents.get('arbiter').agent;
    a.model = m;
    a.runtimeModel = m;
    (window as any).select('arbiter');
  }, long);
  const meta = page.locator('#pmeta');
  await expect(meta).toContainText('medium');
  const tb = (await page.locator('#ptitle').boundingBox())!, mb = (await meta.boundingBox())!;
  expect(Math.abs(tb.y + tb.height / 2 - (mb.y + mb.height / 2)), 'the metadata sits inline with the title, one row').toBeLessThan(10);
  const boxes = await meta.locator('span').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(new Set(boxes).size, 'every metadata item sits on the same line').toBe(1);
  expect(await meta.evaluate((e) => e.scrollWidth > e.clientWidth), 'the line overflows the panel').toBe(true);
  await expect(meta).toHaveCSS('text-overflow', 'ellipsis');
  const title = (await meta.getAttribute('title')) ?? '';
  expect(title.startsWith(long), 'the tooltip keeps the whole line, also where it ellipsizes').toBe(true);
  expect(title).toContain('medium');
  expect(title).toContain('$');
});
