// The extra panels screenshots: the checklist, the Metrics panel edge states, the Jobs panel extras and the
// Pipelines dialog. Not part of `npm run e2e`. Usage:
//   SHOTS_DIR=<folder> E2E_PORT=4754 npm run shots:panels-extra
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run when a png
// is missing or under 2 KB, and writes manifest.json into SHOTS_DIR.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, patch, post, say, uniq, tmp, panelsOf, archivePolling, metricsCleanup, fakeMetricCollector, metricsWorkspace, metricsBlock, metricCard, fakeRunnerSource, jobsWorkspace, jobsBlock, jobRow, watchRunners, onlyRunnerSources, type Page } from '../../e2e/helpers.ts';
import { PORT } from '../../playwright.config.ts';
import { writeServerConfigs } from '../../e2e/runners-config-file.ts';
import { tool, specFile, caller, agentOf, block, line, TIX } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4754 npm run shots:panels-extra');
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const park = (page: Page) => page.mouse.move(1, 1); // the pointer rests outside the panels unless the state is the pointer's own

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
// The pointer parks first, so no png shows a hover or a press the state does not name; the states that hold
// the pointer in place (a hover, a drag mid-flight) pass { hold: true }.
async function shot(page: Page, file: string, loc?: Locator, o: { hold?: boolean } = {}) {
  if (!o.hold) await park(page);
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, file) });
}

// The panel at a given width: set on every try and let a beat pass before measuring, as in ux-shots.spec.ts.
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// A workspace with its own notes folder whose open-items.md holds `lines` (the pattern of e2e/notes/open-items.spec.ts).
async function itemsWorkspace(page: Page, lines: string[]) {
  const notes = tmp('pexnotes'), name = uniq('pex');
  const ws = await createWs(page, name, { notes });
  writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), lines.join('\n') + '\n');
  await open(page, name);
  return { ws, name };
}
const openLine = (text: string, o: { you?: boolean; kind?: ' ' | '~' } = {}) => `- [${o.kind ?? ' '}] 01-02-2026 ${o.you ? '(you) ' : ''}${text}`;
const doneLine = (text: string) => `- [x] ${text} verified 02-02-2026: ran npm test`;

