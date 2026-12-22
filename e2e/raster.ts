import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, type Locator } from '@playwright/test';

// Raster assertions: what the eye sees, not what the DOM reports. A screenshot of the element is
// decoded, the ink pixels are picked by a luma threshold (the glyph and the digits are the bright
// ink of the dark theme, the box and its border the dark ground), and the ink bounding box is
// measured against the element's own box. That is the only check that can see an optically
// off-center glyph: ink center against cell center, digits against input box, in fractions of a
// pixel no DOM query reaches. The help dialog geometry specs of e2e/pipeline read it.

// shortcut: the pngjs class playwright bundles for its own screenshot diffs, reached by file path
// because the package exports map hides it; if the path moves, swap in a direct pngjs dependency.
const req = createRequire(import.meta.url);
const { PNG } = req(join(dirname(req.resolve('playwright-core')), 'lib', 'utilsBundle.js')) as {
  PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } };
};

// The ink bounding box of an element's screenshot, in CSS pixels (the shots run at DPR 1).
export type InkBox = { w: number; h: number; left: number; right: number; top: number; bottom: number; cx: number; cy: number };
export async function inkOf(locator: Locator): Promise<InkBox> {
  const img = PNG.sync.read(await locator.screenshot());
  const { width: w, height: h, data } = img;
  const luma = new Uint8Array(w * h);
  let min = 255, max = 0;
  for (let i = 0; i < w * h; i++) {
    const l = Math.round(0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]);
    luma[i] = l;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  const cut = (min + max) / 2; // half way between the ground and the brightest ink: anti-aliasing stays out
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (luma[y * w + x] > cut) {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error(`no ink in the shot of ${locator}`);
  return { w, h, left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

// The ink sits centered in the element's box on both axes, within the tolerance. `what` names the
// element in the failure message.
export async function expectInkCentered(locator: Locator, what: string, tol = 0.75): Promise<InkBox> {
  const r = await inkOf(locator);
  const dx = r.cx - r.w / 2, dy = r.cy - r.h / 2;
  expect(Math.abs(dx), `${what}: ink center ${r.cx} of box ${r.w} wide, dx ${dx}px`).toBeLessThanOrEqual(tol);
  expect(Math.abs(dy), `${what}: ink center ${r.cy} of box ${r.h} tall, dy ${dy}px`).toBeLessThanOrEqual(tol);
  return r;
}

// The ink keeps even left and right margins inside the element's box, within the tolerance.
export async function expectEvenSidePaddings(locator: Locator, what: string, tol = 0.75): Promise<InkBox> {
  const r = await inkOf(locator);
  const leftPad = r.left, rightPad = r.w - 1 - r.right;
  expect(Math.abs(leftPad - rightPad), `${what}: left margin ${leftPad}px, right margin ${rightPad}px`).toBeLessThanOrEqual(tol);
  return r;
}

// The bounding box of the pixels that differ between two shots of the same element (a hovered vs
// an unhovered one): where the hover paint actually lands, in the element's own pixels. Null when
// the two shots are identical. The one check that can see a hover highlight that stops short of
// the element's edge: the DOM reports the button box, not the painted cell.
export function diffBox(a: Buffer, b: Buffer): InkBox | null {
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) throw new Error('diff of shots of different sizes');
  let left = A.width, right = -1, top = A.height, bottom = -1;
  for (let y = 0; y < A.height; y++) for (let x = 0; x < A.width; x++) {
    const i = (y * A.width + x) * 4;
    if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  return { w: A.width, h: A.height, left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}
