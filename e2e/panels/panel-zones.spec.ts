import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, patch, post, tab, say, uniq, tmp, open, createWs, fakeMetricCollector, metricsUiOn, metricsUiOff, metricsCleanup, jobsWorkspace, watchRunners, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller } from '../pipeline/panel-support.ts';

// Phase: panel zones. Each section is a zone with its own scroll area; heights snap to whole rows, the stack fits the #panels cap (the log keeps its room), and the bottom edge stays clean (no overlay, no divider line at rest).
test.afterEach(async ({ page }) => { await archivePolling(page); await metricsCleanup(page); });

const W = 700; // a wide panel, like scripts/shots/panel-shots.spec.ts sets it
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThanOrEqual(4);
};
// The zone of one panel: its body height, the bottom of the last fully visible row and whether it overflows.
const zone = (loc: ReturnType<Page['locator']>, sel: string) => loc.evaluate((el, s) => {
  const body = el.querySelector('.pn-body') as HTMLElement, bt = body.getBoundingClientRect().top;
  const rows = [...body.querySelectorAll(s)].filter((r) => (r as HTMLElement).offsetHeight > 0).map((r) => Math.round(r.getBoundingClientRect().bottom - bt));
  const vis = rows.filter((y) => y <= body.clientHeight + 1);
  return { h: body.clientHeight, last: vis.length ? vis[vis.length - 1] : null, over: body.scrollHeight > body.clientHeight };
}, sel);

const ZONES = `pipeline: zones
version: 2
source: {kind: list, items: [${Array.from({ length: 10 }, (_, i) => `{id: i${i}, title: Item ${i}}`).join(', ')}]}
goal: {done: 10}
pool: 10
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;

test('every zone ends on a whole row, the log keeps its room, the bottom edge is clean, the divider lights up', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws); // load the layout before the page reads it
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  await page.reload(); // the open page keeps its layout config in memory: reload to read the Metrics switch
  await tab(page, p.wsName).click();
  const ids = Array.from({ length: 12 }, (_, i) => `j${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  for (let i = 0; i < 10; i++) expect((await post(page, '/api/crons', { ws: p.ws, cron: `*/${29 + i} * * * *`, prompt: `cron ${i} of the whole-row check` })).ok()).toBe(true);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('zones', ZONES) });
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:zones"]'), C = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await expect(C.locator('li.cr')).toHaveCount(10);
  await panelWidth(page, W);
  for (const [loc, sel] of [[J, 'li.jr'], [M, '.mt, .grp'], [P, 'li.jr'], [C, 'li.cr']] as const) {
    const z = await zone(loc, sel);
    expect(z.last, 'no half row at the bottom of the zone').not.toBe(null);
    expect(Math.abs(z.last! - z.h)).toBeLessThanOrEqual(1);
    expect(z.over).toBe(true); // 12 jobs, 12 metrics and 10 items: every zone caps its rows
  }
  // the bottom edge is clean: no zone paints an overlay over its rows, and the divider carries no
  // line at rest, so a snapped zone bottom reads as the row's own single border
  const clean = await page.locator('#panels').evaluate(() => ({
    wraps: [...document.querySelectorAll('#panels .pn-wrap')].map((w) => { const cs = getComputedStyle(w, '::after'); return `${cs.content}|${cs.backgroundImage}`; }),
    grips: [...document.querySelectorAll('#panels .pn-grip')].map((g) => getComputedStyle(g).borderTopColor),
  }));
  expect(clean.wraps).toHaveLength(4);
  for (const w of clean.wraps) expect(w, 'a zone wrap paints an overlay').toBe('none|none');
  expect(clean.grips).toHaveLength(4);
  for (const g of clean.grips) expect(g, 'the divider shows a line at rest').toBe('rgba(0, 0, 0, 0)');
  expect((await page.locator('#log').boundingBox())!.height).toBeGreaterThanOrEqual(160);
  const grip = J.locator('.pn-grip');
  await grip.hover();
  expect(await grip.evaluate((e) => getComputedStyle(e).borderTopColor)).toBe('rgb(79, 216, 255)');
  expect(await grip.getAttribute('role')).toBe('separator');
  expect(await grip.getAttribute('aria-label')).toBe('Resize Jobs');
});

test('a dragged zone snaps to whole rows, keeps its height per workspace, a double-click resets it', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const ids = Array.from({ length: 12 }, (_, i) => `d${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  const J = page.locator('#panels section.pn[data-panel="jobs"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await panelWidth(page, W);
  const bodyH = () => J.locator('.pn-body').evaluate((e) => e.clientHeight);
  const auto = await bodyH(); // 12 rows, the cap is 8: the auto height already snaps
  const onRow = () => J.locator('.pn-body').evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    return [...e.querySelectorAll('li.jr')].map((r) => Math.round(r.getBoundingClientRect().bottom - bt + e.scrollTop)).includes(e.clientHeight);
  });
  expect(await onRow()).toBe(true);
  const g = (await J.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down(); await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 - 200, { steps: 5 }); await page.mouse.up();
  const set = await bodyH();
  expect(set).toBeLessThan(auto - 100); // 200px up: several rows gone
  expect(await onRow()).toBe(true); // the dragged height is a whole-row height
  const ui = (ws: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.panels.${ws}`);
  expect((await ui(p.ws)).jobs.h).toBe(set);
  await page.reload();
  await tab(page, p.wsName).click();
  await expect(J.locator('li.jr')).toHaveCount(12);
  await panelWidth(page, W); // the width lives on the page, a reload drops it
  await expect.poll(bodyH).toBe(set); // the panel resize reaches the zone through one ResizeObserver tick
  const other = uniq('other');
  await createWs(page, other);
  await tab(page, other).click();
  expect(await ui(other)).toEqual({}); // another workspace keeps its own heights
  await tab(page, p.wsName).click();
  await expect(J.locator('li.jr')).toHaveCount(12);
  await J.locator('.pn-grip').dblclick();
  await expect.poll(bodyH).toBe(auto); // the auto height again
  expect((await ui(p.ws)).jobs.h).toBeUndefined();
});