test.afterEach(async ({ page }) => {
  await archivePolling(page);
  await metricsCleanup(page);
  // The pipeline workspaces keep sleep agents in their pool: stop everything, then the archive goes through.
  for (const ws of pipelines.splice(0)) {
    await post(page, '/api/stopall', { ws });
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
});
const pipelines: string[] = [];

// ---- the checklist ----

test('panels-extra-checklist: three items, one for you, one done, one parked', async ({ page }) => {
  const w = await itemsWorkspace(page, [
    openLine('Send the weekly digest to the team', { you: true }),
    openLine('Rotate the API keys of the staging project'),
    openLine('Sketch the v2 dashboard layout', { kind: '~' }),
    doneLine('Archive the old log exports'),
  ]);
  const block = page.locator('#panels section.pn[data-panel="open-items"]');
  await expect(block).toBeVisible();
  await expect(block.locator('.pn-title')).toHaveText('Open items');
  await expect(block.locator('.pn-sum .chip')).toHaveText(['1 for you', '3 open']);
  await expect(block.locator('li.ci')).toHaveCount(4);
  await expect(block.locator('li.ci .you')).toHaveCount(1);
  await expect(block.locator('li.ci').first()).toHaveClass(/st-open/);
  await expect(block.locator('li.ci').first().locator('.txt')).toHaveText('Send the weekly digest to the team');
  await expect(block.locator('li.ci.st-parked')).toHaveCount(1);
  await expect(block.locator('li.ci.st-done')).toHaveCount(1);
  await shot(page, 'panels-extra-checklist.png', block);
});

// A zero-item file removes the panel on the server (openitems.ts drops it when no item is left), so the "0 items"
// chip of the plan cannot be manufactured. The closest real state: every item done, the section folded to its head.
test('panels-extra-checklist-empty: every item done, the folded section with the plain count chip', async ({ page }) => {
  const w = await itemsWorkspace(page, [doneLine('Archive the old log exports')]);
  const block = page.locator('#panels section.pn[data-panel="open-items"]');
  await expect(block).toBeVisible();
  await expect(block.locator('.pn-sum .chip')).toHaveText('1 item');
  await expect(block.locator('li.ci.st-done')).toHaveCount(1); // the done row, folded away under the head
  await expect(block).toHaveClass(/collapsed/);
  await shot(page, 'panels-extra-checklist-empty.png', block);
});

// ---- the Metrics panel ----

test('panels-extra-text-tile-clamp and panels-extra-metrics-popover: the cut text tile and its full-text popover', async ({ page }) => {
  const src = fakeMetricCollector();
  const LONG = 'the queue is growing faster than the workers drain it, which has happened every afternoon this week and needs a bigger pool before the evening peak, and the percentile latencies have started to creep up as well';
  src.set([
    { id: 'reason', label: 'Reason', text: true, value: LONG },
    { id: 'n', label: 'Plain number', value: 3 },
  ]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await metricsWorkspace(page, src);
  await panelWidth(page, 1000);
  const card = metricCard(page, src.name);
  await expect(card).toBeVisible();
  const txt = card.locator('.mt', { hasText: 'the queue is growing' }).locator('.txt');
  await expect.poll(async () => txt.evaluate((e) => e.scrollHeight > e.clientHeight), { timeout: 15_000 }).toBe(true); // the two-line clamp cuts it
  const more = card.getByRole('button', { name: 'More' });
  await expect(more).toBeVisible();
  await shot(page, 'panels-extra-text-tile-clamp.png', card);
  // the popover: the list re-renders on every data change, so a click can be lost: select until the popover follows
  const pop = page.locator('.ms-pop');
  for (let i = 0; i < 5 && !(await pop.isVisible()); i++) {
    await more.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('before the evening peak');
  // the poll rerender that can eat a click (the loop above) can also drop a box between the two reads:
  // keep reading, re-clicking when the popover went, until both boxes land
  type Box = Awaited<ReturnType<Locator['boundingBox']>>;
  let c: Box = null, p: Box = null;
  for (let i = 0; i < 10 && !(c && p); i++) {
    [c, p] = [await card.boundingBox(), await pop.boundingBox()];
    if (c && p) break;
    if (!(await pop.isVisible())) await more.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  expect(c, 'the card box never landed').not.toBeNull();
  expect(p, 'the popover box never landed').not.toBeNull();
  const clip = { x: Math.min(c!.x, p!.x), y: Math.min(c!.y, p!.y), width: Math.max(c!.x + c!.width, p!.x + p!.width) - Math.min(c!.x, p!.x), height: Math.max(c!.y + c!.height, p!.y + p!.height) - Math.min(c!.y, p!.y) };
  await park(page); // the popover closes on a press, not on the pointer leaving
  await page.screenshot({ path: join(dir!, 'panels-extra-metrics-popover.png'), clip });
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

test('panels-extra-sparkline-tooltip: the hovered sparkline shows the tooltip and the guide line', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued jobs', value: 5 }, { id: 'h', label: 'Hit rate', value: 72, unit: '%' }]);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  const sp = card.locator('.mt', { hasText: 'Queued jobs' }).locator('.sp');
  await expect(sp.locator('svg')).toHaveCount(1, { timeout: 15_000 }); // two polls make the history
  await sp.hover();
  const tip = page.locator('.sp-tip'); // fixed on the body since the scroll-clip escape, so scoped to the page, not the plot
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/ at \d\d:\d\d$/);
  await expect(sp.locator('.sp-guide')).toBeVisible();
  // the tip lives outside the card now: the png takes the union of the card and the bubble
  const [c, t] = [await card.boundingBox(), await tip.boundingBox()];
  const clip = { x: Math.min(c!.x, t!.x) - 8, y: Math.min(c!.y, t!.y) - 8, width: Math.max(c!.x + c!.width, t!.x + t!.width) - Math.min(c!.x, t!.x) + 16, height: Math.max(c!.y + c!.height, t!.y + t!.height) - Math.min(c!.y, t!.y) + 16 };
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'panels-extra-sparkline-tooltip.png'), clip });
  await park(page);
  await expect(tip).toHaveCount(0); // the pointer left: the tooltip goes
});

test('panels-extra-graphs-on: the Graphs button pressed, the sparklines show', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued jobs', value: 5 }, { id: 'h', label: 'Hit rate', value: 72, unit: '%' }]);
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  const graphs = blk.getByRole('button', { name: 'Graphs' });
  await expect(graphs).toHaveAttribute('aria-pressed', 'true'); // graphs are on by default
  const toggle = async () => {
    for (let i = 0; i < 5 && (await graphs.getAttribute('aria-pressed')) === 'true'; i++) { await graphs.click().catch(() => {}); await page.waitForTimeout(200); }
    await expect(graphs).toHaveAttribute('aria-pressed', 'false');
  };
  await toggle(); // off: the sparklines go, the axis footer is gone in every state
  await expect(blk.locator('.ft')).toHaveCount(0);
  for (let i = 0; i < 5 && (await graphs.getAttribute('aria-pressed')) === 'false'; i++) { await graphs.click().catch(() => {}); await page.waitForTimeout(200); }
  await expect(graphs).toHaveAttribute('aria-pressed', 'true'); // pressed again: the state the shot shows
  await expect(blk.locator('.ft')).toHaveCount(0);
  await expect(blk.locator('.sp svg')).toHaveCount(2, { timeout: 15_000 });
  await shot(page, 'panels-extra-graphs-on.png', blk);
});

