// The pipeline panel's columns at a narrow dock, against a RUNNING Jarvis instance that holds a
// pipeline with check columns (SHOTS_BASE_URL, e.g. http://localhost:7777). Read-only like the
// sibling pipelines-live-shots.spec.ts: only what a viewer does - open a workspace, wait for the
// event stream, look at the panel (a folded one is unfolded through its own toggle). Nothing is
// started, paused or resized on the server; the fold toggle and the dock width live only in this
// ephemeral browser context's own storage and style, discarded with it. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts pipe-panel-live-shots.spec.ts
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('pipe-panel');
needShotsDir();
test.describe.configure({ mode: 'serial' });
// A state the live data does not hold is named in the log, so the report can list what was skipped.
const miss = (state: string, why: string) => console.log(`${state}: skipped, ${why}`);

// First workspace that holds a pipeline panel whose data has check columns (their tracks are
// content-sized, the kind 3a8e127 squeezed to single letters at a narrow dock).
const pick = async (page: Page) => {
  for (const w of (await getJson(page, '/api/workspaces')).workspaces) {
    for (const p of (await getJson(page, `/api/panels?ws=${encodeURIComponent(w.id)}`)) as any[]) {
      if (String(p.panelId).startsWith('pipeline:') && p.data?.columns?.length && p.data.items?.length) return { ws: w, pid: String(p.panelId) };
    }
  }
  return null;
};

// Every column track vs its header label and its cells' content: a squeezed track either cuts its
// own header or lets a cell overdraw the next column.
const measure = (page: Page, pid: string) =>
  page.evaluate((id) => {
    const body = document.querySelector(`#panels section.pn[data-panel="${id}"] .pn-body`)!, list = body.querySelector('.pn-list')!;
    const tr = getComputedStyle(list).gridTemplateColumns.split(' ').map(parseFloat);
    const cols = [...list.querySelectorAll('.ch > .chc')].map((c) => {
      const k = (c as HTMLElement).dataset.col!, g = +getComputedStyle(c).gridColumnStart;
      const cells = [...list.querySelectorAll('li.jr > .l1 > *, li.jr > .l2 > *')].filter((e) => getComputedStyle(e).gridColumnStart === String(g));
      return { k, track: tr[g - 1], head: (c as HTMLElement).scrollWidth, over: cells.some((e) => e.scrollWidth > tr[g - 1] + 1 && getComputedStyle(e).overflow === 'visible') };
    });
    return { cols, scrolls: body.scrollWidth > body.clientWidth };
  }, pid);

// The live instance serves the checkout it was started from, which may predate this branch. The files
// under test are served from THIS checkout instead, through the test browser alone: the server
// itself is only read (GETs), never written to, restarted or reconfigured.
const fixed = (rel: string) => fileURLToPath(new URL(`../../public/${rel}`, import.meta.url));
const routeFix = (page: Page) => {
  for (const rel of ['js/panels/columns.js', 'js/panels/body.js', 'css/blocks.css', 'js/util/time.js', 'js/panels/jobrows.js', 'js/panels/pipeline.js', 'css/columns.css']) page.route(`**/${rel}`, (r) => r.fulfill({ path: fixed(rel) }));
};

