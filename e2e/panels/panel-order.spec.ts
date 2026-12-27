import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, patch, open, say, tmp, jobsWorkspace, watchRunners, metricsUiOff, archivePolling, DATA, type Page } from '../helpers.ts';
import { specFile, caller } from '../pipeline/panel-support.ts';

// Phase: the strip's drag-reorder. The whole header row drags its zone past the 4px house threshold (under it the
// press stays today's collapse click), the drop splices the per-workspace panel-order.json (the metrics-ui.json
// pattern) and every later open reads it back: hidden and stale ids keep their slot in the file, a live panel
// missing from the store lands after its last same-kind sibling (a new pipeline) or at the end when the store never
// saw its kind, a junk or unparseable file falls back to the built-in rank order, and the VIEW menu reads the same
// effective order the strip places by. The drop slot prices the dragged zone as already gone (the zones below it
// close the gap), so a drag onto the neighbour's head swaps even when the zones are tall enough to fill most of the
// stack, where a rect-midpoint hit test put the swapping half out of reach; and the cursor stays the default at
// rest and carries the grabbing hand over the whole document only while a drag is armed.

test.afterEach(async ({ page }) => { await archivePolling(page); });

const strip = (page: Page) => page.locator('#panels section.pn').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.panel));
const sec = (page: Page, id: string) => page.locator(`#panels section.pn[data-panel="${id}"]`);
const tog = (page: Page, id: string) => sec(page, id).locator('.pn-tog');
const stored = async (page: Page, ws: string) => (await (await page.request.get(`/api/panels/ui?ws=${ws}`)).json()).order;
const panelLabels = (page: Page) => page.locator('#viewMenu label').evaluateAll((els) => els.map((e) => (e as HTMLElement).textContent.trim()));

// Press a zone header, arm past the threshold, drop in the lower half of another zone (the drop lands after it), release.
const drag = async (page: Page, from: string, to: string) => {
  const a = (await tog(page, from).boundingBox())!, b = (await sec(page, to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 6); // past the 4px threshold
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 4, { steps: 4 });
  await page.mouse.up();
};

const openItems = (notes: string, ws: string, n = 1) => writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), Array.from({ length: n }, (_, i) => `- [ ] 01-02-2026 open item ${i}`).join('\n') + '\n');

test('a header drag reorders the strip and persists per workspace; under the threshold the press stays the collapse click', async ({ page }) => {
  const notes = tmp('pord'), proj = tmp('pordproj'), p = await jobsWorkspace(page, {}, { notes, project: proj });
  await metricsUiOff(page, p.ws); // the bundled host-metrics collector would add a Metrics zone
  openItems(notes, p.ws, 3);
  for (const id of ['r1', 'r2']) p.set(id, { state: 'running', step: 'step' });
  await watchRunners(page, p.ws, p.name, ['r1', 'r2']);
  await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']); // the built-in rank order until the first drag
  // under the threshold the press is today's click: the zone folds, and unfolds on the next click
  const r = (await tog(page, 'open-items').boundingBox())!;
  await page.mouse.move(r.x + 20, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + 20, r.y + r.height / 2 + 3); // 3px: under the threshold
  await page.mouse.up();
  await expect(sec(page, 'open-items')).toHaveClass(/collapsed/);
  await tog(page, 'open-items').click();
  await expect(sec(page, 'open-items')).not.toHaveClass(/collapsed/);
  // the chat scroll stays pinned for the whole drag
  for (let i = 0; i < 6; i++) await say(page, p.ws, `line ${i} ${'x'.repeat(120)}`); // a chat long enough to scroll
  const log = page.locator('#log');
  await log.evaluate((e) => { e.scrollTop = 120; });
  // past the threshold the drag arms: drop Jobs below Open items
  await drag(page, 'jobs', 'open-items');
  await expect.poll(() => strip(page)).toEqual(['open-items', 'jobs']);
  await expect(sec(page, 'jobs')).not.toHaveClass(/collapsed/); // the release click folds nothing
  expect(await log.evaluate((e) => e.scrollTop)).toBe(120);
  expect(await stored(page, p.ws)).toEqual(['open-items', 'jobs']);
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', p.ws, 'panel-order.json'), 'utf8'))).toEqual({ order: ['open-items', 'jobs'] });
  // the VIEW menu reads the same effective order the strip places by (Metrics is switched off, but its row stays)
  await page.locator('#pview').click();
  expect((await panelLabels(page)).slice(-3)).toEqual(['Open items', 'Jobs', 'Metrics']);
  await page.locator('#pview').click();
  // the order survives the reload...
  await page.reload();
  await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['open-items', 'jobs']);
  // ...and the workspace keeps its own: a second workspace of the same project seeds the sibling's file
  // (the metrics-ui seeding rule) and tolerates the ids of panels it does not have
  const p2 = await jobsWorkspace(page, {}, { notes, project: proj });
  await metricsUiOff(page, p2.ws);
  for (const id of ['q1']) p2.set(id, { state: 'running', step: 'step' });
  await watchRunners(page, p2.ws, p2.name, ['q1']); // a panel event is what makes the page read the order
  await expect.poll(() => stored(page, p2.ws)).toEqual(['open-items', 'jobs']); // seeded from the newest sibling of the same project
  await expect.poll(() => strip(page)).toEqual(['jobs']); // the stale ids are ignored at render
  expect(existsSync(join(DATA, 'workspaces', p2.ws, 'panel-order.json'))).toBe(true);
  expect(await stored(page, p.ws)).toEqual(['open-items', 'jobs']); // untouched by the second workspace
});

