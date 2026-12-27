import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, createWs, open, post, uniq, addFakeAgent, type Page } from '../helpers.ts';

// The moon (the Jarvis core) sits at the world origin, and only fit() centers it. The pins orbit is
// one-sided with no pins (the hint arc and the "+ PIN" slot default to the right) and with pins on
// one side only, so fit() must mirror the wider side of the union around the core or the moon drifts
// off center. The specs of a worker share one server: every test opens a workspace on a project of
// its own, so its pins are its own.
const projectDir = () => mkdtempSync(join(tmpdir(), 'jarvis-orbit-project-'));
const add = async (page: Page, ws: string, text: string, side?: string) => (await (await post(page, '/api/pins/add', { ws, text, side })).json()).id as string;
// The world x at the screen center: 0 while the origin, the moon, is centered.
const centered = (page: Page) => page.evaluate(() => {
  const [x, , w] = (document.querySelector('#view')?.getAttribute('viewBox') ?? '').split(' ').map(Number);
  return Math.abs(x + w / 2) < 1;
});

test('the moon stays horizontally centered with no pins', async ({ page }) => {
  const name = uniq('oc'), ws = await createWs(page, name, { project: projectDir() });
  await open(page, name);
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(1); // the orbit renders: its one-sided box is what fit() must mirror
  await expect.poll(() => centered(page), { timeout: 10_000 }).toBe(true);
});

test('the moon stays horizontally centered with one-sided pins, right or left', async ({ page }) => {
  for (const side of ['right', 'left'] as const) {
    const name = uniq(`oc-${side}`), ws = await createWs(page, name, { project: projectDir() });
    await add(page, ws, 'one', side);
    await add(page, ws, 'two', side);
    await open(page, name);
    await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(2); // the orbit renders before the view is judged
    await expect.poll(() => centered(page), { timeout: 10_000 }).toBe(true);
  }
});

// A double-click on a node is on the tree, not on empty canvas: it must reset the view like the
// canvas double-click does (the user's fit-to-canvas gesture), and the refit must both fill the
// canvas (the viewBox matches the window's shape, no letterboxing) and leave margins that are
// small and symmetric, so the tree occupies the free space instead of huddling off to one side.
test('a double-click on a node resets the view to a full symmetric fit', async ({ page }) => {
  const name = uniq('oc'), ws = await createWs(page, name, { project: projectDir() });
  for (const id of ['oc-one', 'oc-two', 'oc-three', 'oc-four', 'oc-five']) await addFakeAgent(page, ws, id);
  await open(page, name);
  await expect(page.locator('#nodes .node')).toHaveCount(5);
  const offCenter = () => page.evaluate(() => {
    const [, , w] = (document.querySelector('#view')?.getAttribute('viewBox') ?? '').split(' ').map(Number);
    return w;
  });
  // zoom out around a point off the moon: the view leaves the centered fit
  const r = await page.locator('#view').boundingBox();
  await page.mouse.move(r!.x + r!.width * 0.75, r!.y + r!.height * 0.5);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => offCenter()).toBeGreaterThan(1400);
  // a double-click on a node resets the view
  const nb = await page.locator('#nodes .node').first().boundingBox();
  await page.mouse.dblclick(nb!.x + nb!.width / 2, nb!.y + nb!.height / 2);
  await expect.poll(() => centered(page), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(900); // the .8s node glide (graph.css) settles before the margins are measured
  const fit = await page.evaluate(() => {
    const svg = document.querySelector('#view')!;
    const [, , vw, vh] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
    const rect = svg.getBoundingClientRect();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of [...document.querySelectorAll('#nodes .node'), document.querySelector('#core')!]) {
      const b = (n as Element).getBoundingClientRect();
      x0 = Math.min(x0, b.left); x1 = Math.max(x1, b.right);
      y0 = Math.min(y0, b.top); y1 = Math.max(y1, b.bottom);
    }
    return { vw, vh, rw: rect.width, rh: rect.height, left: x0 - rect.left, right: rect.right - x1, top: y0 - rect.top, bottom: rect.bottom - y1 };
  });
  // fills the canvas: the viewBox matches the window's shape (no letterbox bar to skew the margins)
  expect(Math.abs(fit.vw / fit.vh - fit.rw / fit.rh)).toBeLessThan(0.01);
  // sane margins: the tree covers most of the canvas and the margins are symmetric, no dead side
  expect((fit.rw - fit.left - fit.right) / fit.rw).toBeGreaterThan(0.6);
  expect((fit.rh - fit.top - fit.bottom) / fit.rh).toBeGreaterThan(0.45);
  expect(Math.abs(fit.left - fit.right) / fit.rw).toBeLessThan(0.02);
  expect(Math.abs(fit.top - fit.bottom) / fit.rh).toBeLessThan(0.04);
});