// Opens the first matching pipeline at the dock width given (the user drags the dock edge; the spec
// plays the same width through --panel-w). Returns null when the live data holds no such pipeline.
const open = async (page: Page, width: number) => {
  await routeFix(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const t = await pick(page);
  if (!t) return null;
  await openLive(page, t.ws.id);
  const sec = page.locator(`#panels section.pn[data-panel="${t.pid}"]`);
  // The fold click races the panel's own poll: a snapshot already in flight re-renders the section
  // collapsed again, and a collapsed section's hidden list leaves every measured cell outside its
  // strip. Click only while still collapsed, and require the expanded state to really land.
  for (let i = 0; i < 3; i++) {
    if (!(await sec.evaluate((e) => e.classList.contains('collapsed')))) break;
    await sec.locator('.pn-tog').click();
    await expect.poll(() => sec.evaluate((e) => !e.classList.contains('collapsed')), { timeout: 5000 }).toBe(true).catch(() => {});
  }
  await expect(sec).not.toHaveClass(/collapsed/);
  await page.evaluate((w) => document.documentElement.style.setProperty('--panel-w', `${w}px`), width);
  await expect(sec.locator('li.pi').first()).toBeVisible();
  return { ...t, sec };
};

// At a ~890px dock every column keeps its header floor (the track is never narrower than its own
// label) and no cell overdraws its neighbour: when the room is short the zone scrolls sideways
// instead, exactly like the fixed px tracks always did. At a 1700px dock there is room enough, so
// nothing scrolls sideways.
test('every column keeps its header floor at a narrow dock, no cell overdraws, no sideways scroll when wide', async ({ page }) => {
  test.skip(!(await pick(page)), 'no pipeline with check columns in the live data');
  const t = (await open(page, 890))!;
  const m = await measure(page, t.pid);
  for (const c of m.cols) { expect(c.track, `${c.k} track`).toBeGreaterThanOrEqual(c.head - 1); expect(c.over, `${c.k} cell overdraws`).toBe(false); }
  await bk.shoot(page, 'pipe-panel-floor-890', t.sec);
  const wide = (await open(page, 1700))!; // the pipeline could end between the two opens; both phases then fail the same way instead of one silently skipping
  expect((await measure(page, wide.pid)).scrolls, 'wide dock scrolls sideways').toBe(false);
  // the columns button is a compact 24px icon-slot: a "#" glyph with the hidden count as a round
  // badge at its corner, its track a fixed 24px, so it never widens the grid
  const cb = await wide.sec.evaluate((el) => {
    const b = el.querySelector('.ch .cb') as HTMLElement, badge = b.querySelector('b') as HTMLElement | null;
    const r = b.getBoundingClientRect(), track = parseFloat(getComputedStyle(el.querySelector('.pn-list')!).gridTemplateColumns.split(' ').at(-1)!);
    const range = document.createRange(); range.setStart(b.firstChild!, 0); range.setEnd(b.firstChild!, (b.firstChild as Text).length);
    const g = range.getBoundingClientRect(), d = badge && !badge.hidden ? badge.getBoundingClientRect() : null;
    return { w: Math.round(r.width), h: Math.round(r.height), glyph: b.firstChild?.textContent ?? '', track, label: b.getAttribute('aria-label'), badgeOn: !!(badge && !badge.hidden), badgeRound: badge && !badge.hidden ? getComputedStyle(badge).borderRadius : null, glyphClear: !d || g.right <= d.left || d.right <= g.left || g.bottom <= d.top || d.bottom <= g.top };
  });
  expect(cb.w, 'button width').toBe(24);
  expect(cb.h, 'button height').toBe(19);
  expect(cb.glyph, 'glyph').toBe('#');
  expect(cb.label, 'aria-label').toBe('Columns');
  expect(cb.track, 'cb track').toBe(24);
  // the badge counts hidden columns some row fills: only a viewer's own picker choice puts one up, never the data alone
  if (cb.badgeOn) expect(cb.badgeRound, 'badge round').toBeTruthy();
  else miss('the columns badge', 'no hidden column has filled cells: the badge stays off');
  expect(cb.glyphClear, 'the badge overhangs the corner, never the glyph').toBe(true);
  await bk.shoot(page, 'pipe-panel-cb-icon-slot', wide.sec);
});

// Every running row of the pipeline panel shares one duration tier: the longest still-running span
// of the list picks the unit for all of its rows (fmtRunning's max), so the Time column never mixes
// "running 47m" with "running 1h 05m". The live data decides whether any row runs at all.
const tier = (s: string) => (/\dd /.test(s) ? 3 : /\dh /.test(s) ? 2 : /m$/.test(s) ? 1 : 0); // s, m, h+mm, d+hh+mm
const runsOf = (el: Element) => [...el.querySelectorAll('.pi .dur')].filter((e) => !(e as HTMLElement).dataset.f).map((e) => (e.textContent ?? '').trim()).filter(Boolean);
test('the running rows of the pipeline panel share one duration tier', async ({ page }) => {
  test.skip(!(await pick(page)), 'no pipeline with check columns in the live data');
  const t = (await open(page, 890))!;
  const runs = await t.sec.evaluate(runsOf);
  expect(new Set(runs.map(tier)).size <= 1, `one tier among [${runs.join(', ')}]`).toBe(true);
  await bk.shoot(page, 'pipe-panel-dur-tier', t.sec);
});

// Inside the seconds and minutes tiers every running row's Time cell is one width: when the longest
// span of the list reaches the tens, a single-digit value pads with a zero (fmtRunning), so the
// right-aligned cells keep their "running" word on one edge too - "running 08m" never sits ragged
// next to "running 48m". The hour and day tiers keep their own form, so they are not checked here.
// Shot at the wide dock and a tall viewport: the Time column must sit inside the captured box, not
// scroll out of it sideways, and the whole running list must fit without its own scrollbar.
test('the running rows of the pipeline panel keep one duration width under the seconds and minutes tiers', async ({ page }) => {
  test.skip(!(await pick(page)), 'no pipeline with check columns in the live data');
  const t = (await open(page, 1700))!;
  await page.setViewportSize({ width: 1800, height: 1600 }); // a taller dock: every running row fits in the shot
  // The resize handler re-applies the panel's own remembered box (panelgeom.js), which clobbers the
  // wide dock open() played through --panel-w: set it again, after that handler has run.
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1700px'));
  const runs = await t.sec.evaluate(runsOf);
  if (runs.length && Math.max(...runs.map(tier)) <= 1) expect(new Set(runs.map((s) => s.length)).size, `one width among [${runs.join(', ')}]`).toBe(1);
  const vis = await t.sec.evaluate((el) => {
    const r = el.getBoundingClientRect(), list = el.querySelector('.pn-list'), lr = list ? list.getBoundingClientRect() : null;
    return { side: [...el.querySelectorAll('.pi .dur')].every((e) => { const b = e.getBoundingClientRect(); return b.right <= r.right + 1 && b.left >= r.left - 1 && b.width > 0; }), rows: !lr || (list as HTMLElement).scrollHeight <= (list as HTMLElement).clientHeight + 1, inBox: lr ? [...el.querySelectorAll('.pi .dur')].every((e) => { const b = e.getBoundingClientRect(); return b.bottom <= lr.bottom + 1 && b.top >= r.top - 1; }) : false };
  });
  expect(vis.rows, 'the whole list fits, no vertical clip of its own').toBe(true);
  expect(vis.side && vis.inBox, 'every duration cell inside the captured panel box').toBe(true);
  await bk.shoot(page, 'pipe-panel-dur-align', t.sec);
});

// First workspace that holds a PAUSED pipeline panel with a pause note and items (the amber .pn-note
// row above the list is where the stray at-rest marker lines crossed).
const pickPaused = async (page: Page) => {
  for (const w of (await getJson(page, '/api/workspaces')).workspaces) {
    for (const p of (await getJson(page, `/api/panels?ws=${encodeURIComponent(w.id)}`)) as any[]) {
      if (String(p.panelId).startsWith('pipeline:') && p.data?.status === 'paused' && p.data?.note && p.data.items?.length) return { ws: w, pid: String(p.panelId) };
    }
  }
  return null;
};

// At rest every visible handle: its ::after marker sits inside the header row's vertical range (never
// over the pause note or the table body), the handle sits on a resolved column edge, and no drop
// line (.pn-cd) is left in the wrap.
const restGeo = (page: Page, pid: string) =>
  page.evaluate((id) => {
    const sec = document.querySelector(`#panels section.pn[data-panel="${id}"]`)!;
    const wrap = sec.querySelector('.pn-wrap')!, ch = wrap.querySelector('.ch')!, note = wrap.querySelector('.pn-note'), list = wrap.querySelector('.pn-list')!;
    const chr = ch.getBoundingClientRect(), nr = note ? note.getBoundingClientRect() : null;
    const cs = getComputedStyle(list), edges = [cs.paddingLeft ? parseFloat(cs.paddingLeft) : 0];
    for (const t of cs.gridTemplateColumns.split(' ')) edges.push(edges.at(-1)! + parseFloat(t));
    const lx = list.getBoundingClientRect().left + (edges[0] ?? 0) - parseFloat(cs.paddingLeft);
    const handles = [...wrap.querySelectorAll('.pn-cr')].filter((e) => !(e as HTMLElement).hidden).map((e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e, '::after');
      return { cx: r.x + r.width / 2, onEdge: edges.some((x) => Math.abs(lx + x - (r.x + r.width / 2)) <= 1), top: r.top + parseFloat(s.top), h: parseFloat(s.height) };
    });
    return { chr: { top: chr.top, bottom: chr.bottom }, note: nr ? { top: nr.top, bottom: nr.bottom } : null, handles, cds: wrap.querySelectorAll('.pn-cd').length };
  }, pid);

