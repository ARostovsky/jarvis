import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPEN_LOG } from '../../playwright.config.ts';
import { createWs, DATA, events, open, say, tab, tmp, uniq, callTool } from '../helpers.ts';

// The docs dialog (R-mdview): a served .md link in a chat message opens a tab of the non-modal
// #mdview dialog instead of the system program; every other file keeps the plain flow. ONE
// horizontal strip of workspace-style tabs (the shared #tabs button rule, tabs.css): open documents
// and unread report files are the same tabs, an unread one carries the amber dot, a click on it
// serves the file (the serve dequeues it server-side), opens its pane and clears the dot. The pane
// column is the one scroll region, the chevron and Escape dock everything to the #docsPill corner
// pill (a reopen always shows an open tab: the last one the user was on), the footer Close All
// removes every open tab and closes the dialog with them, the registry is per workspace (a switch
// swaps, a switch back restores), and an idle Escape reopens the docked docs. A re-sent report
// (same path, newer mtime) re-fetches and re-renders the open pane in place, keeping its scroll.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const WIDE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAAyCAIAAABET8urAAAAWElEQVR4nO3PAQ3AIADAMEAI2pGDrLv4k71VsM197viT9XXM2wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuM1xnuM5wneE6w3WG6x4XCwHqzxxZjQAAAABJRU5ErkJggg==', 'base64'); // 80x50: a known natural size the stretch assert reads
const openLog = () => (existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, 'utf8') : '');
const chatLink = (page: Page, path: string) => page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(path)}"]`).last();
const paneOf = (page: Page) => page.locator('#mdPanes .md-pane:not([hidden])');
const stripTabs = (page: Page) => page.locator('#mdStrip .md-tab');
const openTabs = (page: Page) => page.locator('#mdStrip .md-tab:has(.md-x)'); // the cross rides open-file tabs only: an unread tab has nothing to close, its file is still queued
const tabOf = (page: Page, path: string) => page.locator(`#mdStrip .md-tab[data-p="${path}"]`);
const stripOrder = (page: Page) => page.evaluate(() => [...document.querySelector('#mdStrip')!.children].map((t) => (t as HTMLElement).dataset.p));
const sharedOf = (id: string) => join(DATA, 'workspaces', id, 'shared');
const seenFiles = (id: string) => events(id).filter((e) => e.type === 'report_seen').map((e) => e.file);
// A workspace that saw one message naming the files, so the log carries their links.
async function wsSeeing(page: Page, ...paths: string[]) {
  const name = uniq('mv');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, `say see ${paths.join(' and ')}`);
  return id;
}
// The base name a strip tab carries in title and aria-label.
const baseName = (path: string) => path.split('/').pop() ?? path;

test('a served .md link opens the docs dialog with the rendered file and its images, not the system program', async ({ page }) => {
  const dir = tmp('mdv'), dot = join(dir, 'dot.png'), png = join(dir, `${uniq('r')}.png`), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(dot, PNG);
  writeFileSync(png, WIDE);
  writeFileSync(md, `# Viewer spec

- one
- two

![dot](${dot})

![rel](${png.split('/').pop()})

${Array.from({ length: 40 }, (_, i) => `- filler ${i}`).join('\n')}
`);
  await wsSeeing(page, md);
  const a = chatLink(page, md);
  await expect(a).toHaveText(md);
  await a.click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('#mdview')!.matches(':modal'))).toBe(false); // non-modal: no dim layer
  await expect(page.locator('#mdview .dlg-title')).toHaveText('Docs');
  await expect(page.locator('#mdSub')).toHaveText('1 open');
  await expect(page.locator('#docsPill')).toBeHidden(); // the pill stands in for the closed dialog only
  // the strip: one tab for the one file, its name in title and aria-label, the pane renders
  const tabs = stripTabs(page);
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.first()).toHaveAttribute('title', baseName(md));
  await expect(tabs.first()).toHaveAttribute('aria-label', baseName(md));
  await expect(tabs.first().locator('.tn')).toHaveText(baseName(md));
  await expect(tabs.first().locator('.md-dot')).toBeHidden(); // nothing unread about it
  await expect(paneOf(page).locator('h1')).toHaveText('Viewer spec');
  await expect(paneOf(page).locator('ul li')).toHaveCount(42);
  // the absolute-path and the relative image both resolve: the relative src rewrites against the md file own directory at load time
  const img = paneOf(page).locator(`img[src="/api/local-file?path=${encodeURIComponent(dot)}"]`);
  await expect(img).toHaveAttribute('loading', 'lazy');
  await expect(img).toHaveAttribute('alt', 'dot');
  await expect.poll(() => img.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const rel = paneOf(page).locator(`img[src="/api/local-file?path=${encodeURIComponent(png)}"]`);
  await expect(rel).toHaveAttribute('alt', 'rel');
  await expect.poll(() => rel.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBe(80);
  expect(Math.round(await rel.evaluate((n) => n.getBoundingClientRect().width))).toBe(80); // a mid-document image keeps its natural size, max-width only caps
  // the pane column scrolls a long document and shows its thumb (the squads F10 precedent): auto bars with the own track and thumb, not the hidden dialog bar
  const sb = await page.locator('#mdPanes').evaluate((e) => { const s = getComputedStyle(e); return [s.scrollbarWidth, s.scrollbarColor, e.scrollHeight > e.clientHeight]; });
  expect(sb).toEqual(['auto', 'auto', true]);
  expect(openLog()).not.toContain(md); // no system-program round-trip for .md
  expect(page.context().pages()).toHaveLength(1);
  // the head carries no close cross (it duplicated the minimize seat to its left): the chevron of
  // the ask dock pattern is the head's one right-end button
  await expect(page.locator('#mdview .dlg-head .dlg-x')).toHaveCount(0);
  const fold = await page.locator('#mdCollapse').evaluate((e) => {
    const s = e.querySelector('svg')!;
    const b = s.getBoundingClientRect(), r = e.getBoundingClientRect();
    return { w: b.width, in: b.x >= r.x && b.y >= r.y && b.right <= r.right && b.bottom <= r.bottom, sw: getComputedStyle(s).strokeWidth, d: s.querySelector('path')!.getAttribute('d') };
  });
  const seat = (await page.locator('#mdCollapse').boundingBox())!;
  expect(fold.w).toBe(18);
  expect(fold.in).toBe(true);
  expect(fold.sw).toBe('2.4px');
  expect(fold.d).toBe('M6 9l6 6 6-6'); // chevron-down: the dialog folds down to the pill
  const head = (await page.locator('#mdview .dlg-head').boundingBox())!;
  expect(Math.abs((head.x + head.width - 14) - (seat.x + seat.width)), 'the fold is the head bar rightmost button, the 14px head padding from its edge').toBeLessThanOrEqual(1);
  // the footer Close All: the word-labeled house button
  await expect(page.locator('#mdview .dlg-foot')).toBeVisible();
  await expect(page.locator('#mdClose')).toHaveText('Close All');
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible(); // docked, not lost
  await expect(page.locator('#docsPillN')).toHaveText('1');
});

