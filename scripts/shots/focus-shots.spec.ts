// The focus corpus gallery: the visual interaction states of the app, one close-up per state tier.
// Keyboard focus rides one ring everywhere (2px solid --cyan via var(--focus), base.css), with two
// documented offset families: the outer +2px ring of chrome buttons, menu items and dialog footers,
// and the inner -1px ring of the panel heads, the column headers, the popover rows, the archived
// group headers and the metrics card controls. Field focus is a
// documented two-look tier: the base input ring (cyan border plus the 3px --ring shadow,
// base.css) and the connstyle field (cyan border plus a 1px cyan shadow, dlgkit.css). The connstyle
// look is the accepted settings-dialog decision (ux/DECISIONS.md); the #newws and #pinDlg form
// dialogs joined it in the consistency pass: their old 12px line glow and cyan-a07 focus
// fill are gone, so an unfocused and a focused box differ only by the border and the ring. Hover has one look per surface tier:
// every menu item fills cyan-a10 (the gear menu's old --selected fill with its inset bar is gone),
// every row list fills cyan-a08 (the pick dialog rows and the archived group heads alike, a wash
// that also reads over the --raised lists of the settings dialogs), chips light cyan, buttons
// cyan-a12; the press of SEND fills the mockup hero blue.
// Disabled dims to opacity .45, and an action-less menu item suppresses its hover entirely (the
// blocked pri Save that keeps the raised fill is the buttons corpus's tier). The spec pins the tier
// invariants in the DOM (one ring triple, the documented offset set, one fill per hover tier, the
// field-focus triplets) and sweeps the css: no raw hex or rgba inside a state rule outside
// tokens.css. Two capture rules keep the pixels honest: a hover shot blurs the keyboard
// focus first and proves no ringed element sits inside its crop, a focus shot of a scroll
// container's content proves the container unscrolled and unoverflowed, its ring box inside the
// crop - the jobs panel is shot at 780px for exactly that (at 700 the pinned columns button sat
// outside the body, the Tab walk to it scrolled the body and hid the chip label under the clip).
// Not part of `npm run e2e`; the pngs are never referenced by docs prose,
// they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7871 npm run shots:focus
// Writes the shots, manifest-focus.json and focus-report.json into SHOTS_DIR.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type Locator } from '@playwright/test';
import { test, expect, createWs, open, post, patch, writeConnections, fakeRunnerSource, fakeMetricCollector, metricsUiOn, jobsBlock, jobRow, watchRunners, openArchive, type Page } from '../../e2e/helpers.ts';
import { DATA_HOME } from '../../playwright.config.ts';
import { writeSquadsFile, testSquad } from '../../e2e/write-squads-file.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7871 npm run shots:focus');
// One server for the whole file: the tests run one after another, the scene test seeds what the
// later tests shoot, everything is archived in afterAll (the shared-server pattern of rows/labels).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // rings and hover tints are thin edges: shoot them at 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const tiers = new Map<string, Set<string>>();
const offences: { shot: string; rule: string; detail: string }[] = [];
const tier = (name: string, value: string) => {
  if (!tiers.has(name)) tiers.set(name, new Set());
  tiers.get(name)!.add(value);
};

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
async function shot(page: Page, file: string, loc?: Locator) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, file) });
  taken.push(file);
}

// One fonts wait per test is enough; after it the state captures must be immediate. The 300ms
// settle of shot() is the window where a poll rerender of a panel replaces the focused or hovered
// node: the computed assert passed, the rerender dropped the state, the png shows it bare (the
// round-1 vision fatals of the panel head and the column header). capture() writes at once.
async function fontsReady(page: Page) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
}
async function capture(page: Page, file: string, clip?: { x: number; y: number; width: number; height: number }) {
  await page.screenshot(clip ? { path: join(dir!, file), clip } : { path: join(dir!, file) });
  taken.push(file);
}

// The crop of a state shot: the union of the state-bearing element and its context locators plus a
// 12px margin, clamped to the viewport. The margin holds the whole ring (a +2px offset paints up to
// 4px outside the box) and the grip dots of a column header; the union is the in-crop proof, the
// state element can never sit outside its own crop.
async function clipOf(page: Page, locs: Locator[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of locs) {
    const b = await l.boundingBox();
    expect(b, 'a clip locator has no box').not.toBeNull();
    x0 = Math.min(x0, b!.x); y0 = Math.min(y0, b!.y); x1 = Math.max(x1, b!.x + b!.width); y1 = Math.max(y1, b!.y + b!.height);
  }
  const M = 12, vw = await page.evaluate(() => innerWidth), vh = await page.evaluate(() => innerHeight);
  const x = Math.max(0, x0 - M), y = Math.max(0, y0 - M);
  return { x, y, width: Math.min(x1 + M, vw) - x, height: Math.min(y1 + M, vh) - y };
}