test('a header drag swaps tall zones dropped onto the neighbour head and carries the grabbing hand only while armed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const notes = tmp('ptall'), p = await jobsWorkspace(page, {}, { notes });
  await metricsUiOff(page, p.ws); // the bundled host-metrics collector would add a Metrics zone
  openItems(notes, p.ws, 3);
  for (const id of ['r1', 'r2']) p.set(id, { state: 'running', step: 'step' });
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ jobs: { h: 3000 }, 'open-items': { h: 3000 } })), `jarvis.panels.${p.ws}`); // heights far past the cap: the fit squeezes both zones as tall as the stack allows
  await page.reload();
  await watchRunners(page, p.ws, p.name, ['r1', 'r2']);
  await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']);
  // the tall precondition the fix must hold for: the two zones fill more than half the room the stack grants
  expect(await page.evaluate(() => [...document.querySelectorAll('#panels > .pn')].reduce((a, e) => a + e.getBoundingClientRect().height, 0) / (document.querySelector('#panels') as HTMLElement).clientHeight)).toBeGreaterThan(0.5);
  // at rest the header reads as a plain title row: the default cursor, no grab hand on hover
  const t = (await tog(page, 'jobs').boundingBox())!;
  await page.mouse.move(t.x + 40, t.y + t.height / 2);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#panels .pn-tog')!).cursor)).toBe('default'); // not the hand: the button UA default is the hand, and the strip's rest state is a plain title row
  // the armed drag carries the grabbing hand over the whole document, not the handle alone (the pointer rides the other zones and the log mid-drag)
  await page.mouse.down();
  await page.mouse.move(t.x + 40, t.y + t.height / 2 + 6); // past the 4px threshold
  expect(await page.evaluate(() => document.documentElement.classList.contains('po-drag'))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#panels .pn-tog')!).cursor)).toBe('grabbing');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#log')!).cursor)).toBe('grabbing');
  await page.mouse.up();
  expect(await page.evaluate(() => document.documentElement.classList.contains('po-drag'))).toBe(false);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']); // the armed release over the own header reorders nothing
  // the swap follows the pointer at the neighbour's head: a drag onto the head area (the old no-op upper half) swaps
  const b = (await sec(page, 'open-items').boundingBox())!;
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2 + 6);
  await page.mouse.move(b.x + b.width / 2, b.y + 14, { steps: 4 }); // the head of the lower zone
  await page.mouse.up();
  await expect.poll(() => strip(page)).toEqual(['open-items', 'jobs']);
  await expect(sec(page, 'jobs')).not.toHaveClass(/collapsed/); // the release click after an armed drag folds nothing
  // and back: the bottom zone's header dragged up onto the head of the top one swaps too
  const j2 = (await tog(page, 'jobs').boundingBox())!, o2 = (await sec(page, 'open-items').boundingBox())!;
  await page.mouse.move(j2.x + j2.width / 2, j2.y + j2.height / 2);
  await page.mouse.down();
  await page.mouse.move(j2.x + j2.width / 2, j2.y + j2.height / 2 + 6);
  await page.mouse.move(o2.x + o2.width / 2, o2.y + 14, { steps: 4 }); // the head of the upper zone
  await page.mouse.up();
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']);
  await expect(sec(page, 'open-items')).not.toHaveClass(/collapsed/);
});