test('every strip tab copies the real workspace tab rule, with the cross and the air of the deliberate deviations', async ({ page }) => {
  const dir = tmp('mdvs');
  const long = join(dir, `${'a-very-long-document-name-over-two-dozen-characters'}-${uniq('n')}.md`);
  const other = join(dir, `${uniq('b')}.md`);
  writeFileSync(long, '# Long named\n');
  writeFileSync(other, '# Short\n');
  await wsSeeing(page, long, other);
  const other2 = uniq('wsx');
  await createWs(page, other2); // a second, never-opened workspace: the strip gets a real inactive workspace tab to compare against
  await expect(page.locator('#tabs button').filter({ has: page.locator('.tn', { hasText: other2 }) })).toBeVisible(); // the 2 s poll must list it before the compare reads it
  await chatLink(page, long).click();
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock before the next link
  await chatLink(page, other).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Short');
  await page.waitForTimeout(300); // ride out the active tab's color transition before the style compare
  // the shared look: every property of the #tabs button rule reads the same on a strip tab
  const cmp = await page.evaluate(() => {
    const md = document.querySelector('#mdStrip .md-tab.active')!, inactive = [...document.querySelectorAll('#mdStrip .md-tab')].find((t) => !t.classList.contains('active'))!;
    const wsA = document.querySelector('#tabs button.active')!, wsI = [...document.querySelectorAll('#tabs button')].find((t) => t.querySelector('.tn') && !t.classList.contains('active'))!;
    const keys = ['borderBottomWidth', 'borderBottomColor', 'backgroundImage', 'clipPath', 'color', 'fontSize', 'letterSpacing', 'paddingTop', 'paddingBottom', 'paddingLeft', 'whiteSpace', 'display', 'gap', 'alignItems', 'fontFamily', 'fontWeight', 'transitionProperty'];
    const s = (e: Element) => getComputedStyle(e) as unknown as Record<string, string>;
    return {
      same: keys.flatMap((k) => [[k, s(md)[k], s(wsA)[k]], [k, s(inactive)[k], s(wsI)[k]]]),
      padRight: s(md).paddingRight,
      h: md.getBoundingClientRect().height,
    };
  });
  for (const [k, a, b] of cmp.same) expect(a, `${k} matches the workspace tab`).toBe(b);
  expect(cmp.padRight, 'the one deliberate deviation: the 21px right padding holds the cross air').toBe('21px');
  expect(Math.round(cmp.h), 'about the 32px workspace tab height').toBeGreaterThanOrEqual(28);
  expect(Math.round(cmp.h)).toBeLessThanOrEqual(34);
  // the name caps at 24ch with an ellipsis, and the cross keeps at least 7px of clear air past it
  const air = await tabOf(page, long).evaluate((t) => {
    const tn = t.querySelector('.tn')!, x = t.querySelector('.md-x')!;
    const r = t.getBoundingClientRect(), n = tn.getBoundingClientRect(), c = x.getBoundingClientRect();
    return { over: tn.scrollWidth > tn.clientWidth, air: c.left - n.right, xRight: r.right - c.right, xW: c.width, mid: Math.abs((c.top + c.bottom) / 2 - (r.top + r.bottom) / 2) };
  });
  expect(air.over, 'the long name ellipsizes at its 24ch cap').toBe(true);
  expect(air.air, 'at least 7px of clear air between the name and the cross, long names included').toBeGreaterThanOrEqual(6.5);
  expect(air.xRight, 'the cross glyph sits 6px off the tab right edge').toBeLessThanOrEqual(6.5);
  expect(air.xW).toBe(8);
  expect(air.mid, 'the cross is vertically centered').toBeLessThanOrEqual(1);
  // the cross draws on the active tab and on hover only: the inactive tab hides it until hovered
  const inactive = tabOf(page, long);
  await expect(inactive.locator('.md-x')).toHaveCSS('opacity', '0');
  await inactive.hover();
  await expect(inactive.locator('.md-x')).toHaveCSS('opacity', '1');
  // the hover tier is the shared one too
  await page.waitForTimeout(300); // settle the hover transition on both elements
  const hover = await inactive.evaluate((e) => { const s = getComputedStyle(e); return [s.color, s.borderBottomColor, s.backgroundImage]; });
  // this spec's own never-opened workspace tab, never the first strip seat: on a shared server that seat
  // belongs to a concurrent spec, whose badges churn the strip and can move the tab out from under the held
  // pointer mid-wait; the poll re-resolves and re-hovers, so a rebuild only costs one round
  const wsTab = page.locator('#tabs button:not(.active)').filter({ has: page.locator('.tn', { hasText: other2 }) });
  await expect.poll(async () => {
    await wsTab.hover();
    await page.waitForTimeout(300); // the .15s hover transition
    return wsTab.evaluate((e) => { const s = getComputedStyle(e); return [s.color, s.borderBottomColor, s.backgroundImage]; });
  }, { timeout: 10_000 }).toEqual(hover);
});