// The focus capture with the rerender race handled: re-establish the keyboard focus, prove the ring
// computed, capture at once, then prove the focus still stands; a rerender that raced the capture
// makes the last check fail and the whole try repeats. `wantText` guards the empty-cell fatal: a
// rebuilt header row can hand the focus to a bare node. `clean` names the scroll container the
// target sits in: it must be unscrolled and unoverflowed at the capture, else its clip edge hides
// the label and the ring start (the round-2 column-header fatal: at a 700px panel the pinned
// columns button sat outside the body, the Tab walk to it scrolled the body sideways and the shot
// captured the scrolled clip over the unrepainted sticky row). The ring extends past the box by
// outline-offset + outline-width at most: the expanded box must sit inside the crop.
async function focusShot(page: Page, file: string, target: Locator, ctx: Locator[], wantOffset: string, wantText = false, clean?: Locator) {
  for (let i = 0; i < 6; i++) {
    await tabTo(page, target);
    if (clean && !(await clean.evaluate((el) => el.scrollLeft === 0 && el.scrollWidth <= el.clientWidth))) continue; // a Tab walk scrolled it: retry
    const o = await target.evaluate((e) => {
      if (document.activeElement !== e || !e.isConnected) return null;
      const s = getComputedStyle(e);
      return s.outlineStyle === 'none' ? null : `${s.outlineWidth}|${s.outlineStyle}|${s.outlineColor}|${s.outlineOffset}`;
    });
    if (!o) continue;
    const [w, style, color, offset] = o.split('|');
    if (w !== '2px' || style !== 'solid' || !color.startsWith('rgb(79, 216, 255') || offset !== wantOffset) {
      offences.push({ shot: file, rule: 'one ring per focus tier', detail: `ring ${o}, want 2px solid cyan offset ${wantOffset}` });
      return; // a wrong ring is a finding to report, not a retry
    }
    if (wantText && !(await target.evaluate((e) => (e.textContent ?? '').trim()))) continue; // an empty cell: a rerender raced, retry
    tier('ring', `${w}|${style}|${color}`);
    tier('ring-offset', offset);
    const clip = await clipOf(page, [target, ...ctx]);
    const grow = Math.max(0, parseFloat(offset) + parseFloat(w));
    const inside = await target.evaluate((e, a) => {
      const [g, c] = a as [number, { x: number; y: number; width: number; height: number }];
      const b = e.getBoundingClientRect();
      return b.x - g >= c.x && b.y - g >= c.y && b.right + g <= c.x + c.width && b.bottom + g <= c.y + c.height;
    }, [grow, clip]);
    if (!inside) continue; // the ring would leave the crop: retry
    await capture(page, file, clip);
    if (await target.evaluate((e) => document.activeElement === e && e.isConnected && getComputedStyle(e).outlineStyle !== 'none')) return;
  }
  offences.push({ shot: file, rule: 'the focused ring survived until the capture', detail: 'a poll rerender raced every try' });
}

// The hover capture with the same race handled: blur first (a hover tier shows the hover only - the
// keyboard focus a previous shot left behind rides a ring along, the round-2 fatals of the column
// chip and the popover row), hover, prove the tint computed, prove nothing inside the crop carries
// a ring, capture at once, prove the :hover still stands, retry otherwise.
async function hoverShot(page: Page, file: string, target: Locator, ctx: Locator[], wantBg: string, tierName?: string) {
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement) a.blur(); });
    await target.hover();
    const bg = await target.evaluate((e) => getComputedStyle(e).backgroundColor);
    if (bg !== wantBg) continue;
    const clip = await clipOf(page, [target, ...ctx]);
    const bare = await page.evaluate((c) => {
      for (const e of document.querySelectorAll('*')) {
        const s = getComputedStyle(e);
        if (s.outlineStyle === 'none') continue;
        const b = e.getBoundingClientRect();
        if (!b.width || b.x >= c.x + c.width || b.x + b.width <= c.x || b.y >= c.y + c.height || b.y + b.height <= c.y) continue;
        return false; // a ringed element inside the crop: the shot would not be hover-only
      }
      return true;
    }, clip);
    if (!bare) continue;
    if (tierName) tier(tierName, bg);
    await capture(page, file, clip);
    if (await target.evaluate((e) => e.matches(':hover'))) return;
  }
  offences.push({ shot: file, rule: 'the hover tint survived until the capture', detail: `want ${wantBg}` });
}

