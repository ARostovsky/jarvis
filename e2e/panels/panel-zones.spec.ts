import { test, expect, patch, tab, say, uniq, createWs, fakeMetricCollector, metricsUiOn, metricsCleanup, jobsWorkspace, watchRunners, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller } from '../pipeline/panel-support.ts';

// Phase: panel zones. Each section is a zone with its own scroll area; heights snap to whole rows, the stack fits the #panels cap (the log keeps its room), and a fade marks hidden content.
test.afterEach(async ({ page }) => { await archivePolling(page); await metricsCleanup(page); });

const W = 700; // a wide panel, like scripts/panel-shots.spec.ts sets it
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThanOrEqual(4);
};
// The zone of one panel: its body height, the bottom of the last fully visible row, whether it overflows and whether the wrap carries the fade.
const zone = (loc: ReturnType<Page['locator']>, sel: string) => loc.evaluate((el, s) => {
  const body = el.querySelector('.pn-body') as HTMLElement, bt = body.getBoundingClientRect().top;
  const rows = [...body.querySelectorAll(s)].filter((r) => (r as HTMLElement).offsetHeight > 0).map((r) => Math.round(r.getBoundingClientRect().bottom - bt));
  const vis = rows.filter((y) => y <= body.clientHeight + 1);
  return { h: body.clientHeight, last: vis.length ? vis[vis.length - 1] : null, over: body.scrollHeight > body.clientHeight, more: (body.parentElement as HTMLElement).classList.contains('more') };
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

test('every zone ends on a whole row, the fade marks hidden rows, the log keeps its room, the divider lights up', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  const src = fakeMetricCollector();
  await src.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [src.name] })).ok()).toBe(true);
  await metricsUiOn(page, p.ws); // the Metrics panel is off by default: switch it on in the server-side layout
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
  for (const [loc, sel] of [[J, 'li.jr'], [M, '.ms-h, .mt, .grp, .ft'], [P, 'li.jr']] as const) {
    const z = await zone(loc, sel);
    expect(z.last, 'no half row at the bottom of the zone').not.toBe(null);
    expect(Math.abs(z.last! - z.h)).toBeLessThanOrEqual(1);
    expect(z.over).toBe(true); // 12 jobs, 12 metrics and 10 items: every zone caps its rows
    expect(z.more, 'the fade marks rows below the fold').toBe(true);
  }
  expect((await page.locator('#log').boundingBox())!.height).toBeGreaterThanOrEqual(160);
  const body = J.locator('.pn-body');
  await body.evaluate((e: HTMLElement) => { e.scrollTop = e.scrollHeight; });
  await expect.poll(async () => (await zone(J, 'li.jr')).more).toBe(false); // the fade leaves with the last row
  await body.evaluate((e: HTMLElement) => { e.scrollTop = 0; });
  await expect.poll(async () => (await zone(J, 'li.jr')).more).toBe(true);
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
  const room = await page.locator('#panels').evaluate((e) => Math.max(150, e.parentElement!.clientHeight - 380));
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
