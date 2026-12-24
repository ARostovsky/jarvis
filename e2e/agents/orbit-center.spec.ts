import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, createWs, open, post, uniq, type Page } from '../helpers.ts';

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