// Keyboard focus to `target`: Tab until the browser hands it the focus. Only real key presses trigger
// :focus-visible (a scripted .focus() does not), and no click may run on the way, so no toggle or
// popover opens while the ring is being reached. 80 presses cover the longest walk of the corpus.
async function tabTo(page: Page, target: Locator) {
  await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement) a.blur(); });
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((e) => document.activeElement === e)) return;
    await page.keyboard.press('Tab');
    await page.waitForTimeout(30);
  }
  expect(await target.evaluate((e) => document.activeElement === e), 'Tab never reached the target').toBe(true);
}

// The ring record of one focused element: the triple must be one look everywhere, the offset belongs
// to the documented families. A focus without the ring (outline-style none where none is documented
// nowhere) is an offence, not a silent pass.
async function ringOf(shotName: string, loc: Locator, wantOffset: string) {
  const o = await loc.evaluate((e) => { const s = getComputedStyle(e); return `${s.outlineWidth}|${s.outlineStyle}|${s.outlineColor}|${s.outlineOffset}`; });
  const [w, style, color, offset] = o.split('|');
  const bad = `shot ${shotName}: ring ${o}, want 2px solid cyan offset ${wantOffset}`;
  if (style === 'none') offences.push({ shot: shotName, rule: 'keyboard focus carries the ring', detail: bad });
  else {
    tier('ring', `${w}|${style}|${color}`);
    tier('ring-offset', offset);
    if (w !== '2px' || style !== 'solid' || !color.startsWith('rgb(79, 216, 255') || offset !== wantOffset)
      offences.push({ shot: shotName, rule: 'one ring per focus tier', detail: bad });
  }
}

// The field-focus record: the triplet of border, shadow and outline a focused field carries. The
// two documented looks each land as one string in the ledger; a third look fails the report.
// The read retries a beat: a focus set a moment before can still be settling.
async function fieldOf(shotName: string, loc: Locator, want: 'base' | 'connstyle') {
  const read = () => loc.evaluate((e) => { const s = getComputedStyle(e); return `${s.borderColor}|${s.boxShadow}|${s.outlineStyle}|${s.backgroundColor}`; });
  let f = await read();
  for (let i = 0; i < 10 && !f.startsWith('rgb(79, 216, 255)'); i++) { await loc.page().waitForTimeout(150); f = await read(); }
  f = f.replace('rgba(79, 216, 255, 1)', 'rgb(79, 216, 255)'); // an alpha of 1 serializes both ways
  const looks: Record<string, RegExp> = {
    base: /^rgb\(79, 216, 255\)\|rgba\(79, 216, 255, 0\.3\) 0px 0px 0px 3px\|none\|/,
    connstyle: /^rgb\(79, 216, 255\)\|rgb\(79, 216, 255\) 0px 0px 0px 1px\|none\|/,
  };
  if (!f.startsWith('rgb(79, 216, 255)')) offences.push({ shot: shotName, rule: 'field focus border is cyan', detail: `border ${f.split('|')[0]}` });
  else if (!looks[want].test(f)) offences.push({ shot: shotName, rule: `field focus is the documented ${want} look`, detail: f });
  else tier('field-focus', `${want}: ${f}`);
}

// The panel at a given width: set on every try and let a beat pass before measuring (a pending
// window-resize lands in between, its handler rewrites --panel-w from the stored geometry).
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The scene: one gateway connection (the Connections dialog), one squad file (the pick dialog), one
// runner source with a failed and a running job (the jobs rows), one archived workspace (the group
// header ring), fixed startedAt so no text shifts between shots.
const WS_NAME = 'focus-shots';
const BASE = Date.now();
const at = (minAgo: number) => new Date(BASE - minAgo * 60_000).toISOString();
const R = { ci: 'focus-ci' };
const C = { m: 'focus-metrics' };
const GATEWAY = { id: 'focus-gw', name: 'Focus gateway', baseUrl: 'https://llm.example.com', apiKey: 'sk-shots-focus-0123456789', harness: 'claude-code', models: [
  { id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 } },
] };
let WS = '';

