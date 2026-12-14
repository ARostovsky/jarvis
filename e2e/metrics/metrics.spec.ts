import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, tmp, DATA, events, post, createWs, open, uniq, fakeMetricSource, metricsCleanup, metricsWorkspace, panelsOf, metricsBlock, metricCard, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const METRICS = [
  { id: 'running', label: 'Running', group: 'Load', value: 41, always: true },
  { id: 'queued', label: 'Queued', group: 'Load', value: 7 },
  { id: 'hit', label: 'Hit rate', group: 'Load', value: 72.5, unit: '%', range: [0, 100], default: false },
  { id: 'verdict', label: 'Verdict', value: 'hold', state: 'warn', always: true },
  { id: 'reason', label: 'Reason', value: 'queue is growing', text: true },
  { id: 'gone', label: 'Missing', value: null },
  { id: 'cused', label: 'Cache used', group: 'Cache', value: 1234.56, unit: '%', hint: 'Share of the cache in use.' },
  { id: 'cfree', label: 'Cache free', group: 'Cache', value: 3 },
];
const store = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const metricsLoaded = (page: Page) => page.waitForFunction(() => [...(window as any).panelMap.values()].some((p: any) => p.panel.panelId === 'metrics')); // the browser has the panel data: a missing block now means off, not not yet
const pop = (page: Page) => page.locator('.mpop');
// dragover fires only on pointer moves and the page may take a moment to start the drag: nudge the pointer over `target` until it carries the drop mark `cls`
const overUntil = (target: Locator, cls: RegExp, x = 40, y = 3) => expect.poll(async () => { await target.hover({ position: { x: x + Math.floor(Math.random() * 20), y } }); return target.getAttribute('class'); }).toMatch(cls);
const groupsOn = (page: Page) => page.addInitScript(() => localStorage.setItem('jarvis.metricsGroups', '1')); // group headers are off by default

