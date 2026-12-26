// Live shots of the agent-card fixes of hatari/agent-panel-ux against a RUNNING Jarvis instance
// (SHOTS_BASE_URL): the chat header's metadata line (model · effort · cost) on ONE line with the full text
// in the tooltip, and the "Copy hash id" right-click item of the graph node menu. Read-only like the
// sibling panel-ux-live-shots.spec.ts (the clipboard write of the copy item touches only this browser,
// never the server). Run against a throwaway instance seeded with an agent, never the real port 7777.
// Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7811 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts scripts/shots/agent-card-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the live data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance. Only '@playwright/test' and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('agent-card');
needShotsDir();
test.afterAll(() => bk.done()); // every png written exists and is non-trivially sized; the mapping lands in manifest-live.json
// One running instance, one browser: the tests never race each other's panels.
test.describe.configure({ mode: 'serial' });

const firstWs = async (page: Page) => ((await getJson(page, '/api/workspaces')) as any).workspaces[0];

// ---- the chat header's metadata line: one text line, never two; where the panel is too narrow the
// line ellipsizes and the tooltip keeps the whole of it. Shot of the header of the arbiter chat.
test('the chat header metadata stays on one line', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = await firstWs(page);
  test.skip(!w, 'the live data holds no workspace');
  await openLive(page, w.id);
  await page.evaluate(() => (window as any).select('arbiter'));
  const meta = page.locator('#pmeta');
  await expect(meta).toBeVisible();
  const tb = (await page.locator('#ptitle').boundingBox())!, mb = (await meta.boundingBox())!;
  expect(Math.abs(tb.y + tb.height / 2 - (mb.y + mb.height / 2)), 'the metadata sits inline with the title, one row').toBeLessThan(10);
  const tops = await meta.locator('span').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'every metadata item sits on the same line, none wrapped onto a second').toBe(1);
  const title = (await meta.getAttribute('title')) ?? '';
  expect(title, 'the tooltip keeps the whole line').toContain('·');
  const text = (await meta.evaluate((e) => e.textContent)) ?? '';
  // A labeled model swaps its raw id for the label in the line; the tooltip keeps the raw id and the
  // label's own span tooltip pins it (title.js). So every item is shared, except that one swap.
  const first = meta.locator('span').first();
  const mid = (await first.evaluate((e) => e.getAttribute('title') || e.textContent)) ?? '';
  const lab = (await first.textContent()) ?? '';
  const tParts = title.split(' · ').filter(Boolean), xParts = text.split(' · ').filter(Boolean);
  expect(tParts.every((p) => xParts.includes(p) || p === mid), 'every tooltip item shows in the line, or is the raw id a label replaces').toBe(true);
  expect(xParts.every((p) => tParts.includes(p) || p === lab), 'every line item rides the tooltip, or is the label that replaces the raw id').toBe(true);
  await bk.shoot(page, 'agent-meta-one-line', page.locator('#panel header'));
});

// ---- right-click on an agent: the menu offers "Copy hash id", the tooltip previews the id, and the
// click puts it in the clipboard. A sub-agent node when the live data holds one, else the core (Jarvis).
test('right-click on an agent offers Copy hash id', async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const w = await firstWs(page);
  test.skip(!w, 'the live data holds no workspace');
  await openLive(page, w.id);
  // A node the pointer can reach: with a single agent the ring shrinks to the centre and the node sits
  // under the core's disc (the core paints above the nodes), so the first node whose own circle is
  // hittable at its centre wins; with none of them hittable the core itself carries the item.
  const hit = await page.evaluate(() => {
    for (const [id, a] of (window as any).agents.entries()) {
      if (id === 'arbiter') continue;
      const r = a.g.querySelector('circle').getBoundingClientRect();
      const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (e && a.g.contains(e)) return { id, name: a.agent.name };
    }
    return null;
  });
  const useCore = !hit;
  const target = useCore ? page.locator('#core') : page.locator('#nodes .node', { hasText: hit!.name.slice(0, 12) });
  await expect(target).toBeVisible();
  // A real right-click at the pointer: a dispatched event carries no coordinates and the menu would
  // land in the viewport corner instead of next to the surface. The node's own first circle (the halo,
  // for the core the disc) gives the surface's centre: the whole `g` box includes the status text lines
  // and its centre can sit over a neighbour.
  const ring = (await target.locator('circle').first().boundingBox())!;
  const cx = ring.x + ring.width / 2, cy = ring.y + ring.height / 2;
  await page.mouse.click(cx, cy, { button: 'right' });
  const item = page.getByRole('menuitem', { name: 'Copy hash id' });
  await expect(item).toBeVisible();
  // The live graph re-lays its nodes between the pick above and the click: the surface the menu opens
  // for is whichever agent paints at the point now, so the id comes from the menu itself and is only
  // pinned to belong to this workspace (the core, or one of its agents).
  // The core's own item copies the workspace id: the arbiter's id is the fixed role name shared by
  // every workspace, so the workspace id is what identifies it (sidebar.js).
  const known = await page.evaluate(() => ['arbiter', (window as any).WS, ...(window as any).agents.keys()]);
  const id = (await item.getAttribute('title')) ?? '';
  expect(id, 'the menu previews the id before the click').not.toBe('');
  expect(known, `the menu names the clicked surface's agent, not a stranger (${id})`).toContain(id);
  await expect(item).toContainText(id); // and the id shows inside the item: the node's hint line, the core's grey value
  const m = (await page.locator('#menu').boundingBox())!;
  expect(Math.hypot(m.x - cx, m.y - cy), 'the menu opens at the right-clicked surface').toBeLessThan(200);
  await bk.shoot(page, 'agent-copy-hash-id-menu'); // the whole viewport: the menu at the pointer, the id visible
  await item.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
});
