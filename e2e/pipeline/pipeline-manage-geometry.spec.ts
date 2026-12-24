import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, uniq, archivePolling, DATA, type Page } from '../helpers.ts';
import { specFile, caller, block } from './panel-support.ts';
import { box, expectNoHOverflow } from '../ux-support.ts';
import { inkOf, expectInkCentered, diffBox } from '../raster.ts';

// The geometry specs of the MANAGE rework (Q19): the stepper bugs must not come back, so the sizes
// and the optical centering are pinned against the RASTER, not the DOM - a screenshot of the
// element, the ink pixels picked by a luma threshold, the ink bounding box measured against the
// element's own box (e2e/raster.ts). The DOM can only prove the layout numbers: the 64 px number
// input dominates its 28 px +/- cells (the pool stepper and the four section steppers: min, max,
// on grow, on shrink), the every box is the 84 px numwrap of the Metric collectors pattern, the
// chips are the 53 px pchip strip, the head-band state button sits flush right and vertically
// centered. every starts at 120 in the spec so one preset chip is active.
const SPEC = (name: string, extra = '') => `pipeline: ${name}
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: d1, title: One}, {id: d2, title: Two}]}
goal: {done: all}
pool: 1${extra}
start: a
steps:
  a:
    agent: {name: ${name}a, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
const dlg = (page: Page) => page.locator('#pipelinesDlg');
// A spec in the workspace catalog: only catalog specs show in the dialog's Start list.
const catalogSpec = (ws: string, name: string, text: string) => {
  const dir = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.yaml`), text);
};

// awaited: a fire-and-forget archive POST rejects with "Test ended" once the test's context closes and skips the next test
test.afterEach(async ({ page }) => { await archivePolling(page); });

// One stepper, DOM and raster: the number input is at least 1.8x each +/- cell, every glyph's ink
// is centered in its cell on both axes, the digits' ink is centered in the number input.
async function stepperGeometry(page: Page, stepper: ReturnType<ReturnType<typeof dlg>['locator']>, what: string) {
  const cells = stepper.locator('.pn-step-b');
  const num = stepper.locator('.pn-step-n');
  const [nb, c1, c2] = [await box(num), await box(cells.nth(0)), await box(cells.nth(1))];
  expect(Math.abs(c1.width - c2.width), `${what}: the cells are square`).toBeLessThanOrEqual(0.5);
  expect(nb.width, `${what}: the number input is at least 1.8x a cell (64px against 28px)`).toBeGreaterThanOrEqual(1.8 * c1.width);
  await expectInkCentered(cells.nth(0), `${what}: the minus glyph`);
  await expectInkCentered(cells.nth(1), `${what}: the plus glyph`);
  await expectInkCentered(num, `${what}: the digits`);
  // the hover highlight spans the full clickable cell: the paint of the hovered plus cell runs to
  // the stepper frame's inner right edge (the bare dialog button base once put a 6px right margin
  // on the cell, a 6px clickable strip inside the frame the highlight never covered)
  const plain = await stepper.screenshot();
  await cells.nth(1).hover();
  const hovered = await stepper.screenshot();
  const diff = diffBox(plain, hovered);
  expect(diff, `${what}: the hover paints the cell`).not.toBeNull();
  expect(diff!.right, `${what}: the highlight reaches the frame's right edge, no unhighlighted strip`).toBeGreaterThanOrEqual(diff!.w - 2.5);
  // and the clickable cell is the painted one: the button box ends where the frame's inner edge is
  const fb = await box(stepper);
  expect(Math.abs(c2.x + c2.width - (fb.x + fb.width - 1)), `${what}: the plus cell is flush with the frame's right edge`).toBeLessThanOrEqual(0.5);
  await page.mouse.move(0, 0); // leave the cell: later shots of the stepper must not carry the hover paint
}

