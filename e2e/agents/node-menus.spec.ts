import { test, expect, createWs, open, uniq, say, events, type Page } from '../helpers.ts';

// The node context menu reads back as one flat list: '-' renders an hr, the fold block (Expand/Collapse
// sub-agents, Hide, Collapse with siblings) sits between the two separators like the arbiter's visibility
// block, and every non-arbiter node carries Hide, a lead's moons included. The settings rows carry the
// same style the moon menu holds: no Open log item (the plain click already selects), the hash and the
// current model/effort as grey right-aligned values, the picker chevron at the right edge.
const menuOf = async (page: Page, sel: string) => {
  await page.locator(sel).first().dispatchEvent('contextmenu');
  const items = await page.locator('#menu [role="menuitem"], #menu hr').evaluateAll((els) =>
    els.map((e) => (e.tagName === 'HR' ? '---' : (e as HTMLElement).querySelector('.mn-l')?.textContent)));
  await page.keyboard.press('Escape');
  return items;
};

test('every node menu carries Hide and groups its actions like the arbiter menu', async ({ page }) => {
  const name = uniq('mn');
  const id = await createWs(page, name);
  await open(page, name);
  const leadTask = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'child', task: 'sleep 30000\nsay child done' })}\nsay lead done`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: leadTask, lead: true })}`);
  const spawned = (n: string) => () => events(id).find((e) => e.type === 'spawned' && e.agent.name === n)?.agent.id;
  await expect.poll(spawned('lead')).toBeTruthy();
  await expect.poll(spawned('child')).toBeTruthy();
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === spawned('child')() && e.status === 'running')).toBe(true);
  await expect(page.locator('#nodes .node:has-text("child")')).toBeVisible(); // the menu reads the live agent set, not the event file

  // A lead: the fold block holds Collapse sub-agents and Hide between the separators.
  expect(await menuOf(page, '#nodes .node:has-text("lead")')).toEqual([
    'Copy hash id', 'Model', 'Effort', '---', 'Collapse sub-agents', 'Hide', '---', 'Stop', 'Delete agent…',
  ]);
  // Its sub-agent: Hide is there too, next to Collapse with siblings.
  const child = page.locator('#nodes .node', { hasText: 'child' });
  expect(await menuOf(page, '#nodes .node:has-text("child")')).toEqual([
    'Copy hash id', 'Model', 'Effort', '---', 'Hide', 'Collapse with siblings', '---', 'Stop', 'Delete agent…',
  ]);
  // The settings rows of the node menu match the moon menu's style (copy-hash-id.spec.ts): the hash as
  // the grey right-aligned value, the pickers with the current value and the right-edge chevron, and no
  // Open log anywhere.
  await child.dispatchEvent('contextmenu');
  const menu = page.locator('#menu.open');
  await expect(menu.getByRole('menuitem', { name: 'Open log' })).toHaveCount(0);
  const hash = menu.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(hash.locator('.mn-v')).toHaveText(spawned('child')()!);
  await expect(hash.locator('.mn-c')).toHaveCount(0);
  for (const l of ['Model', 'Effort']) {
    const row = menu.getByRole('menuitem', { name: l, exact: true });
    await expect(row.locator('.mn-v')).not.toHaveText('');
    await expect(row.locator('.mn-c')).toHaveText('›');
  }
  await expect(menu.locator('button .sub')).toHaveCount(0); // one line of one height per item
  const heights = await menu.locator('button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10));
  expect(new Set(heights).size).toBe(1);
  await page.keyboard.press('Escape');
  // The arbiter keeps its own shape: no separators while nothing is hideable or hidden.
  expect(await menuOf(page, '#core')).toEqual(['Copy hash id', 'Effort', 'Model', 'Stop all agents']);
});

test('Hide on a lead sub-agent folds the moon into its lead badge and live work brings it back', async ({ page }) => {
  const name = uniq('mn');
  const id = await createWs(page, name);
  await open(page, name);
  const leadTask = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'moon', task: 'sleep 30000\nsay moon done' })}\nsay lead done`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: leadTask, lead: true })}`);
  const spawned = (n: string) => () => events(id).find((e) => e.type === 'spawned' && e.agent.name === n)?.agent.id;
  await expect.poll(() => spawned('moon')()).toBeTruthy();
  const moon = spawned('moon')();
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === moon && e.status === 'running')).toBe(true);

  const node = page.locator('#nodes .node:has-text("moon")');
  await node.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(node).toHaveClass(/folded/);
  // The hand-hidden moon folds into its lead's cyan badge count.
  await expect(page.locator('#nodes .node:has-text("lead") .badge:not(.gray):not(.more)')).toContainText('+1');
  // Live work lifts the moon's own hide and its lead group's hide with it (`at` after the hide time).
  await page.evaluate((k) => {
    (window as any).handlers.status({ agentId: k, status: 'idle', at: Date.now() });
    (window as any).handlers.status({ agentId: k, status: 'running', at: Date.now() });
  }, moon);
  await expect(node).not.toHaveClass(/folded/);
});