// The gear menu first, on the fresh server: with no archived workspace the Archived item renders
// action-less (aria-disabled), so its suppressed hover is shootable before the scene archives one.
test('the gear menu: item hover, the disabled hover, the keyboard ring', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(page.locator('#empty')).toBeVisible();
  await page.locator('#gear').click();
  const menu = page.locator('#menu.open');
  await expect(menu).toBeVisible();
  const runners = menu.getByRole('menuitem', { name: 'Runners…' });
  const arch = menu.getByRole('menuitem', { name: 'Archived workspaces…' });
  await expect(arch).toHaveAttribute('aria-disabled', 'true');
  // the hover of an enabled item: the one cyan-a10 menu-item wash, no inner bar
  await runners.hover();
  await expect(runners).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.1)');
  tier('hover-menu', await runners.evaluate((e) => getComputedStyle(e).backgroundColor));
  const bar = await runners.evaluate((e) => getComputedStyle(e).boxShadow);
  if (bar !== 'none') offences.push({ shot: 'hover-menu-2.png', rule: 'the menu hover carries no inner bar', detail: bar });
  await shot(page, 'hover-menu-2.png', menu);
  // the action-less item: the hover rule is suppressed, no fill, no bar
  await arch.hover();
  await expect(arch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(arch).toHaveCSS('box-shadow', 'none');
  await shot(page, 'hover-menu-disabled-3.png', menu);
  // the keyboard ring: the menu hands the focus to its first enabled item on open, one Tab moves
  // to the next, a real key press so :focus-visible is true
  await page.keyboard.press('Tab');
  const mc = menu.getByRole('menuitem', { name: 'Metric collectors…' });
  await ringOf('focus-menu-1.png', mc, '2px');
  await shot(page, 'focus-menu-1.png', menu);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('scene: a connection, squads, a collector, jobs and an archived workspace', async ({ page }) => {
  test.setTimeout(180_000);
  writeConnections([GATEWAY]);
  writeSquadsFile(DATA_HOME, { squads: [testSquad(), testSquad({ id: 'focus-alt', name: 'Focus alt squad' })] });
  const r = fakeRunnerSource({ description: 'Runs of the CI: builds, tests and deploys' }, undefined, R.ci);
  await r.approve(page);
  WS = await createWs(page, WS_NAME);
  expect((await patch(page, '/api/runner-sources/enabled', { ws: WS, runnerSources: [R.ci] })).ok()).toBe(true);
  const c = fakeMetricCollector({}, undefined, C.m);
  c.set([{ id: 'up', label: 'Up', value: 99.9, unit: '%' }, { id: 'err', label: 'Error rate', value: 3.1, unit: '%' }]);
  await c.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: WS, metricCollectors: [C.m] })).ok()).toBe(true);
  await metricsUiOn(page, WS);
  await open(page, WS_NAME);
  r.set('build-88', { state: 'failed', label: 'Nightly backend build', step: 'test', error: 'tests failed: exit code 2', startedAt: at(180), finishedAt: at(120), progress: { done: 5, total: 7 } });
  r.set('lint-12', { state: 'running', label: 'Lint and format check', step: 'lint', startedAt: at(44), progress: { done: 1, total: 4 } });
  await watchRunners(page, WS, R.ci, ['build-88', 'lint-12']);
  await expect(jobRow(page, R.ci, 'build-88')).toBeVisible();
  const arch = await createWs(page, 'focus-archived-src');
  expect((await post(page, '/api/workspaces/archive', { ws: arch })).ok()).toBe(true);
});

