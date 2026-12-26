import { test, expect, patch, tab, say, uniq, createWs, fakeMetricCollector, metricsUiOn, metricsCleanup, jobsWorkspace, watchRunners, archivePolling, type Page } from '../helpers.ts';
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
  await caller(page, p.ws)('pipeline_start', { spec: specFile('zones', ZONES) });
  const J = page.locator('#panels section.pn[data-panel="jobs"]'), M = page.locator('#panels section.pn[data-panel="metrics"]'), P = page.locator('#panels section.pn[data-panel="pipeline:zones"]');
  await expect(J.locator('li.jr')).toHaveCount(12);
  await expect(M.locator('.mt')).toHaveCount(12);
  await expect(P.locator('li.jr')).toHaveCount(10);
  await panelWidth(page, W);
  for (const [loc, sel] of [[J, 'li.jr'], [M, '.mt, .grp'], [P, 'li.jr']] as const) {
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
  expect(clean.wraps).toHaveLength(3);
  for (const w of clean.wraps) expect(w, 'a zone wrap paints an overlay').toBe('none|none');
  expect(clean.grips).toHaveLength(3);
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