// The rows-bug invariant, at its smallest gesture: a Metrics divider drag that grows the zone by
// one row must leave the whole stack whole. The fit counts every zone's real frame (the divider, the
// rule above every zone but the first, the stack's own border), so the total it distributes never
// leaves an overflow for flexbox: no zone body renders below its set height and no row is cut
// mid-row at a body's bottom edge.
test('a one-row Metrics growth leaves every zone whole: no shaved body, no row cut at the bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws, { groups: true }); // group headers make the Metrics row grid irregular, like the live data the bug was reported on
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i, group: `g${Math.floor(i / 3)}` })));
  await page.reload();
  await tab(page, p.wsName).click();
  const ids = Array.from({ length: 12 }, (_, i) => `j${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await panelWidth(page, W);
  // every open zone's frame: the set height is the height it really renders at (flexbox shaved
  // nothing) and no row bottom straddles its body's bottom edge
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
  const checkWhole = async (when: string) => { for (const z of await wholeRows()) {
    expect(z.shaved, `${z.id} is shaved by flexbox ${when}: the fit left an overflow`).toBeLessThanOrEqual(0.5);
    expect(z.crossing, `${z.id} has a row cut mid-row ${when}`).toBe(0);
  } };
  // the growth unit of the Metrics zone: the distance to the next row bottom below the current height
  const step = await M.locator('.pn-body').evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    const cands = [...new Set([...e.querySelectorAll('.mt, .grp')].map((r) => Math.round(r.getBoundingClientRect().bottom - bt + e.scrollTop)).filter((y) => y > 0))].sort((a, b) => a - b);
    const h = Math.round(e.getBoundingClientRect().height);
    const next = cands.find((y) => y > h);
    return next ? next - h : 0;
  });
  expect(step, 'the Metrics zone has no row below the fold to grow onto').toBeGreaterThan(0);
  const mH0 = await M.locator('.pn-body').evaluate((e) => e.getBoundingClientRect().height);
  // grow the Metrics zone by one row: the dock room is shorter than that, so the drag stops at the
  // cap, and the whole-row invariant must hold mid-drag too: the cap has to stop on a Metrics row
  // bottom, never on the raw room value, which cut the last tile row mid-tile
  const g = (await M.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + step, { steps: 5 });
  await checkWhole('mid-drag');
  await page.mouse.up();
  await page.waitForTimeout(600); // the rerender refits the stack
  const mH = await M.locator('.pn-body').evaluate((e) => e.getBoundingClientRect().height);
  expect(mH).toBeGreaterThanOrEqual(mH0 - 0.5); // a growth drag never loses rows
  await checkWhole('after the drag');
});

test('a divider drag never leaves the dock: growth caps at the stack room, no zone slides under the chat, the chat scroll holds, and the height survives a data refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws);
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  await page.reload();
  await tab(page, p.wsName).click();
  const ids = Array.from({ length: 12 }, (_, i) => `j${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await panelWidth(page, W);
  for (let i = 0; i < 6; i++) await say(page, p.ws, `line ${i} ${'x'.repeat(120)}`); // a chat long enough to scroll
  const log = page.locator('#log');
  await log.evaluate((e) => { e.scrollTop = 120; });
  const s0 = await log.evaluate((e) => e.scrollTop);
  const room = await page.locator('#panels').evaluate((e) => Math.max(150, e.parentElement!.clientHeight - 330));
  // grow Jobs far past the dock: the drag stops at the stack room
  const g = (await J.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 2500, { steps: 10 });
  const tip = page.locator('.pn-tip');
  await expect(tip).toHaveText(/^\d+ rows$/); // the tooltip counts, never lingers empty
  await page.mouse.up();
  await expect(tip).toHaveCount(0); // cleared on drag end
  const set = await J.locator('.pn-body').evaluate((e) => e.clientHeight);
  expect(set).toBeLessThanOrEqual(room); // the growth stopped at the cap
  // no zone slides under the chat: every section stays inside the stack box, the Metrics head stays on screen
  const inside = await page.locator('#panels').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.children].map((c) => { const r = c.getBoundingClientRect(); return { head: r.top >= box.top - 1 && r.bottom <= box.bottom + 1, all: r.bottom <= box.bottom + 1 }; });
  });
  expect(inside.filter((x) => x.all)).toHaveLength(inside.length); // no overlap, nothing pushed out
  expect(inside.filter((x) => x.head)).toHaveLength(inside.length); // every head reachable
  expect(await M.locator('.pn-h').isVisible()).toBe(true);
  // the chat did not move
  expect(await log.evaluate((e) => e.scrollTop)).toBe(s0);
  // a data refresh keeps the dragged height: new values redraw the zone, the size sticks
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: 100 + i })));
  await expect(M.locator('.mt').first()).toContainText('100', { timeout: 15_000 }); // the refresh landed
  await page.waitForTimeout(2500); // polls on top of the refresh
  await expect.poll(() => J.locator('.pn-body').evaluate((e) => e.clientHeight)).toBe(set); // no snap-back
  expect(await log.evaluate((e) => e.scrollTop)).toBe(s0); // still not moved
});