test('panels-extra-groups: two group headers over the rows', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([
    { id: 'q', label: 'Queued jobs', group: 'Load', value: 5 },
    { id: 'h', label: 'Hit rate', group: 'Load', value: 72, unit: '%' },
    { id: 'm', label: 'Misses', group: 'Cache', value: 3 },
    { id: 'n', label: 'Plain number', value: 1 },
  ]);
  await metricsWorkspace(page, src, { groups: true });
  const card = metricCard(page, src.name);
  await expect(card.locator('.grp')).toHaveCount(2, { timeout: 15_000 });
  await expect(card.locator('.grp').first()).toHaveText('Load');
  await expect(card.locator('.grp').nth(1)).toHaveText('Cache');
  await shot(page, 'panels-extra-groups.png', card);
});

test('panels-extra-stale-tag: a stale collector card with the "N min ago" tag', async ({ page }) => {
  test.setTimeout(120_000);
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued jobs', value: 5 }]);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await expect(card).toHaveClass(/\bst-ok\b/, { timeout: 15_000 });
  writeFileSync(join(src.dir, 'manifest.json'), '{ broken'); // the manifest breaks after approval: the poll cannot run at all, the source is stale
  await expect(card).toHaveClass(/\bst-stale\b/, { timeout: 15_000 });
  const ago = card.locator('.ago');
  await expect(ago).toBeVisible();
  await expect(ago).toHaveText(/, (just now|\d+ \w+ ago)$/); // the tag is there; its age grows without a new poll
  // the 30 s refresher and the rerender keep it current: wait for the "N min ago" form (about a minute of wall time)
  await expect.poll(async () => (await ago.textContent().catch(() => '')) ?? '', { timeout: 90_000 }).toMatch(/, \d+ min ago$/);
  await expect(card.locator('.ms-tag')).toHaveAttribute('title', /Showing last values/);
  await shot(page, 'panels-extra-stale-tag.png', card);
});

test('panels-extra-metrics-narrow-sum: a 500px panel, one "N issues" chip in the head', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'w1', label: 'Warn one', value: 5, state: 'warn' }, { id: 'ok1', label: 'Fine one', value: 1 }]);
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(metricCard(page, src.name).locator('.mt')).toHaveCount(2, { timeout: 15_000 });
  await panelWidth(page, 500);
  const one = blk.locator('.pn-sum .pn-sum-1');
  await expect(one).toBeVisible();
  await expect(one).toHaveText('1 issue');
  await expect(one).toHaveClass(/warn/);
  const head = blk.locator('.pn-h');
  expect((await head.boundingBox())!.height).toBeLessThanOrEqual(40); // one header row, no wrap
  await shot(page, 'panels-extra-metrics-narrow-sum.png', head);
});

test('panels-extra-metrics-620-list: a 620px panel keeps the list layout and drops the axis footer', async ({ page }) => {
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued jobs', value: 5 }, { id: 'h', label: 'Hit rate', value: 72, unit: '%' }]);
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page);
  await expect(metricCard(page, src.name).locator('.sp svg')).toHaveCount(2, { timeout: 15_000 }); // both metrics have their history
  await panelWidth(page, 1000);
  await expect.poll(async () => metricCard(page, src.name).evaluate((e) => getComputedStyle(e).display)).toBe('grid'); // above the breakpoint: tiles
  await expect(blk.locator('.ms .ft')).toHaveCount(0); // the time axis is gone, in tile mode too
  await panelWidth(page, 620);
  await expect.poll(async () => metricCard(page, src.name).evaluate((e) => getComputedStyle(e).display)).toBe('block'); // below 640: the list
  await expect(blk.locator('.ms .ft')).toHaveCount(0); // the list drops the axis footer as well
  await expect(blk.locator('.ms .ms-tag')).toBeVisible(); // the identity tag carries the name in the list too
  await shot(page, 'panels-extra-metrics-620-list.png', blk);
});

