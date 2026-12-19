import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, tmp, uniq, say, events, jobsBlock, jobsWorkspace, watchRunners, archivePolling, showAllColumns, type Page } from '../helpers.ts';

// Playwright hides scrollbars by default, which hid this jitter from every test: run with classic scrollbars (and no overlay ones) like a real browser.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar'] } });
test.afterEach(({ page }) => archivePolling(page));

const TIX = `pipeline: tix
version: 2
source: {kind: list, items: [{id: t1, title: One}, {id: t2, title: Two}, {id: t3, title: Three}, {id: t4, title: Four}]}
goal: {done: 4}
pool: 4
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;

// Right edges of everything placed by column: the time cells, the Pipelines title cells, the column handles and (Jobs) the close buttons.
const xs = (page: Page, panel: string) => page.evaluate((sel) => {
  const q = (s: string) => [...document.querySelectorAll(`${sel} ${s}`)].filter((e) => (e as HTMLElement).offsetWidth > 0).map((e) => Math.round(e.getBoundingClientRect().right * 10) / 10);
  return { dur: q('.dur'), title: q('.pi .pt'), handles: q('.pn-cr'), close: q('.jr .x') };
}, `#panels section.pn[data-panel="${panel}"]`);

async function crossesContentHeight(page: Page, panel: string) {
  const P = page.locator(`#panels section.pn[data-panel="${panel}"]`);
  const body = P.locator('.pn-body');
  const overflows = () => body.evaluate((b) => b.scrollHeight > b.clientHeight);
  expect(await overflows()).toBe(false);
  const before = await xs(page, panel);
  expect(before.dur.length + before.title.length).toBeGreaterThan(0);
  expect(before.handles.length).toBeGreaterThan(0);
  const g = (await P.locator('.pn-grip').boundingBox())!, x = g.x + g.width / 2, y = g.y + g.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y - 50, { steps: 5 }); await page.mouse.up();
  await expect.poll(overflows).toBe(true);
  // the scrollbar is a real, classic one here: it takes width from the body
  expect(await body.evaluate((b) => (b as HTMLElement).offsetWidth - b.clientWidth)).toBeGreaterThan(0);
  expect(await xs(page, panel)).toEqual(before);
}

test('a scrollbar appearing in the Jobs panel when it is dragged below its content does not move the columns, handles or close buttons', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  const ids = ['s1', 's2', 's3', 's4'];
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, startedAt: new Date(Date.now() - 600_000).toISOString() });
  await watchRunners(page, p.ws, p.name, ids);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(4);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(jobsBlock(page).locator('.pn-cr:visible').first()).toBeVisible();
  await crossesContentHeight(page, 'jobs');
});

// The at-rest markers of the column handles: their top is the header row's place in the wrap, and a
// header scrolled out of the wrap (the Jobs and pipeline headers are not sticky) hides them, because
// the wrap does not clip and they would paint over the panels above (thin cyan bars over the tiles).
const markersOf = (page: Page, panel: string) => page.evaluate((sel) => {
  const wrap = document.querySelector(sel)!;
  const wt = wrap.getBoundingClientRect().top;
  const ch = wrap.querySelector('.pn-list .ch')!;
  const headTop = Math.round(ch.getBoundingClientRect().top - wt);
  return [...wrap.querySelectorAll('.pn-cr')].filter((e) => !((e as HTMLElement).hidden)).map((e) => ({ top: parseFloat((e as HTMLElement).style.getPropertyValue('--cr-top')), off: e.classList.contains('off'), headTop }));
}, `#panels section.pn[data-panel="${panel}"] .pn-wrap`);

test('scrolling the Jobs list out of the wrap hides the at-rest handle markers instead of painting bars above the panel', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  const ids = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
  for (const id of ids) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, startedAt: new Date(Date.now() - 600_000).toISOString() });
  await watchRunners(page, p.ws, p.name, ids);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(ids.length);
  const body = jobsBlock(page).locator('.pn-body');
  await expect.poll(() => body.evaluate((b) => b.scrollHeight > b.clientHeight)).toBe(true); // the zone caps the body at 8 rows
  const pg = (await page.locator('#pgrip').boundingBox())!; // wide dock: the handles need the 640px layout
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(jobsBlock(page).locator('.pn-cr:visible').first()).toBeVisible();
  // at rest: the marker sits at the header row inside the wrap, nothing is off
  const atRest = await markersOf(page, 'jobs');
  expect(atRest.length).toBeGreaterThan(0);
  for (const m of atRest) { expect(m.headTop).toBeGreaterThan(0); expect(m.top).toBe(m.headTop); expect(m.off).toBe(false); }
  // scrolled: the header leaves the wrap, every marker hides and no negative top is written
  await body.evaluate((b) => { b.scrollTop = b.scrollHeight; });
  await expect.poll(async () => (await markersOf(page, 'jobs')).every((m) => m.off)).toBe(true);
  for (const m of await markersOf(page, 'jobs')) { expect(m.top).toBe(0); expect(m.off).toBe(true); }
  // back up: the markers return where the header row sits
  await body.evaluate((b) => { b.scrollTop = 0; });
  await expect.poll(async () => (await markersOf(page, 'jobs')).every((m) => !m.off)).toBe(true);
  const back = await markersOf(page, 'jobs');
  for (const m of back) { expect(m.top).toBe(m.headTop); expect(m.top).toBeGreaterThan(0); }
});

test('a scrollbar appearing in a Pipelines panel when it is dragged below its content does not move the columns or handles', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  const spec = join(tmp('pipescroll'), 'tix.yaml'); writeFileSync(spec, TIX);
  const mark = uniq('mk');
  await say(page, p.ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec })}`, 'result', `say ${mark}`);
  await expect.poll(() => events(p.ws).some((e) => e.type === 'text' && e.text === mark)).toBe(true);
  const P = page.locator('#panels section.pn[data-panel="pipeline:tix"]');
  await expect(P.locator('li.pi')).toHaveCount(4);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(P.locator('.pn-cr:visible').first()).toBeVisible();
  await crossesContentHeight(page, 'pipeline:tix');
});