// The traced collapse chain at its repro: a Metrics zone at its natural two tile rows, a pipeline zone
// under it, the stack over cap. The drag prices the room with the fit's own ledger (the other zones'
// wants, never their live squeezed boxes), so the height the grip grants is the height the release fit
// accepts: whatever the drag stops at sticks at release, the stored height is the painted height, and
// the tooltip's row count is the truth.
test('an over-cap drag sticks at release: the grip grants no room the fit reclaims, the tooltip stays honest', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 672 }); // #panel 600: the cap cannot hold both zones at their auto heights
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws);
  expect((await patch(page, '/api/metric-collectors/ui', { ws: p.ws, ui: { ...(await (await page.request.get(`/api/metric-collectors/ui?ws=${p.ws}`)).json()), graphs: true } })).ok()).toBe(true); // pin the 91px sparkline tier: a fresh workspace seeds its layout from whatever another spec's workspace left newest, and a graphs flip mid-drag re-prices the metrics zone
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true } })), `jarvis.panels.${p.ws}`); // the scenario is the two zones alone
  await page.reload();
  await tab(page, p.wsName).click();
  await caller(page, p.ws)('pipeline_start', { spec: specFile('stick', ZONES.replace('pipeline: zones', 'pipeline: stick')) });
  const M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:stick"]');
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  const shown = (loc: ReturnType<Page['locator']>) => loc.locator('.pn-body').evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    return [...e.querySelectorAll('li.jr')].filter((r) => (r as HTMLElement).offsetHeight > 0 && r.getBoundingClientRect().bottom <= bt + e.clientHeight + 1).length;
  });
  expect(await shown(P), 'the stack is over cap at rest: the fit already squeezed the pipeline zone under its 6-row auto height').toBeLessThan(6);
  const g = (await P.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 220, { steps: 6 }); // well past four rows: the honest room decides where it stops
  const tip = page.locator('.pn-tip');
  const said = Number.parseInt((await tip.textContent()) ?? '', 10); // the rows the tooltip promises
  const atDrag = await P.locator('.pn-body').evaluate((e) => parseFloat(e.style.height)); // the grant: while the stack sits over cap mid-drag the paint is a flexbox squeeze of it, never the granted height
  await page.mouse.up();
  await page.waitForTimeout(600); // the rerender refits the stack
  const painted = await P.locator('.pn-body').evaluate((e) => e.clientHeight);
  expect(Math.abs(painted - atDrag), 'no snap-back: the release fit reclaims nothing the grip granted').toBeLessThanOrEqual(1);
  expect(await shown(P)).toBe(said); // the tooltip told the truth: the promised rows are the painted rows
  const ui = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.panels.${p.ws}`);
  expect(ui['pipeline:stick'].h).toBe(painted); // the stored height is the painted height
  const log = (await page.locator('#log').boundingBox())!; // the log's reserve held through it all
  expect(log.height).toBeGreaterThanOrEqual(160);
});

// The window shrinks: the deficit is shared by the zones with room above their two-row floor (never one
// zone eating it all down to the floor), every zone stays whole, the stack never scrolls, and the stored
// heights are reconciled to what is painted - a saved size never claims room the window took away.
test('a window shrink spreads the deficit across the zones with room, and the stored heights follow what is painted', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 }); // #panel 828: two stored 200px zones fit under the cap
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws);
  expect((await patch(page, '/api/metric-collectors/ui', { ws: p.ws, ui: { ...(await (await page.request.get(`/api/metric-collectors/ui?ws=${p.ws}`)).json()), graphs: true } })).ok()).toBe(true); // pin the 91px sparkline tier: the seeded layout is whatever another spec left newest, and the stored 200px heights and the row counts below read on the tile tier
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true }, metrics: { h: 200 }, 'pipeline:shrink': { h: 200 } })), `jarvis.panels.${p.ws}`);
  await page.reload();
  await tab(page, p.wsName).click();
  await caller(page, p.ws)('pipeline_start', { spec: specFile('shrink', ZONES.replace('pipeline: zones', 'pipeline: shrink')) });
  const M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:shrink"]');
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  const state = () => page.locator('#panels').evaluate(() => [...document.getElementById('panels')!.children].map((el) => {
    const section = el as HTMLElement;
    const body = el.querySelector('.pn-body') as HTMLElement, bt = body.getBoundingClientRect().top;
    const sel = section.dataset.panel === 'metrics' ? '.mt, .grp' : 'li.jr, li.pi';
    const rows = [...body.querySelectorAll(sel)].filter((r) => (r as HTMLElement).offsetHeight > 0).map((r) => Math.round(r.getBoundingClientRect().bottom - bt));
    const vis = rows.filter((y) => y <= body.clientHeight + 1);
    return { id: section.dataset.panel, h: body.clientHeight, rows: vis.length, whole: vis.length === 0 || Math.abs(vis[vis.length - 1] - body.clientHeight) <= 1 };
  }));
  const before = await state();
  expect(before).toHaveLength(2); // the metrics zone and the pipeline zone, the Jobs zone hidden
  for (const z of before) { expect(z.rows).toBeGreaterThanOrEqual(2); expect(z.whole).toBe(true); }
  await page.setViewportSize({ width: 1400, height: 672 }); // the window and the panel shrink with it
  await page.waitForTimeout(600); // the ResizeObserver refits, the fit distributes, the reconcile persists
  const after = await state();
  for (const z of after) {
    expect(z.rows, `${z.id}: the two-row floor holds, no zone drops under it while another keeps room`).toBeGreaterThanOrEqual(2);
    expect(z.whole, `${z.id}: the shrunken zone still ends on a whole row`).toBe(true);
  }
  const of = (list: { id: string | undefined; h: number; rows: number; whole: boolean }[], id: string) => list.find((z) => z.id === id)!;
  for (const id of ['metrics', 'pipeline:shrink']) {
    expect(of(after, id).h, `${id}: the zone shared the deficit, it did not keep its full stored height`).toBeLessThan(of(before, id).h);
  }
  expect(await page.locator('#panels').evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true); // the stack never scrolls
  const ui = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.panels.${p.ws}`);
  for (const id of ['metrics', 'pipeline:shrink']) expect(ui[id].h, `${id}: the stored height is the painted height`).toBe(of(after, id).h);
  const log = (await page.locator('#log').boundingBox())!;
  expect(log.height).toBeGreaterThanOrEqual(160); // the log's floor held through the shrink
});

