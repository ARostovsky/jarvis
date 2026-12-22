import { test, expect, createWs, open, post, uniq, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller, block } from './panel-support.ts';

// The MANAGE tab's batch: every control stages into a per-pid draft and nothing leaves the page
// until Confirm applies the whole batch (one manage patch, plus one pool call when a pool value is
// staged); Revert drops the draft. And the fact strip of a pool above the autoscale ceiling: one
// sentence, no buttons, gone the moment the condition is false - the shown (draft) max counts.
const SPEC = (name: string, pool = 1, extra = '') => `pipeline: ${name}
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: d1, title: One}, {id: d2, title: Two}]}
goal: {done: all}
pool: ${pool}${extra}
start: a
steps:
  a:
    agent: {name: ${name}a, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
const dlg = (page: Page) => page.locator('#pipelinesDlg');

// awaited: a fire-and-forget archive POST rejects with "Test ended" once the test's context closes and skips the next test
test.afterEach(async ({ page }) => { await archivePolling(page); });

// Nothing leaves the page until Confirm: staging edits fires no manage and no pool request, then
// Confirm sends exactly one of each and the batch lands.
test('the MANAGE batch: no network write while staging, Confirm sends one manage patch and one pool call', async ({ page }) => {
  const name = uniq('pbatch'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('bt', 1, '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 50, on_shrink: 1, on_grow: 2}');
  expect(await call('pipeline_start', { spec: specFile('bt', auto) })).toContain('started bt');
  await page.setViewportSize({ width: 1400, height: 900 });
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname.includes('/api/pipelines/bt/')) writes.push(new URL(r.url()).pathname); });
  await block(page, 'bt').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dlg(page)).toBeVisible();
  await dlg(page).locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  const d = dlg(page);
  // stage one edit of every kind: a stepper cell, a typed field, a preset chip, a target removal,
  // and the pool - none of them may talk to the server
  await d.getByRole('button', { name: 'Autoscale min: increase' }).click();
  await d.locator('.pl-mg-row[data-field="every"] .pl-mg-inp').fill('120');
  await d.locator('.pl-mg-row[data-field="every"] .pl-mg-inp').press('Enter');
  await d.getByRole('button', { name: 'Set the tick of pipeline bt to 300 seconds' }).click();
  await d.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(d.locator('.pl-mg-count')).toHaveText('3 fields staged');
  expect(writes, 'no staged edit writes anything').toEqual([]);
  // Confirm: the whole batch goes out as one manage patch and one pool call, nothing more
  await d.getByRole('button', { name: 'Apply the staged values of pipeline bt' }).click();
  await expect(d.locator('.pl-mg-count')).toHaveText('2 fields overridden');
  await expect.poll(() => writes.filter((u) => u.endsWith('/manage')).length).toBe(1); // one manage patch for every field
  await expect.poll(() => writes.filter((u) => u.endsWith('/pool')).length).toBe(1); // one pool call for the staged pool
  expect(writes.length, 'Confirm sends the patch and the pool call, nothing else').toBe(2);
  const ov = async () => (await (await page.request.get(`/api/pipelines?ws=${ws}`)).json()).pipelines[0].overrides;
  expect(await ov()).toEqual({ every: 300, min: 2 }); // the staged batch landed whole
});

// The fact strip of a pool above the autoscale ceiling: shown while the pool sits above the shown
// (draft) max, before and after Confirm, gone the moment either side moves.
test('the pool-above-max strip: appears when the max sits below the pool, leaves when the max rises or the pool drops', async ({ page }) => {
  const name = uniq('pwarn'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  // pool 3 over max 2: the strip is there from the first paint of the tab
  const auto = SPEC('pw', 3, '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 2}');
  expect(await call('pipeline_start', { spec: specFile('pw', auto) })).toContain('started pw');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'pw').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  const strip = d.locator('.pl-mg-warn');
  await expect(strip).toHaveText('Pool 3 sits above autoscale max 2');
  // the strip is the house warn material: the olive fill and the 2px amber left edge, one line
  const cs = await strip.evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, borderLeft: s.borderLeftWidth + ' ' + s.borderLeftColor, color: s.color }; });
  expect(cs.bg).toBe('rgb(51, 41, 15)'); // var(--warn-bg)
  expect(cs.borderLeft).toBe('2px rgb(240, 180, 90)'); // var(--amber)
  // a staged max above the pool hides the strip before any write
  await d.getByRole('button', { name: 'Autoscale max: increase' }).click();
  await expect(strip).toHaveCount(0);
  await d.getByRole('button', { name: 'Discard the staged values of pipeline pw' }).click();
  await expect(strip).toHaveText('Pool 3 sits above autoscale max 2'); // the drop restores the fact
  // Confirm the raised ceiling: the strip stays away, the write made it true
  await d.getByRole('button', { name: 'Autoscale max: increase' }).click();
  await d.getByRole('button', { name: 'Apply the staged values of pipeline pw' }).click();
  await expect(strip).toHaveCount(0);
  // the pool rising above the ceiling again brings the strip back with the new numbers
  expect((await post(page, '/api/pipelines/pw/pool', { ws, value: 4 })).ok()).toBe(true);
  await expect(strip).toHaveText('Pool 4 sits above autoscale max 3');
  // and the pool dropping below the ceiling takes it away
  expect((await post(page, '/api/pipelines/pw/pool', { ws, value: 2 })).ok()).toBe(true);
  await expect(strip).toHaveCount(0);
});