test('the real panel data renders: numbers, chips, text, null, hidden by default, no panel event in the log, one shared sample file', async ({ page }) => {
  await groupsOn(page);
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.ms-script')).toHaveCount(0);
  await expect(card.locator('.ms-name')).toHaveAttribute('title', 'fake.ts'); // the script file is only a tooltip
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  // buckets by group in order of first use: the ungrouped metrics sit between the groups with no header of their own
  await expect(card.locator('.grp span, .mt .lb')).toHaveText(['Load', 'Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache', 'Cache used', 'Cache free']);
  const row = (label: string) => card.locator('.mt', { hasText: label });
  await expect(row('Running').locator('.vl')).toHaveText('41');
  await expect(row('Cache used').locator('.vl')).toHaveText('1,234.6%');
  await expect(row('Verdict').locator('.chip')).toHaveText('hold');
  await expect(row('Verdict').locator('.chip')).toHaveClass(/warn/);
  await expect(row('Reason').locator('.txt')).toHaveText('queue is growing');
  await expect(row('Missing').locator('.vl.nil')).toHaveText('-');
  await expect(card.locator('.mt', { hasText: 'Hit rate' })).toHaveCount(0); // default: false
  await expect(card.locator('.ft .hint')).toHaveText('7 of 8 shown');
  await expect(blk.locator('.mf b')).toHaveText('1');
  await expect(blk.locator('.pn-sum')).toHaveText('1 source');
  // a sparkline needs two points: the source is polled every second
  await expect(row('Queued').locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  await expect(card.locator('.ft .ax')).toContainText('now');
  // the panel is never logged, the samples are not in the event log; they have their own file
  const file = join(DATA, 'metrics-samples.jsonl');
  await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8').split('\n').filter(Boolean).length).toBeGreaterThan(1);
  const log = events(ws);
  expect(log.filter((e) => e.type === 'panel' && e.panelId === 'metrics')).toEqual([]);
  expect(log.filter((e) => e.type === 'metrics_sample')).toEqual([]);
  // the server holds the decided shape, with hist only for numbers
  const panel = (await (await page.request.get(`/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics');
  const s = panel.data.sources[0];
  expect([panel.kind, panel.title, s.name, s.script, s.state]).toEqual(['metrics', 'Metrics', src.name, 'fake.ts', 'ok']);
  const m = Object.fromEntries(s.metrics.map((x: any) => [x.id, x]));
  expect(m.running.hist.length).toBeGreaterThan(0);
  expect(m.verdict.hist).toBeUndefined();
  expect(m.gone.hist).toBeUndefined();
  expect(m.hit).toMatchObject({ unit: '%', range: [0, 100], default: false });
});

test('ok, failed (exit 1, bad JSON) and stale (files changed) show on the card; the last values stay; a good poll heals it', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), blk = metricsBlock(page);
  await expect(card).toHaveClass(/st-ok/);
  src.mode('exit');
  await expect(card).toHaveClass(/st-failed/, { timeout: 15_000 });
  await expect(card.locator('.ms-err')).toContainText('Poll failed: fake metric source: backend refused the request');
  await expect(card.locator('.mt', { hasText: 'Running' }).locator('.vl')).toHaveText('41'); // last good values
  await expect(blk.locator('.pn-sum .sc-failed')).toHaveText('1 failed');
  src.mode('ok');
  await expect(card).toHaveClass(/st-ok/, { timeout: 20_000 });
  src.mode('badjson');
  await expect(card).toHaveClass(/st-failed/, { timeout: 25_000 });
  await expect(card.locator('.ms-err')).toContainText('not valid JSON');
  src.mode('nometrics');
  await expect(card.locator('.ms-err')).toContainText('no "metrics" array', { timeout: 25_000 });
  src.mode('ok');
  await expect(card).toHaveClass(/st-ok/, { timeout: 30_000 });
  // the files changed after the approval: stale, with the reason, until approved again
  appendFileSync(join(src.dir, 'fake.ts'), '\n// edited\n');
  await expect(card).toHaveClass(/st-stale/, { timeout: 15_000 });
  await expect(card.locator('.ms-err')).toContainText('files changed, approve again');
  await expect(blk.locator('.pn-sum .sc-stale')).toHaveText('1 stale');
  await expect(card.locator('.mt', { hasText: 'Running' }).locator('.vl')).toHaveText('41');
  expect((await post(page, '/job-sources/approve', { name: src.name, hash: (await src.info(page)).hash })).ok()).toBe(true);
  await expect(card).toHaveClass(/st-ok/, { timeout: 15_000 });
});

test('the Graphs button hides every sparkline, is kept per workspace across a reload and brings them back', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { wsName } = await metricsWorkspace(page, src);
  const blk = metricsBlock(page), btn = blk.getByRole('button', { name: 'Graphs' });
  await expect(blk.locator('.sp svg').first()).toBeVisible({ timeout: 15_000 });
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(blk.locator('.ms-list')).toHaveClass(/no-spark/);
  await expect(blk.locator('.sp svg:visible')).toHaveCount(0);
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#tabs button.active .tn')).toHaveText(wsName);
  await expect(metricsBlock(page).getByRole('button', { name: 'Graphs' })).toHaveAttribute('aria-pressed', 'false');
  await metricsBlock(page).getByRole('button', { name: 'Graphs' }).click();
  await expect(metricsBlock(page).locator('.sp svg').first()).toBeVisible();
});

test('a click on a section row of the filter selects all its metrics, a right click clears them, other sections stay', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), key = `jarvis.metrics.${ws}.metrics`;
  await expect(card).toHaveClass(/st-ok/);
  await metricsBlock(page).locator('.mf').click();
  const sec = (g: string) => pop(page).locator('label.g', { hasText: g }), row = (l: string) => card.locator('.mt', { hasText: l });
  await expect(sec('Load')).toHaveAttribute('title', 'Click: select all, right click: clear');
  await sec('Load').locator('span').first().click(); // the title, not the box
  await expect(row('Hit rate')).toHaveCount(1); // off by default, now on
  await expect(row('Cache used')).toHaveCount(1);
  expect(JSON.parse((await store(page, key))!)).toEqual({ [`${src.name}/hit`]: true });
  await sec('Load').click({ button: 'right' });
  await expect(row('Queued')).toHaveCount(0);
  await expect(row('Hit rate')).toHaveCount(0);
  await expect(row('Running')).toHaveCount(1); // always stays
  await expect(row('Cache used')).toHaveCount(1); // the other section is untouched
  await expect(row('Cache free')).toHaveCount(1);
  expect(JSON.parse((await store(page, key))!)).toEqual({ [`${src.name}/queued`]: false });
  await sec('Cache').click({ button: 'right' });
  await expect(row('Cache used')).toHaveCount(0);
  await expect(row('Cache free')).toHaveCount(0);
  await expect(row('Verdict')).toHaveCount(1);
  await sec('Cache').click();
  await expect(row('Cache used')).toHaveCount(1);
  await expect(row('Cache free')).toHaveCount(1);
  await expect(row('Queued')).toHaveCount(0); // Load stays as it was
  await expect(pop(page)).toBeVisible();
});

test('the global filter: tri-state group, always, search, Show all and Reset, stored per workspace as overrides only, kept over a reload', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  const blk = metricsBlock(page), card = metricCard(page, src.name), key = `jarvis.metrics.${ws}.metrics`;
  await expect(card).toHaveClass(/st-ok/);
  await expect(blk.locator('.mf b')).toHaveText('1');
  await blk.locator('.mf').click();
  await expect(pop(page)).toBeVisible();
  await expect(pop(page)).toHaveAccessibleName('Metrics');
  await expect(blk.locator('.mf')).toHaveAttribute('aria-expanded', 'true');
  const box = (k: string) => pop(page).locator(`input[data-k="${k}"]`);
  // Load: running (always), queued, hit (off by default): some
  expect(await box(`g:${src.name}/Load`).evaluate((e: HTMLInputElement) => e.indeterminate)).toBe(true);
  await expect(box(`${src.name}/running`)).toBeDisabled();
  await expect(box(`${src.name}/running`)).toBeChecked();
  await expect(pop(page).locator('label', { hasText: 'Running' }).locator('.hint')).toHaveText('always');
  await expect(pop(page).locator('label', { hasText: 'Hit rate' }).locator('.hint')).toHaveText('off by default');
  await expect(pop(page).locator('.rs[data-k="@reset"]')).toHaveAttribute('aria-disabled', 'true');
  expect(await store(page, key)).toBeNull();
  // a click on the indeterminate group checks all of it: the hidden metric appears, the badge goes
  await box(`g:${src.name}/Load`).click();
  await expect(card.locator('.mt', { hasText: 'Hit rate' })).toHaveCount(1);
  await expect(blk.locator('.mf b')).toBeHidden();
  expect(JSON.parse((await store(page, key))!)).toEqual({ [`${src.name}/hit`]: true });
  // hide one: only a difference from the default is stored; the popover stays open
  await box(`${src.name}/queued`).uncheck();
  await expect(card.locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect(pop(page)).toBeVisible();
  await expect(box(`${src.name}/queued`)).toBeFocused();
  expect(JSON.parse((await store(page, key))!)).toEqual({ [`${src.name}/hit`]: true, [`${src.name}/queued`]: false });
  await expect(blk.locator('.mf b')).toHaveText('1');
  // reload keeps it
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Hit rate' })).toHaveCount(1);
  // search narrows by label, case-insensitive
  await metricsBlock(page).locator('.mf').click();
  await pop(page).locator('.srch').fill('Cache F');
  await expect(pop(page).locator('label.m')).toHaveText(['Cache free']);
  await pop(page).locator('.srch').fill('zzz');
  await expect(pop(page).locator('.none')).toHaveText('No metric matches');
  await pop(page).locator('.srch').fill('');
  // Show all clears the hidden ones (the stored value for `hit` equals nothing to hide, `queued` goes back to the default)
  await pop(page).locator('.rs[data-k="@all"]').click();
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  // Reset removes every override, so the default-hidden metric is hidden again and the key is gone
  await pop(page).locator('.rs[data-k="@reset"]').click();
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Hit rate' })).toHaveCount(0);
  expect(await store(page, key)).toBeNull();
  await expect(pop(page).locator('.rs[data-k="@reset"]')).toHaveAttribute('aria-disabled', 'true');
  // always cannot be hidden: not by a stored override either
  await page.evaluate(([k, s]) => localStorage.setItem(k, JSON.stringify({ [`${s}/running`]: false, [`${s}/nope`]: true })), [key, src.name]);
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Running' })).toHaveCount(1);
  // junk in the storage reads as no overrides
  await page.evaluate((k) => localStorage.setItem(k, '[1,2'), key);
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(metricsBlock(page).locator('.mf b')).toHaveText('1');
  // another workspace has its own key: a choice made here is not seen there
  await page.evaluate(([k, s]) => localStorage.setItem(k, JSON.stringify({ [`${s}/queued`]: false })), [key, src.name]);
  const other = uniq('mo'), ws2 = await createWs(page, other);
  expect((await post(page, '/workspaces/job-sources', { ws: ws2, jobSources: [src.name] })).ok()).toBe(true);
  await page.evaluate((k) => localStorage.setItem('jarvis.projectPanels', JSON.stringify({ ...JSON.parse(localStorage.getItem('jarvis.projectPanels') ?? '{}'), [k]: true })), `ws:${ws2}`);
  await open(page, other);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(1);
  expect(ws2).not.toBe(ws);
  expect(await store(page, `jarvis.metrics.${ws2}.metrics`)).toBeNull();
  expect(await store(page, key)).not.toBeNull();
});

test('the per-card filter: flipped to the left of the panel, under the card in a narrow window; Escape, outside click and Tab out close it and give the focus back', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  await metricsWorkspace(page, src);
  const blk = metricsBlock(page), card = metricCard(page, src.name), link = card.locator('.ft .hint');
  await expect(link).toHaveText('7 of 8 shown');
  await link.click();
  await expect(pop(page)).toBeVisible();
  await expect(pop(page)).toHaveClass(/scoped/);
  await expect(pop(page).locator('h3').first()).toHaveText(`Metrics of ${src.name}`);
  await expect(card).toHaveClass(/target/);
  const geo = () => page.evaluate(() => { const r = (e: Element) => e.getBoundingClientRect(); const p = r(document.querySelector('#panels section.pn[data-panel="metrics"]')!), m = r(document.querySelector('.mpop')!), c = r(document.querySelector('.ms')!); return { cls: document.querySelector('.mpop')!.className, pl: p.left, pr: p.right, ml: m.left, mr: m.right, mt: m.top, ct: c.top, cb: c.bottom, cl: c.left, vw: innerWidth }; });
  const wide = await geo();
  // the panel sits at the right edge of the window: no room on its right, so the popover flips to its left, level with the card
  expect(wide.cls).toMatch(/sideL/);
  expect(wide.mr).toBeLessThanOrEqual(wide.pl);
  expect(Math.abs(wide.mt - wide.ct)).toBeLessThan(2);
  // the per-card popover lists only that source: no source headings
  await expect(pop(page).locator('h3.src')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pop(page)).toBeHidden();
  await expect(link).toBeFocused();
  // a narrow window: no room beside the panel, so the popover sits under the card (or above it when the card is at the bottom)
  await page.setViewportSize({ width: 560, height: 1000 });
  await link.click();
  await expect(pop(page)).toBeVisible();
  const narrow = await geo();
  expect(narrow.cls).not.toMatch(/side/);
  expect(narrow.ml).toBeGreaterThanOrEqual(4);
  expect(narrow.mr).toBeLessThanOrEqual(narrow.vw);
  expect(Math.abs(narrow.mt - narrow.cb) < 6 || narrow.mt < narrow.ct).toBe(true);
  // Tab out of the last control closes it and returns to the link
  await pop(page).locator('.rs[data-k="@order"]').focus();
  await page.keyboard.press('Tab');
  await expect(pop(page)).toBeHidden();
  await expect(link).toBeFocused();
  // Shift+Tab out of the first control closes it as well; the outside click closes without taking the focus
  await link.click();
  await pop(page).locator('input:not(:disabled)').first().focus();
  await page.keyboard.press('Shift+Tab');
  await expect(pop(page)).toBeHidden();
  await link.click();
  await expect(pop(page)).toBeVisible();
  await card.locator('.ms-name').click(); // a click inside the panel but outside the popover
  await expect(pop(page)).toBeHidden();
  await expect(pop(page)).not.toBeFocused();
  await link.click();
  await expect(pop(page)).toBeVisible();
  await page.mouse.click(5, 5); // and one far outside
  await expect(pop(page)).toBeHidden();
});

test('a poll redraw while the popover is open keeps its focus and does not lose a click', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const { ws } = await metricsWorkspace(page, src);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  await metricsBlock(page).locator('.mf').click();
  const q = pop(page).locator(`input[data-k="${src.name}/queued"]`);
  await q.focus();
  const before = (await (await page.request.get(`/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics').data.sources[0].at;
  src.set(METRICS.map((m) => (m.id === 'queued' ? { ...m, value: 9 } : m)));
  await expect.poll(async () => (await (await page.request.get(`/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics').data.sources[0].at, { timeout: 15_000 }).toBeGreaterThan(before);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' }).locator('.vl')).toHaveText('9');
  await expect(q).toBeFocused();
  await q.uncheck();
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' })).toHaveCount(0);
});

test('a source taken off the workspace job source list leaves the panel; put back, the panel returns', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  const panels = async () => (await (await page.request.get(`/panels?ws=${ws}`)).json()).filter((p: any) => p.panelId === 'metrics');
  expect((await post(page, '/workspaces/job-sources', { ws, jobSources: ['not-this-one'] })).ok()).toBe(true);
  await expect.poll(async () => (await panels()).length).toBe(0);
  await expect(metricsBlock(page)).toHaveCount(0);
  expect((await post(page, '/workspaces/job-sources', { ws, jobSources: [src.name] })).ok()).toBe(true);
  await expect.poll(async () => (await panels()).length, { timeout: 15_000 }).toBe(1);
});

test('metrics of one group stay under one header, ungrouped ones are a bucket of their own', async ({ page }) => {
  await groupsOn(page);
  const src = fakeMetricSource();
  src.set([{ id: 'a', label: 'A', group: 'Load', value: 1 }, { id: 'b', label: 'B', value: 2 }, { id: 'c', label: 'C', group: 'Load', value: 3 }, { id: 'd', label: 'D', group: 'Cache', value: 4 }]);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.grp span, .mt .lb')).toHaveText(['Load', 'A', 'C', 'B', 'Cache', 'D']);
});

test('an open popover closes when its panel goes away and saves nothing', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws } = await metricsWorkspace(page, src);
  await expect(metricCard(page, src.name)).toHaveClass(/st-ok/);
  await metricsBlock(page).locator('.mf').click();
  await expect(pop(page)).toBeVisible();
  expect((await post(page, '/workspaces/job-sources', { ws, jobSources: ['not-this-one'] })).ok()).toBe(true);
  await expect(metricsBlock(page)).toHaveCount(0);
  await expect(pop(page)).toBeHidden();
  expect(await store(page, `jarvis.metrics.${ws}.metrics`)).toBeNull();
});

test('the Metrics panel is off by default and its switch belongs to the project: all workspaces of it follow, other projects do not', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  await src.approve(page);
  const p1 = tmp('proj1'), p2 = tmp('proj2'), names = [uniq('pa'), uniq('pb'), uniq('pc')];
  const ids = [await createWs(page, names[0], { project: p1 }), await createWs(page, names[1], { project: p1 }), await createWs(page, names[2], { project: p2 })];
  for (const ws of ids) { expect((await post(page, '/workspaces/job-sources', { ws, jobSources: [src.name] })).ok()).toBe(true); }
  const toggle = async (on: boolean) => { await page.locator('#pview').click(); const box = page.locator('#viewMenu label', { hasText: 'Metrics' }).locator('input'); await box.setChecked(on); };
  await open(page, names[0]);
  await metricsLoaded(page);
  await expect(metricCard(page, src.name)).toHaveCount(0); // fresh: hidden
  await toggle(true);
  await expect(metricCard(page, src.name)).toBeVisible();
  const later = uniq('pd'), laterId = await createWs(page, later, { project: p1 });
  expect((await post(page, '/workspaces/job-sources', { ws: laterId, jobSources: [src.name] })).ok()).toBe(true);
  await open(page, later);
  await expect(metricCard(page, src.name)).toBeVisible(); // same project, created after the switch
  await open(page, names[1]);
  await expect(metricCard(page, src.name)).toBeVisible(); // same project, existing
  await open(page, names[2]);
  await metricsLoaded(page);
  await expect(metricsBlock(page)).toHaveCount(0); // other project
  await page.reload();
  await open(page, names[1]);
  await expect(metricCard(page, src.name)).toBeVisible(); // persisted
  await toggle(false);
  await open(page, names[0]);
  await metricsLoaded(page);
  await expect(metricsBlock(page)).toHaveCount(0);
});

test('each workspace of a project hides sources of its own: default all, kept over a reload, a later source is visible', async ({ page }) => {
  const a = fakeMetricSource(), b = fakeMetricSource();
  a.set(METRICS); b.set(METRICS);
  await a.approve(page); await b.approve(page);
  const proj = tmp('projsel'), nA = uniq('sa'), nB = uniq('sb');
  const idA = await createWs(page, nA, { project: proj }), idB = await createWs(page, nB, { project: proj });
  for (const ws of [idA, idB]) expect((await post(page, '/workspaces/job-sources', { ws, jobSources: [a.name, b.name] })).ok()).toBe(true);
  await page.goto('/');
  await page.evaluate((p) => localStorage.setItem('jarvis.projectPanels', JSON.stringify({ [p]: true })), proj);
  const box = (src: string) => page.locator('#viewMenu label[data-src]', { hasText: src }).locator('input');
  const menu = async () => { if (!(await page.locator('#viewMenu.open').count())) await page.locator('#pview').click(); };
  await open(page, nA);
  await expect(metricCard(page, a.name)).toBeVisible();
  await expect(metricCard(page, b.name)).toBeVisible(); // default: all
  await menu();
  await box(a.name).uncheck();
  await expect(metricCard(page, a.name)).toHaveCount(0);
  await expect(metricCard(page, b.name)).toBeVisible();
  await open(page, nB);
  await expect(metricCard(page, a.name)).toBeVisible(); // the other workspace is untouched
  await expect(metricCard(page, b.name)).toBeVisible();
  await page.reload();
  await open(page, nA);
  await expect(metricCard(page, b.name)).toBeVisible();
  await expect(metricCard(page, a.name)).toHaveCount(0); // persisted
  const c = fakeMetricSource(); c.set(METRICS); await c.approve(page);
  for (const ws of [idA, idB]) expect((await post(page, '/workspaces/job-sources', { ws, jobSources: [a.name, b.name, c.name] })).ok()).toBe(true);
  await expect(metricCard(page, c.name)).toBeVisible({ timeout: 15_000 }); // a source added later shows by default
  await expect(metricCard(page, a.name)).toHaveCount(0);
});

test('a wide panel lays the metrics out as a grid of tiles, a narrow one as one column; group headers span the width', async ({ page }) => {
  await groupsOn(page);
  const src = fakeMetricSource();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), panelW = (px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);
  await expect.poll(async () => { await panelW(1750); return (await page.locator('#panels').boundingBox())!.width; }).toBeGreaterThan(1200);
  await expect(card).toHaveClass(/st-ok/);
  await expect(card.locator('.mt', { hasText: 'Queued' }).locator('.sp svg')).toHaveCount(1, { timeout: 15_000 });
  const cols = () => card.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  await expect(card.locator('.mt', { hasText: 'Cache used' })).toHaveAttribute('title', 'Cache used: 1,234.6 %\nShare of the cache in use.'); // the hint follows on a new line; a tile may cut its label or value: the title has both
  expect(await cols()).toBeGreaterThan(8); // 180px tiles: a 1750px container holds nine
  // a panel of about 800px of cards (a 890px panel) holds four tiles per row
  const inner = () => page.locator('#panels .ms-list').evaluate((e) => { const cs = getComputedStyle(e); return e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); });
  await panelW(800); await panelW(800 + 800 - (await inner()));
  await expect.poll(inner).toBeCloseTo(800, -1);
  expect(await cols()).toBe(4);
  await panelW(1750); await panelW(1750 + 1750 - (await inner()));
  const w = (sel: string) => card.locator(sel).first().evaluate((e) => e.getBoundingClientRect().width);
  expect(await w('.grp')).toBeGreaterThan(4 * (await w('.mt')));
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-wide.png') });
  await expect.poll(async () => { await panelW(400); return cols(); }).toBe(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-narrow.png') });
});

test('group headers are hidden by default, the metrics flow in the script order, and the Panels menu box brings the headers back and is kept over a reload', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  await page.setViewportSize({ width: 1800, height: 1000 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), panelW = (px: number) => page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), px);
  await expect(card).toHaveClass(/st-ok/);
  const order = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  await expect(card.locator('.grp')).toHaveCount(0);
  await expect(card.locator('.mt .lb')).toHaveText(order);
  await expect.poll(async () => { await panelW(1750); return (await page.locator('#panels').boundingBox())!.width; }).toBeGreaterThan(1200);
  const cols = () => card.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  expect(await cols()).toBeGreaterThan(3);
  // tiles flow across the former groups: the last of Load and the first of Cache sit in one row of the grid
  const top = (l: string) => card.locator('.mt', { hasText: l }).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  expect(await top('Cache used')).toBe(await top('Queued')); // one row: a single column would put them rows apart
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-nogroups-wide.png') });
  await expect.poll(async () => { await panelW(400); return cols(); }).toBe(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'metrics-nogroups-narrow.png') });
  // switch the headers on in the menu: they are back, in the grouped order
  await page.locator('#pview').click();
  await page.locator('#viewMenu label[data-opt="groups"] input').setChecked(true);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  expect(await store(page, 'jarvis.metricsGroups')).toBe('1');
  await page.reload();
  await expect(metricCard(page, src.name).locator('.grp span')).toHaveText(['Load', 'Cache']);
  await page.locator('#pview').click();
  await page.locator('#viewMenu label[data-opt="groups"] input').setChecked(false);
  await expect(metricCard(page, src.name).locator('.grp')).toHaveCount(0);
  expect(await store(page, 'jarvis.metricsGroups')).toBeNull();
});

test('a workspace created later shows the full history of a source at once', async ({ page }) => {
  const src = fakeMetricSource();
  src.set(METRICS);
  const { ws: a } = await metricsWorkspace(page, src);
  const hist = async (ws: string) => (await panelsOf(page, ws)).find((p) => p.panelId === 'metrics')?.data.sources[0].metrics.find((m: any) => m.id === 'queued')?.hist ?? [];
  await expect.poll(async () => (await hist(a)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const before = (await hist(a)).length;
  const wsName = uniq('mx'), b = await createWs(page, wsName);
  expect((await post(page, '/workspaces/job-sources', { ws: b, jobSources: [src.name] })).ok()).toBe(true);
  // no wait for a poll of its own: the history is the one of the source
  await expect.poll(async () => (await hist(b)).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(before);
  expect((await hist(b)).slice(0, before)).toEqual((await hist(a)).slice(0, before));
  await page.goto('/');
  await page.evaluate((k) => localStorage.setItem('jarvis.projectPanels', JSON.stringify({ [k]: true })), `ws:${b}`);
  await open(page, wsName);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Queued' }).locator('.sp svg')).toHaveCount(1, { timeout: 5_000 });
});

test('cards and tiles reorder by drag and Alt+Arrow, the order is kept per workspace over a reload, Reset order in the dots menu undoes it', async ({ page }) => {
  const a = fakeMetricSource(), b = fakeMetricSource();
  const drag = METRICS.map((m) => (m.id === 'cfree' ? { ...m, state: 'bad' } : m)); // a state tile takes part in the drag
  a.set(drag); b.set([{ id: 'x', label: 'Alpha', value: 1 }]);
  await page.setViewportSize({ width: 1400, height: 1800 }); // both cards on screen: no scroll between a hover and the press
  const { ws } = await metricsWorkspace(page, a);
  await b.approve(page);
  expect((await post(page, '/workspaces/job-sources', { ws, jobSources: [a.name, b.name] })).ok()).toBe(true);
  const names = [a.name, b.name].sort(), [first, second] = names;
  const cards = () => page.locator('#panels section.pn[data-panel="metrics"] .ms').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.src));
  const labels = () => metricCard(page, a.name).locator('.mt .lb').allTextContents();
  await expect.poll(cards).toEqual(names);
  await expect(metricCard(page, a.name)).toHaveClass(/st-ok/);
  const base = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  expect(await labels()).toEqual(base);
  const key = `jarvis.metricsOrder.${ws}`;
  expect(await store(page, key)).toBeNull();

  // a card by its header: the drop mark shows, the order is stored and survives a reload
  const hd = (n: string) => metricCard(page, n).locator('.ms-h');
  await hd(second).hover();
  await page.mouse.down();
  await hd(first).hover({ position: { x: 40, y: 3 } });
  await overUntil(metricCard(page, first), /mo-before/, 40, 3);
  await page.mouse.up();
  await expect.poll(cards).toEqual([second, first]);
  await expect(page.locator('#panels .mo-before, #panels .mo-after, #panels .mo-drag')).toHaveCount(0);
  await page.reload();
  await expect.poll(cards).toEqual([second, first]);
  expect(JSON.parse((await store(page, key))!).s).toEqual([second, first]);

  // a tile of the single column: the last one goes first, even over the former group border
  const tile = (l: string) => metricCard(page, a.name).locator('.mt', { hasText: l });
  await expect(metricCard(page, a.name)).toHaveClass(/st-ok/);
  await expect(tile('Cache free')).toHaveClass(/lv-bad/);
  await tile('Cache free').hover();
  await page.mouse.down();
  await overUntil(tile('Running'), /mo-before/, 60);
  await page.mouse.up();
  const moved = ['Cache free', ...base.slice(0, -1)];
  await expect.poll(labels).toEqual(moved);
  await page.reload();
  await expect.poll(labels).toEqual(moved);
  expect(JSON.parse((await store(page, key))!).m[a.name].slice(0, 2)).toEqual(['cfree', 'running']);

  // Alt+Arrow on the focused grip moves the tile and keeps the focus; an edge does nothing; a plain arrow does not move
  const grip = tile('Cache free').locator('.mo');
  await grip.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(labels).toEqual(['Running', 'Cache free', ...base.slice(1, -1)]);
  await expect(grip).toBeFocused();
  await page.keyboard.press('ArrowDown');
  expect(await labels()).toEqual(['Running', 'Cache free', ...base.slice(1, -1)]);
  await metricCard(page, a.name).locator('.mt').first().locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowUp');
  expect((await labels())[0]).toBe('Running');

  // a poll while dragging does not drop the tile; the new value shows after the drop
  a.set(drag.map((m) => (m.id === 'queued' ? { ...m, value: 8 } : m)));
  await tile('Queued').hover();
  await page.mouse.down();
  await tile('Reason').hover({ position: { x: 60, y: 3 } });
  await tile('Reason').hover({ position: { x: 62, y: 3 } });
  await page.waitForTimeout(2500); // the source polls every second
  await expect(tile('Queued')).toHaveClass(/mo-drag/);
  await page.mouse.up();
  await expect(tile('Queued').locator('.vl')).toHaveText('8', { timeout: 10_000 });

  // Reset order in the dots menu: the script order is back, the key is gone
  await metricsBlock(page).locator('.mf').click();
  await pop(page).locator('[data-k="@order"]').click();
  await expect.poll(cards).toEqual(names);
  await expect.poll(labels).toEqual(base);
  expect(await store(page, key)).toBeNull();
  await expect(pop(page).locator('[data-k="@order"]')).toHaveAttribute('aria-disabled', 'true');
});

test('with group headers on a tile moves only inside its group: a drop into another group and Alt+arrow at a group edge change nothing', async ({ page }) => {
  await groupsOn(page);
  const src = fakeMetricSource();
  src.set(METRICS);
  await page.setViewportSize({ width: 1400, height: 1800 });
  const { ws } = await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), key = `jarvis.metricsOrder.${ws}`;
  const labels = () => card.locator('.mt .lb').allTextContents();
  const tile = (l: string) => card.locator('.mt', { hasText: l });
  await expect(card).toHaveClass(/st-ok/);
  const base = ['Running', 'Queued', 'Verdict', 'Reason', 'Missing', 'Cache used', 'Cache free'];
  expect(await labels()).toEqual(base);
  const drag = async (from: string, to: string, mark: boolean) => {
    await tile(from).hover();
    await page.mouse.down();
    if (mark) await overUntil(tile(to), /mo-before/, 60);
    else { await tile(to).hover({ position: { x: 60, y: 3 } }); await tile(to).hover({ position: { x: 62, y: 3 } }); await expect(tile(to)).not.toHaveClass(/mo-(before|after)/); }
    await page.mouse.up();
  };
  // same group first, then another group: the mark of the first target goes away
  await tile('Cache free').hover();
  await page.mouse.down();
  // dragover fires on moves only: nudge the pointer over the target until the mark shows
  await overUntil(tile('Cache used'), /mo-before/, 60);
  await tile('Running').hover({ position: { x: 60, y: 3 } });
  await tile('Running').hover({ position: { x: 62, y: 3 } });
  await expect.poll(async () => { await tile('Running').hover({ position: { x: 60 + Math.floor(Math.random() * 20), y: 3 } }); return card.locator('.mo-before, .mo-after').count(); }).toBe(0);
  await page.mouse.up();
  await drag('Cache free', 'Running', false); // another group: refused
  await page.waitForTimeout(300);
  expect(await labels()).toEqual(base);
  expect(await store(page, key)).toBeNull();
  await drag('Queued', 'Running', true); // inside Load
  await expect.poll(labels).toEqual(['Queued', 'Running', ...base.slice(2)]);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
  // Alt+Up on the first tile of its group does nothing, also over the group border
  const saved = await store(page, key);
  await tile('Cache used').locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await tile('Cache free').locator('.mo').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(300);
  expect(await store(page, key)).toBe(saved);
  await page.keyboard.press('Alt+ArrowUp'); // inside Cache: moves
  await expect.poll(labels).toEqual(['Queued', 'Running', ...base.slice(2, 5), 'Cache free', 'Cache used']);
  await expect(card.locator('.grp span')).toHaveText(['Load', 'Cache']);
});

test('a state on a number gives the tile a level class and a level in its name; no state is neutral; a stale card shows none; text chips are unchanged', async ({ page }) => {
  const src = fakeMetricSource();
  src.set([
    { id: 'a', label: 'Alpha', value: 10, state: 'ok' },
    { id: 'b', label: 'Beta', value: 78, unit: '%', state: 'warn' },
    { id: 'c', label: 'Gamma', value: 6.2, state: 'bad' },
    { id: 'd', label: 'Delta', value: 12 },
    { id: 'e', label: 'Epsilon', value: 'up', state: 'ok' },
  ]);
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name), row = (l: string) => card.locator('.mt', { hasText: l });
  await expect(row('Alpha')).toHaveClass(/lv-ok/);
  await expect(row('Alpha')).toHaveAttribute('aria-label', /, ok$/);
  await expect(row('Beta')).toHaveClass(/lv-warn/);
  await expect(row('Beta')).toHaveAttribute('aria-label', /, warn$/);
  await expect(row('Beta')).toHaveAttribute('title', /\(warn\)/);
  await expect(row('Beta').locator('.vl')).toHaveClass(/warn/);
  await expect(row('Gamma')).toHaveClass(/lv-bad/);
  await expect(row('Gamma')).toHaveAttribute('aria-label', /, crit$/);
  await expect(card.locator('.bd')).toHaveCount(0); // no visible badge
  await expect(row('Delta')).not.toHaveClass(/lv-/);
  await expect(row('Delta')).not.toHaveAttribute('aria-label', /.*/);
  await expect(row('Epsilon')).not.toHaveClass(/lv-/);
  await expect(row('Epsilon').locator('.chip')).toHaveClass(/ok/);
  // Graphs off: the level stays
  await page.evaluate(() => document.body.classList.add('no-spark'));
  await expect(row('Gamma')).toHaveClass(/lv-bad/);
  // a failed poll dims the card and drops the levels
  src.mode('exit');
  await expect(card).toHaveClass(/st-(failed|stale)/, { timeout: 20_000 });
  await expect(card.locator('.mt[role=group]')).toHaveCount(0);
  await expect(card.locator('[class*="lv-"]')).toHaveCount(0);
});