test('a second file opens its own tab; switching keeps every pane and its scroll, a repeat open never refetches', async ({ page }) => {
  const dir = tmp('mdv2'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`);
  writeFileSync(one, `# First window\n\n${Array.from({ length: 60 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  writeFileSync(two, '# Second window\n');
  await wsSeeing(page, one, two);
  let fetches = 0;
  page.on('request', (rq) => { if (rq.url().includes(encodeURIComponent(one))) fetches++; });
  await chatLink(page, one).click();
  await expect(paneOf(page).locator('h1')).toHaveText('First window');
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock before the next link
  await chatLink(page, two).click();
  await expect(page.locator('#mdSub')).toHaveText('2 open');
  await expect(stripTabs(page)).toHaveCount(2);
  await expect(page.locator('#mdPanes .md-pane')).toHaveCount(2); // two panes, one dialog
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the newcomer is the active one
  // switch: each tab shows its own pane
  await tabOf(page, one).click();
  await expect(paneOf(page).locator('h1')).toHaveText('First window');
  await expect(page.locator('#mdPanes .md-pane[hidden]')).toHaveCount(1); // exactly one visible pane
  // per-pane scroll: scroll the first pane, switch away and back, the position survives
  await page.locator('#mdPanes').evaluate((e) => { e.scrollTop = 240; });
  await tabOf(page, two).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Second window');
  await tabOf(page, one).click();
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240);
  // the same file's link again: a reselect of the open file, never a refetch and never a duplicate tab
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat, dock it first
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await chatLink(page, one).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdSub')).toHaveText('2 open');
  await expect(stripTabs(page)).toHaveCount(2);
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240); // its pane and scroll came back
  expect(fetches).toBe(1);
});

