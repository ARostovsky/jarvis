// Live shots of the panel head UX fixes of hatari/panel-ux-nits against a RUNNING Jarvis instance
// (SHOTS_BASE_URL), for a human to look at: the Metrics head without the "N hidden" line in both the
// collapsed and the expanded state, and the pipeline head that folds like every panel with its title
// on the same x as the other panels. Read-only like the sibling pipelines-live-shots.spec.ts, with one
// allowance the user sanctioned for these cases: clicking a section head to fold or unfold it, which
// is pure UI state (a localStorage pref of the browser the spec drives), never a server change. Run
// against a throwaway instance seeded with a Metrics and a pipeline panel, never the real port 7777.
// Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7811 SHOTS_DIR=<folder> npx playwright test -c scripts/live-shots.config.ts scripts/panel-ux-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the live data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance. Only '@playwright/test', node builtins and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('panel-ux');
needShotsDir();
// One running instance, one browser: the tests never race each other's panels.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
const wssOf = (page: Page) => getJson(page, '/api/workspaces') as Promise<{ workspaces: any[] }>;
const hasPanel = (w: any, kind: string) => w.panels?.some((p: any) => (kind === 'pipeline' ? String(p.panelId).startsWith('pipeline:') : p.panelId === kind));
const pickWs = async (page: Page, kind: string) => (await wssOf(page)).workspaces.find((w: any) => hasPanel(w, kind));
const metricsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="metrics"]');
const pipeBlock = (page: Page, pid: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"]`);

// No hidden count anywhere in a head: the "N hidden" link is gone, and no other text carries the word.
const assertNoHiddenCount = async (sec: ReturnType<typeof metricsBlock>) => {
  await expect(sec.locator('.ms-hide')).toHaveCount(0);
  await expect(sec.locator('.pn-h')).not.toContainText(/hidden/);
};

// ---- the Metrics head, expanded: no "N hidden" line beside the buttons (the Panel metrics button
// opens the panel-layout tab; a hidden metric of the live data is what used to draw the count).
test('the expanded Metrics head without the hidden count', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = await pickWs(page, 'metrics');
  test.skip(!w, 'no workspace shows a Metrics panel: the head state is not held by the live data');
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click(); // however the live data left it
  await expect(sec).not.toHaveClass(/collapsed/);
  await assertNoHiddenCount(sec);
  await expect(sec.getByRole('button', { name: 'Metrics panel settings' })).toBeVisible();
  await expect(sec.getByRole('button', { name: 'Panel metrics' })).toBeVisible(); // the panel-layout tab is still one click away (Q11/S5 naming)
  await bk.shoot(page, 'panels-metrics-header', sec.locator('.pn-h'));
});

// ---- the Metrics head, collapsed: the fold is the head title like every panel, and the hidden
// count appears nowhere in the folded state (it used to be the only control left in it).
test('the collapsed Metrics head without the hidden count', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = await pickWs(page, 'metrics');
  test.skip(!w, 'no workspace shows a Metrics panel: the head state is not held by the live data');
  await openLive(page, w.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  const tog = sec.locator('.pn-tog');
  await expect(tog).toHaveAttribute('aria-expanded', 'true');
  await tog.click(); // pure UI state: the fold lives in this browser's localStorage
  await expect(sec).toHaveClass(/collapsed/);
  await expect(tog).toHaveAttribute('aria-expanded', 'false');
  await assertNoHiddenCount(sec);
  await bk.shoot(page, 'panels-metrics-collapsed'); // the whole viewport: a collapsed section is a thin strip, alone it would be a 40px sliver
  await tog.click(); // leave the panel as it was
  await expect(sec).not.toHaveClass(/collapsed/);
});

