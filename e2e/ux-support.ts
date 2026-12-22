import { expect, type Locator } from '@playwright/test';

// Shared UX helpers: colour parsing for the token tests and layout invariants (overflow, heights).
// The full-page contrast and clipping walk lives in AUDIT_FN of scripts/shots/ux-shots.spec.ts (in-page evaluate).

export type Rgba = { r: number; g: number; b: number; a: number };

export function parseColor(css: string): Rgba {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`not a colour value: ${css}`);
  const n = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: n[0], g: n[1], b: n[2], a: n.length > 3 ? n[3] : 1 };
}

// No horizontal overflow: the element and every descendant that neither scrolls horizontally
// nor cuts its text with an ellipsis must fit its own width.
export async function expectNoHOverflow(locator: Locator): Promise<void> {
  const bad = await locator.evaluate((el: Element) => {
    const out: string[] = [];
    const check = (n: Element) => {
      const s = getComputedStyle(n);
      const scrolls = ['auto', 'scroll'].includes(s.overflowX);
      const ellipsis = s.textOverflow === 'ellipsis';
      if (!scrolls && !ellipsis && n.scrollWidth > n.clientWidth + 1) out.push(`${n.tagName}.${(n as HTMLElement).className}: ${n.scrollWidth} > ${n.clientWidth}`);
      for (const c of n.children) check(c);
    };
    check(el);
    return out;
  });
  expect(bad, bad.join('\n')).toEqual([]);
}

export async function expectSameHeights(locators: Locator[]): Promise<void> {
  const hs: number[] = [];
  for (const l of locators) hs.push((await box(l)).height);
  expect(Math.max(...hs) - Math.min(...hs), hs.join(', ')).toBeLessThanOrEqual(1);
}

export async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('element has no box');
  return b;
}