test('the jobs panel: head ring, chip states and the columns popover', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  // The scene's failed run carries an error, and the Detail cell is the whole extras box, so the
  // empty-column auto-hide keeps Detail up: its seventh track (minmax(180px, 1fr)) does not fit
  // the 780px grid the walk below needs. The focus corpus pins rings and tints, not column
  // widths, so hide Detail the way the columns popover does and keep the six-column geometry;
  // a saved hidden-columns key replaces the default, so Cost hides with it (it was auto-hidden
  // before: the scene's runs carry no cost).
  await page.addInitScript((w) => localStorage.setItem(`jarvis.colhidden.${w}.jobs`, JSON.stringify(['det', 'cost'])), WS);
  await open(page, WS_NAME);
  await fontsReady(page);
  const J = jobsBlock(page);
  // The panel must hold its whole grid: the fixed tracks and label floors of the six shown columns
  // plus the two pinned slots need 756px, so at 700 the columns button sat outside the body's clip
  // and every Tab walk to it scrolled the body sideways; the later shots captured that scrolled
  // body - the chip's label and ring start under the scroll clip, the sticky row torn between the
  // scroll and its repaint (the round-2 fatals). 780 fits the grid whole, no walk can scroll it.
  await panelWidth(page, 780);
  await expect(J.locator('button.cb')).toBeVisible();
  await expect.poll(() => J.locator('.pn-body').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true); // nothing under a scroll clip
  // the panel head ring: the inner -1px family of #panels. The head rerenders on every jobs poll,
  // so the ring is captured by focusShot: computed proof, immediate capture, focus re-checked after.
  const cb = J.locator('button.cb');
  await focusShot(page, 'focus-panel-head-4.png', cb, [J.locator('.pn-h')], '-1px', false, J.locator('.pn-body'));
  // the column header chip: cyan text and the cyan-a07 fill on hover, the grip dots appear. The
  // crop holds the whole row plus the dots that reach past the right edge of the last header cell.
  const chc = J.locator('.chc:visible').first();
  await chc.hover();
  await expect(chc).toHaveCSS('color', 'rgb(79, 216, 255)');
  await hoverShot(page, 'hover-chc-5.png', chc, [chc.locator('..')], 'rgba(79, 216, 255, 0.07)', 'hover-chip');
  // the same chip on the keyboard: the inner ring plus the dots; wantText proves the cell still
  // carries its label, the clean container proves the shot holds the whole cell (the round-2
  // fatal: the body scrolled sideways under a 700px panel hid the label behind its clip edge)
  await focusShot(page, 'focus-chc-6.png', chc, [chc.locator('..')], '-1px', true, J.locator('.pn-body'));
  // the columns popover: its checkbox label takes the ring and the cyan-a10 fill on keyboard focus.
  // The open call itself focuses the first enabled box (no ring: scripted focus), one real Tab press
  // moves to the next box and the ring follows; the picker Tab handler closes only on the way out.
  await cb.click();
  const cpop = page.locator('.cpop');
  await expect(cpop.locator('label').first()).toBeVisible();
  await page.keyboard.press('Tab');
  const box = cpop.locator('label:has(input:focus)');
  await expect(box).toHaveCount(1);
  await ringOf('focus-cpop-label-7.png', box, '-1px');
  await expect(box).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.1)');
  await shot(page, 'focus-cpop-label-7.png', cpop);
  // the hovered label of the same popover: the cyan-a10 fill of the checkbox rows, a hover-only
  // state. The blur first: the Tab walk left the second box focused, and its label would carry
  // the ring and the same fill into the shot (the round-2 fatal: the Id row kept its ring and its
  // highlighted checkbox). No box may stay focused, no label ringed, only the hover tint remains.
  await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement) a.blur(); });
  const hovLabel = cpop.locator('label:has(input:enabled)').first();
  await hovLabel.hover();
  await expect(hovLabel).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.1)');
  await expect(cpop.locator('label:has(input:focus)')).toHaveCount(0); // no highlighted checkbox
  await expect(await cpop.evaluate((el) => [...el.querySelectorAll('*')].every((e) => getComputedStyle(e).outlineStyle === 'none'))).toBe(true); // no ring anywhere
  tier('hover-menu', await hovLabel.evaluate((e) => getComputedStyle(e).backgroundColor));
  await capture(page, 'hover-popover-item-8.png', await clipOf(page, [cpop]));
  await page.keyboard.press('Escape');
  await expect(cpop).toBeHidden();
});

test('the composer: the send hover and the send press', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const send = page.locator('#send');
  await expect(send).toBeVisible();
  // an empty draft: SEND idles like MIC, the hover adds the cyan-a12 fill and the cyan border
  await send.hover();
  await expect(send).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.12)');
  await expect(send).toHaveCSS('border-color', 'rgb(79, 216, 255)');
  tier('hover-btn', await send.evaluate((e) => getComputedStyle(e).backgroundColor));
  await shot(page, 'hover-send-10.png', send);
  // a draft lights SEND: the hero hover of the mockup (#9aeaff) - and only from here is the press
  // reachable, the placeholder-shown hover rule outranks the :active rule while the box is empty
  await page.locator('#dinput').fill('A draft line, so SEND is lit and its press shows');
  await expect(send).toHaveCSS('background-color', 'rgb(154, 234, 255)');
  tier('hover-send-hero', await send.evaluate((e) => getComputedStyle(e).backgroundColor));
  // the press: the hero blue of the mockup (#2fb5dc), held while the shot is taken; the mouse
  // release lands away from the button, so no click, no send, no side effect
  await page.mouse.down();
  await expect(send).toHaveCSS('background-color', 'rgb(47, 181, 220)');
  tier('press', await send.evaluate((e) => getComputedStyle(e).backgroundColor));
  await shot(page, 'pressed-send-11.png', send);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await expect(send).toHaveCSS('background-color', 'rgb(79, 216, 255)'); // the release lands away: no hover, the lit draft fill stays
});