test('the strip reorders by drag and scrolls its overflow by wheel through the 28px mask, the panel holds its fixed height', async ({ page }) => {
  const dir = tmp('mdvd');
  const paths = Array.from({ length: 5 }, (_, i) => join(dir, `${`doc-${i}-${'n'.repeat(26)}`}-${uniq('f')}.md`)); // 24ch-capped names: five of them overflow the narrow box
  for (const [i, p] of paths.entries()) writeFileSync(p, i === 0 ? `# Doc zero\n\n${Array.from({ length: 50 }, (_, j) => `- filler ${j}`).join('\n')}\n` : `# Doc ${i}\n`);
  await wsSeeing(page, ...paths);
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', JSON.stringify({ x: 40, y: 40, w: 900, h: 620 }))); // a narrow box set before the first open: the strip must overflow
  for (const p of paths) {
    await chatLink(page, p).click();
    if (p !== paths[paths.length - 1]) await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock between links
  }
  await expect(paneOf(page).locator('h1')).toHaveText('Doc 4');
  await expect(stripTabs(page)).toHaveCount(5);
  expect(await stripOrder(page)).toEqual(paths); // the arrival order
  // drag reorder: the second tab drops before the first one (both in view: a mid-drag scroll of the
  // overflowing strip would move a different tab under the held pointer)
  await tabOf(page, paths[1]).dragTo(tabOf(page, paths[0]), { targetPosition: { x: 2, y: 5 } });
  await expect.poll(() => stripOrder(page)).toEqual([paths[1], paths[0], ...paths.slice(2)]);
  // the mask: the 28px right-edge fade of the workspace strip
  const mask = await page.locator('#mdStrip').evaluate((e) => [getComputedStyle(e).maskImage, getComputedStyle(e).webkitMaskImage, getComputedStyle(e).scrollbarWidth]);
  expect(mask[0]).toContain('calc(100% - 28px)');
  expect(mask[1]).toContain('calc(100% - 28px)');
  expect(mask[2]).toBe('none'); // the strip scrolls with no bar
  // wheel scroll: vertical wheel over the strip scrolls it sideways
  const strip = page.locator('#mdStrip');
  const over = (await strip.boundingBox())!;
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2);
  expect(await strip.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // it really overflows
  await page.mouse.wheel(0, 120);
  await expect.poll(() => strip.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  // the fixed-height content panel: the reading surface never jumps on a switch, and it scrolls inside
  const h = await page.locator('#mdPanes').evaluate((e) => e.clientHeight);
  await tabOf(page, paths[0]).click(); // the long document
  await expect(paneOf(page).locator('h1')).toHaveText('Doc zero');
  expect(await page.locator('#mdPanes').evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // scrolls inside
  await tabOf(page, paths[2]).click(); // the short one
  await expect(paneOf(page).locator('h1')).toHaveText('Doc 2');
  expect(await page.locator('#mdPanes').evaluate((e) => e.clientHeight)).toBe(h); // same panel height, no jump
});

test('the chevron docks to the pill, the row keeps the Questions slot, and the reopen keeps pane, scroll and geometry', async ({ page }) => {
  const dir = tmp('mdvd'), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(md, `# Docked\n\n${Array.from({ length: 40 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  const id = await wsSeeing(page, md);
  // an ask first: after its dock the ask pill holds the corner, so the docs pill must take the row to its right
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(page.locator('#askDlg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#askPill')).toBeVisible();
  await chatLink(page, md).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('Docked');
  // move by the head, resize by the grip: the geometry must survive the dock and the reopen
  const view = page.locator('#mdview');
  const b0 = (await view.boundingBox())!;
  const hb = (await page.locator('#mdview .dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + 24, hb.y + 24); // on the title text: the head buttons live at the right end
  await page.mouse.down();
  await page.mouse.move(hb.x + 4, hb.y + 6, { steps: 4 });
  await page.mouse.up();
  const g = (await page.locator('#mdGrip').boundingBox())!;
  const pre = (await view.boundingBox())!;
  expect(pre.x).toBeLessThan(b0.x); // the head drag really moved the window, up and left
  expect(pre.y).toBe(await page.evaluate(() => (window as any).barBottom())); // the tab band is the hard top floor: the up-drag stops under it (the default seat sits at the floor already)
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 80, g.y + g.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  const b2 = (await view.boundingBox())!;
  expect(b2.width).toBeGreaterThan(pre.width); // the resize really grew the window
  expect(b2.height).toBeGreaterThan(pre.height);
  await page.locator('#mdPanes').evaluate((e, y) => { e.scrollTop = y; }, 150);
  // dock: the dialog closes, the docs pill joins the ask pill's row at the corner
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  const vp = (await page.viewportSize())!;
  const ask = (await page.locator('#askPill').boundingBox())!;
  const docs = (await page.locator('#docsPill').boundingBox())!;
  expect(Math.abs(ask.x - 16)).toBeLessThanOrEqual(1); // the ask pill keeps its corner slot
  expect(Math.abs(vp.height - (ask.y + ask.height) - 60)).toBeLessThanOrEqual(1);
  expect(Math.abs(docs.y - ask.y)).toBeLessThanOrEqual(1); // one row: the same vertical band
  expect(docs.x).toBeGreaterThan(ask.x + ask.width); // Docs sits to the right of Questions
  expect(Math.abs(docs.x - (ask.x + ask.width) - 12)).toBeLessThanOrEqual(1); // the row gap
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await expect(page.locator('#docsPill')).toHaveAttribute('aria-label', 'Docs, 1 open');
  // reopen: the last active pane, its scroll and the window geometry all come back
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('#mdview')!.matches(':modal'))).toBe(false);
  await expect(paneOf(page).locator('h1')).toHaveText('Docked');
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(150);
  expect(await view.boundingBox()).toEqual(b2);
  await page.locator('#mdCollapse').click();
  await page.locator('#askPill').click(); // clean the corner: answer the pending ask
  await page.locator('#askPanes .btn-pair button', { hasText: 'DENY' }).click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
});

test('the dock closers dock the same: the chevron and Escape; the footer Close All takes everything down', async ({ page }) => {
  const dir = tmp('mdvc'), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(md, `# Closers\n\n${Array.from({ length: 40 }, (_, i) => `- filler ${i}`).join('\n')}\n`); // long enough to hold a scroll position
  await wsSeeing(page, md);
  await chatLink(page, md).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Closers');
  await page.locator('#mdPanes').evaluate((e) => { e.scrollTop = 60; });
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0); // docked, not lost
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await page.locator('#docsPill').click(); // the reopen keeps the pane
  await expect(paneOf(page).locator('h1')).toHaveText('Closers');
  await page.keyboard.press('Escape'); // the non-modal stack close: the second dock closer
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await page.locator('#docsPill').click();
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(60); // the scroll came back through both closes
  // the footer Close All: every open tab goes, the dialog with them, the dock pill behind them
  await page.locator('#mdClose').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
  await expect(stripTabs(page)).toHaveCount(0);
});

test('a pill reopen always shows an open tab: the last one the user was on, across minimize and restore cycles', async ({ page }) => {
  const dir = tmp('mdvp'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`), three = join(dir, `${uniq('c')}.md`);
  writeFileSync(one, '# One\n');
  writeFileSync(two, '# Two\n');
  writeFileSync(three, '# Three\n');
  await wsSeeing(page, one, two, three);
  for (const p of [one, two, three]) {
    await chatLink(page, p).click();
    if (p !== three) await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock between links
  }
  await expect(paneOf(page).locator('h1')).toHaveText('Three'); // the newcomer is the active one
  await tabOf(page, two).click(); // the middle tab becomes the last one the user was on
  await expect(paneOf(page).locator('h1')).toHaveText('Two');
  // two full minimize and restore cycles: the choice persists, never falling back to the first tab
  for (let i = 0; i < 2; i++) {
    await page.locator('#mdCollapse').click();
    await expect(page.locator('#mdview[open]')).toHaveCount(0);
    await expect(page.locator('#docsPillN')).toHaveText('3');
    await page.locator('#docsPill').click();
    await expect(page.locator('#mdview[open]')).toBeVisible();
    await expect(paneOf(page).locator('h1')).toHaveText('Two'); // the last tab the user was on
    await expect(tabOf(page, two)).toHaveAttribute('aria-selected', 'true');
    await expect(tabOf(page, one)).toHaveAttribute('aria-selected', 'false');
  }
  // the Escape dock keeps it too
  await page.keyboard.press('Escape');
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await page.locator('#docsPill').click();
  await expect(paneOf(page).locator('h1')).toHaveText('Two');
  await page.locator('#mdCollapse').click(); // leave the dialog docked: a fresh page of the next test must not inherit it
  await expect(page.locator('#docsPillN')).toHaveText('3');
});

test('the window geometry is global: it persists to localStorage, survives a reload, serves every workspace and clamps into the viewport', async ({ page }) => {
  const dir = tmp('mdvg'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`);
  writeFileSync(one, '# One\n');
  writeFileSync(two, '# Two\n');
  const aName = uniq('mvga'), a = await createWs(page, aName);
  const bName = uniq('mvgb'), b = await createWs(page, bName);
  await open(page, aName);
  await say(page, a, `say see ${one} and ${two}`);
  await say(page, b, `say see ${two}`);
  const view = page.locator('#mdview');
  await chatLink(page, one).click();
  await expect(view).toBeVisible();
  // move by the head, resize by the grip: both drag ends persist the box (deltas small enough that
  // the head cross stays inside the 1280x720 viewport: the resize clamp moves no x and no y)
  const hb = (await view.locator('.dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + 24, hb.y + 24);
  await page.mouse.down();
  await page.mouse.move(hb.x + 44, hb.y + 4, { steps: 4 });
  await page.mouse.up();
  const g = (await view.locator('#mdGrip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 40, g.y + g.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  const moved = (await view.boundingBox())!;
  expect(moved.x).toBeGreaterThan(0); // the head drag really moved the window off the center
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis.mdbox') ?? 'null'));
  expect(stored).toMatchObject({ x: moved.x, y: moved.y, w: moved.width, h: moved.height }); // the global key, no per-workspace suffix
  // a reload rebuilds the strip from the server registry, the geometry comes back from localStorage
  await page.locator('#mdCollapse').click();
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, one).click();
  await expect(view).toBeVisible();
  expect(await view.boundingBox()).toEqual(moved);
  // one setup for every workspace: the other workspace's first open restores the same box
  await page.locator('#mdCollapse').click();
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  expect(await view.boundingBox()).toEqual(moved);
  // a stored box from a bigger screen cannot park the dialog off-screen: the restore clamps into the viewport
  await page.locator('#mdCollapse').click();
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', JSON.stringify({ x: 5000, y: 4000, w: 3000, h: 2000 })));
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  const vp = (await page.viewportSize())!;
  const clamped = (await view.boundingBox())!;
  const bar = await page.evaluate(() => (window as any).barBottom()); // the band floor applies to every clamp: restore, defaults and drag
  expect(clamped.x).toBeGreaterThanOrEqual(0);
  expect(clamped.y).toBeGreaterThanOrEqual(bar);
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(vp.width);
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(vp.height);
  // a corrupt value keeps the centered defaults (defBox)
  await page.locator('#mdCollapse').click();
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', 'not json'));
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  const bw = Math.round(Math.min(Math.max(vp.width * .86, Math.min(900, vp.width * .96)), 1600));
  const bh = Math.round(Math.min(860, vp.height * .92));
  expect(await view.boundingBox()).toEqual({ x: (vp.width - bw) >> 1, y: Math.max((vp.height - bh) >> 1, bar), width: bw, height: bh });
});

test('the per-file remove: a tab closes its own file, the last one closes the dialog and hides the pill', async ({ page }) => {
  const dir = tmp('mdvr'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`);
  writeFileSync(one, '# First window\n');
  writeFileSync(two, '# Second window\n');
  await wsSeeing(page, one, two);
  await chatLink(page, one).click();
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock before the next link
  await chatLink(page, two).click();
  await expect(page.locator('#mdSub')).toHaveText('2 open');
  // remove the non-active tab: the active pane stays
  await tabOf(page, one).locator('.md-x').click();
  await expect(page.locator('#mdSub')).toHaveText('1 open');
  await expect(stripTabs(page)).toHaveCount(1);
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the active one never moved
  // remove the active tab of two: the remaining one becomes the visible pane
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat, dock it first
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await chatLink(page, one).click(); // bring the first file back as the second tab
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(stripTabs(page)).toHaveCount(2);
  await tabOf(page, one).locator('.md-x').click(); // its pane is the active one
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the survivor takes the seat
  await expect(page.locator('#mdPanes .md-pane')).toHaveCount(1);
  // the last remove closes the dialog and the pill goes with it
  await stripTabs(page).first().locator('.md-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
  await expect(stripTabs(page)).toHaveCount(0);
});

test('an idle Escape reopens the docked docs; with ask and docs both open it closes the topmost only', async ({ page }) => {
  const dir = tmp('mdve'), md = join(dir, `${uniq('v')}.md`);
  writeFileSync(md, `# Escaped\n\n${Array.from({ length: 40 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  const id = await wsSeeing(page, md);
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(page.locator('#askDlg')).toBeVisible();
  await page.keyboard.press('Escape'); // dock the ask
  await chatLink(page, md).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('Escaped'); // rendered: the scroll below needs the content
  await page.locator('#mdPanes').evaluate((e, y) => { e.scrollTop = y; }, 180);
  await page.locator('#mdCollapse').click(); // dock the docs
  await expect(page.locator('#docsPill')).toBeVisible();
  // a docked docs set is the idle Escape target: with no dialog open, Escape brings it back
  await page.keyboard.press('Escape');
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#docsPill')).toBeHidden(); // the pill stands in for the closed dialog only
  await expect(paneOf(page).locator('h1')).toHaveText('Escaped'); // the last active pane
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(180); // its saved scroll
  // a second Escape docks it again through the normal stack close
  await page.keyboard.press('Escape');
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  // ask open below, docs open above it: Escape takes the topmost (later-opened) one only
  await page.locator('#askPill').click();
  await expect(page.locator('#askDlg')).toBeVisible();
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#mdview[open]')).toHaveCount(0); // docs, opened last, closed first
  await expect(page.locator('#askDlg')).toBeVisible(); // the ask below keeps its seat
  await expect(page.locator('#askPill')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#askDlg[open]')).toHaveCount(0);
  // the docked docs still reopen whole
  await page.locator('#docsPill').click();
  await expect(paneOf(page).locator('h1')).toHaveText('Escaped');
});

test('a non-md link still opens the system program; a missing .md shows the not-available line', async ({ page }) => {
  const dir = tmp('mdv3'), txt = join(dir, `${uniq('n')}.txt`);
  writeFileSync(txt, 'plain');
  await wsSeeing(page, txt, `${dir}/missing.md`);
  await chatLink(page, txt).click();
  await expect.poll(openLog).toContain(txt); // the .txt keeps the plain local-file open flow
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
  // a path the server refuses or does not have answers 404: one plain line in its own pane, no existence leaks
  await chatLink(page, `${dir}/missing.md`).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdSub')).toHaveText('1 open');
  await expect(paneOf(page)).toHaveText('file not available');
  await expect(page.locator('#mdPanes .md-pane[hidden]')).toHaveCount(0);
});

test('the registry is per workspace: a switch swaps to the other workspace own files, a switch back restores all of it', async ({ page }) => {
  const dir = tmp('mdvw'), one = join(dir, `${uniq('a')}.md`), two = join(dir, `${uniq('b')}.md`), other = join(dir, `${uniq('o')}.md`);
  writeFileSync(one, `# One\n\n${Array.from({ length: 60 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  writeFileSync(two, '# Two\n');
  writeFileSync(other, '# Other\n');
  const aName = uniq('mvwa'), a = await createWs(page, aName);
  await open(page, aName);
  await say(page, a, `say see ${one} and ${two}`);
  const bName = uniq('mvwb'), b = await createWs(page, bName);
  // workspace A: two docs, the first pane scrolled, docked
  await chatLink(page, one).click();
  await expect(paneOf(page).locator('h1')).toHaveText('One');
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock before the next link
  await chatLink(page, two).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Two');
  await tabOf(page, one).click();
  await page.locator('#mdPanes').evaluate((e, y) => { e.scrollTop = y; }, 240);
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPillN')).toHaveText('2');
  // workspace B: one doc of its own, docked; its registry starts empty
  await tab(page, bName).click();
  await expect(tab(page, bName)).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#docsPill')).toBeHidden();
  await say(page, b, `say see ${other}`);
  await chatLink(page, other).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Other');
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  // back to A: its pill count, tabs, active pane and scroll come back exactly
  await tab(page, aName).click();
  await expect(tab(page, aName)).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#mdview[open]')).toHaveCount(0); // A docked its dialog
  await expect(page.locator('#docsPillN')).toHaveText('2');
  await page.locator('#docsPill').click();
  await expect(stripTabs(page)).toHaveCount(2);
  await expect(paneOf(page).locator('h1')).toHaveText('One'); // its own active pane
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240); // its own scroll
  // B is independent: its one tab and its own file
  await page.locator('#mdCollapse').click();
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await page.locator('#docsPill').click();
  await expect(stripTabs(page)).toHaveCount(1);
  await expect(paneOf(page).locator('h1')).toHaveText('Other');
  // the dialog state is per workspace too: leaving B open, A is docked so the dialog closes; back on B it opens again
  await tab(page, aName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPillN')).toHaveText('2');
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('Other');
  await expect(page.locator('#docsPill')).toBeHidden();
});

// ---- the unread tabs ----

// Writes the file and sends it with send_report: the send is what queues it, the write alone lights nothing.
const sendReport = (page: Page, ws: string, path: string, title?: string) => callTool(page, ws, 'send_report', title ? { path, title } : { path });

test('a sent report file keeps the docs pill lit with the amber dot and opens from its strip tab', async ({ page }) => {
  const name = uniq('mvu');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const report = join(shared, `${uniq('r')}.md`);
  writeFileSync(report, '# Unread report\n');
  await expect(page.locator('#docsPill')).toBeHidden(); // a bare shared file lights nothing
  await sendReport(page, id, report, 'The unread report');
  // nothing is open and the dialog never opened: the unread file alone keeps the pill up, the ask pill's amber dot without a count
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  await expect(page.locator('#docsPill')).toHaveAttribute('aria-label', 'Docs, 1 sent report file to read');
  await expect(page.locator('#docsPillN')).toBeHidden();
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(1); // the tab dot is the same set
  // the pill click opens the dialog on the unread tab alone: no file is open, the geometry is unset
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  // the queued report is a tab of the same strip, labeled by the send's title, the dot lit, no close cross
  const t = tabOf(page, report);
  await expect(t).toBeVisible();
  await expect(t).toHaveAttribute('aria-selected', 'false');
  await expect(t.locator('.tn')).toHaveText('The unread report');
  await expect(t.locator('.md-dot')).toBeVisible();
  await expect(t.locator('.md-x')).toHaveCount(0); // nothing to close: the file is still queued
  await expect(t).toHaveAttribute('title', baseName(report));
  await expect(page.locator('#mdSub')).toHaveText('1 unread');
  // the tab click serves the file: the pane opens, the dot clears, the same tab becomes the open-file tab
  await t.click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('Unread report');
  await expect(t).toHaveAttribute('aria-selected', 'true');
  await expect(t.locator('.md-dot')).toBeHidden(); // the dot cleared with the serve
  await expect(t.locator('.md-x')).toHaveCount(1); // the cross of an open-file tab arrived
  await expect(t.locator('.tn')).toHaveText('The unread report'); // the label the send gave it stays
  await expect(openTabs(page)).toHaveCount(1);
  await expect(page.locator('#mdSub')).toHaveText('1 open');
  await expect(page.locator('#docsPill')).toBeHidden(); // the dialog is open: the pill stands down
  // the serve dequeued it: the event is logged and the tab dot cleared
  expect(seenFiles(id)).toEqual([baseName(report)]);
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(0);
  // dock: the pill comes back with the open count and no dot
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await expect(page.locator('#docsPill')).not.toHaveClass(/unopened/);
  // the last remove hides the pill again: no open file, no unread file
  await page.locator('#docsPill').click();
  await stripTabs(page).first().locator('.md-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
});

test('a resend keeps its queue place, a served and resent file lights its own open tab, and the poll re-renders it', async ({ page }) => {
  const name = uniq('mvc');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const md = join(shared, `${uniq('c')}.md`);
  const other = join(shared, `${uniq('d')}.md`);
  writeFileSync(md, '# First\n');
  writeFileSync(other, '# Other\n');
  await sendReport(page, id, md);
  await sendReport(page, id, other);
  await expect(stripTabs(page)).toHaveCount(2);
  expect(await stripOrder(page)).toEqual([md, other]); // the queue order is the send order, one strip
  // a resend of a still-queued file replaces its entry in place: the order never moves
  await sendReport(page, id, md);
  expect(await stripOrder(page)).toEqual([md, other]);
  const t = tabOf(page, md);
  await page.locator('#docsPill').click(); // the dialog opens on the unread tabs
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await t.click(); // opened and served
  await expect(paneOf(page).locator('h1')).toHaveText('First');
  await expect(t.locator('.md-dot')).toBeHidden();
  await expect(tabOf(page, other).locator('.md-dot')).toBeVisible(); // the never-served file stayed queued
  // the file changes and is sent again while it sits open in the dialog: its own tab carries the dot,
  // the poll re-fetches and re-renders the pane in place, and the fetch itself dequeues it again
  writeFileSync(md, '# Second\n');
  await sendReport(page, id, md);
  await expect(t.locator('.md-dot')).toBeVisible(); // the re-sent open file lights its own tab
  await expect.poll(() => paneOf(page).locator('h1').textContent()).toBe('Second'); // re-rendered without a click
  await expect(t.locator('.md-dot')).toBeHidden(); // the serve cleared the dot again
  expect(seenFiles(id)).toEqual([baseName(md), baseName(md)]); // both serves logged, the other file never served
  await expect(page.locator('#docsPill')).toBeHidden(); // the dialog is still open, the pill stays down
  // the never-served file still opens from its tab
  await tabOf(page, other).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Other');
  expect(seenFiles(id)).toEqual([baseName(md), baseName(md), baseName(other)]);
});

test('a re-sent open file re-renders in place with its scroll kept, without any close or reopen', async ({ page }) => {
  const name = uniq('mvst');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const md = join(shared, `${uniq('s')}.md`);
  const write = (text: string) => writeFileSync(md, `${text}\n\n${Array.from({ length: 60 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  write('# Stale original');
  await sendReport(page, id, md);
  await page.locator('#docsPill').click();
  await tabOf(page, md).click(); // served and opened
  await expect(paneOf(page).locator('h1')).toHaveText('Stale original');
  await page.locator('#mdPanes').evaluate((e) => { e.scrollTop = 200; });
  // the file changes and is sent again: the open pane must re-fetch and re-render in place
  write('# Stale, refreshed');
  await sendReport(page, id, md);
  await expect.poll(() => paneOf(page).locator('h1').textContent()).toBe('Stale, refreshed'); // the new text, no close, no reopen
  expect(await page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(200); // the pane's scroll survived the re-render
  expect(seenFiles(id)).toEqual([baseName(md), baseName(md)]); // the re-fetch was a real serve
  await expect(stripTabs(page)).toHaveCount(1); // no duplicate tab for the same path
  // dock: the pill carries the open count and no unread dot
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await expect(page.locator('#docsPill')).not.toHaveClass(/unopened/);
});

test('a re-sent image report re-renders the pane with the new bytes, not the browser cached old image', async ({ page }) => {
  const name = uniq('mvim');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const png = join(shared, `${uniq('i')}.png`);
  const size = () => paneOf(page).locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth);
  writeFileSync(png, PNG); // 1x1
  await sendReport(page, id, png);
  await page.locator('#docsPill').click();
  await tabOf(page, png).click(); // served and opened
  await expect.poll(size).toBe(1);
  // the image changes and is sent again: the open pane re-renders, and its fresh img must fetch the
  // new bytes (the img src carries the mtime it answers to, else the browser serves the cached old one)
  writeFileSync(png, WIDE); // 80x50
  await sendReport(page, id, png);
  await expect.poll(size).toBe(80);
  expect(seenFiles(id)).toEqual([baseName(png), baseName(png)]); // the re-render was a real serve
  await expect(paneOf(page).locator('.md-miss')).toHaveCount(0); // no miss line: the load answered
});

test('a reload rebuilds the open strip and the unread tabs from the server registry', async ({ page }) => {
  const name = uniq('mvr');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const one = join(shared, `${uniq('o')}.md`);
  writeFileSync(one, `# One\n\n${Array.from({ length: 60 }, (_, i) => `- filler ${i}`).join('\n')}\n`);
  await sendReport(page, id, one);
  await page.locator('#docsPill').click(); // the dialog opens on the unread tabs
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await tabOf(page, one).click(); // opened and served
  await expect(paneOf(page).locator('h1')).toHaveText('One');
  await page.locator('#mdPanes').evaluate((e, y) => { e.scrollTop = y; }, 200);
  await page.waitForTimeout(1000); // the debounced scroll post (750 ms) must reach the server registry before the reload
  await page.locator('#mdCollapse').click(); // docked: the dialog state itself is registry state too
  await expect(page.locator('#docsPillN')).toHaveText('1');
  const two = join(shared, `${uniq('t')}.md`);
  writeFileSync(two, '# Two\n'); // a second file, sent and never opened
  await sendReport(page, id, two);
  await page.reload();
  await expect(tab(page, name)).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying');
  // the open registry comes back from the server (the docs_* events of the log, summary().docs of the
  // poll): the docked document, its strip tab, and the docked dialog state
  await expect(stripTabs(page).filter({ has: page.locator('.md-x') })).toHaveCount(1);
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await expect(page.locator('#mdview[open]')).toHaveCount(0); // it was docked when the page went away
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('One'); // the pane re-fetched and re-rendered
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(200); // the server's saved scroll
  await expect(tabOf(page, one)).toHaveAttribute('aria-selected', 'true'); // the active tab came back too
  // the unread tabs are rebuilt from the event log: only the never-opened file is queued
  await expect(tabOf(page, two)).toHaveCount(1);
  await expect(tabOf(page, two).locator('.md-dot')).toBeVisible();
  expect(seenFiles(id)).toEqual([baseName(one)]); // the hydration fetch of the already-seen file dequeued nothing
});

test('an unread image report opens a plain img pane, its own serve the view', async ({ page }) => {
  const name = uniq('mvi');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const png = join(shared, `${uniq('s')}.png`);
  writeFileSync(png, PNG);
  await sendReport(page, id, png);
  await expect(tabOf(page, png)).toHaveCount(1);
  await page.locator('#docsPill').click(); // the dialog opens on the unread tabs
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await tabOf(page, png).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  // a simple img pane: no markdown rendering, the local-file URL itself is the src (plus the &v= mtime tag)
  const img = paneOf(page).locator(`img[src^="/api/local-file?path=${encodeURIComponent(png)}"]`);
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute('alt', baseName(png));
  await expect.poll(() => img.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // the img's own GET dequeued it: the dot went with it
  expect(seenFiles(id)).toEqual([baseName(png)]);
  await expect(tabOf(page, png).locator('.md-dot')).toBeHidden();
  await expect(page.locator('#docsPillN')).toHaveText('1'); // the image is a normal open pane, the count shows
});

test('the unread tabs are per workspace: a switch swaps them and the pill state', async ({ page }) => {
  const aName = uniq('mvua'), bName = uniq('mvub');
  const a = await createWs(page, aName);
  const b = await createWs(page, bName);
  await open(page, aName);
  const one = join(sharedOf(a), `${uniq('a')}.md`);
  const two = join(sharedOf(b), `${uniq('b1')}.md`);
  const three = join(sharedOf(b), `${uniq('b2')}.md`);
  for (const id of [a, b]) mkdirSync(sharedOf(id), { recursive: true });
  for (const p of [one, two, three]) writeFileSync(p, '# F\n');
  await sendReport(page, a, one);
  await sendReport(page, b, two);
  await sendReport(page, b, three);
  await expect(tabOf(page, one)).toHaveCount(1); // the open workspace's own file
  await expect(stripTabs(page)).toHaveCount(1);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  // switch: the other workspace's own sent files, its own pill state
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(tabOf(page, two)).toHaveCount(1);
  await expect(tabOf(page, three)).toHaveCount(1);
  await expect(tabOf(page, one)).toHaveCount(0); // a's file is not in b's strip
  await expect(stripTabs(page)).toHaveCount(2);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '2 sent report files to read');
  // back: a's tab and its count come back exactly
  await tab(page, aName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(stripTabs(page)).toHaveCount(1);
  await expect(tabOf(page, one)).toHaveCount(1);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  // a click serves only the open workspace's own file: the other workspace's tabs and queue are untouched
  await page.locator('#docsPill').click(); // the dialog opens on the unread tabs
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await tabOf(page, one).click();
  await expect(paneOf(page).locator('h1')).toHaveText('F');
  expect(seenFiles(a)).toEqual([baseName(one)]);
  expect(seenFiles(b)).toEqual([]);
});

test('closing the dialog on the unread tabs alone re-shows the pill with the amber dot and no count', async ({ page }) => {
  const name = uniq('mvuo');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const report = join(shared, `${uniq('r')}.md`);
  writeFileSync(report, '# Only unread\n');
  await sendReport(page, id, report);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPillN')).toBeHidden();
  // the pill opens the dialog on the unread tab alone: no open file, no cross anywhere
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(openTabs(page)).toHaveCount(0);
  await expect(tabOf(page, report)).toHaveCount(1);
  await expect(page.locator('#docsPill')).toBeHidden(); // the dialog stands in for the pill while it is open
  // close before any tab click: the pill comes back on the unread state alone, the dot lit, no count
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/);
  await expect(page.locator('#docsPillN')).toBeHidden();
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  // Close All closes the whole viewer even though the unread tab is server queue state, not a
  // closable one: the dialog goes down, the pill keeps the dot, the queued tab survives it
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await page.locator('#mdClose').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/);
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(tabOf(page, report)).toHaveCount(1);
});

test('a report file the serve refuses keeps its dot lit on the open tab', async ({ page }) => {
  const name = uniq('mvbig');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const big = join(shared, `${uniq('big')}.md`);
  writeFileSync(big, Buffer.alloc(21 * 1024 * 1024, 0x61)); // over the serving route's 20 MB cap: still queued, served 404
  await sendReport(page, id, big);
  const t = tabOf(page, big);
  await expect(t).toHaveCount(1);
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(1);
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await t.click();
  await expect(paneOf(page)).toHaveText('file not available'); // the pane holds the miss line: the serve was refused
  expect(seenFiles(id)).toEqual([]); // nothing was dequeued
  // no report_seen came, so the next poll lights the dot on the tab that is open now
  await expect(t.locator('.md-dot')).toBeVisible();
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(1); // the tab dot never left
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/); // the pill dot is back too
});

test('a queued report opened by its chat link folds its unread tab into the open tab, a second unread keeps its seat', async ({ page }) => {
  const name = uniq('mvord');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const dir = tmp('mvord');
  const md = join(dir, `${uniq('n')}.md`);
  writeFileSync(md, '# Ordering\n');
  writeFileSync(join(shared, 'late-report.md'), '# Late report\n');
  await sendReport(page, id, join(shared, 'late-report.md'));
  await expect(tabOf(page, join(shared, 'late-report.md'))).toHaveCount(1); // the strip holds the unread tab first
  await say(page, id, `say see ${join(shared, 'late-report.md')} and ${md}`);
  // the queued file's own chat link opens it: the unread tab folds into the open tab, one tab for the path
  await chatLink(page, join(shared, 'late-report.md')).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  const late = tabOf(page, join(shared, 'late-report.md'));
  await expect(late).toHaveCount(1);
  await expect(late.locator('.md-dot')).toBeHidden(); // the open serve dequeued it
  await expect(paneOf(page).locator('h1')).toHaveText('Late report');
  expect(seenFiles(id)).toEqual(['late-report.md']);
  // a fresh open of another file appends its tab; the strip keeps both
  await page.locator('#mdCollapse').click();
  await chatLink(page, md).click();
  await expect(tabOf(page, md)).toHaveCount(1);
  await expect(stripTabs(page)).toHaveCount(2);
  expect(await stripOrder(page)).toEqual([join(shared, 'late-report.md'), md]); // the arrival order, one strip
});

test('send_report refuses a file outside the shared folders, a missing one and a non-report kind: the queue stays unchanged', async ({ page }) => {
  const name = uniq('mvval');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const outside = join(tmp('mvval'), 'report.md');
  writeFileSync(outside, '# Outside\n'); // a report kind, but not in a shared folder of this workspace
  const r1 = await sendReport(page, id, outside);
  expect(r1).toContain('is not a readable report file');
  const r2 = await sendReport(page, id, join(shared, 'missing.md'));
  expect(r2).toContain('is not a readable report file');
  const log = join(shared, 'debug.log');
  writeFileSync(log, 'noise'); // in the shared folder, but not a report kind
  const r3 = await sendReport(page, id, log);
  expect(r3).toContain('is not a readable report file');
  // nothing was queued: no event, no tab, no dot
  expect(events(id).filter((e) => e.type === 'report_send')).toEqual([]);
  await expect(stripTabs(page)).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(0);
});