// The shrink deeper than the floors: when even the one-row floors price past the cap, the fit used to
// hand the leftover to flexbox, which shaved every body below its floor - rows cut mid-row at the
// bottom edge (the live report: a short panel cut the crons rows in half). The third pass now folds
// whole zones to their heads from the bottom up until the stack fits: a zone either shows whole rows
// or only its head, no row is ever cut, every head stays reachable and the stack never scrolls.
test('a shrink deeper than the one-row floors folds zones to their heads, never cuts a row mid-row', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const notes = tmp('deepnotes');
  const p = await jobsWorkspace(page, {}, { notes });
  const ids = Array.from({ length: 12 }, (_, i) => `d${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  writeFileSync(join(notes, 'workspaces', p.ws, 'open-items.md'), ['- [ ] 01-02-2026 open item one', '- [ ] 01-02-2026 open item two', '- [ ] 01-02-2026 open item three', ''].join('\n'));
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws);
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  for (let i = 0; i < 10; i++) expect((await post(page, '/api/crons', { ws: p.ws, cron: `*/${29 + i} * * * *`, prompt: `cron ${i} of the deep fold` })).ok()).toBe(true);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('deep', ZONES.replace('pipeline: zones', 'pipeline: deep')) });
  await page.reload();
  await tab(page, p.wsName).click();
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:deep"]'), C = page.locator('#panels section.pn[data-panel="crons"]'), O = page.locator('#panels section.pn[data-panel="open-items"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await expect(C.locator('li.cr')).toHaveCount(10);
  await expect(O.locator('.ci')).toHaveCount(3);
  await panelWidth(page, W);
  // every open zone: no flexbox shave of its set height, no row straddling its body's bottom edge
  const whole = () => page.locator('#panels').evaluate(() => {
    const out = [] as any[];
    for (const el of [...document.getElementById('panels')!.children] as HTMLElement[]) {
      if (el.classList.contains('collapsed')) continue;
      const body = el.querySelector('.pn-body') as HTMLElement, bt = body.getBoundingClientRect().top, bb = body.getBoundingClientRect().bottom;
      const rows = [...body.querySelectorAll('.mt, .grp, li.jr, li.pi, li.cr, .ci')].filter((r) => (r as HTMLElement).offsetHeight > 0)
        .map((r) => ({ t: r.getBoundingClientRect().top, b: r.getBoundingClientRect().bottom }));
      out.push({ id: el.dataset.panel, shown: rows.filter((r) => r.b <= bb + 1).length, shaved: body.style.height ? +(parseFloat(body.style.height) - (bb - bt)).toFixed(1) : 0, crossing: rows.filter((r) => r.b > bb + 0.6 && r.t < bb - 0.6).length });
    }
    return out;
  });
  const checkWhole = async (when: string) => { for (const z of await whole()) {
    expect(z.shaved, `${z.id} is shaved by flexbox ${when}: the fit left an overflow`).toBeLessThanOrEqual(0.5);
    expect(z.crossing, `${z.id} has a row cut mid-row ${when}`).toBe(0);
  } };
  await checkWhole('at the natural height');
  for (const h of [760, 700, 640, 620]) {
    await page.setViewportSize({ width: 1400, height: h });
    await page.waitForTimeout(700); // the ResizeObserver refits, the fold lands with the fit
    await checkWhole(`at the window height ${h}`);
  }
  const deep = await whole();
  expect(deep.some((z: any) => z.shown === 0), 'the deepest shrink folded whole zones to their heads, not every body into a sliver').toBe(true);
  const stack = await page.locator('#panels').evaluate((el) => ({ over: el.scrollHeight - el.clientHeight, heads: [...el.children].every((c) => (c as HTMLElement).getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1) }));
  expect(stack.over, 'the stack never scrolls: the fold absorbed the deficit').toBeLessThanOrEqual(1);
  expect(stack.heads, 'every head stays reachable through the fold').toBe(true);
  expect((await page.locator('#log').boundingBox())!.height).toBeGreaterThanOrEqual(160); // the log's floor held through it all
});

// The max-rows snap and the soft detent: the drag's ladder ends at the full-content height (every
// row visible, no scrollbar), a point the row bottoms alone never reach (the list's bottom padding
// ends past them), so hitting it today meant hunting pixels in the free room above the last row.
// Pulling past it now holds the snap through a careless overshoot and grows again only after the
// extra travel, and the stored height keeps the exact no-scrollbar point through a reload.
test('a drag lands exactly on the full-content height with no scrollbar, and a detent holds it through an overshoot', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  // hide Jobs once for this page (never an init script: it would stomp the stored h the drag writes) and the Metrics stub through its own config (panelHidden reads metricsUi, not this pref): the pipeline zone alone, the room holds its full content and the detent
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true } })), `jarvis.panels.${p.ws}`);
  await metricsUiOff(page, p.ws);
  await page.reload();
  await tab(page, p.wsName).click();
  await caller(page, p.ws)('pipeline_start', { spec: specFile('detent', ZONES.replace('pipeline: zones', 'pipeline: detent')) });
  const P = page.locator('#panels section.pn[data-panel="pipeline:detent"]'), body = P.locator('.pn-body');
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  expect(await P.locator('ul.pi-list').evaluate((e) => getComputedStyle(e).paddingBottom)).toBe('4px'); // the strip of air under the last row
  const full = await body.evaluate((e) => { // the no-scrollbar height: the deepest child's bottom plus the body's own bottom padding
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return Math.ceil(bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0));
  });
  const auto = await body.evaluate((e) => e.clientHeight);
  expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // 10 rows over the 6-row cap: the scrollbar marks the fold
  expect(full).toBeGreaterThan(auto);
  const grip = () => P.locator('.pn-grip').boundingBox();
  const pull = async (dy: number) => {
    const g = (await grip())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + dy, { steps: 6 });
  };
  await pull(full - auto + 12); // past the full-content height, inside the detent
  expect(await body.evaluate((e) => e.style.height)).toBe(`${full}px`); // the exact no-scrollbar height, not hunted pixels
  expect(await body.evaluate((e) => e.scrollHeight === e.clientHeight)).toBe(true); // no scrollbar at the max: the snap is exact, no +1 slack
  await expect(page.locator('.pn-tip')).toHaveText('10 rows'); // the tooltip counts the rows it really shows
  await page.mouse.up();
  await page.waitForTimeout(400); // the rerender refits the stack
  expect(await body.evaluate((e) => e.clientHeight)).toBe(full); // the grant sticks
  const ui = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.panels.${p.ws}`);
  expect(ui['pipeline:detent'].h).toBe(full); // the stored height is the no-scrollbar height
  await page.reload();
  await tab(page, p.wsName).click();
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W); // the width lives on the page, a reload drops it
  await expect.poll(() => body.evaluate((e) => e.clientHeight)).toBe(full); // the stored step survives the reload
  expect(await body.evaluate((e) => e.scrollHeight === e.clientHeight)).toBe(true); // still no scrollbar: the lineage keeps the exact step
  await pull(16); // inside the detent again: the snap holds through the overshoot
  expect(await body.evaluate((e) => e.clientHeight)).toBe(full);
  await page.mouse.up();
  await pull(100); // a deliberate pull: past the detent the drag grows the zone again
  expect(await body.evaluate((e) => e.clientHeight)).toBe(full + 68); // 100px of travel minus the 32px detent
  await page.mouse.up();
  await page.waitForTimeout(400); // the rerender stores the beyond-content height
  expect(await body.evaluate((e) => e.clientHeight)).toBe(full + 68); // the extra room sticks
  await P.locator('.pn-grip').dblclick();
  await expect.poll(() => body.evaluate((e) => e.clientHeight)).toBe(auto); // the double-click reset returns the capped auto height
  expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true); // the fold marker is back
});