test('the new workspace dialog: the form field focus and the footer ring', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await page.locator('#tabs button[title="New workspace"]').click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  // the form-dialog field joined the connstyle look: cyan border, 1px cyan shadow, no glow, no fill change
  const name = dlg.locator('#wsName');
  await name.focus();
  await fieldOf('focus-field-13.png', name, 'connstyle');
  await shot(page, 'focus-field-13.png', dlg.locator('#newwsForm'));
  // the footer ring: the outer +2px family of the chrome buttons
  const cancel = dlg.locator('.dlg-foot .btn', { hasText: 'CANCEL' });
  await tabTo(page, cancel);
  await ringOf('focus-btn-12.png', cancel, '2px');
  await shot(page, 'focus-btn-12.png', dlg.locator('.dlg-foot'));
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the Runners dialog: the ghost Save of a clean form', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  const save = dlg.locator('.dlg-foot .btn', { hasText: 'Save' });
  await expect(save).toBeDisabled(); // clean: the Save waits, a plain .btn at the .45 dim tier
  await expect(save).toHaveCSS('background-color', 'rgb(25, 39, 53)');
  await expect(save).toHaveCSS('opacity', '0.45');
  tier('disabled-opacity', '0.45');
  await shot(page, 'disabled-ghost-save-14.png', dlg.locator('.dlg-foot'));
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the squad pick: the disabled APPLY dims to .45, the row hover shows', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await fontsReady(page);
  await page.locator('#via').click();
  const pick = page.locator('#squads'); // the one Squads dialog, opened from the via label
  await expect(pick).toBeVisible();
  const apply = pick.locator('#squadSave');
  await expect(apply).toBeDisabled(); // nothing picked yet
  await expect(apply).toHaveCSS('opacity', '0.45');
  tier('disabled-opacity', '0.45');
  await shot(page, 'disabled-apply-15.png', pick.locator('.dlg-foot'));
  // the row hover: the one cyan-a08 wash of every row list, visible over the dialog's transparent
  // body and over the --raised lists of the settings dialogs alike. The first row is the selected
  // squad: its .sel fill (cyan-a08 plus the cyan border) matches the wash value, so the hover shot
  // rides the second row and the selected one proves its own state.
  const rows = pick.locator('.sq-row.pick');
  await expect(rows.first()).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.08)');
  await expect(rows.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await hoverShot(page, 'hover-row-9.png', rows.nth(1), [], 'rgba(79, 216, 255, 0.08)', 'hover-row');
  await page.keyboard.press('Escape');
  await expect(pick).toBeHidden();
});

test('the Connections dialog: the danger cross hover and the connstyle field focus', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg.locator('.cd-row').first()).toBeVisible();
  // the model delete cross: the red danger hover of the detail form (the gateway row carries it,
  // the built-in login row above opens the login pane instead, no test button)
  await dlg.locator('.cd-row', { hasText: 'Focus gateway' }).click();
  await expect(dlg.getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible();
  const mdel = dlg.locator('.cf-mdel').first();
  await expect(mdel).toBeVisible();
  await mdel.hover();
  await expect(mdel).toHaveCSS('color', 'rgb(242, 120, 120)');
  await expect(mdel).toHaveCSS('border-color', 'rgb(242, 120, 120)');
  tier('hover-danger', await mdel.evaluate((e) => getComputedStyle(e).color));
  await shot(page, 'hover-danger-cross-19.png', mdel.locator('..'));
  // the connstyle field focus: the 1px cyan shadow look of the settings dialogs (the same detail
  // form is open, its Base URL input carries the look)
  const inp = dlg.locator('#connDetail .se-f input:not([type=checkbox])').first();
  await inp.focus();
  await fieldOf('focus-field-connstyle-16.png', inp, 'connstyle');
  await shot(page, 'focus-field-connstyle-16.png', inp.locator('..'));
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the pin dialog: the pin textarea focus joined the connstyle look', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await page.evaluate(() => (document.getElementById('pinDlg') as HTMLDialogElement).showModal());
  const pin = page.locator('#pinDlg');
  await expect(pin).toBeVisible();
  const ta = pin.locator('#pinText');
  await ta.focus();
  await fieldOf('focus-field-pin-17.png', ta, 'connstyle');
  await shot(page, 'focus-field-pin-17.png', ta.locator('..'));
  await page.evaluate(() => (document.getElementById('pinDlg') as HTMLDialogElement).close());
  await expect(pin).toBeHidden();
});