// ---- the pipeline head: the whole head title folds the section like every other panel (no separate
// chevron button any more), so the title sits on the same x as the other panels' titles, and the
// Pipelines dialog keeps its own head button. Folded and expanded, both through the head-row click.
test('the pipeline head folds like every panel and its title aligns with the other heads', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  // The head buttons (fold, Resume/Pause, Pipelines dialog) exist only while the pipeline runs: a done
  // or stopped one holds no actions row at all, so pick a workspace whose pipeline is live.
  let w: any = null;
  for (const x of (await wssOf(page)).workspaces) {
    if (!hasPanel(x, 'pipeline') || !hasPanel(x, 'metrics')) continue;
    const ps = (await getJson(page, `/api/panels?ws=${encodeURIComponent(x.id)}`)) as any[];
    const st = ps?.find((p: any) => String(p.panelId).startsWith('pipeline:'))?.data?.status;
    if (st && st !== 'done' && st !== 'stopped') { w = x; break; }
  }
  test.skip(!w, 'no workspace runs a pipeline beside another panel: the alignment cannot be compared');
  await openLive(page, w.id);
  const pid = w.panels.find((p: any) => String(p.panelId).startsWith('pipeline:'))!.panelId.slice('pipeline:'.length);
  const sec = pipeBlock(page, pid);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  const tog = sec.locator('.pn-tog');
  await expect(sec.locator('.pn-chev')).toHaveCount(0); // the small fold icon left of the name is gone
  await expect(tog.locator('.chev')).toBeVisible(); // the chevron lives inside the head title, as everywhere
  // the title x matches the Metrics head title x: the stray indent before the pipeline name is gone
  const other = metricsBlock(page).locator('.pn-tog');
  const tx = await tog.locator('.pn-title').boundingBox();
  const ox = await other.locator('.pn-title').boundingBox();
  expect(Math.abs(tx!.x - ox!.x), `pipeline title x ${tx!.x} must match the Metrics title x ${ox!.x}`).toBeLessThan(1);
  await expect(sec.getByRole('button', { name: 'Open the Pipelines dialog' })).toBeVisible(); // the dialog keeps its entry
  await bk.shoot(page, 'pipelines-header', sec.locator('.pn-h'));
  // the whole head row is the fold target: collapsed and expanded, both through the head title click
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await tog.click(); // start from expanded, however the live data left it
  await expect(tog).toHaveAttribute('aria-expanded', 'true');
  await tog.click(); // pure UI state: the fold lives in this browser's localStorage
  await expect(sec).toHaveClass(/collapsed/);
  await expect(tog).toHaveAttribute('aria-expanded', 'false');
  await bk.shoot(page, 'pipelines-folded'); // the whole viewport: a folded section alone would be a thin sliver
  await tog.click();
  await expect(sec).not.toHaveClass(/collapsed/);
  await expect(tog).toHaveAttribute('aria-expanded', 'true');
  await bk.shoot(page, 'pipelines-expanded', sec);
});

// ---- the columns button of the items table (the header row is wide layout only, so the side panel is
// dragged wide first, the same viewer gesture the e2e specs use; the geometry pref is this browser's
// localStorage, never a server change). A compact 24px icon-slot inside the 22px header row: nothing
// crosses the header's bottom rule, a "#" glyph with the count of hidden columns as a round badge at
// its corner, and the full wording lives in the aria-label and title, not in the glyph.
test('the columns button of the pipeline items table', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const w = await pickWs(page, 'pipeline');
  test.skip(!w, 'no workspace shows a pipeline panel: the items table state is not held by the live data');
  await openLive(page, w.id);
  const pid = w.panels.find((p: any) => String(p.panelId).startsWith('pipeline:'))!.panelId.slice('pipeline:'.length);
  const sec = pipeBlock(page, pid);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click();
  const ch = sec.locator('.ch');
  if (!(await ch.isVisible()) && !(await wideLive(page, sec))) test.skip(true, 'the side panel cannot be dragged wide: the header row (wide layout only) never shows');
  await expect(ch).toBeVisible();
  const btn = sec.locator('.ch .cb');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveText(/^#\d*$/); // the glyph, the count a round badge at its corner
  const bb = (await btn.boundingBox())!, cb = (await ch.boundingBox())!;
  expect(bb.height, 'the button is a 20px control inside the 22px header row').toBeLessThanOrEqual(22);
  expect(bb.y + bb.height, 'nothing crosses the header row bottom rule').toBeLessThanOrEqual(cb.y + cb.height + 0.5);
  expect(bb.width, 'a fixed 24px icon-slot, never a widening of the grid').toBe(24);
  const badge = btn.locator('b');
  if (await badge.isVisible()) await expect(badge).toHaveText(/^\d+$/); // the count only; the wording is in the aria-label
  await expect(btn).toHaveAttribute('aria-label', 'Columns');
  await bk.shoot(page, 'pipelines-columns-button', sec);
});