// The live-reported sub-pixel trap: fractional row heights (the live dock: 24.8984375px rows) make
// the true full-content height fractional too, and fullH rounding it DOWN granted an exact-fit step
// a hair under the content: the zone showed a scrollbar over 0.49px of pure air and the wheel
// micro-scrolled it. fullH ceils now, so the exact-fit step always covers the true content. A
// stale stored height from the rounding era (the round-down value, a hair under the new step) needs
// no user action either: the render-time ladder re-prices it down to the last whole-row step - an
// honest fold with a real row below, never air - and the next window shrink's reconcile persists
// what is painted, so the saved size never rides the stale value back in.
test('a fractional-content zone snaps its exact-fit step over the true height: no scrollbar over sub-pixel air, and a stale stored height re-prices itself', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true } })), `jarvis.panels.${p.ws}`);
  await metricsUiOff(page, p.ws);
  await page.reload();
  await tab(page, p.wsName).click();
  await caller(page, p.ws)('pipeline_start', { spec: specFile('frac', ZONES.replace('pipeline: zones', 'pipeline: frac')) });
  const P = page.locator('#panels section.pn[data-panel="pipeline:frac"]'), body = P.locator('.pn-body');
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  // The app's own full-content height, fractional: the deepest child's bottom plus the body's own
  // bottom padding plus the horizontal scrollbar a wide grid carries.
  const fullOf = () => body.evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0) + (e as HTMLElement).offsetHeight - e.clientHeight;
  });
  // Force the live dock's fractional geometry deterministically: nudge the list's own bottom padding
  // so the true full height lands at a .25px fraction - a value Math.round rounds DOWN (the reported
  // bug) and only Math.ceil covers. A stylesheet rule, not an inline style: a poll re-render rebuilds
  // the list and would drop an inline one.
  const pad0 = await body.evaluate((e) => parseFloat(getComputedStyle((e.querySelector('ul.pi-list') as HTMLElement)).paddingBottom));
  const delta = (0.25 - ((await fullOf()) % 1) + 1) % 1;
  const fracCss = `#panels .pn[data-panel="pipeline:frac"] ul.pi-list { padding-bottom: ${pad0 + delta}px }`;
  await page.addStyleTag({ content: fracCss });
  // the rule must survive the reload below, where the stale stored height meets the boot render: an
  // init script re-injects it on every load, so the fractional geometry is there when zoneH re-prices
  await page.addInitScript((css) => { const add = () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); }; if (document.head) add(); else document.addEventListener('DOMContentLoaded', add); }, fracCss); // an init script runs before the document has any element: the rule lands at DOMContentLoaded, still before the app renders
  const fullTrue = await fullOf();
  expect(fullTrue % 1, 'the forced fraction really rounds down: the old code would grant a hair less than the content').toBeGreaterThan(0.1);
  expect(fullTrue % 1).toBeLessThan(0.5);
  const full = Math.ceil(fullTrue);
  const auto = await body.evaluate((e) => e.clientHeight);
  expect(full).toBeGreaterThan(auto); // 10 rows over the 6-row cap: the drag grows the zone to the fit
  // the content overflow of the painted zone: never a sub-pixel sliver of air, either the content
  // fits or a real amount (a whole row) sits below
  const overOf = () => body.evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return { over: bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0) - e.clientHeight, sh: e.scrollHeight, ch: e.clientHeight };
  });
  const g = (await P.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + full - auto + 12, { steps: 6 }); // past the full height, inside the detent
  expect(await body.evaluate((e) => e.style.height)).toBe(`${full}px`); // the exact-fit step covers the fractional content
  const fit = await overOf();
  expect(fit.over, 'the granted height holds the true fractional content bottom').toBeLessThanOrEqual(0);
  expect(fit.sh <= fit.ch, 'scrollHeight <= clientHeight: no scrollbar at the exact-fit step').toBe(true);
  await expect(page.locator('.pn-tip')).toHaveText('10 rows');
  await page.mouse.up();
  await page.waitForTimeout(400); // the rerender refits the stack
  expect(await body.evaluate((e) => e.clientHeight)).toBe(full); // the grant sticks
  const ui = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.panels.${p.ws}`);
  expect((await ui())['pipeline:frac'].h).toBe(full); // the stored height updates to the exact-fit step
  // The stale pref of the rounding era: the round-down value, a hair under the new step. No user
  // action may be needed: the next render re-prices it on the ladder.
  await page.evaluate(({ k, v }) => { const o = JSON.parse(localStorage.getItem(k) ?? '{}'); o['pipeline:frac'] = { h: v }; localStorage.setItem(k, JSON.stringify(o)); }, { k: `jarvis.panels.${p.ws}`, v: full - 1 });
  await page.reload();
  await tab(page, p.wsName).click();
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W); // the width lives on the page, a reload drops it; the fraction rule comes back through the init script
  const healed = await body.evaluate((e) => {
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    const over = bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0) - e.clientHeight;
    const rows = [...e.querySelectorAll('li.jr')].filter((r) => (r as HTMLElement).offsetHeight > 0).map((r) => Math.round(r.getBoundingClientRect().bottom - bt + e.scrollTop));
    return { h: e.clientHeight, over, whole: rows.some((y) => Math.abs(y - e.clientHeight) <= 1) };
  });
  expect(healed.over <= 0 || healed.over >= 1, 'no scrollbar over sub-pixel air: the zone fits its content or folds a real row below').toBe(true);
  expect(healed.h, 'the render re-priced the stale step down the ladder, it never painted the round-down value').toBeLessThan(full);
  expect(healed.whole, 'the healed zone still ends on a whole row').toBe(true);
  // the window shrink runs the reconcile: the stored height follows what is painted, the stale value
  // never rides a reload back in
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.waitForTimeout(600); // the ResizeObserver refits, the reconcile persists
  const painted = await body.evaluate((e) => e.clientHeight);
  const stored = (await ui())['pipeline:frac'].h;
  expect(stored).toBeLessThan(full); // the stale round-down is gone from the store
  expect(stored).toBeLessThanOrEqual(painted); // the saved size never claims room the paint did not get
  const after = await overOf();
  expect(after.over <= 0 || after.over >= 1, 'still no sub-pixel air after the reconcile').toBe(true);
});

// The full-content snap of a grid that scrolls sideways: the wide layout keeps the content-locked
// columns, so a narrow dock carries a horizontal scrollbar whose height eats the same room the snap
// must grant - without accounting it the exact no-scrollbar step still scrolled a few pixels (the
// user's live dock: a 931px grid in a 638px zone). The snap adds the horizontal bar's height to the
// full-content height, so the last step is scrollbar-free in the vertical axis while the grid keeps
// its sideways scroll.
test('the full-content snap is vertically scrollbar-free while the wide grid scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  // hide Jobs once for this page and the Metrics stub through its own config: the pipeline zone alone
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true } })), `jarvis.panels.${p.ws}`);
  await metricsUiOff(page, p.ws);
  await page.reload();
  await tab(page, p.wsName).click();
  const ids = Array.from({ length: 10 }, (_, i) => `i${i}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', fields: { ready: '3/3', zone: 'eu-central-1a2b3c4d5e6f7-zone', wave: 'blue-green' } });
  const yaml = `pipeline: hbar
version: 2
source: {kind: list, items: [${ids.map((id) => `{id: ${id}, title: Item ${id}}`).join(', ')}]}
goal: {done: 10}
pool: 10
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
checks:
  deploy:
    source: ${p.name}
    id: "{{item.id}}"
    columns:
      - {key: ready, label: Replicas, field: fields.ready}
      - {key: zone, label: Availability zone, field: fields.zone}
      - {key: wave, label: Rollout wave, field: fields.wave}
`;
  await caller(page, p.ws)('pipeline_start', { spec: specFile('hbar', yaml) });
  await watchRunners(page, p.ws, p.name, ids);
  const P = page.locator('#panels section.pn[data-panel="pipeline:hbar"]'), body = P.locator('.pn-body');
  await expect(P.locator('li.jr')).toHaveCount(10);
  await expect(P.locator('[data-ck="c-deploy-zone"]').first()).toHaveText('eu-central-1a2b3c4d5e6f7-zone');
  await panelWidth(page, 650); // a wide-layout dock the check columns do not fit: the grid scrolls sideways
  expect(await body.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // the sideways scroll is real
  const full = await body.evaluate((e: HTMLElement) => { // the app's own full-content height: the deepest child's bottom plus the body's bottom padding plus the horizontal scrollbar's height
    const bt = e.getBoundingClientRect().top;
    let bottom = 0;
    for (const c of e.children) bottom = Math.max(bottom, c.getBoundingClientRect().bottom - bt + e.scrollTop);
    return Math.ceil(bottom + (parseFloat(getComputedStyle(e).paddingBottom) || 0)) + e.offsetHeight - e.clientHeight;
  });
  const auto = await body.evaluate((e) => e.clientHeight);
  const g = (await P.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + full - auto + 12, { steps: 6 }); // past the full-content height, inside the detent
  expect(await body.evaluate((e) => e.style.height)).toBe(`${full}px`); // the exact no-scrollbar height
  expect(await body.evaluate((e) => e.scrollHeight === e.clientHeight)).toBe(true); // no vertical scrollbar at the snap
  expect(await body.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // the grid still scrolls sideways
  await page.mouse.up();
});