test('the metrics panel: the card control ring is the panel family', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await fontsReady(page);
  const M = page.locator('#panels section.pn[data-panel="metrics"]');
  const card = M.locator('.ms').first();
  const mo = card.locator('.mo').first();
  await expect(mo).toBeVisible();
  // the option control of a metrics card: computed reality is the -1px panel family; blocks.css
  // pins #panels button:focus-visible to -1px, so the old 3px offset of metrics.css was dead and
  // is gone.
  await focusShot(page, 'focus-mo-20.png', mo, [card], '-1px');
});

test('the archived dialog: the search ring and the group header ring', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await openArchive(page, 'focus-archived');
  const dlg = page.locator('#archived');
  await expect(dlg.locator('#archivedList .agh').first()).toBeVisible();
  // the search keeps the base field look: the id override recolours the border, the ring stays
  await fieldOf('focus-agh-18.png', dlg.locator('#archSearch'), 'base');
  // the group header: the inner -1px ring family of the archived rows
  const agh = dlg.locator('#archivedList .agh').first();
  await tabTo(page, agh);
  await ringOf('focus-agh-18.png', agh, '-1px');
  await shot(page, 'focus-agh-18.png', agh);
  // the same header on hover: the cyan-a08 fill, a lighter step than the --raised of the live rows
  await agh.hover();
  await expect(agh).toHaveCSS('background-color', 'rgba(79, 216, 255, 0.08)');
  tier('hover-arch-row', await agh.evaluate((e) => getComputedStyle(e).backgroundColor));
  await dlg.locator('.dlg-x').click(); // the search holds the focus, so the Escape of the kit does not fire
  await expect(dlg).toBeHidden();
});

// The rule sweep: no raw hex or rgba colour inside a state rule (any rule whose selector carries a
// state pseudo-class) outside tokens.css: there is no raw colour left there at all. The hero SEND
// pair, the recording MIC press and the row close cross ride the --send-hover/--send-press/--cyan-a70,
// --rec-a25 and --red-a16 tokens, and the invalid field glows with plain var(--red). A var()
// segment is stripped before the raw test, so a declaration that MIXES a token with a raw
// colour still answers for the raw half.
const RAW_OK: [string, RegExp, string][] = [
];
const HEX_OR_RGBA = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
const COLOR_PROP = /^(color|background|background-color|border[a-z-]*|fill|stroke|outline|box-shadow)\s*:/;
const rulesOf = (css: string) => {
  const rules: { sel: string; decls: string }[] = [];
  const walk = (text: string) => {
    let i = 0;
    for (;;) {
      const o = text.indexOf('{', i);
      if (o < 0) return;
      const sel = text.slice(i, o).trim();
      let d = 1, j = o + 1;
      for (; j < text.length && d > 0; j++) { if (text[j] === '{') d++; else if (text[j] === '}') d--; }
      const body = text.slice(o + 1, j - 1);
      if (/^@(media|supports|container|layer)/.test(sel)) walk(body); // recurse: a rule inside a block keeps its own selector
      else rules.push({ sel, decls: body.trim() }); // @keyframes land whole: their inner blocks are no state rules
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, '')); // a comment with a brace must not corrupt the parse
  return rules;
};
test('the state rules of every stylesheet ride the tokens: no raw hex or rgba outside the named one', () => {
  const cssDir = join(import.meta.dirname, '../../public/css');
  const found: string[] = [];
  for (const f of readdirSync(cssDir).filter((x) => x.endsWith('.css') && x !== 'tokens.css')) {
    for (const { sel, decls } of rulesOf(readFileSync(join(cssDir, f), 'utf8'))) {
      const oneline = sel.replace(/\s+/g, ' ');
      if (!/:hover|:active|:focus|:disabled|\[disabled|aria-disabled|:checked|:selected/.test(oneline)) continue;
      const ok = RAW_OK.filter(([file, re]) => file === f && re.test(oneline));
      for (const d of decls.split(';')) {
        const decl = d.trim();
        if (!COLOR_PROP.test(decl)) continue;
        // strip url() payloads and var() segments first: only what remains raw answers here, a
        // declaration mixing a token with a raw colour must still answer for the raw half
        const bare = decl.replace(/url\([^)]*\)/g, '').replace(/var\(--[a-z0-9-]+\)/gi, '');
        if (!HEX_OR_RGBA.test(bare) || ok.length) continue;
        found.push(`${f}: ${oneline} carries ${decl}`);
      }
    }
  }
  expect(found).toEqual([]);
});