// ---- check columns size to their content: a one-digit value is a narrow column, the header label
// truncates with an ellipsis and never widens the track. Only when the live data holds a pipeline
// whose spec has a checks block (recon through the panels API, the DOM has the final say).
test('check columns of the pipeline items table size to their content', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  let pick: { id: string; pid: string } | null = null;
  for (const w of wss) {
    const ps = (await getJson(page, `/api/panels?ws=${encodeURIComponent(w.id)}`)) as any[];
    const p = ps.find((x: any) => String(x.panelId).startsWith('pipeline:') && x.data?.columns?.length);
    if (p) { pick = { id: w.id, pid: String(p.panelId).slice('pipeline:'.length) }; break; }
  }
  test.skip(!pick, 'no pipeline of the live data holds check columns: the content-sized column state is not held');
  await openLive(page, pick!.id);
  const sec = pipeBlock(page, pick!.pid);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click();
  if (!(await sec.locator('.ch').isVisible()) && !(await wideLive(page, sec))) test.skip(true, 'the side panel cannot be dragged wide: the header row (wide layout only) never shows');
  const cell = sec.locator('.pi [data-ck]').first();
  if (!(await cell.count())) test.skip(true, 'no pipeline of the live data holds check columns: the content-sized column state is not held');
  const w1 = await cell.boundingBox();
  expect(w1!.width, 'a check column sizes to its cells, not to its title: a short value is a narrow column').toBeLessThan(70);
  const lab = sec.locator('.ch .chc[data-col^="c-"]').first();
  if (await lab.count()) {
    const cut = await lab.evaluate((e) => e.scrollWidth > e.clientWidth + 1); // a user-sized column drops the floor: its label truncates with an ellipsis
    const lw = await lab.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().width); });
    if (cut) await expect(lab).toHaveCSS('text-overflow', 'ellipsis');
    else {
      // By default (columns.js colsApply) a check column sits on its readable header floor: the full
      // label stays visible, and short values never widen the column past that floor.
      expect(w1!.width, 'the floor keeps the whole header label readable').toBeGreaterThanOrEqual(lw);
      const key = await cell.getAttribute('data-ck');
      const floor = await sec.evaluate((el, k) => parseFloat(getComputedStyle(el.querySelector('.pi')!).getPropertyValue(`--ckmin-${k}`)) || 0, key!);
      expect(w1!.width, 'a check column with short values sits on its readable header floor, never wider').toBeLessThanOrEqual(floor + 1);
    }
  }
  await bk.shoot(page, 'pipelines-check-columns', sec);
});

// ---- resize handles between the columns: one focusable separator per movable column, at rest a short
// marker under the header row says the edges are draggable, and the full-height line lights up on
// header hover (W9). The marker is the affordance the table always had but never showed.
test('resize handles between the columns of the pipeline items table', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const w = await pickWs(page, 'pipeline');
  test.skip(!w, 'no workspace shows a pipeline panel: the items table state is not held by the live data');
  await openLive(page, w.id);
  const pid = w.panels.find((p: any) => String(p.panelId).startsWith('pipeline:'))!.panelId.slice('pipeline:'.length);
  const sec = pipeBlock(page, pid);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click();
  if (!(await sec.locator('.ch').isVisible()) && !(await wideLive(page, sec))) test.skip(true, 'the side panel cannot be dragged wide: the header row (wide layout only) never shows');
  const hs = sec.locator('.pn-cr');
  await expect(hs.first()).toBeAttached();
  expect(await hs.count(), 'one handle per movable column').toBeGreaterThanOrEqual(2);
  for (const h of await hs.all()) await expect(h).toHaveAttribute('role', 'separator'); // focusable, ArrowLeft/ArrowRight resize
  const op = await hs.first().evaluate((e) => getComputedStyle(e, '::after').opacity);
  expect(op, 'at rest every handle shows its short marker under the header row').toBe('0.3');
  await sec.locator('.ch').hover(); // the header row hovered: the full-height resize lines light up (W9)
  await expect.poll(() => hs.first().evaluate((e) => getComputedStyle(e).backgroundImage)).toContain('linear-gradient'); // the visible line
  await bk.shoot(page, 'pipelines-resize-handles', sec);
});

