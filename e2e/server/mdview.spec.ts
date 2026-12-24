import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPEN_LOG } from '../../playwright.config.ts';
import { createWs, open, say, tmp, uniq } from '../helpers.ts';

// The standalone markdown viewer window (Q14-A): a served .md link in a chat message opens the one
// non-modal #mdview dialog instead of the system program; every other file keeps that plain flow.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const WIDE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAAyCAIAAABET8urAAAAWElEQVR4nO3PAQ3AIADAMEAI2pGDrLv4k71VsM197viT9XXA2wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuM1xnuM5wneE6w3WG6x4XCwHqzxxZjQAAAABJRU5ErkJggg==', 'base64'); // 80x50: a known natural size the stretch assert reads
const openLog = () => (existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, 'utf8') : '');
const chatLink = (page: Page, path: string) => page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(path)}"]`).last();
const sentenceCase = (path: string) => {
  const base = path.split('/').pop() ?? path;
  return base ? base[0].toUpperCase() + base.slice(1) : base;
};
// A workspace that saw one message naming the file, so the log carries its link.
async function wsSeeing(page: Page, ...paths: string[]) {
  const name = uniq('mv');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, `say see ${paths.join(' and ')}`);
  return id;
}

test('a served .md link opens the viewer with the rendered file and its image, not the system program', async ({ page }) => {
  const dir = tmp('mdv'), dot = join(dir, 'dot.png'), wide = join(dir, 'wide.png'), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(dot, PNG);
  writeFileSync(wide, WIDE);
  writeFileSync(md, `# Viewer spec

- one
- two

![dot](${dot})

${Array.from({ length: 40 }, (_, i) => `- filler ${i}`).join('\n')}

![wide](${wide})
`);
  await wsSeeing(page, md);
  const a = chatLink(page, md);
  await expect(a).toHaveText(md);
  await a.click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdTitle')).toHaveText(sentenceCase(md));
  await expect(page.locator('#mdBody h1')).toHaveText('Viewer spec');
  await expect(page.locator('#mdBody ul li')).toHaveCount(42);
  const img = page.locator(`#mdBody img[src="/api/local-file?path=${encodeURIComponent(dot)}"]`);
  await expect(img).toHaveAttribute('loading', 'lazy');
  await expect(img).toHaveAttribute('alt', 'dot');
  await expect.poll(() => img.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // a mid-document image keeps its natural size: the flex-column body must not stretch it to the window width
  const wideImg = page.locator(`#mdBody img[src="/api/local-file?path=${encodeURIComponent(wide)}"]`);
  await wideImg.scrollIntoViewIfNeeded(); // lazy: the mid-document image loads when it scrolls into view
  await expect.poll(() => wideImg.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBe(80);
  expect(Math.round(await wideImg.evaluate((n) => n.getBoundingClientRect().width))).toBe(80);
  // the body scrolls a long document and shows its thumb (the squads F10 precedent): auto bars with the own track and thumb, not the hidden dialog bar
  const sb = await page.locator('#mdBody').evaluate((e) => { const s = getComputedStyle(e); return [s.scrollbarWidth, s.scrollbarColor, e.scrollHeight > e.clientHeight]; });
  expect(sb).toEqual(['auto', 'auto', true]);
  expect(openLog()).not.toContain(md); // no system-program round-trip for .md
  expect(page.context().pages()).toHaveLength(1);
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
});

test('a relative image inside the opened md resolves against the md file own directory, not the chat bases', async ({ page }) => {
  const dir = tmp('mdvrel'), png = join(dir, `${uniq('r')}.png`), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(png, WIDE);
  writeFileSync(md, `# Relative

![rel](${png.split('/').pop()})
`);
  await wsSeeing(page, md);
  await chatLink(page, md).click();
  // the relative src never hits resolveRel (which searches the open workspace bases, not this folder): it is rewritten to the md directory at load time
  const img = page.locator(`#mdBody img[src="/api/local-file?path=${encodeURIComponent(png)}"]`);
  await expect(img).toHaveAttribute('alt', 'rel');
  await expect.poll(() => img.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBe(80);
  await page.locator('#mdview .dlg-x').click();
});

test('the viewer collapses to its head bar, moves by its head, resizes by its grip, and keeps its place', async ({ page }) => {
  const dir = tmp('mdvc'), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(md, '# Movable\n');
  await wsSeeing(page, md);
  await chatLink(page, md).click();
  await expect(page.locator('#mdBody h1')).toHaveText('Movable');
  // the collapse chevron paints inside its square: base.css fixes every bare svg to the viewport as the
  // graph canvas, so without the pin the glyph leaves a blank frame in the head bar; its stroke carries
  // the 2.4 archive chevron weight, the shallow v at the cross's 1.8 read as nothing at window scale.
  // The seat sits immediately left of the close cross, and the cross stays the rightmost button of
  // every dialog head; the glyph points down: the window folds down onto its head bar.
  const fold = await page.locator('#mdCollapse').evaluate((e) => {
    const s = e.querySelector('svg')!;
    const b = s.getBoundingClientRect(), r = e.getBoundingClientRect();
    return { w: b.width, in: b.x >= r.x && b.y >= r.y && b.right <= r.right && b.bottom <= r.bottom, sw: getComputedStyle(s).strokeWidth, d: s.querySelector('path')!.getAttribute('d') };
  });
  const cross = (await page.locator('#mdview .dlg-x').boundingBox())!;
  const seat = (await page.locator('#mdCollapse').boundingBox())!;
  const head = (await page.locator('#mdview .dlg-head').boundingBox())!;
  expect(fold.w).toBe(18);
  expect(fold.in).toBe(true);
  expect(fold.sw).toBe('2.4px');
  expect(fold.d).toBe('M6 9l6 6 6-6'); // chevron-down: the fold points where the window goes
  expect(Math.abs((cross.x - 14) - (seat.x + seat.width)), 'the fold seat sits immediately left of the cross, one head gap').toBeLessThanOrEqual(1);
  expect(Math.abs((head.x + head.width - 20) - (cross.x + cross.width)), 'the cross is the head bar rightmost button, the 20px head padding from its edge').toBeLessThanOrEqual(1);
  // collapse: the body hides, the head bar stays; expanding restores the body
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdBody')).toBeHidden();
  await expect(page.locator('#mdview .dlg-head')).toBeVisible();
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdBody')).toBeVisible();
  const view = page.locator('#mdview');
  // move: drag the head, the window follows, clamped to the viewport (left and up, so the grip drag below stays inside it)
  const b0 = (await view.boundingBox())!;
  const hb = (await page.locator('#mdview .dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + 24, hb.y + 30); // on the title text: the head buttons live at the right end now, the title keeps the left half free
  await page.mouse.down();
  await page.mouse.move(hb.x + 4, hb.y + 10, { steps: 4 });
  await page.mouse.up();
  const b1 = (await view.boundingBox())!;
  expect(b1.x).toBeLessThan(b0.x);
  expect(b1.y).toBeLessThan(b0.y);
  // resize: drag the corner grip, the window grows
  const g = (await page.locator('#mdGrip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 80, g.y + g.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  const b2 = (await view.boundingBox())!;
  expect(b2.width).toBeGreaterThan(b1.width);
  expect(b2.height).toBeGreaterThan(b1.height);
  // close and reopen: the same window keeps its geometry while the page lives
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await chatLink(page, md).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  expect(await view.boundingBox()).toEqual(b2);
});

test('a second .md link replaces the content of the same window', async ({ page }) => {
  const dir = tmp('mdv2'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`);
  writeFileSync(one, '# First window\n');
  writeFileSync(two, '# Second window\n');
  await wsSeeing(page, one, two);
  await chatLink(page, one).click();
  await expect(page.locator('#mdBody h1')).toHaveText('First window');
  await expect(page.locator('#mdTitle')).toHaveText(sentenceCase(one));
  // The window opens at its centered 86vw default, so it covers the chat and its second link: park it
  // in the top-left corner and collapse it to the head bar (its own controls, the move test's drag) -
  // the window is a floating pane the user moves aside, the link itself is fine.
  const hb = (await page.locator('#mdview .dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + 24, hb.y + 30); // on the title: the head buttons live at the right end now
  await page.mouse.down();
  await page.mouse.move(4, 4, { steps: 4 });
  await page.mouse.up();
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdBody')).toBeHidden();
  await chatLink(page, two).click();
  await expect(page.locator('#mdTitle')).toHaveText(sentenceCase(two)); // the same window, retitled
  await page.locator('#mdCollapse').click(); // expand: the body carries the second file
  await expect(page.locator('#mdBody h1')).toHaveText('Second window');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // no second window, the one dialog was reused
});

test('a non-md link still opens the system program; a missing .md shows the not-available line', async ({ page }) => {
  const dir = tmp('mdv3'), txt = join(dir, `${uniq('n')}.txt`);
  writeFileSync(txt, 'plain');
  await wsSeeing(page, txt, `${dir}/missing.md`);
  await chatLink(page, txt).click();
  await expect.poll(openLog).toContain(txt); // the .txt keeps the plain local-file open flow
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
  // a path the server refuses or does not have answers 404: one plain line, no existence leaks
  await chatLink(page, `${dir}/missing.md`).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdBody')).toHaveText('file not available');
});