test('the MANAGE geometry: the steppers, the number boxes, the chips, the label column, the head band', async ({ page }) => {
  const name = uniq('pgeo'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('geo', '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 120, min: 1, max: 3, on_shrink: 1, on_grow: 2}');
  expect(await call('pipeline_start', { spec: specFile('geo', auto) })).toContain('started geo');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'geo').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  // the head band: the state action sits flush right of the band and vertically centered in it
  const head = d.locator('.md-detail > .pl-head');
  const pause = head.getByRole('button', { name: 'Pause pipeline geo' });
  const [hb, pb] = [await box(head), await box(pause)];
  expect(Math.abs(pb.x + pb.width - (hb.x + hb.width)), 'the state button is flush right of the head band').toBeLessThanOrEqual(0.5);
  expect(Math.abs(pb.y + pb.height / 2 - (hb.y + hb.height / 2)), 'the state button is vertically centered in the band').toBeLessThanOrEqual(0.5);
  // the tab bars draw ONE bottom line: the bar's own border, the inactive tabs' own bottom border
  // stays transparent (the bar's border plus the tabs' own line once stacked into a 4px double
  // line). The active tab keeps its cyan underline, the vtabs sit flush at 0 gap inside the dialog.
  const tabBars = d.locator('.pl-tabs');
  await expect(tabBars).toHaveCount(2); // the RUNS | MANAGE | SPEC strip and the step tabs
  for (const bar of await tabBars.all()) {
    expect(await bar.evaluate((el) => getComputedStyle(el).borderBottomWidth), 'the bar carries the one bottom line').toBe('2px');
    const active = bar.locator('.active');
    expect(await active.evaluate((el) => getComputedStyle(el).borderBottomColor), 'the active tab keeps the cyan underline').toBe('rgb(79, 216, 255)');
    for (const t of await bar.locator(':scope > button:not(.active)').all())
      expect(await t.evaluate((el) => getComputedStyle(el).borderBottomColor), 'an inactive tab paints no second line').toBe('rgba(0, 0, 0, 0)');
  }
  const vtabs = await tabBars.first().locator(':scope > button').all();
  for (let i = 1; i < vtabs.length; i++) {
    const [a, b] = [await box(vtabs[i - 1]), await box(vtabs[i])];
    expect(Math.abs(b.x - (a.x + a.width)), 'the vtabs sit flush at 0 gap inside the dialog, no stray margin').toBeLessThanOrEqual(0.5);
  }
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  // the pool line stepper: the 64px number input over the 28px cells, every glyph ink-centered
  await stepperGeometry(page, d.locator('.pl-pool .pn-step'), 'the pool stepper');
  // the autoscale section: the dlgkit formation, one row per field, no hold row
  const secEl = d.locator('.se-sec', { hasText: 'Pool autoscale' });
  await expect(secEl.locator('.pl-mg-row')).toHaveCount(5);
  expect(await secEl.locator('.pl-mg-row').evaluateAll((els) => els.map((e) => e.dataset.field))).toEqual(['every', 'min', 'max', 'onGrow', 'onShrink']); // on shrink sits last, under on grow
  expect(await secEl.locator('.pl-mg-row').evaluateAll((els) => els.some((e) => e.textContent?.includes('keeps the pool')))).toBe(false); // no hold row anywhere
  // the four section steppers (min, max, on grow, on shrink): the pool stepper's geometry, cells 28px
  // wide, the number cell 64px
  for (const f of ['min', 'max', 'onGrow', 'onShrink']) {
    const row = d.locator(`.pl-mg-row[data-field="${f}"]`);
    const cells = row.locator('.pn-step-b');
    expect((await box(cells.nth(0))).width).toBeLessThanOrEqual(32.5);
    expect((await box(cells.nth(0))).width).toBeGreaterThanOrEqual(31.5);
    await stepperGeometry(page, row.locator('.pn-step'), `the ${f} stepper`);
  }
  // the every box: the muted mono unit sits INSIDE the box at its left edge, the value is
  // right-aligned mono, its digits end near the box's right edge
  const every = d.locator('.pl-mg-row[data-field="every"]');
  const wrap = every.locator('.numwrap');
  const unit = every.locator('.numwrap .unit');
  const [wb, ub, ib] = [await box(wrap), await box(unit), await box(every.locator('.pl-mg-inp'))];
  expect(ub.x, 'the unit sits inside the every box').toBeGreaterThan(wb.x);
  expect(ub.x + ub.width).toBeLessThan(ib.x + ib.width / 2); // left of the right-aligned digits
  expect(await every.locator('.pl-mg-inp').evaluate((el) => getComputedStyle(el).textAlign)).toBe('right');
  const ink = await inkOf(every.locator('.pl-mg-inp'));
  expect(ink.right, 'the digits end near the box edge: the right margin is one padding, not half the box').toBeGreaterThanOrEqual(ib.width - 13);
  // the preset chips: the 53px pchip strip, the active one cyan
  const chips = every.locator('.pchip');
  await expect(chips).toHaveText(['60', '120', '300', '900']);
  for (const c of await chips.all()) expect((await box(c)).width).toBeLessThanOrEqual(53.5);
  const on = every.locator('.pchip.on');
  await expect(on).toHaveText('120');
  expect(await on.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(79, 216, 255)'); // --cyan
  await expect(every.locator('.pchips').locator('.pchip:not(.on)').first().evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(79, 216, 255)');
  // the section formation: the title and its caption sit in the left column, the rows start right
  // of it, and nothing overflows the pane at the full dialog width
  const secHead = await box(secEl.locator('.se-sec-h'));
  const firstRow = await box(secEl.locator('.pl-mg-row').first());
  expect(secHead.x, 'the caption column sits left of the rows').toBeLessThan(firstRow.x);
  expect(firstRow.x - secHead.x).toBeGreaterThan(150); // the 200px header column of the pattern
  await expectNoHOverflow(d.locator('.md-detail'));
  // the label column is shrunk: every label ends within a hand's width of its control (the 140px
  // Settings track and the old 90px column left most of their air empty)
  for (const f of ['every', 'min', 'max', 'onShrink', 'onGrow']) {
    const row = d.locator(`.pl-mg-row[data-field="${f}"]`);
    const m = await row.evaluate((el) => {
      const l = el.querySelector('.se-l') as HTMLElement;
      const c = el.querySelector('.numwrap, .pn-step') as HTMLElement;
      return { gap: c.getBoundingClientRect().left - l.getBoundingClientRect().right, track: l.getBoundingClientRect().width };
    });
    expect(m.gap, `the ${f} label sits close to its control`).toBeLessThanOrEqual(14);
    expect(m.track, `the ${f} label column is the shrunk one, not the Settings 140px track`).toBeLessThanOrEqual(60);
  }
  // the SPEC tab of the same pipeline: the "Pool autoscale" heading keeps the md-detail section
  // gap (14px) under the steps block, and the first metric value rides the label's own line - no
  // empty label row above it, no row below for a single target
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  const sv = d.locator('.pl-spec');
  const svAuto = sv.locator('.pl-spec-auto');
  const [stepsB, headB] = [await box(sv.locator('.pl-spec-steps')), await box(svAuto.locator('.pl-lbl'))];
  expect(Math.abs((headB.y - (stepsB.y + stepsB.height)) - 14), 'the Pool autoscale heading keeps the 14px section gap under the steps').toBeLessThanOrEqual(0.5);
  const mt = svAuto.locator('.pl-spec-cfg', { hasText: 'metric targets' });
  await expect(mt.locator('.pl-spec-cv')).toHaveText('load row action');
  const [clB, cvB] = [await box(mt.locator('.pl-spec-cl')), await box(mt.locator('.pl-spec-cv'))];
  expect(Math.abs((clB.y + clB.height / 2) - (cvB.y + cvB.height / 2)), 'the first metric value rides the label\'s line').toBeLessThanOrEqual(0.5);
  await expect(svAuto.locator('.pl-spec-m')).toHaveCount(0); // a single target: no row below the label's line
  // the plain pipeline: the same pool stepper geometry, the head band Pause, nothing else on MANAGE
  expect(await call('pipeline_start', { spec: specFile('plain', SPEC('plainp')) })).toContain('started plainp');
  await d.locator('.md-row', { hasText: 'plainp' }).first().click();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  await stepperGeometry(page, d.locator('.pl-pool .pn-step'), 'the plain pool stepper');
  const plainHead = d.locator('.md-detail > .pl-head');
  await expect(plainHead.getByRole('button', { name: 'Pause pipeline plainp' })).toBeVisible();
  await expect(d.locator('.se-sec')).toHaveCount(0);
  await expect(d.locator('.pl-lbl', { hasText: 'Metric targets' })).toHaveCount(0);
  await expect(d.locator('.pl-mg-foot')).toHaveCount(0);
  // the pool line carries no state button any more: the action lives in the head band
  await expect(d.locator('.pl-pool .btn')).toHaveCount(0);
  // paused: the head band swaps to Resume, still flush right and centered
  expect((await post(page, '/api/pipelines/plainp/pause', { ws })).status()).toBe(200);
  const resume = plainHead.getByRole('button', { name: 'Resume pipeline plainp' });
  const [phb, rb] = [await box(plainHead), await box(resume)];
  expect(Math.abs(rb.x + rb.width - (phb.x + phb.width)), 'the Resume button is flush right of the head band').toBeLessThanOrEqual(0.5);
  expect(Math.abs(rb.y + rb.height / 2 - (phb.y + phb.height / 2)), 'the Resume button is vertically centered in the band').toBeLessThanOrEqual(0.5);
});

// The head band per state: START on a selected unstarted spec (the existing startSpec path), PAUSE
// on a running pipeline, RESUME on a paused one, and no button at all on an ended one. The spec
// name differs from the pipeline id, so the rail rows never share a data-name.
test('the head band state action per state: START, PAUSE, RESUME, nothing on an ended pipeline', async ({ page }) => {
  const name = uniq('pgeost'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  catalogSpec(ws, 'startme', SPEC('stp'));
  expect(await call('pipeline_start', { spec: specFile('stp', SPEC('stp')) })).toContain('started stp');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'stp').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  const head = d.locator('.md-detail > .pl-head');
  // a running pipeline: Pause in the band, the chip still reporting the state
  await expect(head.getByRole('button', { name: 'Pause pipeline stp' })).toBeEnabled();
  await expect(head.locator('.chip')).toHaveText('Running');
  // paused: Resume
  expect((await post(page, '/api/pipelines/stp/pause', { ws })).status()).toBe(200);
  await expect(head.getByRole('button', { name: 'Resume pipeline stp' })).toBeEnabled();
  await expect(head.locator('.chip')).toHaveText('Paused');
  // the catalog card carries no Start button any more; the selected spec's band holds START
  const row = d.locator('.md-row[data-name="startme"]');
  await expect(row.getByRole('button')).toHaveCount(0);
  await row.click();
  const start = head.getByRole('button', { name: 'Start pipeline startme' });
  await expect(start).toBeEnabled();
  // START runs the existing start path: the answer is read, the started pipeline is selected
  await start.click();
  await expect(d.locator('.md-row.sel')).toContainText(/stp-2/);
  await expect(d.locator('.md-detail h4')).toHaveText('stp-2');
  await expect(head.getByRole('button', { name: 'Pause pipeline stp-2' })).toBeEnabled();
  // ended: no state action in the band (the stop is the arbiter's tool, there is no HTTP route)
  expect(await call('pipeline_stop', { pid: 'stp-2' })).toContain('stopped stp-2');
  await d.locator('.md-row', { hasText: 'stp-2' }).first().click();
  await expect(d.locator('.md-detail h4')).toHaveText('stp-2');
  await expect(head.getByRole('button')).toHaveCount(0);
});