// The side panel dragged wide, the viewer gesture of the e2e wide() helpers: the grip is a pure UI
// geometry pref of this browser. Returns whether the panel's header row (wide layout) showed up.
async function wideLive(page: Page, sec: ReturnType<typeof pipeBlock>) {
  const pg = await page.locator('#pgrip').boundingBox();
  if (!pg) return false;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down();
  await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect(sec.locator('.ch')).toBeVisible({ timeout: 15_000 });
  return true;
}

// ---- the divider drag under a zone: the drag is a viewer gesture on this throwaway instance (the
// height is a localStorage pref of this browser). Growth caps at the dock room, so no zone slides
// under the chat and the chat's scroll position holds; the dragged height survives a data refresh.
test('a divider drag caps at the dock, sticks over a data refresh and holds the chat scroll', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces.filter((x: any) => hasPanel(x, 'metrics') && hasPanel(x, 'pipeline'));
  test.skip(!wss.length, 'no workspace shows a Metrics zone beside a pipeline zone: the dock drag state is not held by the live data');
  await openLive(page, wss[0].id);
  const M = metricsBlock(page), sec = page.locator('#panels section.pn[data-panel^="pipeline:"]').first();
  await expect(M).toBeVisible({ timeout: 30_000 });
  await expect(sec).toBeVisible();
  const log = page.locator('#log');
  await log.evaluate((e) => { e.scrollTop = Math.min(120, e.scrollHeight); }); // a chat long enough to scroll
  const s0 = await log.evaluate((e) => e.scrollTop);
  const cap = await page.locator('#panels').evaluate((el) => Math.max(150, el.parentElement!.clientHeight - 330));
  // grow Metrics far past the dock: the drag stops at the stack room
  const g = (await M.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 2000, { steps: 10 });
  const tip = page.locator('.pn-tip');
  await expect(tip).toHaveText(/^\d+ rows?$/); // the count of the rows this divider really shows
  await page.mouse.up();
  await expect(tip).toHaveCount(0); // cleared on drag end
  const set = await M.locator('.pn-body').evaluate((e) => e.clientHeight);
  expect(set, 'the growth stopped at the stack cap, never past the chat room').toBeLessThanOrEqual(cap);
  const inside = await page.locator('#panels').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.children].map((c) => { const r = c.getBoundingClientRect(); return r.bottom <= box.bottom + 1; });
  });
  expect(inside.filter((x) => x)).toHaveLength(inside.length); // every zone ends inside the dock: nothing under the chat
  await expect(sec.locator('.pn-h')).toBeVisible(); // the neighbour's head is still on screen
  expect(await log.evaluate((e) => e.scrollTop)).toBe(s0); // the chat did not move
  await bk.shoot(page, 'dock-growth-capped');
  // a data refresh redraws the zone, the dragged height sticks, the chat still does not move
  const v0s = await M.locator('.mt .vl').evaluateAll((els) => els.map((e) => e.textContent));
  await expect.poll(() => M.locator('.mt .vl').evaluateAll((els) => els.map((e) => e.textContent)), { timeout: 20_000 }).not.toEqual(v0s); // a real refresh re-rendered some value of the zone (a static first card alone must not hold the poll)
  await expect.poll(() => M.locator('.pn-body').evaluate((e) => e.clientHeight)).toBe(set); // no snap-back
  expect(await log.evaluate((e) => e.scrollTop)).toBe(s0);
  await bk.shoot(page, 'dock-refresh-sticks');
});