test('at rest the resize markers stay inside the header row of a paused pipeline, never over the pause note or the rows, the handles sit on column edges, no drop line is left', async ({ page }) => {
  test.skip(!(await pickPaused(page)), 'no paused pipeline with a note in the live data');
  await routeFix(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const t = (await pickPaused(page))!;
  await openLive(page, t.ws.id);
  const sec = page.locator(`#panels section.pn[data-panel="${t.pid}"]`);
  if (await sec.evaluate((e) => e.classList.contains('collapsed'))) await sec.locator('.pn-tog').click();
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1700px'));
  await expect(sec.locator('li.pi').first()).toBeVisible();
  const g = await restGeo(page, t.pid);
  expect(g.handles.length, 'visible handles').toBeGreaterThan(0);
  expect(g.cds, 'drop lines at rest').toBe(0);
  for (const [i, h] of g.handles.entries()) {
    expect(h.onEdge, `handle ${i} sits on a column edge`).toBe(true);
    expect(h.top, `handle ${i} marker starts at the header top`).toBeGreaterThanOrEqual(g.chr.top - 0.5);
    expect(h.top + h.h, `handle ${i} marker ends inside the header row`).toBeLessThanOrEqual(g.chr.bottom + 0.5);
    if (g.note) expect(h.top, `handle ${i} marker starts below the pause note`).toBeGreaterThanOrEqual(g.note.bottom - 0.5);
  }
  await bk.shoot(page, 'pipe-panel-cr-rest', sec);
});
// The live-reported sub-pixel trap: fractional row heights made the exact-fit grip step (the
// no-scrollbar height) a hair short of the true content, and the zone showed a scrollbar over a
// fraction of a pixel of air - the wheel micro-scrolled it. fullH ceils now, so the step the grip
// snaps to covers the content. Viewer-side only: the grip drag stores its height in this ephemeral
// browser context's own storage, discarded with it.
test('the exact-fit grip step holds the whole list with no scrollbar over sub-pixel air', async ({ page }) => {
  test.skip(!(await pick(page)), 'no pipeline with check columns in the live data');
  const t = (await open(page, 890))!;
  await page.setViewportSize({ width: 1800, height: 1500 }); // a tall dock: the room holds the full content, like the dur-align shot
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '890px')); // the resize handler re-applies the remembered box: set the width again after it
  const body = t.sec.locator('.pn-body');
  const f = await body.evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return { full: bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0) + (e as HTMLElement).offsetHeight - e.clientHeight, auto: e.clientHeight };
  });
  if (f.full <= f.auto) { miss('the exact-fit shot', 'the pipeline already fits its zone: no exact-fit step to drag to'); return; }
  const g = (await t.sec.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + Math.ceil(f.full) - f.auto + 12, { steps: 6 }); // past the full height, inside the detent
  const at = await body.evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return { h: e.style.height, over: bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0) - e.clientHeight, sh: e.scrollHeight, ch: e.clientHeight };
  });
  if (at.h !== `${Math.ceil(f.full)}px`) { await page.mouse.up(); miss('the exact-fit shot', 'the dock room caps the drag below the exact-fit step'); return; }
  expect(at.over, 'the exact-fit step covers the true fractional content').toBeLessThanOrEqual(0);
  expect(at.sh <= at.ch, 'no scrollbar at the exact-fit step').toBe(true);
  await page.mouse.up();
  await page.waitForTimeout(400); // the rerender refits the stack
  await bk.shoot(page, 'pipe-panel-exact-fit', t.sec);
});
test.afterAll(() => bk.done());