// ---- the Jobs panel ----

const scoped = async (page: Page, names: () => string[]) => { await onlyRunnerSources(page, names); await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources()); };
const jfPop = (page: Page) => page.locator('.jf-pop');

test('panels-extra-jobs-filtered-empty: the filter names a runner with no rows', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('a1', { state: 'running', label: 'Job one' });
  a.set('a2', { state: 'running', label: 'Job two' });
  await watchRunners(page, a.ws, a.name, ['a1', 'a2']);
  await scoped(page, () => [a.name, b.name]);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(2, { timeout: 15_000 });
  const empty = jobsBlock(page).locator('.pn-empty');
  for (let i = 0; i < 5 && !(await empty.textContent().catch(() => '') ?? '').includes(b.name); i++) {
    if (!(await jfPop(page).isVisible())) await jobsBlock(page).locator('button.jf').click().catch(() => {});
    await jfPop(page).locator('.jf-it', { hasText: b.name }).click().catch(() => {});
    await page.waitForTimeout(300);
  }
  await expect(empty).toHaveText(`No jobs from ${b.name} yet.`);
  await expect(jfPop(page)).toBeHidden();
  await shot(page, 'panels-extra-jobs-filtered-empty.png', jobsBlock(page));
});

test('panels-extra-jobs-drag: the drop marker on the row under the pointer', async ({ page }) => {
  const a = await jobsWorkspace(page);
  a.set('a1', { state: 'running', label: 'Job one' });
  a.set('a2', { state: 'running', label: 'Job two' });
  await watchRunners(page, a.ws, a.name, ['a1', 'a2']);
  await scoped(page, () => [a.name]);
  const [r1, r2] = [jobRow(page, a.name, 'a1'), jobRow(page, a.name, 'a2')];
  await expect(r1).toBeVisible({ timeout: 15_000 });
  await expect(r2).toBeVisible();
  const [src, dst] = [(await r2.boundingBox())!, (await r1.boundingBox())!];
  await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
  await page.mouse.down();
  await page.mouse.move(src.x + src.width / 2 - 5, src.y + src.height / 2, { steps: 3 }); // the drag starts
  await page.mouse.move(dst.x + dst.width / 2, dst.y + 4, { steps: 10 }); // the top half of the first row: drop before it
  // the list rebuilds on every poll refresh, which clears the marker: keep the drag alive and re-hover until it sticks
  await expect.poll(async () => {
    await page.mouse.move(dst.x + dst.width / 2, dst.y + 4, { steps: 2 });
    return (await r1.getAttribute('class')) ?? '';
  }, { timeout: 15_000 }).toMatch(/drop-before/);
  await shot(page, 'panels-extra-jobs-drag.png', jobsBlock(page), { hold: true }); // the drag is the state: the pointer stays on the row
  await page.mouse.up();
  await page.mouse.move(1, 1);
});

// ---- the pipeline panel ----

const itemSpec = (pid: string, items: string, prompt = 'say working on {{item.id}}', pool = 4) => `pipeline: ${pid}
version: 2
source: {kind: list, items: [${items}]}
goal: {done: all}
pool: ${pool}
start: a
steps:
  a:
    agent: {name: ${pid}w, role: coder}
    workdir: none
    prompt: ${prompt}
    on: {verified: done, partial: a, failed: escalate}
`;

test('panels-extra-pipeline-single: one item, no blank rows', async ({ page }) => {
  const name = uniq('pex1'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('pexsingle', itemSpec('pexsingle', '{id: s1, title: Only one}')) })).toContain('started pexsingle');
  const b = block(page, 'pexsingle');
  await expect(b.locator('li.pi')).toHaveCount(1, { timeout: 15_000 });
  await expect(b.locator('.pn-empty')).toHaveCount(0); // no blank filler rows
  await expect(b.locator('li.pi').first().locator('.pt')).toHaveText('Only one');
  await shot(page, 'panels-extra-pipeline-single.png', b);
});