// ---- the reported rows bug: a Metrics divider drag that grew the zone by a row or two left the
// lower zones with their bottom row slightly cut. Two causes, both fixed: the drag cap at the dock
// edge set an unsnapped height (a mid-tile cut while dragging), and fitZones() under-counted every
// zone's chrome (the divider's border and the rule above each later zone), leaving the leftover
// overflow to flexbox, which shaved pixels off the zone bodies. Now the cap snaps to a whole row
// and the fit measures the real chrome, so after any drag every zone ends on a whole row: no body
// is shaved, no row crosses a body's bottom edge, mid-drag included.
test('a divider drag leaves every zone on whole rows: no shaved body, no cut row, mid-drag included', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const w = (await wssOf(page)).workspaces.find((x: any) => hasPanel(x, 'metrics'));
  test.skip(!w, 'no workspace shows a Metrics panel: the zone drag state is not held by the live data');
  await openLive(page, w.id);
  const M = metricsBlock(page);
  await expect(M).toBeVisible({ timeout: 30_000 });
  if (await M.evaluate((e) => e.classList.contains('collapsed'))) await M.locator('.pn-tog').click();
  // the whole stack after a drag: every expanded zone renders at its wanted height (flexbox shaved
  // nothing) and no snap row crosses its body's bottom edge
  const wholeRows = () => page.locator('#panels').evaluate(() => {
    const out = [] as any[];
    for (const el of [...document.getElementById('panels')!.children] as HTMLElement[]) {
      const body = el.querySelector('.pn-body') as HTMLElement;
      if (el.classList.contains('collapsed')) continue;
      const bt = body.getBoundingClientRect().top, bb = body.getBoundingClientRect().bottom;
      const rows = [...body.querySelectorAll('.mt, .grp, li.jr, li.pi, .ci')].filter((r) => (r as HTMLElement).offsetHeight > 0)
        .map((r) => ({ b: r.getBoundingClientRect().bottom, t: r.getBoundingClientRect().top })).filter((r) => r.b > bt);
      out.push({
        id: el.dataset.panel,
        shaved: body.style.height ? +(parseFloat(body.style.height) - (bb - bt)).toFixed(1) : 0,
        crossing: rows.filter((r) => r.b > bb + 0.6 && r.t < bb - 0.6).length,
      });
    }
    return out;
  });
  // grow Metrics far past the dock: the cap stops it on a whole row, mid-drag too
  const g = (await M.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 2000, { steps: 10 });
  const midDrag = await M.locator('.pn-body').evaluate((body) => {
    const bt = body.getBoundingClientRect().top;
    const cands = [...new Set([...body.querySelectorAll('.mt, .grp')].map((r) => Math.round(r.getBoundingClientRect().bottom - bt)).filter((y) => y > 0))].sort((a, b) => a - b);
    const h = Math.round(body.getBoundingClientRect().height);
    return { h, whole: h >= (cands[cands.length - 1] ?? 0) || cands.includes(h) };
  });
  expect(midDrag.whole, `the mid-drag height ${midDrag.h} is not a whole-row height`).toBe(true);
  await page.mouse.up();
  for (const z of await wholeRows()) {
    expect(z.shaved, `${z.id} is shaved by flexbox: the fit left an overflow`).toBeLessThanOrEqual(0.5);
    expect(z.crossing, `${z.id} has a row cut mid-row at its bottom edge`).toBe(0);
  }
  await bk.shoot(page, 'rows-whole-at-dock-edge');
  // a modest growth by a row or two, the reported gesture: still whole rows everywhere
  const g2 = (await M.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2);
  await page.mouse.down();
  await page.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2 - 170, { steps: 8 }); // one or two rows down from the cap
  await page.mouse.up();
  await page.waitForTimeout(600); // the rerender refits the stack
  for (const z of await wholeRows()) {
    expect(z.shaved, `${z.id} is shaved by flexbox after the modest drag`).toBeLessThanOrEqual(0.5);
    expect(z.crossing, `${z.id} has a row cut mid-row after the modest drag`).toBe(0);
  }
  await bk.shoot(page, 'rows-whole-after-growth');
});

// The self-check: every png written exists and is non-trivially sized; the mapping lands in manifest-live.json.
test.afterAll(() => bk.done());
