import { test, expect, createWs, open, uniq, addFakeAgent, tab } from '../helpers.ts';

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

// The final tab menu: one uniform label-plus-grey-value column, the three blocks separated by the house
// hr.sep, the Notes folder and Squad shortcuts gone (their facts live in the Workspace setup dialog), one
// "Workspace setup" row, the danger pair red at the bottom, no second line anywhere.
test('the tab menu: Copy hash id with the workspace id grey right, the blocks, the danger pair, one height', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const name = uniq('tabmenu');
  const ws = await createWs(page, name);
  await open(page, name);
  await tab(page, name).click({ button: 'right' }); // a real right-click on the hittable tab
  const menu = page.locator('#menu.open');
  await expect(menu).toBeVisible();
  // the order and the whole cast: nothing else survives (the label column; the grey values are aria-hidden extras)
  await expect(menu.locator('button .mn-l')).toHaveText(['Copy hash id', 'Rename', 'Workspace setup', 'Stop all agents', 'Archive workspace']);
  for (const gone of ['Notes folder', 'Squad']) await expect(menu.getByRole('menuitem', { name: gone })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Workspace setup' })).toHaveCount(1); // the single row of the workspace's own surfaces
  // the two rules between the three blocks span the full hover track of the items around them
  const tracks = await menu.evaluate((m) => {
    const btn = m.querySelector('button')!.getBoundingClientRect();
    return [...m.querySelectorAll('hr.sep')].map((h) => { const r = h.getBoundingClientRect(); return { x: r.x, w: r.width, btnX: btn.x, btnW: btn.width }; });
  });
  expect(tracks).toHaveLength(2);
  for (const t of tracks) expect(t).toMatchObject({ x: t.btnX, w: t.btnW });
  // one line of one height per item: no second lines anywhere
  await expect(menu.locator('button .sub')).toHaveCount(0);
  const heights = await menu.locator('button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10));
  expect(new Set(heights).size).toBe(1);
  // the danger pair reads red, the rest keeps the plain ink
  const crit = await page.evaluate(() => { const d = document.createElement('div'); d.style.color = 'var(--crit-fg)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
  for (const label of ['Stop all agents', 'Archive workspace']) await expect(menu.getByRole('menuitem', { name: label })).toHaveCSS('color', crit);
  await expect(menu.getByRole('menuitem', { name: 'Copy hash id' })).not.toHaveCSS('color', crit);
  // the value column: grey, mono, right-aligned, the id itself; the tooltip previews what the click copies
  const item = menu.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(item).toHaveAttribute('title', ws);
  const value = item.locator('.mn-v');
  await expect(value).toHaveText(ws);
  const muted = await page.evaluate(() => { const d = document.createElement('div'); d.style.color = 'var(--muted)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
  await expect(value).toHaveCSS('color', muted);
  await expect(value).toHaveCSS('font-family', /JetBrains Mono/);
  const rightAligned = await value.evaluate((v) => {
    const b = v.closest('button')!.getBoundingClientRect();
    const r = v.getBoundingClientRect();
    return Math.abs(b.right - 16 - r.right) < 1.5; // flush against the row's 16px right padding
  });
  expect(rightAligned).toBe(true);
  await item.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ws);
  // Stop all agents asks twice like the node menu's Delete: the first click arms in place, no request leaves
  let stopped = false;
  page.on('request', (req) => { if (req.url().endsWith('/api/stopall')) stopped = true; });
  await tab(page, name).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Stop all agents' }).click();
  await expect(menu.locator('button.armed')).toHaveText('Confirm?'); // the armed item, its name and word changed in place
  expect(stopped).toBe(false);
  await page.keyboard.press('Escape'); // disarm: the menu closes, the next open starts clean
});

// The final arbiter moon menu: the alphabetical settings block (Copy hash id, Effort, Model) with the
// grey values and the picker chevrons at the right edge, the visibility block of its own between the
// rules, the single red Stop at the bottom, and no Open log item.
test('the moon menu: alphabetical pickers with values and chevrons, the visibility block, no Open log', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const name = uniq('moonmenu');
  const ws = await createWs(page, name);
  const agentId = uniq('h'); // short: the graph node label truncates the name to 12 chars
  await addFakeAgent(page, ws, agentId); // a second agent: one hand-hidden entry makes the visibility block offer Show all agents
  page.addInitScript(([id, ag]) => localStorage.setItem(`jarvis.hidden.${id}`, JSON.stringify({ [ag]: 1 })), [ws, agentId]); // before the app loads: the hidden store is read once per workspace
  await open(page, name);
  await page.evaluate(() => (window as any).select('arbiter'));
  await expect(page.locator('#panel')).toHaveClass(/open/);
  // the menu's values are the same current facts the panel header shows
  const metaSpans = page.locator('#pmeta span');
  const modelValue = (await metaSpans.nth(0).textContent()) ?? '';
  const effortValue = (await metaSpans.nth(1).textContent()) ?? '';
  await page.locator('#core').click({ button: 'right', force: true }); // the core pulses, so it is never stable: a real right-click at its center
  const menu = page.locator('#menu.open');
  await expect(menu).toBeVisible();
  await expect(menu.locator('button .mn-l')).toHaveText(['Copy hash id', 'Effort', 'Model', 'Show all agents', 'Stop all agents']); // the one idle agent is hidden by hand: the block offers only Show all agents
  await expect(menu.getByRole('menuitem', { name: 'Open log' })).toHaveCount(0);
  await expect(menu.locator('hr.sep')).toHaveCount(2); // the settings block, the visibility block, the danger item
  // the grey value column: the hash, the current effort, the model label of the panel header
  await expect(menu.getByRole('menuitem', { name: 'Copy hash id' }).locator('.mn-v')).toHaveText(ws);
  await expect(menu.getByRole('menuitem', { name: 'Effort' }).locator('.mn-v')).toHaveText(effortValue);
  await expect(menu.getByRole('menuitem', { name: 'Model' }).locator('.mn-v')).toHaveText(modelValue);
  // the picker rows end with the right-edge chevron after the value; the hash row carries none
  for (const l of ['Effort', 'Model']) {
    const row = menu.getByRole('menuitem', { name: l });
    await expect(row.locator('.mn-c')).toHaveText('›');
    const atEdge = await row.locator('.mn-c').evaluate((c) => {
      const b = c.closest('button')!.getBoundingClientRect();
      const r = c.getBoundingClientRect();
      return Math.abs(b.right - 16 - r.right) < 1.5; // the chevron sits at the row's right edge, past the value
    });
    expect(atEdge).toBe(true);
  }
  await expect(menu.getByRole('menuitem', { name: 'Copy hash id' }).locator('.mn-c')).toHaveCount(0);
  // one line of one height per item, the stop red
  const heights = await menu.locator('button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10));
  expect(new Set(heights).size).toBe(1);
  await expect(menu.getByRole('menuitem', { name: 'Stop all agents' })).toHaveClass(/danger/);
  // the pickers still open their dialogs; the hash copies the workspace id
  await menu.getByRole('menuitem', { name: 'Model' }).click();
  await expect(page.locator('#choiceQuestion')).toContainText('Model for Jarvis on');
  await page.keyboard.press('Escape');
  await page.locator('#core').click({ button: 'right', force: true });
  await menu.getByRole('menuitem', { name: 'Copy hash id' }).click();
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