test('a stored order tolerates junk and unparseable files, keeps a hidden panel its slot, and appends a kind the store never saw', async ({ page }) => {
  const notes = tmp('ptol'), p = await jobsWorkspace(page, {}, { notes });
  await metricsUiOff(page, p.ws); // the bundled host-metrics collector would add a Metrics zone
  openItems(notes, p.ws, 2);
  for (const id of ['r1']) p.set(id, { state: 'running', step: 'step' });
  await watchRunners(page, p.ws, p.name, ['r1']);
  await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']);
  const file = join(DATA, 'workspaces', p.ws, 'panel-order.json');
  // a junk file reads as its string content only
  writeFileSync(file, JSON.stringify({ order: ['open-items', 5, null, 'jobs', 'nope'] }));
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['open-items', 'jobs']);
  // an unparseable file reads as absent: the built-in rank order
  writeFileSync(file, 'not json');
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']);
  // a live panel the store never saw has no same-kind sibling: it lands at the end (a brand-new kind)
  expect((await patch(page, '/api/panels/ui', { ws: p.ws, order: ['open-items'] })).ok()).toBe(true);
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['open-items', 'jobs']);
  // a hidden panel keeps its stored slot: unhiding puts it back in place
  expect((await patch(page, '/api/panels/ui', { ws: p.ws, order: ['jobs', 'open-items'] })).ok()).toBe(true);
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ 'open-items': { hidden: true } })), `jarvis.panels.${p.ws}`);
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs']);
  await page.locator('#pview').click();
  await page.locator('#viewMenu label', { hasText: 'Open items' }).locator('input').check();
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items']); // the stored slot, not the end
});

test('a new pipeline lands after its same-kind sibling in the stored order, whatever its panelId spells', async ({ page }) => {
  const notes = tmp('ppipe'), p = await jobsWorkspace(page, {}, { notes });
  await metricsUiOff(page, p.ws); // the bundled host-metrics collector would add a Metrics zone
  openItems(notes, p.ws, 2);
  for (const id of ['r1']) p.set(id, { state: 'running', step: 'step' });
  await watchRunners(page, p.ws, p.name, ['r1']);
  const call = caller(page, p.ws);
  const PIPE = (name: string) => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i0, title: Item 0}]}
goal: {done: 1}
pool: 1
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
  await call('pipeline_start', { spec: specFile('one', PIPE('one')) });
  await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'pipeline:one', 'open-items']); // no store: the built-in rank order
  // a stored order the pipeline kind never saw: the pipeline lands at the end, an upgrade never rearranges
  expect((await patch(page, '/api/panels/ui', { ws: p.ws, order: ['jobs', 'open-items'] })).ok()).toBe(true);
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'open-items', 'pipeline:one']);
  // a new pipeline lands after its same-kind sibling in the store, not by its panelId spelling ('aaa' sorts before 'one')
  expect((await patch(page, '/api/panels/ui', { ws: p.ws, order: ['jobs', 'pipeline:one', 'open-items'] })).ok()).toBe(true);
  await page.reload(); await open(page, p.wsName);
  await expect.poll(() => strip(page)).toEqual(['jobs', 'pipeline:one', 'open-items']);
  await call('pipeline_start', { spec: specFile('aaa', PIPE('aaa')) });
  await expect.poll(() => strip(page)).toEqual(['jobs', 'pipeline:one', 'pipeline:aaa', 'open-items']);
  expect(await stored(page, p.ws)).toEqual(['jobs', 'pipeline:one', 'open-items']); // the render wove it in; the file says what the drops wrote
});