test('panels-extra-pipeline-autoscale: the cyan AUTO tag on the head while autoscale owns the pool', async ({ page }) => {
  const name = uniq('pexauto'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  const auto = itemSpec('pexauto', '{id: a1, title: Only one}', 'say working on {{item.id}}', 1) + '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}';
  expect(await call('pipeline_start', { spec: specFile('pexauto', auto) })).toContain('started pexauto');
  const b = block(page, 'pexauto');
  const tag = b.locator('.pn-auto');
  await expect(tag).toHaveText('AUTO', { timeout: 15_000 });
  await expect(tag).toHaveAttribute('title', 'Autoscale owns the pool');
  expect(await tag.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(79, 216, 255)'); // --cyan
  await shot(page, 'panels-extra-pipeline-autoscale.png', b);
});

test('panels-extra-pipeline-long-title: a cut hundred-char title with the reason on its one line', async ({ page }) => {
  const LONG = 'Refactor the authentication middleware so every route shares one session loader and the tests cover the edge cases';
  expect(LONG.length).toBeGreaterThan(95);
  const name = uniq('pexl'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('pexlong', itemSpec('pexlong', `{id: l1, title: ${LONG}}`)) })).toContain('started pexlong');
  expect(await call('pipeline_advance', { pipeline: 'pexlong', item: 'l1', verdict: 'failed', agent: agentOf(ws, 'l1') })).toContain('ESCALATE');
  const row = line(page, 'pexlong', 'l1');
  await expect(row).toHaveAttribute('data-state', 'escalated', { timeout: 15_000 });
  await expect(row.locator('.pt')).toHaveAttribute('title', `${LONG} · step a verdict failed: no transition`); // the whole title and reason stay in the tooltip, only the cell cuts them
  await expect(row.locator('.pt')).toContainText(LONG); // the reason span follows the title inside the same cell
  await expect.poll(async () => row.locator('.pt').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // ellipsized
  await expect(row.locator('.pwhy')).toHaveText('step a verdict failed: no transition'); // the reason on the Title cell's one line
  await shot(page, 'panels-extra-pipeline-long-title.png', row);
});

test('panels-extra-pipeline-summary-fold: the chips that do not fit fold into one "+N"', async ({ page }) => {
  // fitSum only folds once the head row has no room at all (avail below zero): a long pipeline id whose title eats
  // the row folds every chip into one "+N" whose title keeps the folded text. The row then clips the chips away
  // (body.js: "the row clips what still does not fit"), so the fold lives in the DOM, not the paint; the shot shows
  // the state the fold guards against: a short id at the same width, where the chips stay but squeeze and ellipsize.
  const start = async (pid: string) => {
    expect(await call('pipeline_start', { spec: specFile(pid, TIX.replace('pipeline: tix', `pipeline: ${pid}`)) })).toContain(`started ${pid}`);
    const blk = block(page, pid);
    await expect(blk.locator('li.pi')).toHaveCount(4, { timeout: 15_000 });
    expect(await call('pipeline_advance', { pipeline: pid, item: 't1', verdict: 'verified', agent: agentOf(ws, 't1') })).toContain('t1 a -> done');
    expect(await call('pipeline_advance', { pipeline: pid, item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') })).toContain('ESCALATE');
    expect(await call('pipeline_advance', { pipeline: pid, item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') })).toContain('t3 a -> a');
    await expect(blk.locator('.pn-sum .chip')).toHaveText(['1 needs you', '2 running', '1 done', '4 total']);
    return blk;
  };
  const name = uniq('pexf'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  const long = await start('pexfoldsummarypipelinewithaverylongnamex'); // 40 chars: the widest id the server takes
  await panelWidth(page, 340);
  await long.locator('.pn-tog').click(); // a rerender re-places the head: fitSum folds by the measured width
  await long.locator('.pn-tog').click();
  const fold = long.locator('.pn-sum .chip.more');
  await expect(fold).toHaveCount(1);
  await expect(fold).toHaveText('+4');
  await expect(fold).toHaveAttribute('title', '1 needs you, 2 running, 1 done, 4 total'); // the folded chips stay in the title
  const b = await start('pexfold'); // the same summary where the row still has room for the chips themselves
  await expect.poll(async () => {
    const over = await b.locator('.pn-sum .chip > span').evaluateAll((spans) => spans.some((e) => (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1));
    return over;
  }).toBe(true); // the squeezed row ellipsizes the chip text: the overflow the fold exists for
  await shot(page, 'panels-extra-pipeline-summary-fold.png', b.locator('.pn-h'));
});

test('panels-extra-pipeline-ended: the folded ended pipeline and its full Done section', async ({ page }) => {
  const items = Array.from({ length: 12 }, (_, i) => `{id: e${i + 1}, title: Item ${i + 1}}`).join(', ');
  const name = uniq('pexe'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('pexend', itemSpec('pexend', items)) })).toContain('started pexend');
  const b = block(page, 'pexend');
  await expect(b.locator('li.pi')).toHaveCount(4, { timeout: 15_000 }); // the pool: the rest waits in the queue chip, no rows
  for (let i = 1; i <= 11; i++) expect(await call('pipeline_advance', { pipeline: 'pexend', item: `e${i}`, verdict: 'verified', agent: agentOf(ws, `e${i}`) })).toContain(`e${i} a -> done`);
  await b.getByRole('button', { name: 'Open the Pipelines dialog' }).click(); // open before the end: an ended pipeline keeps no panel buttons
  await expect(dlg(page)).toBeVisible();
  expect(await call('pipeline_advance', { pipeline: 'pexend', item: 'e12', verdict: 'verified', agent: agentOf(ws, 'e12') })).toContain('e12 a -> done');
  await expect.poll(async () => ((await panelsOf(page, ws)).find((p) => p.panelId === 'pipeline:pexend')?.data as { status?: string }).status).toBe('done');
  await expect(b).toHaveClass(/collapsed/); // an ended pipeline folds to its head
  // the finished rows live in the Done section of the dialog's accordion, folded on the first open
  await expect(dlg(page).locator('.pl-sec-t', { hasText: 'Done' })).toHaveText('Done 12');
  await expect(dlg(page).locator('.pl-sec-t', { hasText: 'Skipped' })).toHaveText('Skipped 0');
  await dlg(page).getByRole('button', { name: 'Unfold the Done section of pipeline pexend' }).click();
  await expect(dlg(page).locator('.pl-scroll .pl-trow')).toHaveCount(12); // the done list has no window: every finished item shows
  await shot(page, 'panels-extra-pipeline-ended.png', dlg(page));
});

// ---- the queue of the Pipelines dialog ----

const dlg = (page: Page) => page.locator('#pipelinesDlg');

test('panels-extra-queue-empty: a running pipeline with nothing queued says "The queue is empty."', async ({ page }) => {
  const name = uniq('pexq0'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  const HOLD = 'sleep 600000'; // both items stay running: nothing ever queues or ends
  expect(await call('pipeline_start', { spec: specFile('pexq0', itemSpec('pexq0', '{id: q1, title: One}, {id: q2, title: Two}', HOLD, 2)) })).toContain('started pexq0');
  const b = block(page, 'pexq0');
  await expect(b.locator('li.pi')).toHaveCount(2, { timeout: 15_000 });
  await expect(b.locator('.pn-q')).toHaveCount(0); // nothing waits: the panel shows no queue line
  await b.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.pl-sec-t', { hasText: 'Queued 0' })).toBeVisible();
  await dlg(page).getByRole('button', { name: 'Unfold the Queued section of pipeline pexq0' }).click(); // folded on the first open
  await expect(dlg(page).locator('.pl-empty', { hasText: 'The queue is empty.' })).toBeVisible();
  await shot(page, 'panels-extra-queue-empty.png', dlg(page));
});

test('panels-extra-queue-many: eight queued, the head ids and "and N more", Show all in the dialog', async ({ page }) => {
  const items = Array.from({ length: 9 }, (_, i) => `{id: i${i + 1}, title: Item ${i + 1}}`).join(', ');
  const name = uniq('pexq8'), ws = await createWs(page, name);
  pipelines.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  const HOLD = 'sleep 600000'; // item one runs and holds the pool: the other eight wait in line
  const SPEC = `pipeline: pexq8
version: 2
source: {kind: list, items: [${items}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: pexq8w, role: coder}
    workdir: none
    prompt: ${HOLD}
    on: {verified: done, failed: escalate}
`;
  expect(await call('pipeline_start', { spec: specFile('pexq8', SPEC) })).toContain('started pexq8');
  const b = block(page, 'pexq8');
  await expect(b.locator('li.pi')).toHaveCount(1, { timeout: 15_000 }); // item one holds the pool, the other eight wait in line
  await b.getByRole('button', { name: 'Open the Pipelines dialog' }).click(); // the queue lives in the dialog now, not in the panel
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.pl-sec-t', { hasText: 'Queued 8' })).toBeVisible();
  await dlg(page).getByRole('button', { name: 'Unfold the Queued section of pipeline pexq8' }).click(); // folded on the first open
  await expect(dlg(page).locator('.pl-showall')).toHaveText('Show all');
  await expect(dlg(page).locator('.pl-more')).toHaveText('and 2 more'); // six rows show, the rest folds
  await shot(page, 'panels-extra-queue-many.png', dlg(page));
});

// ---- the spec-version chip: a server of its own whose format table still reads version 1 ----

test.describe('the formats-table server for the spec-version chip', () => {
  const PORT2 = PORT + 100, URL2 = `http://127.0.0.1:${PORT2}`;
  const TABLE = { current: 2, supported: [1, 2], changes: { 2: { summary: 'step prompts moved to a prompt file', migrate: ['move each prompt into the step', 'set the version to 2'] } } };
  const data2 = tmp('pexfmt'), cfg2 = tmp('pexfmtcfg'), formatsFile = join(tmp('pexfmttab'), 'formats.json');
  test.use({ baseURL: URL2 });
  let server: ChildProcess | undefined;
  test.beforeAll(async () => {
    writeFileSync(formatsFile, JSON.stringify({ spec: TABLE, manifest: TABLE, collector: TABLE }));
    writeServerConfigs(data2);
    server = spawn(process.execPath, ['src/server/server.ts'], { cwd: join(import.meta.dirname, '..', '..'), env: { ...process.env, PORT: String(PORT2), XDG_DATA_HOME: data2, XDG_CONFIG_HOME: cfg2, JARVIS_FORMATS_FILE: formatsFile, JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', 'e2e', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL2}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });
  const events2 = (ws: string): any[] => readFileSync(join(data2, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

  test('panels-extra-pipeline-version: a run started with spec v1 carries its chip and tooltip', async ({ page }) => {
    // The helpers post with the main server's Origin, which this server's loopback check rejects: post with URL2's.
    const o = { headers: { origin: URL2 } };
    const name = uniq('pexv'), ws = (await (await page.request.post('/api/workspaces', { ...o, data: { name } })).json()).id;
    await open(page, name);
    const call = async (toolName: string, input: object) => {
      const mark = uniq('mk');
      await page.request.post('/api/say', { ...o, data: { ws, text: [tool(toolName, input), 'result', `say ${mark}`].join('\n') } });
      const texts = () => events2(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
      await expect.poll(() => texts().includes(mark)).toBe(true);
      return texts()[texts().indexOf(mark) - 1];
    };
    expect(await call('pipeline_start', { spec: specFile('pexver', itemSpec('pexver', '{id: v1, title: One}').replace('version: 2', 'version: 1')) })).toContain('started pexver');
    const b = block(page, 'pexver');
    await expect(b).toBeVisible({ timeout: 15_000 });
    const chip = b.locator('.pn-ver');
    await expect(chip).toHaveText('spec v1');
    await expect(chip).toHaveAttribute('title', 'started with spec version 1; current is 2; see docs/FORMAT-CHANGES.md');
    await shot(page, 'panels-extra-pipeline-version.png', b.locator('.pn-h'));
  });
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json.
const SHOTS = [
  'panels-extra-checklist', 'panels-extra-checklist-empty',
  'panels-extra-text-tile-clamp', 'panels-extra-metrics-popover', 'panels-extra-sparkline-tooltip',
  'panels-extra-graphs-on', 'panels-extra-groups', 'panels-extra-stale-tag',
  'panels-extra-metrics-narrow-sum', 'panels-extra-metrics-620-list',
  'panels-extra-jobs-filtered-empty', 'panels-extra-jobs-drag',
  'panels-extra-pipeline-single', 'panels-extra-pipeline-long-title', 'panels-extra-pipeline-summary-fold',
  'panels-extra-pipeline-version', 'panels-extra-pipeline-ended',
  'panels-extra-queue-empty', 'panels-extra-queue-many',
];
test.afterAll(() => {
  if (!dir) return;
  const mf = join(dir, 'manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