// The self-check: every gallery png exists and is non-trivially sized, every tier renders as exactly
// its documented looks, no offence stands; the mapping lands in manifest-focus.json and the tier
// ledger with the offences in focus-report.json.
const SHOTS = [
  'focus-menu-1', 'hover-menu-2', 'hover-menu-disabled-3', 'focus-panel-head-4', 'hover-chc-5',
  'focus-chc-6', 'focus-cpop-label-7', 'hover-popover-item-8', 'hover-row-9', 'hover-send-10',
  'pressed-send-11', 'focus-btn-12', 'focus-field-13', 'disabled-ghost-save-14', 'disabled-apply-15',
  'focus-field-connstyle-16', 'focus-field-pin-17', 'focus-agh-18', 'hover-danger-cross-19',
  'focus-mo-20',
];
test('the report: every shot exists, every tier is its documented look, no offence stands', () => {
  const missing = SHOTS.filter((s) => !taken.includes(`${s}.png`));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
  const ONE = (t: string, want: string[]) => {
    const got = [...(tiers.get(t) ?? [])].sort();
    expect(got, `tier ${t} rendered as ${got.join(' + ')}`).toEqual([...want].sort());
  };
  ONE('ring', ['2px|solid|rgb(79, 216, 255)']);
  ONE('ring-offset', ['-1px', '2px']);
  ONE('hover-menu', ['rgba(79, 216, 255, 0.1)']);
  ONE('hover-row', ['rgba(79, 216, 255, 0.08)']);
  ONE('hover-arch-row', ['rgba(79, 216, 255, 0.08)']);
  ONE('hover-chip', ['rgba(79, 216, 255, 0.07)']);
  ONE('hover-btn', ['rgba(79, 216, 255, 0.12)']);
  ONE('hover-send-hero', ['rgb(154, 234, 255)']);
  ONE('hover-danger', ['rgb(242, 120, 120)']);
  ONE('press', ['rgb(47, 181, 220)']);
  ONE('disabled-opacity', ['0.45']);
  ONE('field-focus', [
    'base: rgb(79, 216, 255)|rgba(79, 216, 255, 0.3) 0px 0px 0px 3px|none|rgb(10, 17, 24)',
    'connstyle: rgb(79, 216, 255)|rgb(79, 216, 255) 0px 0px 0px 1px|none|rgba(79, 216, 255, 0.03)',
  ]);
  expect(offences.map((o) => `${o.shot} ${o.rule}: ${o.detail}`), 'the focus audit found offences').toEqual([]);
});
test.afterAll(async () => {
  if (!dir) return;
  // the report goes out first: a missing png must not hide the offences that explain it
  writeFileSync(join(dir, 'focus-report.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), tiers: Object.fromEntries([...tiers].map(([t, vs]) => [t, [...vs]])), offenceCount: offences.length, offences }, null, 2)}\n`);
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-focus.json'), `${JSON.stringify(map, null, 2)}\n`);
  // The scene workspaces leave with the run: the server goes down with it, but a bare multi-spec
  // invocation shares one server, so nothing may stay behind (the labels pattern).
  if (!WS) return;
  const origin = `http://127.0.0.1:${process.env.E2E_PORT || 7798}`; // shots.config runs one worker, so the server sits on the base port
  const ctx = await request.newContext({ baseURL: origin });
  await ctx.post('/api/stopall', { headers: { origin }, data: { ws: WS } }).catch(() => {});
  const r = await ctx.post('/api/workspaces/archive', { headers: { origin }, data: { ws: WS } });
  expect(r.ok(), `archiving ${WS}: ${r.status()} ${await r.text()}`).toBe(true);
  await ctx.dispose();
});
