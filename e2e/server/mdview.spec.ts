import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPEN_LOG } from '../../playwright.config.ts';
import { createWs, DATA, events, open, say, tab, tmp, uniq, callTool } from '../helpers.ts';

// The docs dialog (Q3-B): a served .md link in a chat message opens a tab of the non-modal #mdview
// dialog instead of the system program; every other file keeps the plain flow. One rail tab and one
// pane per open file, the pane column is the one scroll region, the chevron, the cross and Escape
// dock everything to the #docsPill corner pill, the registry is per workspace (a switch swaps, a
// switch back restores), and an idle Escape reopens the docked docs. Under the open-file tabs the
// rail holds the unread group: the report files sent to the user with send_report and not opened
// yet (the tab dot's own set), one row per file; a click serves the file, it becomes a normal open
// pane, and the docs pill keeps an amber dot while any row waits.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const WIDE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAAyCAIAAABET8urAAAAWElEQVR4nO3PAQ3AIADAMEAI2pGDrLv4k71VsM197viT9XXA2wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuM1xnuM5wneE6w3WG6x4XCwHqzxxZjQAAAABJRU5ErkJggg==', 'base64'); // 80x50: a known natural size the stretch assert reads
const openLog = () => (existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, 'utf8') : '');
const chatLink = (page: Page, path: string) => page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(path)}"]`).last();
const paneOf = (page: Page) => page.locator('#mdPanes .md-pane:not([hidden])');
const railTabs = (page: Page) => page.locator('#mdRail .ask-tab');
const unreadRow = (page: Page, base: string) => page.locator('#mdRail .md-ur').filter({ hasText: base });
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
// The base name a rail tab carries in title and aria-label.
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
  // the rail: one numbered tab for the one file, its name in title and aria-label, the pane renders
  const tabs = railTabs(page);
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.first()).toHaveAttribute('title', baseName(md));
  await expect(tabs.first()).toHaveAttribute('aria-label', baseName(md));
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
  // the dock seat: the chevron of the ask dock pattern, beside the close cross
  const fold = await page.locator('#mdCollapse').evaluate((e) => {
    const s = e.querySelector('svg')!;
    const b = s.getBoundingClientRect(), r = e.getBoundingClientRect();
    return { w: b.width, in: b.x >= r.x && b.y >= r.y && b.right <= r.right && b.bottom <= r.bottom, sw: getComputedStyle(s).strokeWidth, d: s.querySelector('path')!.getAttribute('d') };
  });
  const cross = (await page.locator('#mdview .dlg-x').boundingBox())!;
  const seat = (await page.locator('#mdCollapse').boundingBox())!;
  expect(fold.w).toBe(18);
  expect(fold.in).toBe(true);
  expect(fold.sw).toBe('2.4px');
  expect(fold.d).toBe('M6 9l6 6 6-6'); // chevron-down: the dialog folds down to the pill
  expect(Math.abs((cross.x - 14) - (seat.x + seat.width)), 'the fold seat sits immediately left of the cross, one head gap').toBeLessThanOrEqual(1);
  const head = (await page.locator('#mdview .dlg-head').boundingBox())!;
  expect(Math.abs((head.x + head.width - 14) - (cross.x + cross.width)), 'the cross is the head bar rightmost button, the 14px head padding from its edge').toBeLessThanOrEqual(1);
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible(); // docked, not lost
  await expect(page.locator('#docsPillN')).toHaveText('1');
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
  await expect(railTabs(page)).toHaveCount(2);
  await expect(page.locator('#mdPanes .md-pane')).toHaveCount(2); // two panes, one dialog
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the newcomer is the active one
  // switch: each tab shows its own pane
  await railTabs(page).nth(0).click();
  await expect(paneOf(page).locator('h1')).toHaveText('First window');
  await expect(page.locator('#mdPanes .md-pane[hidden]')).toHaveCount(1); // exactly one visible pane
  // per-pane scroll: scroll the first pane, switch away and back, the position survives
  await page.locator('#mdPanes').evaluate((e, y) => { e.scrollTop = y; }, 240);
  await railTabs(page).nth(1).click();
  await expect(paneOf(page).locator('h1')).toHaveText('Second window');
  await railTabs(page).nth(0).click();
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240);
  // the same file's link again: a reselect of the open file, never a refetch and never a duplicate tab
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat, dock it first
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await chatLink(page, one).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdSub')).toHaveText('2 open');
  await expect(railTabs(page)).toHaveCount(2);
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240); // its pane and scroll came back
  expect(fetches).toBe(1);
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
  expect(pre.y).toBeLessThan(b0.y);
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
  await page.locator('#mdview .dlg-x').click();
  await page.locator('#askPill').click(); // clean the corner: answer the pending ask
  await page.locator('#askPanes .btn-pair button', { hasText: 'DENY' }).click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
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
  const g = (await page.locator('#mdGrip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 40, g.y + g.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  const moved = (await view.boundingBox())!;
  expect(moved.x).toBeGreaterThan(0); // the head drag really moved the window off the center
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis.mdbox') ?? 'null'));
  expect(stored).toMatchObject({ x: moved.x, y: moved.y, w: moved.width, h: moved.height }); // the global key, no per-workspace suffix
  // a reload starts the registry empty, the geometry comes back from localStorage
  await page.locator('#mdview .dlg-x').click();
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, one).click();
  await expect(view).toBeVisible();
  expect(await view.boundingBox()).toEqual(moved);
  // one setup for every workspace: the other workspace's first open restores the same box
  await page.locator('#mdview .dlg-x').click();
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  expect(await view.boundingBox()).toEqual(moved);
  // a stored box from a bigger screen cannot park the dialog off-screen: the restore clamps into the viewport
  await page.locator('#mdview .dlg-x').click();
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', JSON.stringify({ x: 5000, y: 4000, w: 3000, h: 2000 })));
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  const vp = (await page.viewportSize())!;
  const clamped = (await view.boundingBox())!;
  expect(clamped.x).toBeGreaterThanOrEqual(0);
  expect(clamped.y).toBeGreaterThanOrEqual(0);
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(vp.width);
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(vp.height);
  // a corrupt value keeps the centered defaults (defBox)
  await page.locator('#mdview .dlg-x').click();
  await page.evaluate(() => localStorage.setItem('jarvis.mdbox', 'not json'));
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await chatLink(page, two).click();
  await expect(view).toBeVisible();
  const bw = Math.round(Math.min(Math.max(vp.width * .86, Math.min(900, vp.width * .96)), 1600));
  const bh = Math.round(Math.min(860, vp.height * .92));
  expect(await view.boundingBox()).toEqual({ x: (vp.width - bw) >> 1, y: (vp.height - bh) >> 1, width: bw, height: bh });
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
  await railTabs(page).nth(0).locator('.md-x').click();
  await expect(page.locator('#mdSub')).toHaveText('1 open');
  await expect(railTabs(page)).toHaveCount(1);
  await expect(railTabs(page).first()).toHaveText('1'); // renumbered to the arrival order
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the active one never moved
  // remove the active tab of two: the remaining one becomes the visible pane
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat, dock it first
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await chatLink(page, one).click(); // bring the first file back as tab 2
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(railTabs(page)).toHaveCount(2);
  await railTabs(page).nth(1).locator('.md-x').click(); // its pane is the active one
  await expect(paneOf(page).locator('h1')).toHaveText('Second window'); // the survivor takes the seat
  await expect(page.locator('#mdPanes .md-pane')).toHaveCount(1);
  // the last remove closes the dialog and the pill goes with it
  await railTabs(page).first().locator('.md-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
  await expect(page.locator('#mdRail .ask-tab')).toHaveCount(0);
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
  await railTabs(page).nth(0).click();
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
  await expect(railTabs(page)).toHaveCount(2);
  await expect(paneOf(page).locator('h1')).toHaveText('One'); // its own active pane
  await expect.poll(() => page.locator('#mdPanes').evaluate((e) => e.scrollTop)).toBe(240); // its own scroll
  // B is independent: its one tab and its own file
  await page.locator('#mdCollapse').click();
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#docsPillN')).toHaveText('1');
  await page.locator('#docsPill').click();
  await expect(railTabs(page)).toHaveCount(1);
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

// ---- the unread group ----

// Writes the file and sends it with send_report: the send is what queues it, the write alone lights nothing.
const sendReport = (page: Page, ws: string, path: string, title?: string) => callTool(page, ws, 'send_report', title ? { path, title } : { path });

test('a sent report file keeps the docs pill lit with the amber dot and opens from the rail', async ({ page }) => {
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
  // the unread group under the (empty) open-file tabs lists it by the send's title, the file name one hover away
  await expect(page.locator('#mdRail .md-uh')).toHaveText('Unread');
  const row = page.locator('#mdRail .md-ur').filter({ hasText: 'The unread report' });
  await expect(row).toHaveText('The unread report');
  await expect(row).toHaveAttribute('title', baseName(report));
  await expect(row).toHaveAttribute('aria-label', 'The unread report');
  // the pill click opens the dialog on the unread group alone: no file is open, the geometry is unset
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  // the row click serves the file: the pane opens, the group loses the row at once
  await row.click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(paneOf(page).locator('h1')).toHaveText('Unread report');
  await expect(railTabs(page)).toHaveCount(1);
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(0);
  await expect(page.locator('#mdRail .md-unread')).toBeHidden();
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
  await railTabs(page).first().locator('.md-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
});

test('a resend keeps its queue place, a served and resent file requeues last, and the click still serves and refetches', async ({ page }) => {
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
  const rowOrder = () => page.locator('#mdRail').evaluate((r) => [...r.querySelectorAll('.md-ur')].map((n) => n.textContent));
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(2);
  expect(await rowOrder()).toEqual([baseName(md), baseName(other)]); // the queue order is the send order
  // a resend of a still-queued file replaces its entry in place: the row order never moves
  await sendReport(page, id, md);
  expect(await rowOrder()).toEqual([baseName(md), baseName(other)]);
  const row = unreadRow(page, baseName(md));
  await page.locator('#docsPill').click(); // the dialog opens on the unread group
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await row.click(); // opened and served
  await expect(paneOf(page).locator('h1')).toHaveText('First');
  await expect(row).toHaveCount(0);
  await expect(unreadRow(page, baseName(other))).toHaveCount(1); // the never-served file stayed queued
  // the file changes and is sent again while it sits open in the dialog: unread again, its tab stays, and the requeued row goes last, after the never-served one
  writeFileSync(md, '# Second\n');
  await sendReport(page, id, md);
  await expect(row).toHaveCount(1);
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(2);
  expect(await rowOrder()).toEqual([baseName(other), baseName(md)]); // the requeue is a new send: the send order again
  await expect(page.locator('#docsPill')).toBeHidden(); // the dialog is still open, the pill stays down
  // the click on the row of an already-open file still fetches (the serve dequeues it again) and shows the new content
  await row.click();
  await expect(paneOf(page).locator('h1')).toHaveText('Second');
  await expect(row).toHaveCount(0);
  expect(seenFiles(id)).toEqual([baseName(md), baseName(md)]); // both serves logged, the other file never served
});

test('a reload rebuilds the unread group from the server and starts the open registry empty', async ({ page }) => {
  const name = uniq('mvr');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const one = join(shared, `${uniq('o')}.md`);
  writeFileSync(one, '# One\n');
  await sendReport(page, id, one);
  await page.locator('#docsPill').click(); // the dialog opens on the unread group
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await unreadRow(page, baseName(one)).click(); // opened and served, docked
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPillN')).toHaveText('1');
  const two = join(shared, `${uniq('t')}.md`);
  writeFileSync(two, '# Two\n'); // a second file, sent and never opened
  await sendReport(page, id, two);
  await page.reload();
  await expect(tab(page, name)).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying');
  // the open registry starts empty: the docked file is gone, the pill carries no count
  await expect(railTabs(page)).toHaveCount(0);
  await expect(page.locator('#docsPillN')).toBeHidden();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  // the unread group is rebuilt from the event log: only the never-opened file is queued
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(1);
  await expect(unreadRow(page, baseName(two))).toHaveCount(1);
  await expect(unreadRow(page, baseName(one))).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/); // the dot came back with the group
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
  await expect(unreadRow(page, baseName(png))).toHaveCount(1);
  await page.locator('#docsPill').click(); // the dialog opens on the unread group
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await unreadRow(page, baseName(png)).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  // a simple img pane: no markdown rendering, the local-file URL itself is the src
  const img = paneOf(page).locator(`img[src="/api/local-file?path=${encodeURIComponent(png)}"]`);
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute('alt', baseName(png));
  await expect.poll(() => img.evaluate((n) => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // the img's own GET dequeued it: the group emptied, the dot went with it
  expect(seenFiles(id)).toEqual([baseName(png)]);
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(0);
  await expect(page.locator('#docsPillN')).toHaveText('1'); // the image is a normal open pane, the count shows
});

test('the unread group is per workspace: a switch swaps the rows and the pill state', async ({ page }) => {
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
  await expect(unreadRow(page, baseName(one))).toHaveCount(1); // the open workspace's own file
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(1);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  // switch: the other workspace's own sent files, its own pill state
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(unreadRow(page, baseName(two))).toHaveCount(1);
  await expect(unreadRow(page, baseName(three))).toHaveCount(1);
  await expect(unreadRow(page, baseName(one))).toHaveCount(0); // a's file is not in b's group
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(2);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '2 sent report files to read');
  // back: a's group and its count come back exactly
  await tab(page, aName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(1);
  await expect(unreadRow(page, baseName(one))).toHaveCount(1);
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
  // a click serves only the open workspace's own file: the other workspace's rows and queue are untouched
  await page.locator('#docsPill').click(); // the dialog opens on the unread group
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await unreadRow(page, baseName(one)).click();
  await expect(paneOf(page).locator('h1')).toHaveText('F');
  expect(seenFiles(a)).toEqual([baseName(one)]);
  expect(seenFiles(b)).toEqual([]);
});

test('closing the dialog on the unread group alone re-shows the pill with the amber dot and no count', async ({ page }) => {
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
  // the pill opens the dialog on the unread group alone: no open file, no rail tab, the rows are the rail's content
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(railTabs(page)).toHaveCount(0);
  await expect(unreadRow(page, baseName(report))).toHaveCount(1);
  await expect(page.locator('#docsPill')).toBeHidden(); // the dialog stands in for the pill while it is open
  // close before any row click: the pill comes back on the unread state alone, the dot lit, no count
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/);
  await expect(page.locator('#docsPillN')).toBeHidden();
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '1 sent report file to read');
});

test('a report file the serve refuses keeps its unread row and the dot lit', async ({ page }) => {
  const name = uniq('mvbig');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = sharedOf(id);
  mkdirSync(shared, { recursive: true });
  const big = join(shared, `${uniq('big')}.md`);
  writeFileSync(big, Buffer.alloc(21 * 1024 * 1024, 0x61)); // over the serving route's 20 MB cap: still queued, served 404
  await sendReport(page, id, big);
  const row = unreadRow(page, baseName(big));
  await expect(row).toHaveCount(1);
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(1);
  await page.locator('#docsPill').click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await row.click();
  await expect(paneOf(page)).toHaveText('file not available'); // the pane holds the miss line: the serve was refused
  await expect(row).toHaveCount(0); // the optimistic removal held while the serve was in flight
  expect(seenFiles(id)).toEqual([]); // nothing was dequeued
  // no report_seen came, so the next poll lists the file again: the refused serve rolls the row back
  await expect(row).toHaveCount(1);
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(1); // the tab dot never left
  await page.locator('#mdCollapse').click();
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveClass(/unopened/); // the pill dot is back too
});

test('a file opened while the unread group shows joins the tabs above it', async ({ page }) => {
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
  await expect(unreadRow(page, 'late-report.md')).toHaveCount(1); // the group is in the rail first
  await say(page, id, `say see ${md}`);
  await chatLink(page, md).click(); // a fresh open, not a swap rebuild: the tab must not land under the group
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(railTabs(page)).toHaveCount(1);
  const order = await page.locator('#mdRail').evaluate((r) => [...r.children].map((n) => n.className));
  expect(order[order.length - 1]).toBe('md-unread'); // the tabs above, the unread group under, the swap order
  await expect(unreadRow(page, 'late-report.md')).toHaveCount(1);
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
  // nothing was queued: no event, no row, no dot
  expect(events(id).filter((e) => e.type === 'report_send')).toEqual([]);
  await expect(page.locator('#mdRail .md-ur')).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden();
  await expect(tab(page, name).locator('.dot.report')).toHaveCount(0);
});