// The fit ladder: with no stored heights the release fit priced a zone's shrink on the raw row
// bottoms, so a stack a few pixels over its cap granted a zone its last row's own bottom - every
// row visible, but the row's margin and the list's bottom air still scrolled below, the residual
// scrollbar a live dock showed (the same lying step the drag ladder lost earlier). The fit, its
// floor and the cap now price and snap on the same full-content ladder the drag and the stored
// heights use, so a granted height either shows a whole row less (an honest fold: rows really sit
// below) or the full content with nothing to scroll, and reconcileZones persists the snapped paint.
// The reported shape: no stored heights, a stack a few pixels over its cap at boot.
test('a stack deficit grants no zone its last row bottom with air still scrolling below', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  // A checklist of exactly two rows (its whole content IS the two-row floor: the fit can never
  // squeeze it into a lying one-row-plus-air step) and a five-row pipeline under its six-row cap.
  const notes = tmp('fitnotes'), name = uniq('fit');
  const ws = await createWs(page, name, { notes });
  writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), ['- [ ] 01-02-2026 open item one', '- [ ] 01-02-2026 open item two', ''].join('\n'));
  await page.goto('/'); // the prefs live on the app origin, not the blank page
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ jobs: { hidden: true } })), `jarvis.panels.${ws}`);
  await metricsUiOff(page, ws);
  await caller(page, ws)('pipeline_start', { spec: specFile('fit', `pipeline: fit
version: 2
source: {kind: list, items: [${Array.from({ length: 5 }, (_, i) => `{id: i${i}, title: Item ${i}}`).join(', ')}]}
goal: {done: 5}
pool: 5
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`) });
  await open(page, name);
  const C = page.locator('#panels section.pn[data-panel="open-items"]'), P = page.locator('#panels section.pn[data-panel="pipeline:fit"]');
  await expect(C.locator('.ci')).toHaveCount(2);
  await expect(P.locator('li.jr')).toHaveCount(5);
  await panelWidth(page, W);
  // Engineer the live dock's state: the stack cap a few pixels under the natural total, then a
  // reload so the fit runs at boot with no stored heights (the boot path is the reported one; the
  // resize path alone would also reconcile, which no stored height exists for yet).
  const capOf = () => page.evaluate(() => { const stack = document.querySelector('#panels') as HTMLElement; const cs = getComputedStyle(stack); return Math.max(150, (stack.parentElement as HTMLElement).clientHeight - 330 - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0)); });
  const total = await page.evaluate(() => [...document.querySelectorAll('#panels section.pn')].reduce((a, el) => a + (el as HTMLElement).getBoundingClientRect().height + (parseFloat(getComputedStyle(el as HTMLElement).borderTopWidth) || 0), 0));
  await page.setViewportSize({ width: 1400, height: Math.round(900 - ((await capOf()) - (total - 4))) }); // the cap lands 4px under the natural total
  await expect.poll(capOf).toBeLessThan(total - 1); // the deficit is real
  await page.reload();
  await open(page, name);
  await expect(P.locator('li.jr')).toHaveCount(5);
  await panelWidth(page, W);
  // The invariant the old fit broke: no zone scrolls while its whole content fits the granted
  // height. The granted height is a whole row less (rows really below: an honest fold marker) or
  // the full-content step (nothing to scroll); the bare last row bottom is gone from every path.
  const zones = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#panels section.pn')].map((el) => {
    const body = el.querySelector<HTMLElement>('.pn-body')!;
    const rows = [...body.querySelectorAll('li.jr, .ci, li.cr, .mt')].filter((r) => (r as HTMLElement).offsetHeight > 0);
    const bt = body.getBoundingClientRect().top;
    return { id: el.dataset.panel, h: body.clientHeight, sh: body.scrollHeight, last: rows.length ? Math.max(...rows.map((r) => r.getBoundingClientRect().bottom - bt)) : null, n: rows.length };
  }));
  expect(zones).toHaveLength(2);
  for (const z of zones) {
    if (z.last != null && z.last <= z.h + 1) expect(z.sh, `${z.id}: its whole content fits the granted height, nothing may scroll`).toBe(z.h);
  }
  const check = zones.find((z) => z.id === 'open-items')!;
  expect(check.sh).toBe(check.h); // the two-row checklist keeps its whole content: the floor is the full-content step, not the bare row bottom
});
// A stored strip order (panel-order.json, the reorder drag of panel-order.spec.ts) permutes the zones; the height
// system must hold over the permutation: the snap ladder of each zone, the stack fit across the new DOM order, the
// growth cap against the dock room and the pinned chat all read the live boxes, never positions.
test('a reordered strip keeps the zone system: whole rows, the stack cap and the divider all hold over the permutation', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws);
  src.set(Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `Metric ${i}`, value: i })));
  expect((await patch(page, '/api/panels/ui', { ws: p.ws, order: ['metrics', 'jobs'] })).ok()).toBe(true); // Metrics above Jobs, the pipeline the store never saw lands at the end
  await page.reload();
  await tab(page, p.wsName).click();
  const ids = Array.from({ length: 12 }, (_, i) => `j${String(i).padStart(2, '0')}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ids);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('reord', ZONES.replace('pipeline: zones', 'pipeline: reord')) });
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:reord"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  expect(await page.locator('#panels section.pn').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.panel))).toEqual(['metrics', 'jobs', 'pipeline:reord']);
  const whole = async () => {
    for (const [loc, sel] of [[J, 'li.jr'], [M, '.mt, .grp'], [P, 'li.jr']] as const) {
      const z = await zone(loc, sel);
      expect(z.last, 'no half row at the bottom of the zone').not.toBe(null);
      expect(Math.abs(z.last! - z.h)).toBeLessThanOrEqual(1);
    }
  };
  await whole();
  // the growth drag of the middle zone still caps at the dock room over the new order, and the chat holds
  for (let i = 0; i < 6; i++) await say(page, p.ws, `line ${i} ${'x'.repeat(120)}`); // a chat long enough to scroll
  const log = page.locator('#log');
  await log.evaluate((e) => { e.scrollTop = 120; });
  const room = await page.locator('#panels').evaluate((e) => Math.max(150, e.parentElement!.clientHeight - 330));
  const g = (await J.locator('.pn-grip').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 2500, { steps: 10 });
  await page.mouse.up();
  expect(await J.locator('.pn-body').evaluate((e) => e.clientHeight)).toBeLessThanOrEqual(room);
  expect(await log.evaluate((e) => e.scrollTop)).toBe(120);
  await whole(); // the release fit left every zone on whole rows over the reordered stack
  const inside = await page.locator('#panels').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.children].map((c) => c.getBoundingClientRect().bottom <= box.bottom + 1);
  });
  expect(inside.every(Boolean)).toBe(true); // no zone slides under the chat
});
