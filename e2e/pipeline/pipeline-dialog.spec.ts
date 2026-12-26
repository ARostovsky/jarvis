import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, DATA, open, post, patch, panelsOf, uniq, archivePolling, jobsWorkspace, fakeMetricCollector, metricsCleanup, type Page } from '../helpers.ts';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';
import { box, expectNoHOverflow, expectSameHeights } from '../ux-support.ts';

// The Pipelines dialog: a master-detail like Runners. The spec name (the catalog file) differs from the
// pipeline id, so the rail rows never share a data-name. Two steps so the passive flow has an arrow, pool 1 so the queue is easy to fill.
const SPEC = (name: string, extra = '') => `pipeline: ${name}
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: d1, title: One}, {id: d2, title: Two}, {id: d3, title: Three}]}
goal: {done: all}
pool: 1${extra}
start: a
steps:
  a:
    agent: {name: ${name}a, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: ${name}b, role: coder}
    workdir: none
    prompt: say done {{item.id}}
    on: {verified: done}
`;
const dlg = (page: Page) => page.locator('#pipelinesDlg');
const data = async (page: Page, ws: string, pid: string) => (await panelsOf(page, ws)).find((p) => p.panelId === `pipeline:${pid}`)?.data;
const escalated = (page: Page, ws: string, call: ReturnType<typeof caller>, pid: string, item: string) =>
  call('pipeline_advance', { pipeline: pid, item, verdict: 'failed', agent: agentOf(ws, item) });
// A spec in the workspace catalog: only catalog specs can start by name and show in the dialog's Start list.
const catalogSpec = (ws: string, name: string, text: string) => {
  const dir = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.yaml`), text);
};
const rail = (page: Page) => dlg(page).locator('.md-list');

// Classic scrollbars, panel-scrollbar.spec.ts style: every scrollbar here is a real one that takes
// width, so the folded-layout test below measures the layout a hidden or overlay bar would hide.
// Playwright cannot scope launch options to a single test, so the whole file runs with them.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar'] } });

// awaited: a fire-and-forget archive POST rejects with "Test ended" once the test's context closes and skips the next test
test.afterEach(async ({ page }) => { await archivePolling(page); await metricsCleanup(page); });

test('the master-detail frame: widths, the rail with chips, the detail head, the steps flow, the Needs you answers', async ({ page }) => {
  const name = uniq('pdlg'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'cat', SPEC('dlg').replace('pool: 1', 'pool: 2'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'cat' })).toContain('started dlg');
  await escalated(page, ws, call, 'dlg', 'd1');
  await expect.poll(async () => (await data(page, ws, 'dlg')).inFlight).toBe(1); // d2 runs at a; the escalated d1 holds the other slot
  await page.setViewportSize({ width: 1400, height: 900 });
  await block(page, 'dlg').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = dlg(page);
  await expect(d).toBeVisible();
  // the frame: the wide dialog width, the 280 px list column, the footer hint (no Save, no Cancel)
  expect((await box(d)).width).toBeGreaterThan(1200);
  expect((await box(d)).width).toBeLessThan(1209);
  expect((await box(rail(page))).width).toBe(280);
  await expect(d.locator('.dlg-foot')).toContainText('Every action applies at once; MANAGE stages a batch until its Confirm');
  await expect(d.locator('.dlg-foot').getByRole('button')).toHaveCount(0);
  // the rail: the running pipeline with its chips, then the catalog - the cards carry no Start
  // button any more (the selected spec's head band holds it), the running row none either
  await expect(rail(page).locator('.md-cap')).toHaveText(['Pipelines', 'Start a pipeline']);
  const runRow = rail(page).locator('.md-row.sel');
  await expect(runRow).toHaveText(/dlg/);
  await expect(runRow.locator('.chip')).toHaveText(['Running', '1 need you']);
  const catRow = rail(page).locator('.md-row[data-name="cat"]');
  await expect(catRow.getByRole('button')).toHaveCount(0);
  // the detail head band: pid, the state chip and the flush-right state action (Pause here)
  await expect(d.locator('.md-detail h4')).toHaveText('dlg');
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await expect(d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Pause pipeline dlg' })).toBeEnabled();
  // the three top-level tabs: the app tab style, RUNS active by default, the step tabs their own strip
  await expect(d.locator('.pl-vtab')).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  await expect(d.locator('.pl-vtab.active')).toHaveText('RUNS');
  // the steps as real tabs (Q42 B): the app tab style, the counts in parentheses, zeros hidden,
  // "All" counting the queue in, the cyan dot on the current step's tab
  await expect(d.locator('.pl-tabs:not(.pl-vtabs)')).toBeVisible();
  await expect(d.locator('.pl-tab')).toHaveText(['All (2)', 'a (1)', 'b']); // d2 runs at a, d3 waits in the queue; b holds nothing
  await expect(d.locator('.pl-tab.active')).toHaveText('All (2)');
  await expect(d.locator('.pl-tab .dot')).toHaveCount(1); // the current step
  // the item list: the table columns, the accordion of its four sections - Running open by default,
  // Queued, Skipped and Done folded, each header with its live count
  await expect(d.locator('.pl-thead')).toHaveText('ItemStepTitleTime');
  await expect(d.locator('.pl-sec-t')).toHaveText(['Running 1', 'Queued 1', 'Skipped 0', 'Done 0']);
  expect(await d.locator('.pl-fold').evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded')))).toEqual(['true', 'false', 'false', 'false']);
  await expect(d.locator('.pl-trow.run')).toHaveCount(1);
  await expect(d.locator('.pl-trow.run .pl-tid')).toHaveText('d2');
  await expect(d.locator('.pl-trow.q')).toHaveCount(0); // the Queued section is folded: its rows wait
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline dlg' }).click();
  await expect(d.locator('.pl-trow.q')).toHaveCount(1);
  await expect(d.locator('.pl-trow.q .pl-tid')).toHaveText('d3');
  // one line per run: every item row of the dialog list keeps the single-row tier
  const ths = await d.locator('.pl-scroll .pl-trow').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
  expect(Math.max(...ths) - Math.min(...ths)).toBeLessThanOrEqual(1);
  // every section folds on its own: Running folds and opens again
  await d.getByRole('button', { name: 'Fold the Running section of pipeline dlg' }).click();
  await expect(d.locator('.pl-trow.run')).toHaveCount(0);
  await d.getByRole('button', { name: 'Unfold the Running section of pipeline dlg' }).click();
  await expect(d.locator('.pl-trow.run')).toHaveCount(1);
  // needs you: the warn count, the reason, the who-decides line, five answers of one row and one style
  const need = d.locator('.esc-item', { hasText: 'd1' });
  const needChip = d.locator('.pl-lbl', { hasText: 'Needs you' }).locator('.chip');
  await expect(needChip).toHaveText('1');
  await expect(needChip).toHaveClass(/warn/); // the count chip is a needs-you state: the warn look, never the neutral fallback
  await expect(need.locator('.esc-why')).toContainText('step a verdict failed: no transition');
  await expect(need.locator('.esc-who')).toHaveText('Waiting for you');
  const answers = need.locator('.ans .btn');
  await expect(answers).toHaveText(['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun']);
  await expect(need.locator('.ans-h')).toHaveCount(0); // the printed hint lines are gone: each hint is a tooltip now
  await expectSameHeights([...await answers.all()]);
  // one row: every button shares the top edge, and the five columns are equally wide
  const ab = [...await answers.all()].map((b) => box(b));
  const pos = await Promise.all(ab);
  expect(Math.max(...pos.map((p) => p.y)) - Math.min(...pos.map((p) => p.y))).toBeLessThanOrEqual(1);
  expect(Math.max(...pos.map((p) => p.width)) - Math.min(...pos.map((p) => p.width))).toBeLessThanOrEqual(1);
  // the hint is the house .cf-tip: hidden until hover, open on hover, closed on leave, open on keyboard focus
  const tip = need.locator('.ans-col .cf-tip').first();
  await expect(tip).toBeHidden();
  await answers.nth(0).hover();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('run the failed step again');
  await need.locator('.esc-who').hover();
  await expect(tip).toBeHidden();
  await answers.nth(0).focus();
  await expect(tip).toBeVisible();
  // the answers ride the unified family height of the dialog (--pl-row-h = --btn-h)
  expect((await box(answers.first())).height).toBeGreaterThan(33.5);
  expect((await box(answers.first())).height).toBeLessThan(34.5);
  // no "Resolve done" anywhere
  await expect(d.getByRole('button', { name: /resolve done/i })).toHaveCount(0);
  // at 900 x 700 the list is a horizontal strip above the detail
  await page.setViewportSize({ width: 900, height: 700 });
  const lb = await box(rail(page)), dbb = await box(d.locator('.md-detail'));
  expect(lb.y).toBeLessThan(dbb.y);
  expect(lb.height).toBeLessThan(80);
});

test('Start from the list reads the JSON answer, selects the started pipeline and shows it, not "not running"', async ({ page }) => {
  const name = uniq('pdlgstart'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'cat', SPEC('st2'));
  await page.setViewportSize({ width: 1400, height: 900 });
  // the dialog opens from a pipeline panel, so bring one up first, then use the catalog's Start for a second pipeline of the same spec
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'cat' })).toContain('started st2');
  const d = dlg(page);
  await block(page, 'st2').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await call('pipeline_stop', { pid: 'st2' });
  await expect(d.locator('.md-detail h4')).toHaveText('st2'); // the ended pipeline keeps its panel a while: its detail still shows
  // Start from the head band of the selected spec: the answer is JSON, the id comes from the parsed text, never from the raw response
  await d.locator('.md-row[data-name="cat"]').click();
  await d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Start pipeline cat' }).click();
  const selRow = d.locator('.md-row.sel');
  await expect(selRow).toHaveText(/st2/);
  await expect(selRow).not.toHaveText(/warning|\\/); // the old bug captured the escaped tail of the JSON string
  await expect(d.locator('.md-detail h4')).toHaveText('st2-2');
  await expect(d.locator('.md-detail')).not.toContainText('not running');
  await expect(d.locator('.md-detail')).not.toContainText('has ended');
});

test('a pipeline whose panel is gone says it ended in one sentence', async ({ page }) => {
  const name = uniq('pdlgend'), ws = await createWs(page, name);
  await open(page, name);
  for (let i = 1; i <= 6; i++) catalogSpec(ws, `cat${i}`, SPEC(`fin${i}`));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'cat1' })).toContain('started fin1');
  const d = dlg(page);
  await block(page, 'fin1').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await expect(d.locator('.md-detail h4')).toHaveText('fin1');
  await call('pipeline_stop', { pid: 'fin1' }); // its panel stays a while: the detail still shows it
  for (let i = 2; i <= 6; i++) { // five more ended pipelines push the first one's panel out of the list
    expect(await call('pipeline_start', { spec: `cat${i}` })).toContain(`started fin${i}`);
    await call('pipeline_stop', { pid: `fin${i}` });
  }
  await expect(d.locator('.md-detail')).toContainText('fin1 has ended. Start it again from the list.');
});

test('an invalid spec sorts after the valid ones, shows its file name only and cannot start', async ({ page }) => {
  const name = uniq('pdlgbad'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'good', SPEC('goodp'));
  catalogSpec(ws, 'zbad', `pipeline: broken\nversion: 2\nsource: {kind: list, items: [{id: d1, title: One}]}\ngoal: {done: all}\nstart: nope\nsteps:\n  a:\n    agent: {name: x, role: coder}\n    prompt: p\n    on: {verified: done}\n`);
  await page.setViewportSize({ width: 1400, height: 900 });
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'good' })).toContain('started goodp');
  await block(page, 'goodp').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = dlg(page);
  const rows = d.locator('.md-list .md-row');
  await expect(rows).toHaveCount(3); // the pipeline, the valid spec, the invalid one
  const names = () => rows.evaluateAll((els) => els.map((e) => e.dataset.name));
  expect(await names()).toEqual(['goodp', 'good', 'zbad']); // the invalid spec sorts after all valid ones
  const bad = d.locator('.md-row[data-name="zbad"]');
  await expect(bad.locator('.chip')).toHaveText('Invalid');
  await expect(bad.locator('.md-sub')).toContainText('zbad.yaml');
  await expect(bad.locator('.md-sub')).not.toContainText('/');
  expect(await bad.locator('.md-sub').getAttribute('title')).toContain(join(DATA, 'workspaces', ws, 'pipelines', 'zbad.yaml')); // the full text keeps the absolute path
  await expect(bad.getByRole('button')).toHaveCount(0); // the cards carry no Start any more
  await bad.click();
  const start = d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Start pipeline zbad' });
  await expect(start).toBeDisabled();
  expect(await start.getAttribute('title')).toBe('Invalid spec');
  // the detail of the invalid spec: the short reason and the Disabled everywhere switch
  await bad.click();
  await expect(d.locator('.md-detail h4')).toHaveText('zbad');
  await expect(d.locator('.md-detail .chip')).toHaveText('Invalid');
  await expect(d.locator('.pl-spec-err')).toContainText('zbad.yaml');
  await expect(d.locator('.md-detail [role=switch]')).toBeVisible();
});

test('Disabled everywhere: the switch applies at once, the row moves to the lower sublist, start is refused', async ({ page }) => {
  const name = uniq('pdlgoff'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'off', SPEC('offp'));
  await page.setViewportSize({ width: 1400, height: 900 });
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'off' })).toContain('started offp');
  await block(page, 'offp').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = dlg(page);
  const row = d.locator('.md-row[data-name="off"]');
  await row.click(); // the spec detail: the switch
  const sw = d.locator('.md-detail [role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect(d.locator('.md-detail .sw-hint')).toContainText('Off: can be started in every workspace.');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#note')).toContainText('Saved');
  await expect(d.locator('.md-cap', { hasText: 'Disabled everywhere' }).locator('.chip')).toHaveText('1');
  await expect(row).toHaveClass(/dis/);
  const start = d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Start pipeline off' });
  await expect(start).toBeDisabled();
  expect(await start.getAttribute('title')).toBe('Disabled everywhere. Turn it off to start this pipeline.');
  expect(JSON.parse(readFileSync(join(DATA, 'pipeline-settings.json'), 'utf8'))).toEqual({ globalEnabled: { off: false } });
  const info = async () => ((await (await page.request.get(`/api/pipelines?ws=${ws}`)).json()).specs as any[]).find((s) => s.name === 'off');
  await expect.poll(async () => (await info())?.globalEnabled).toBe(false);
  const r = await post(page, '/api/pipelines/start', { ws, spec: 'off' });
  expect(r.status()).toBe(409);
  expect(await r.text()).toBe('off is disabled everywhere');
  // the running pipeline of the spec keeps running while the flag is off
  expect((await data(page, ws, 'offp')).status).toBe('running');
  await sw.click(); // off again: the row leaves the sublist and Start works
  await expect(d.locator('.md-cap', { hasText: 'Disabled everywhere' })).toHaveCount(0);
  await expect(start).toBeEnabled();
  const again = await post(page, '/api/pipelines/start', { ws, spec: 'off' });
  expect(again.ok()).toBe(true);
  expect(await again.text()).toContain('started offp-2');
});

test('the answers: retry, the move box with its Escape, mark done; the escalation dialog returns the focus to Decide', async ({ page }) => {
  const name = uniq('pdlesc'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('dlge', SPEC('dlge')) });
  await escalated(page, ws, call, 'dlge', 'd1');
  await escalated(page, ws, call, 'dlge', 'd2'); // the cap holds every new item, so a resolve has a free slot
  await page.setViewportSize({ width: 1400, height: 900 });
  // the panel row has the Decide button; it opens the escalation dialog with the reason and the who line
  const row = line(page, 'dlge', 'd1');
  const decide = row.getByRole('button', { name: 'Decide on d1 of dlge' });
  await decide.click();
  const d = page.locator('#escalateDlg');
  await expect(d).toBeVisible();
  await expect(d.locator('#escTitle')).toHaveText('d1 needs you');
  await expect(d.locator('#escSub')).toHaveText('pipeline dlge, step a');
  await expect(d.locator('.esc-why')).toContainText('step a verdict failed: no transition');
  await expect(d.locator('.esc-who')).toHaveText('Waiting for you');
  await expect(d.locator('.dlg-x')).toHaveCount(1);
  const close = d.locator('.dlg-foot').getByRole('button', { name: 'Close' });
  expect((await box(close)).height).toBeLessThan(29); // smaller than the 30 px decide buttons
  // after closing, the focus returns to the row's Decide
  await close.click();
  await expect(d).toBeHidden();
  await expect(decide).toBeFocused();
  // the move box: select plus Move and Cancel, Escape restores the five answers and the dialog stays open
  await decide.click();
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Move to a step item d1 of pipeline dlge' }).click();
  const mv = d.locator('.ans-move');
  await expect(mv.locator('select')).toHaveAttribute('aria-label', 'Move to step');
  await expect(mv.getByRole('button', { name: 'Move item d1 of pipeline dlge to a step' })).toBeVisible();
  await mv.getByRole('button', { name: 'Cancel moving item d1 of pipeline dlge to a step' }).click();
  await expect(d.locator('.ans .btn')).toHaveCount(5);
  await d.getByRole('button', { name: 'Move to a step item d1 of pipeline dlge' }).click();
  await expect(mv).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(d).toBeVisible(); // the dialog stays open
  await expect(d.locator('.ans .btn')).toHaveCount(5);
  // move for real: the picker appears, the item moves to b
  await d.getByRole('button', { name: 'Move to a step item d1 of pipeline dlge' }).click();
  await d.locator('select').selectOption('b');
  await d.getByRole('button', { name: 'Move item d1 of pipeline dlge to a step' }).click();
  await expect(d).toBeHidden();
  await expect(line(page, 'dlge', 'd1')).toHaveAttribute('data-state', 'running');
  await expect(line(page, 'dlge', 'd1').locator('.pst')).toHaveText('b');
  // Mark done: needs the note, the item lands in the finished group; with its row gone the focus falls back to the section header
  await escalated(page, ws, call, 'dlge', 'd1');
  await line(page, 'dlge', 'd1').getByRole('button', { name: 'Decide on d1 of dlge' }).click();
  await d.getByRole('button', { name: 'Mark done item d1 of pipeline dlge' }).click();
  const done = d.locator('.ans-move input');
  // N6O-2: the done note keeps the look the composer draft rule used to give every input
  await expect(done).toHaveCSS('padding', '14px 16px');
  await expect(done).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(done).toHaveCSS('border-top-width', '0px');
  await expect(done).toHaveCSS('font-family', 'Rajdhani, sans-serif');
  await done.fill('closed by hand');
  await d.getByRole('button', { name: 'Resolve item d1 of pipeline dlge as done' }).click();
  await expect(d).toBeHidden();
  await expect(block(page, 'dlge').locator('.pn-tog')).toBeFocused(); // the row is gone: the section header gets the focus
  const dd = dlg(page);
  await expect((await data(page, ws, 'dlge')).done).toBe(1);
  await block(page, 'dlge').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dd).toBeVisible();
  // the finished item sits in the Done section of the accordion, folded on the first open
  await expect(dd.locator('.pl-sec-t', { hasText: 'Done' })).toHaveText('Done 1');
  await expect(dd.locator('.pl-sec-t', { hasText: 'Skipped' })).toHaveText('Skipped 0');
  expect(await dd.locator('.pl-fold').last().getAttribute('aria-expanded')).toBe('false');
  await dd.getByRole('button', { name: 'Unfold the Done section of pipeline dlge' }).click();
  await expect(dd.locator('.pl-fold').last()).toHaveAttribute('aria-expanded', 'true');
  await expect(dd.locator('.pl-scroll .pl-trow[data-item="d1"]')).toHaveClass(/done/);
});

test('the queue summary and Add next from queue: one click while running, armed while paused', async ({ page }) => {
  const name = uniq('pdlgq'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('dlgq', SPEC('dlgq').replace('pool: 1', 'pool: 2').replace('escalate: {to: user}', 'escalate: {to: user, open_escalations: 1}')) });
  await escalated(page, ws, call, 'dlgq', 'd1'); // d1 escalates and holds its slot; the cap of one open escalation holds d3
  await call('pipeline_advance', { pipeline: 'dlgq', item: 'd2', verdict: 'verified', agent: agentOf(ws, 'd2') });
  await call('pipeline_advance', { pipeline: 'dlgq', item: 'd2', verdict: 'verified', agent: agentOf(ws, 'd2') }); // d2 done: a slot frees, the cap still holds every new item
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x1', title: 'Extra' } }); // waits in the queue
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'dlgq').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  // the queue is a real section of the one item list, folded on the first open: the header counts,
  // the head rows show in the same table structure, no "and more" while the whole queue fits the head
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 2');
  await expect(d.locator('.pl-trow.q')).toHaveCount(0); // folded until the header opens it
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline dlgq' }).click();
  await expect(d.locator('.pl-trow.q')).toHaveCount(2);
  expect(await d.locator('.pl-trow.q').evaluateAll((r) => r.map((x) => (x as HTMLElement).dataset.item))).toEqual(['x1', 'd3']);
  await expect(d.locator('.pl-trow.q .pl-tstep')).toHaveText(['queued', 'queued']);
  await expect(d.locator('.pl-trow.q .pl-ttitle')).toHaveText(['Extra', 'Three']); // the queue rows carry their item's title, never a bare dash
  await expect(d.locator('.pl-more')).toHaveCount(0);
  await d.getByRole('button', { name: 'Start the head item of the queue of pipeline dlgq' }).click();
  await expect(line(page, 'dlgq', 'x1')).toHaveAttribute('data-state', 'running');
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 1');
  await expect(d.locator('.pl-trow.q')).toHaveCount(1);
  // while paused: the first click only arms it
  expect((await post(page, '/api/pipelines/dlgq/pause', { ws })).status()).toBe(200);
  await escalated(page, ws, call, 'dlgq', 'x1'); // x1 escalates while paused: its slot is held, the queue is held
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x2', title: 'Also' } }); // queues while paused
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 2');
  expect(await d.locator('.pl-trow.q').evaluateAll((r) => r.map((x) => (x as HTMLElement).dataset.item))).toEqual(['x2', 'd3']);
  await call('pipeline_advance', { pipeline: 'dlgq', item: 'd1', resolve: 'skip' }); // releases the held slot of the first escalation: Add next has room
  const next = d.getByRole('button', { name: 'Confirm: start the head item of the queue of pipeline dlgq' });
  await d.getByRole('button', { name: 'Start the head item of the queue of pipeline dlgq' }).click();
  await expect(next).toBeVisible();
  await expect(next).toHaveText('Confirm?');
  expect((await data(page, ws, 'dlgq')).queueIds).toEqual(['x2']); // armed sends nothing
  await page.waitForTimeout(350); // past the double-click guard
  await next.click();
  await expect(line(page, 'dlgq', 'x2')).toHaveAttribute('data-state', 'running');
  await expect((await data(page, ws, 'dlgq')).status).toBe('paused'); // the pipeline stays paused
});

// Q40 A + Q41 A + Q42 B in one state: the item list is a table (the sticky column header, one row
// per item, the flat 2px status bar, its own scroll), the queue is a section of the same list with
// its head rows, the "and M more" line and Show all, the steps are real tabs that filter the list,
// and an open without a pid auto-selects the pipeline with items in flight, or the first startable
// spec when nothing runs, so the pane never opens blank.
test('the table list, the expandable queue, the filtering step tabs, the auto-selected open', async ({ page }) => {
  const name = uniq('pdlgtbl'), ws = await createWs(page, name);
  await open(page, name);
  const items = Array.from({ length: 24 }, (_, n) => `{id: d${n + 1}, title: Item ${n + 1}}`).join(', ');
  catalogSpec(ws, 'tblspec', SPEC('tbl', '').replace('items: [{id: d1, title: One}, {id: d2, title: Two}, {id: d3, title: Three}]', `items: [${items}]`).replace('pool: 1', 'pool: 2'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'tblspec' })).toContain('started tbl');
  await expect.poll(async () => (await data(page, ws, 'tbl')).inFlight).toBe(2);
  await expect.poll(async () => (await data(page, ws, 'tbl')).queued).toBe(22);
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  // the open without a pid auto-selects the pipeline with items in flight
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  await expect(d).toBeVisible();
  await expect(d.locator('.md-detail h4')).toHaveText('tbl');
  await expect(d.locator('.md-row.sel')).toContainText('tbl');
  // the table list: the sticky column header, one row per running item, the flat status bar, no glow
  await expect(d.locator('.pl-thead')).toHaveText('ItemStepTitleTime');
  expect(await d.locator('.pl-thead').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  const rows = d.locator('.pl-scroll .pl-trow');
  // the accordion: Running open with the 2 running rows, the queue folded behind its header
  await expect(rows).toHaveCount(2);
  await expect(d.locator('.pl-trow.run')).toHaveCount(2);
  expect(await d.locator('.pl-trow.run .pl-tid').evaluateAll((x) => x.map((e) => e.textContent))).toEqual(['d1', 'd2']);
  expect(await d.locator('.pl-trow.run').first().evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
  // the queue section: folded on the first open; unfolded it shows the count, the pool hint, the
  // head rows and the "and M more" line
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 22');
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline tbl' }).click();
  await expect(rows).toHaveCount(8); // the 2 running rows + the 6 head rows of the queue
  await expect(d.locator('.pl-qhint')).toHaveText('the pool starts the next one when a slot frees');
  await expect(d.locator('.pl-trow.q')).toHaveCount(6);
  await expect(d.locator('.pl-trow.q .pl-tstep')).toHaveText(['queued', 'queued', 'queued', 'queued', 'queued', 'queued']);
  await expect(d.locator('.pl-more')).toHaveText('and 16 more');
  // Show all unfolds the whole queue into the same list, the box scrolls on its own
  await d.getByRole('button', { name: 'Show the whole queue of pipeline tbl' }).click();
  await expect(rows).toHaveCount(24);
  await expect(d.locator('.pl-trow.q')).toHaveCount(22);
  await expect(d.locator('.pl-more')).toHaveCount(0);
  const scroll = await d.locator('.pl-scroll').evaluate((el) => ({ own: el.scrollHeight > el.clientHeight, h: el.clientHeight }));
  expect(scroll.own).toBe(true);
  expect(scroll.h).toBeGreaterThan(300);
  await expectNoHOverflow(d.locator('.pl-scroll')); // the four columns fit the pane, ids and titles ellipsis
  // the Time column is content-locked like the panel's, never a fixed width: every time text fits
  // its cell, and all time cells share one right edge (a fixed 80px track clipped "running 1h 19m"
  // and left the shorter times ending at their own length)
  const cells = await d.locator('.pl-scroll .pl-trow .pl-ttime').evaluateAll((els) => els.map((e) => ({ w: (e as HTMLElement).scrollWidth, cw: e.clientWidth, r: e.getBoundingClientRect().right })));
  expect(cells.length).toBe(24);
  for (const c of cells) expect(c.w).toBeLessThanOrEqual(c.cw + 1);
  expect(Math.max(...cells.map((c) => c.r)) - Math.min(...cells.map((c) => c.r))).toBeLessThanOrEqual(0.5);
  // one row height for every row: the running and the queued rows share the template
  const hs = await d.locator('.pl-scroll .pl-trow').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.max(...hs) - Math.min(...hs)).toBeLessThanOrEqual(1);
  // the list scrolls by keyboard with the focus on it: it is the scrollable box itself, no trap
  // (the wheel is the browser's own action over the same box; headless e2e does not run it inside
  // a modal dialog, it was verified against the live instance)
  const list = d.locator('.pl-scroll');
  await list.evaluate((el) => { el.tabIndex = -1; (el as HTMLElement).focus(); el.scrollTop = 100; });
  await page.keyboard.press('PageDown');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  // the scroll survives the 2 s poll redraw: the body is rebuilt wholesale, so the view position
  // is carried across (anchored to its first visible row) or the list would jump back to the top
  await list.evaluate((el) => { el.scrollTop = 400; });
  await page.waitForTimeout(2300); // one poll tick re-renders the open dialog
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(250); // deep in the queue, not back at the top
  // the group header sticks flush under the column header and covers the rows behind it
  const flush = await list.evaluate((el) => {
    const sec = ([...el.querySelectorAll('.pl-sec-t')].find((s) => /^Queued /.test(s.textContent ?? '')))?.closest('.pl-sec') as HTMLElement; // the fold caret leads the section's own text now
    el.scrollTop += sec.getBoundingClientRect().top - el.getBoundingClientRect().top - 19; // a bit past its stick point
    const thead = el.querySelector('.pl-thead') as HTMLElement;
    const s = sec.getBoundingClientRect();
    const hit = document.elementFromPoint(s.left + 20, s.top + 5);
    return { gap: s.top - thead.getBoundingClientRect().bottom, hit: hit?.closest('.pl-sec') === sec };
  });
  expect(flush.gap).toBeLessThanOrEqual(0.5);
  expect(flush.hit).toBe(true);
  // a reopen of the same selection starts at the top: the carry lives one dialog session only
  await list.evaluate((el) => { el.scrollTop = 300; });
  await page.keyboard.press('Escape');
  await expect(d).not.toBeVisible();
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  expect(await d.locator('.pl-scroll').evaluate((el) => el.scrollTop)).toBe(0);
  await d.getByRole('button', { name: 'Fold the queue of pipeline tbl back to its head' }).click();
  await expect(rows).toHaveCount(8);
  // the step tabs: the counts in parentheses, zeros hidden, All counts the queue in, the dot on the current step
  await expect(d.locator('.pl-tab')).toHaveText(['All (24)', 'a (2)', 'b']);
  await expect(d.locator('.pl-tab.active')).toHaveText('All (24)');
  await expect(d.locator('.pl-tab .dot')).toHaveCount(1); // step a holds every item: it is the current step
  // a step tab narrows every section of the accordion: the running rows of the step stay, the
  // queued ones (no step yet) empty out, and the one header set stays - no note-and-clear row
  await d.locator('.pl-tab').filter({ hasText: 'a (2)' }).click();
  await expect(d.locator('.pl-sec-t')).toHaveText(['Running 2', 'Queued 0', 'Skipped 0', 'Done 0']);
  await expect(rows).toHaveCount(2);
  await expect(d.locator('.pl-trow.q')).toHaveCount(0);
  await expect(d.locator('.pl-filter')).toHaveCount(0); // the old filter note is gone for good
  // ALL resets the filter: the queue section comes back with its rows
  await d.locator('.pl-tab').filter({ hasText: 'All (24)' }).click();
  await expect(rows).toHaveCount(8);
  // nothing runs anymore: the next open without a pid auto-selects the first startable spec
  await call('pipeline_stop', { pid: 'tbl' });
  await expect.poll(async () => (await data(page, ws, 'tbl')).status).toBe('stopped');
  await page.keyboard.press('Escape');
  await expect(d).not.toBeVisible();
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  await expect(d.locator('.md-detail h4')).toHaveText('tblspec');
  await expect(d.locator('.md-detail [role=switch]')).toBeVisible();
});

// The folded dialog under the 900 px fold: the detail pane is the one scroll region. The item list
// gives up its own inner scroll and grows instead, so no row hides behind the pane's scrollbar and
// the last row is fully reachable with it. Classic scrollbars like panel-scrollbar.spec.ts (file
// level, Playwright cannot scope launch options to one test): the bar takes real width, exactly
// the layout a nested inner box used to break.
test('under the 900 px fold the pane is the one scroll region: the list grows, every row reachable, no horizontal overflow', async ({ page }) => {
  const name = uniq('pdlgfold'), ws = await createWs(page, name);
  await open(page, name);
  const items = Array.from({ length: 24 }, (_, n) => `{id: d${n + 1}, title: Item ${n + 1}}`).join(', ');
  catalogSpec(ws, 'foldspec', SPEC('fold', '').replace('items: [{id: d1, title: One}, {id: d2, title: Two}, {id: d3, title: Three}]', `items: [${items}]`).replace('pool: 1', 'pool: 2'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'foldspec' })).toContain('started fold');
  await expect.poll(async () => (await data(page, ws, 'fold')).inFlight).toBe(2);
  await expect.poll(async () => (await data(page, ws, 'fold')).queued).toBe(22);
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline fold' }).click(); // the accordion folds the queue on the first open
  await d.getByRole('button', { name: 'Show the whole queue of pipeline fold' }).click();
  await expect(d.locator('.pl-scroll .pl-trow')).toHaveCount(24);
  // 930/800/740 wide viewports put the dialog at 892/752/702 px: the whole 700-900 fold range
  for (const w of [930, 800, 740]) {
    await page.setViewportSize({ width: w, height: 700 });
    await page.waitForTimeout(150);
    const g = await d.evaluate((el) => {
      const pane = el.querySelector('.md-detail') as HTMLElement;
      const list = el.querySelector('.pl-scroll') as HTMLElement;
      const rows = [...list.querySelectorAll('.pl-trow')] as HTMLElement[];
      const last = rows[rows.length - 1];
      pane.scrollTop = pane.scrollHeight; // the pane scrollbar dragged to its bottom stop
      const pr = pane.getBoundingClientRect();
      const bar = pane.offsetWidth - pane.clientWidth; // the classic bar takes real width
      const b = last.getBoundingClientRect();
      return {
        dialogW: Math.round(el.getBoundingClientRect().width),
        paneScrolls: pane.scrollHeight > pane.clientHeight,
        paneBar: bar,
        listOverflow: getComputedStyle(list).overflowY,
        listInnerScroll: list.scrollHeight - list.clientHeight,
        lastBottomInPane: Math.round(b.bottom - pr.bottom),
        // the accordion's folded Skipped and Done heads are the only content below the queue: the list's last child ends at the pane's bottom stop, so no dead space hides a trapped box
        contentEndInPane: Math.round((list.lastElementChild as HTMLElement).getBoundingClientRect().bottom - pr.bottom),
        lastRightOfBar: Math.round(b.right - (pr.right - bar)), // past 0 the row would reach behind the bar
      };
    });
    expect(g.dialogW).toBeGreaterThanOrEqual(700);
    expect(g.dialogW).toBeLessThanOrEqual(900);
    expect(g.paneScrolls).toBe(true); // the pane is the one scroll region
    expect(g.paneBar).toBeGreaterThan(0); // its scrollbar is real and takes width
    expect(g.listOverflow).toBe('visible'); // the list gave up its own inner scroll
    expect(g.listInnerScroll).toBe(0); // and grew instead: nothing left inside it to scroll
    expect(g.lastBottomInPane).toBeLessThanOrEqual(1); // the last row fully reachable at the stop, above the folded heads
    expect(g.contentEndInPane).toBeGreaterThanOrEqual(-24); // the list content ends at the stop: below the last row only the folded heads and the pane's own 20 px bottom padding
    expect(g.lastRightOfBar).toBeLessThanOrEqual(0); // the last row stays clear of the pane's bar
    await expectNoHOverflow(d); // nothing overflows horizontally at the fold
  }
  // a collapsed section only changes the list height: the queue folded back to its head leaves
  // the pane the one scroll region, no trapped inner box appears
  await d.getByRole('button', { name: 'Fold the queue of pipeline fold back to its head' }).click();
  await expect(d.locator('.pl-scroll .pl-trow')).toHaveCount(8);
  const g = await d.evaluate((el) => {
    const pane = el.querySelector('.md-detail') as HTMLElement;
    const list = el.querySelector('.pl-scroll') as HTMLElement;
    return { paneScrolls: pane.scrollHeight > pane.clientHeight, listOverflow: getComputedStyle(list).overflowY, listInnerScroll: list.scrollHeight - list.clientHeight };
  });
  expect(g.listOverflow).toBe('visible');
  expect(g.listInnerScroll).toBe(0);
  await expectNoHOverflow(d);
});

test('the pool line, the Auto toggle and the limits text; a plain spec has no auto affordances', async ({ page }) => {
  const name = uniq('pauto'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('auto', '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('auto', auto) })).toContain('started auto');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'auto').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  // a spec WITH pool_autoscale shows the same three tabs as a plain one
  await expect(d.locator('.pl-vtab')).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  // the pool line lives on the MANAGE tab: the head band holds the state action, not the pane
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  await expect(d.locator('.pl-vtab.active')).toHaveText('MANAGE');
  await expect(d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Pause pipeline auto' })).toBeEnabled();
  const poolTxt = d.locator('.pl-pool-t');
  await expect(poolTxt).toHaveText(/^Pool: auto$/); // the count lives in the stepper, not in the label
  const autoBtn = d.getByRole('button', { name: 'Hand the pool of pipeline auto back to autoscale' });
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 1 to 3, max 50');
  await expectSameHeights([d.locator('.pl-pool .pn-step'), autoBtn]); // one row height: the stepper and the Auto toggle sit flush
  // a manual change stages into the batch: the line says manual, the stepper shows the number, the
  // server still owns the pool until Confirm lands (the toggle keeps its pressed state)
  await d.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(poolTxt).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('2');
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  // Auto hands the pool back: the staged value leaves the batch with it, nothing was ever sent
  await autoBtn.click();
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(poolTxt).toHaveText('Pool: auto');
  await expect(d.locator('.pl-mg-foot .btn')).toHaveCount(0); // the batch is empty again
  // a spec without a pool_autoscale section: manual, no toggle, just the max
  const plain = SPEC('plain');
  expect(await call('pipeline_start', { spec: specFile('plain', plain) })).toContain('started plain');
  await d.locator('.md-row', { hasText: 'plain' }).first().click();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click(); // a fresh pid opens on RUNS: the pool line is on MANAGE
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('1');
  await expect(d.getByRole('button', { name: 'Hand the pool of pipeline plain back to autoscale' })).toHaveCount(0);
  await expect(d.locator('.pl-plim')).toHaveText('Max 50');
  // the stepper number is an editable field: a typed number commits on Enter, a bad or empty value
  // restores the number the row showed, and Escape restores without closing the dialog
  const num = d.locator('.pl-pool .pn-step-n');
  await num.click();
  await num.fill('5');
  await page.keyboard.press('Enter');
  await expect(num).toHaveValue('5');
  await expect(num).toHaveClass(/\bpend\b/); // the staged value carries the pending look
  expect(await (await data(page, ws, 'plain')).pool).toBe(1); // nothing sent yet: the panel still shows the server value
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged'); // a plain spec shows the footer only while a pool is staged
  await d.getByRole('button', { name: 'Apply the staged values of pipeline plain' }).click();
  await expect.poll(async () => (await data(page, ws, 'plain')).pool).toBe(5);
  await expect(num).not.toHaveClass(/\bpend\b/); // the server value is the shown one again
  await expect(d.locator('.pl-mg-foot')).toHaveCount(0); // the batch landed: the plain spec keeps no footer
  for (const bad of ['no', '', '0', '99', '5abc']) {
    await num.fill(bad);
    await page.keyboard.press('Enter');
    await expect(num).toHaveValue('5'); // out of range, not a number, or a valid prefix with junk after it: the last shown value stays
  }
  await num.fill('7');
  await page.keyboard.press('Escape');
  await expect(num).toHaveValue('5');
  await expect(d).toBeVisible(); // Escape restores the number, it does not close the dialog
  await expect.poll(async () => (await data(page, ws, 'plain')).pool).toBe(5); // nothing was sent for the discarded edits
});

// Task 3.1: the detail of a running pipeline holds three top-level tabs. The choice persists per
// pid for the session (a fresh open starts on RUNS); the header holds the title and the state chip
// only. A spec without pool_autoscale shows the same tabs, MANAGE without any autoscale block.
test('the top-level tabs: MANAGE holds the pool, SPEC is read-only, the choice persists per pipeline', async ({ page }) => {
  const name = uniq('pdlgvtab'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'cat', SPEC('tab1'));
  catalogSpec(ws, 'cat2', SPEC('tab2'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'cat' })).toContain('started tab1');
  expect(await call('pipeline_start', { spec: 'cat2' })).toContain('started tab2');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'tab1').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  const vt = d.locator('.pl-vtab');
  // a fresh open starts on RUNS: the item list is in the pane
  await expect(vt).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  await expect(vt.filter({ hasText: 'RUNS' })).toHaveClass(/active/);
  await expect(d.locator('.pl-thead')).toBeVisible();
  // MANAGE of a spec without pool_autoscale: the pool line (manual, the stepper, the max) and no
  // autoscale section at all; the state action sits in the head band, not on the tab
  await vt.filter({ hasText: 'MANAGE' }).click();
  await expect(vt.filter({ hasText: 'MANAGE' })).toHaveClass(/active/);
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('1');
  await expect(d.locator('.pl-plim')).toHaveText('Max 50');
  await expect(d.getByRole('button', { name: 'Hand the pool of pipeline tab1 back to autoscale' })).toHaveCount(0);
  await expect(d.locator('.se-sec')).toHaveCount(0); // no pool_autoscale section: no autoscale section, no targets, no footer
  await expect(d.locator('.pl-mg')).toHaveCount(0);
  await expect(d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Pause pipeline tab1' })).toBeEnabled();
  await expect(d.locator('.pl-thead')).toHaveCount(0); // the runs list is not in the MANAGE pane
  // SPEC: read-only, one block per flow step in order, no inputs anywhere
  await vt.filter({ hasText: 'SPEC' }).click();
  await expect(d.locator('.pl-vtab.active')).toHaveText('SPEC');
  await expect(d.locator('.pl-spec-n')).toHaveText(['a', 'b']);
  await expect(d.locator('.md-detail > :not(.pl-head) button:not(.pl-vtab), .md-detail > :not(.pl-head) input, .md-detail > :not(.pl-head) select')).toHaveCount(0); // the head band keeps its state action
  // the choice persists per pid: another pipeline starts on RUNS, this one comes back on SPEC
  await d.locator('.md-row[data-name="tab2"]').click();
  await expect(vt.filter({ hasText: 'RUNS' })).toHaveClass(/active/);
  await expect(d.locator('.pl-thead')).toBeVisible();
  await d.locator('.md-row[data-name="tab1"]').click();
  await expect(vt.filter({ hasText: 'SPEC' })).toHaveClass(/active/);
  // the choice survives the dialog: a reopen of the same pipeline comes back on SPEC
  await d.locator('.dlg-x').click();
  await expect(d).not.toBeVisible();
  await block(page, 'tab1').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d.locator('.pl-vtab.active')).toHaveText('SPEC');
  // a spec row keeps its own single detail: no top-level tabs, the switch is there
  await d.locator('.md-row[data-name="cat"]').click();
  await expect(d.locator('.pl-vtab')).toHaveCount(0);
  await expect(d.locator('.md-detail h4')).toHaveText('cat');
  await expect(d.locator('.md-detail [role=switch]')).toBeVisible();
  // back on the pipeline: still SPEC, and a step answer still works from RUNS
  await d.locator('.md-row[data-name="tab1"]').click();
  await expect(d.locator('.pl-vtab.active')).toHaveText('SPEC');
  await vt.filter({ hasText: 'RUNS' }).click();
  await expect(d.locator('.pl-thead')).toBeVisible();
  await expect(d.locator('.pl-trow.run')).toHaveCount(1);
});

// Task 3.5: the SPEC tab. One block per flow step in the order the server walks from start (every on
// target followed, each step once), so a branching step lists its whole routing inside its own block -
// any pipeline shape renders, eval is only the example. Below the steps the pool_autoscale config view;
// a spec without the section shows the steps only. No inputs anywhere.
test('the SPEC tab: one block per flow step with every transition and its checks, the autoscale config, and steps only without pool_autoscale', async ({ page }) => {
  const src = await jobsWorkspace(page); // an approved status source: the checks and the watch step name it
  const ws = src.ws;
  const MNAME = 'load-metrics-collector-with-a-long-name'; // 39 of the 40 chars a collector name may carry
  const MROW = `${'action-row-'.repeat(8)}tail`; // over the pane's line: the ellipsis + title case
  const MNAME2 = 'disk-metrics-collector'; // the second target: the .pl-spec-m row case
  const MROW2 = 'disk-used';
  const full = `pipeline: specfull
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: d1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: fulla, role: coder}
    workdir: none
    prompt: say a {{item.id}}
    on: {verified: s, partial: b, failed: escalate}
  s:
    kind: script
    command: [node, -e, "0"]
    on: {0: b, else: escalate}
  b:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: a}
checks:
  nightly-a:
    source: ${src.name}
    id: "{{item.id}}"
    steps: [a]
    columns: [{key: st, label: State, field: state}]
  global:
    source: ${src.name}
    id: "{{item.id}}"
    columns: [{key: st, label: State, field: state}]
pool_autoscale: {metrics: [{name: ${MNAME}, actionRow: "${MROW}"}, {name: ${MNAME2}, actionRow: "${MROW2}"}], every: 3600, min: 2, max: 7}
`;
  catalogSpec(ws, 'specfull', full);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'specfull' })).toContain('started specfull');
  catalogSpec(ws, 'plain', SPEC('sp')); // no pool_autoscale: the steps only
  expect(await call('pipeline_start', { spec: 'plain' })).toContain('started sp');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'specfull').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  const sv = d.locator('.pl-spec');
  // the flow order from start, every on target followed, each step once: a, then its targets s and b
  await expect(sv.locator('.pl-spec-n')).toHaveText(['a', 's', 'b']);
  await expect(sv.locator('.pl-spec-k')).toHaveText(['agent', 'script', 'watch']);
  // the branching step: every on target renders inside its block, plus the exhausted fallback and the
  // checks that cover it (nightly-a names step a, global covers every step)
  await expect(sv.locator('.pl-spec-step').first().locator('.pl-spec-t')).toHaveText(['on verified -> s', 'on partial -> b', 'on failed -> escalate', 'exhausted -> escalate', 'checks: nightly-a, global']);
  await expect(sv.locator('.pl-spec-step').nth(1).locator('.pl-spec-t')).toHaveText(['on 0 -> b', 'on else -> escalate', 'exhausted -> escalate', 'checks: global']);
  await expect(sv.locator('.pl-spec-step').nth(2).locator('.pl-spec-t')).toHaveText(['on verified -> done', 'on failed -> a', 'exhausted -> escalate', 'checks: global']);
  // the config view: the spec's own values, no markers yet (the override payload fields are not in this
  // base; the markers light up when the workspace entry arrives)
  const cfg = sv.locator('.pl-spec-auto');
  await expect(cfg).toBeVisible();
  await expect(cfg.locator('.pl-spec-cl')).toHaveText(['tick every', 'min', 'max', 'on grow', 'on shrink', 'metric targets']); // on shrink last, same row order as MANAGE
  await expect(cfg.locator('.pl-spec-cv')).toHaveText(['3600 s', '2', '7', '+1', '-1', `${MNAME} row ${MROW}`, `${MNAME2} row ${MROW2}`]); // on shrink/grow carry the 1/1 spec defaults
  await expect(cfg.locator('.pl-spec-ov')).toHaveCount(0);
  // the first metric value rides the label's own line (no empty label row above it), the second
  // target follows one per line in its .pl-spec-m row; the long first line ellipsises inside the
  // row, the full text sits in the title
  const mt = cfg.locator('.pl-spec-cfg', { hasText: 'metric targets' });
  const mrow = mt.locator('.pl-spec-cv');
  await expect(mrow).toHaveText(`${MNAME} row ${MROW}`);
  expect(await mrow.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await mrow.getAttribute('title')).toBe(`${MNAME} row ${MROW}`);
  await expect(cfg.locator('.pl-spec-m')).toHaveText([`${MNAME2} row ${MROW2}`]); // the second and later targets, one row each
  // read-only: no control anywhere on the tab
  await expect(d.locator('.md-detail > :not(.pl-head) button:not(.pl-vtab), .md-detail > :not(.pl-head) input, .md-detail > :not(.pl-head) select')).toHaveCount(0); // the head band keeps its state action
  // a spec without pool_autoscale shows the steps only
  await d.locator('.md-row[data-name="sp"]').click();
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  await expect(d.locator('.pl-spec-n')).toHaveText(['a', 'b']);
  await expect(d.locator('.pl-spec-auto')).toHaveCount(0);
});

// The override markers of the SPEC tab: the shared diff (autoOverrideDiff, the same helper the MANAGE
// badges will read) lights only the fields the workspace entry changes. The payload fields land with
// the server override work, so the entry is stubbed onto the overview response here; the base server
// sends none, and without one the spec values stand alone.
test('the SPEC tab override markers: the shared diff lights only the fields the workspace entry changes', async ({ page }) => {
  const name = uniq('pdlgov'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('ovr', '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('ovr', auto) })).toContain('started ovr');
  await page.route('**/api/pipelines?ws=*', async (route) => {
    const r = await route.fetch();
    const body = await r.json();
    const p = body.pipelines?.find((x: any) => x.pid === 'ovr');
    if (p) Object.assign(p, { overrides: { min: 3, every: 3600, onShrink: 2, metrics: [{ name: 'stub', actionRow: 'row-x' }] } }); // every sits at its spec value: no marker for it
    await route.fulfill({ response: r, json: body });
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'ovr').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  const cfg = d.locator('.pl-spec-auto');
  // the effective values: the workspace entry wins over the spec
  await expect(cfg.locator('.pl-spec-cv')).toHaveText(['3600 s', '3', '3', '+1', '-2', 'stub row row-x']);
  // markers only on the changed fields: min (spec 1 -> 3), on shrink (the spec default 1) and the metric
  // targets; every is at its spec value and stays bare, max is untouched
  await expect(cfg.locator('.pl-spec-ov')).toHaveText(['overridden (spec value 1)', 'overridden (spec value -1)', 'overridden (spec value load row action)']);
  // the helper itself, the diff the MANAGE badges will reuse: only the fields that differ
  const diff = await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => [...m.autoOverrideDiff({ every: 3600, min: 1 }, { min: 1, max: 4 })]), '/js/pipelines-dialog.js');
  expect(diff).toEqual([['max', undefined]]);
});

// Task 3.3, the MANAGE view of a spec with pool_autoscale. Every control commits at once through the
// manage route (no Save): the block shows the effective values, a field differing from its spec
// value keeps the amber badge and its dim "spec value X" hint, changing it back by hand clears the
// badge, the footer counts the differing fields and one Revert returns every field and clears
// every badge. A bad value is refused with the bound named and nothing is sent. The Q19 rework
// rebuilds the block as the dlgkit se-sec of the Metric collectors Settings (caption instead of a
// hold row, preset chips on every); Pause/Resume sits in the head band and the chip follows it live.
test('the MANAGE autoscale section: every field stages into one batch, Confirm writes it, Revert drops it, revert to spec clears all in one action', async ({ page }) => {
  const name = uniq('pdlgm'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('mg', '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 50, on_shrink: 1, on_grow: 2}'); // max at the poolMax cap: the ceiling cell of its stepper is disabled from the start
  expect(await call('pipeline_start', { spec: specFile('mg', auto) })).toContain('started mg');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'mg').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  await expect(d.locator('.pl-vtab.active')).toHaveText('MANAGE');
  // the section: the Q19 A formation - one dlgkit se-sec (title + caption left, rows right), one
  // row per field at the spec values, the caption carries the hold rule: no hold row anywhere
  const row = (f: string) => d.locator(`.pl-mg-row[data-field="${f}"]`);
  const secEl = d.locator('.se-sec', { hasText: 'Pool autoscale' });
  await expect(secEl.locator('.se-sec-t')).toHaveText('Pool autoscale');
  await expect(secEl.locator('.se-sec-c')).toHaveText("Workspace overrides of the spec's pool_autoscale values; a shrink steps the pool down, 0 holds it.");
  await expect(secEl.locator('.pl-mg-row')).toHaveCount(5); // every, min, max, on grow, on shrink
  expect(await secEl.locator('.pl-mg-row').evaluateAll((els) => els.map((e) => e.dataset.field))).toEqual(['every', 'min', 'max', 'onGrow', 'onShrink']); // on shrink sits last, under on grow
  await expect(secEl).not.toContainText('keeps the pool'); // hold is implicitly 0: the caption says so, never a row
  await expect(row('every').locator('.pl-mg-inp')).toHaveValue('3600');
  await expect(row('min').locator('.pn-step-n')).toHaveValue('1');
  await expect(row('max').locator('.pn-step-n')).toHaveValue('50');
  await expect(d.getByRole('button', { name: 'Autoscale min: decrease' })).toBeDisabled(); // the min stepper stops at the 1 floor
  await expect(d.getByRole('button', { name: 'Autoscale max: increase' })).toBeDisabled(); // and at the poolMax ceiling: the spec max sits at it
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('1');
  await expect(row('onGrow').locator('.pn-step-n')).toHaveValue('2');
  await expect(row('every').locator('.pl-mg-h')).toHaveText('seconds between scale ticks');
  await expect(row('min').locator('.pl-mg-h')).toHaveText('pool floor');
  await expect(row('onShrink').locator('.pl-mg-h')).toHaveText('drop per shrink tick'); // the Q19 hint pair
  await expect(row('onGrow').locator('.pl-mg-h')).toHaveText('rise per grow tick');
  await expect(secEl).not.toContainText('shrink the pool'); // an unchanged row never reads as a pending shrink
  await expect(secEl).not.toContainText('effective value'); // the staged hint names both sides, never a bare "effective value"
  // the every chips: the four presets, none active at 3600
  const chips = row('every').locator('.pchip');
  await expect(chips).toHaveText(['60', '120', '300', '900']);
  await expect(chips.locator('.on')).toHaveCount(0);
  await expect(row('min').locator('.pchip')).toHaveCount(0); // pool counts carry no chips
  await expect(d.locator('.pl-mg-row.chg')).toHaveCount(0); // at the spec values: no badge anywhere
  await expect(d.locator('.pl-mg-count')).toHaveText('0 fields overridden');
  await expect(d.locator('.pl-mg-foot .btn')).toHaveCount(0); // no batch, no entry: no buttons yet
  await expect(d.locator('.pl-lbl', { hasText: 'Metric targets' })).toBeVisible(); // the Task 3.4 picker section is in place
  const ovFile = join(DATA, 'workspaces', ws, 'pipeline-overrides.json');
  expect(existsSync(ovFile), 'no edit left the page yet: no override file').toBe(false); // nothing was written
  // every: a typed number stages on Enter, the badge and the dim hint follow, the count says staged
  await row('every').locator('.pl-mg-inp').fill('120');
  await row('every').locator('.pl-mg-inp').press('Enter');
  await expect(row('every')).toHaveClass(/chg/);
  await expect(row('every').locator('.pl-mg-h')).toHaveText('120 staged, 3600 until Confirm');
  await expect(row('every').locator('.pchip.on')).toHaveText('120'); // the preset chip of the staged value lights up
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  await expect(d.getByRole('button', { name: 'Apply the staged values of pipeline mg' })).toBeVisible(); // the batch holds one field: Confirm appears
  await expect(d.getByRole('button', { name: 'Discard the staged values of pipeline mg' })).toBeVisible(); // and so does the drop
  expect(existsSync(ovFile), 'a staged edit writes nothing').toBe(false);
  // min and max: the same steppers, the plus click stages and the typed cell stages alike, max
  // stays at or above min
  await d.getByRole('button', { name: 'Autoscale min: increase' }).click();
  await expect(row('min').locator('.pn-step-n')).toHaveValue('2');
  await expect(row('min')).toHaveClass(/chg/);
  await expect(row('min').locator('.pl-mg-h')).toHaveText('2 staged, 1 until Confirm');
  await row('max').locator('.pn-step-n').fill('2');
  await row('max').locator('.pn-step-n').press('Enter');
  await expect(row('max')).toHaveClass(/chg/);
  await expect(d.locator('.pl-mg-count')).toHaveText('3 fields staged');
  await expect(d.getByRole('button', { name: 'Autoscale min: increase' })).toBeDisabled(); // a step past the max is refused by the disabled cell
  await expect(d.getByRole('button', { name: 'Autoscale max: decrease' })).toBeDisabled(); // a step below the min is refused the same way
  await row('max').locator('.pn-step-n').fill('1');
  await row('max').locator('.pn-step-n').press('Enter');
  await expect(row('max').locator('.pl-mg-rule')).toHaveText('max must not be below the min (2)'); // the typed refusal names the other bound too
  // on grow and on shrink: the compact steppers stage per click, 0 is a valid on shrink
  await d.getByRole('button', { name: 'Autoscale on grow: increase' }).click();
  await expect(row('onGrow').locator('.pn-step-n')).toHaveValue('3');
  await expect(row('onGrow')).toHaveClass(/chg/);
  await expect(row('onGrow').locator('.pl-mg-h')).toHaveText('3 staged, 2 until Confirm');
  // the reported bug's own case: a step set to +2 over an effective 1 reports the 2, never "effective value 1"
  await d.getByRole('button', { name: 'Autoscale on shrink: increase' }).click();
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('2');
  await expect(row('onShrink').locator('.pl-mg-h')).toHaveText('2 staged, 1 until Confirm');
  await d.getByRole('button', { name: 'Autoscale on shrink: decrease' }).click();
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('1');
  await expect(row('onShrink')).not.toHaveClass(/chg/); // back at the effective value: the badge clears
  await expect(row('onShrink').locator('.pl-mg-h')).toHaveText('drop per shrink tick');
  await d.getByRole('button', { name: 'Autoscale on shrink: decrease' }).click();
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('0'); // 0 is accepted
  await expect(row('onShrink')).toHaveClass(/chg/);
  await expect(d.locator('.pl-mg-count')).toHaveText('5 fields staged');
  await expect(d.getByRole('button', { name: 'Autoscale on shrink: decrease' })).toBeDisabled(); // the 0 floor
  // a bad value is refused with the bound named and nothing is staged; Escape restores
  await row('every').locator('.pl-mg-inp').fill('30');
  await row('every').locator('.pl-mg-inp').press('Enter');
  await expect(row('every').locator('.pl-mg-rule')).toHaveText('every must be a whole number from 60 to 86400');
  await row('onGrow').locator('.pn-step-n').fill('-1');
  await row('onGrow').locator('.pn-step-n').press('Enter');
  await expect(row('onGrow').locator('.pl-mg-rule')).toHaveText('on grow must be a whole number of 0 or more');
  await row('min').locator('.pn-step-n').fill('4');
  await row('min').locator('.pn-step-n').press('Enter');
  await expect(row('min').locator('.pl-mg-rule')).toHaveText('min must not be above the max (2)');
  // prefix junk: "60abc" holds a valid number, Number.parseInt would read 60 - digits only refuses it whole
  await row('every').locator('.pl-mg-inp').fill('60abc');
  await row('every').locator('.pl-mg-inp').press('Enter');
  await expect(row('every').locator('.pl-mg-rule')).toHaveText('every must be a whole number from 60 to 86400');
  await expect(row('every').locator('.pl-mg-inp')).toHaveValue('120'); // the shown staged value returns
  await row('onShrink').locator('.pn-step-n').fill('60abc'); // the stepper cell refuses it the same way
  await row('onShrink').locator('.pn-step-n').press('Enter');
  await expect(row('onShrink').locator('.pl-mg-rule')).toHaveText('on shrink must be a whole number of 0 or more');
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('0');
  expect(existsSync(ovFile), 'a refused value writes nothing').toBe(false); // nothing was sent
  await row('onGrow').locator('.pn-step-n').press('Escape');
  await expect(row('onGrow').locator('.pn-step-n')).toHaveValue('3');
  await expect(row('onGrow').locator('.pl-mg-rule')).toHaveText('');
  // changing a field back by hand clears its badge and its hint returns
  await row('every').locator('.pl-mg-inp').fill('3600');
  await row('every').locator('.pl-mg-inp').press('Enter');
  await expect(row('every')).not.toHaveClass(/chg/);
  await expect(row('every').locator('.pl-mg-h')).toHaveText('seconds between scale ticks');
  await expect(d.locator('.pl-mg-count')).toHaveText('4 fields staged');
  // a preset chip stages the same way: one click sets the value, the chip lights up
  await d.getByRole('button', { name: 'Set the tick of pipeline mg to 300 seconds' }).click();
  await expect(row('every').locator('.pl-mg-inp')).toHaveValue('300');
  await expect(row('every').locator('.pchip.on')).toHaveText('300');
  await expect(row('every').locator('.pl-mg-h')).toHaveText('300 staged, 3600 until Confirm');
  await row('every').locator('.pl-mg-inp').fill('3600');
  await row('every').locator('.pl-mg-inp').press('Enter');
  await expect(d.locator('.pl-mg-count')).toHaveText('4 fields staged');
  // the staged pool rides the same batch: the pool stepper stages its value, nothing sends yet
  await d.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('2');
  await expect(d.locator('.pl-mg-count')).toHaveText('5 fields staged');
  expect(await (await data(page, ws, 'mg')).pool).toBe(1); // the panel still shows the server value
  // Confirm: the whole batch goes out, every override lands in one write and the pool with it
  await d.getByRole('button', { name: 'Apply the staged values of pipeline mg' }).click();
  await expect(d.locator('.pl-mg-count')).toHaveText('4 fields overridden');
  await expect(d.getByRole('button', { name: 'Revert pipeline mg to the spec values' })).toBeVisible(); // the batch is gone: the stored entry's Revert to spec remains
  expect(JSON.parse(readFileSync(ovFile, 'utf8'))).toEqual({ mg: { min: 2, max: 2, onShrink: 0, onGrow: 3 } }); // the whole batch landed in one write
  await expect.poll(async () => (await data(page, ws, 'mg')).pool).toBe(2); // the staged pool rode the same Confirm
  // the badges of the stored overrides now name the spec values
  await expect(row('min').locator('.pl-mg-h')).toHaveText('spec value 1');
  // Revert drops a fresh batch without any write: the controls return to the effective values
  await d.getByRole('button', { name: 'Autoscale on grow: increase' }).click();
  await expect(row('onGrow').locator('.pn-step-n')).toHaveValue('4');
  await expect(row('onGrow').locator('.pl-mg-h')).toHaveText('4 staged, 3 until Confirm'); // the staged hint names the staged value and the one in force
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  await d.getByRole('button', { name: 'Discard the staged values of pipeline mg' }).click();
  await expect(row('onGrow').locator('.pn-step-n')).toHaveValue('3');
  await expect(row('onGrow').locator('.pl-mg-h')).toHaveText('spec value 2'); // the stored override's badge is what stays
  await expect(d.locator('.pl-mg-count')).toHaveText('4 fields overridden');
  expect(JSON.parse(readFileSync(ovFile, 'utf8'))).toEqual({ mg: { min: 2, max: 2, onShrink: 0, onGrow: 3 } }); // nothing was written
  // Pause from the head band: the quiet button swaps to Resume and the chip beside it follows live
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await d.getByRole('button', { name: 'Pause pipeline mg' }).click();
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Paused');
  await expect(d.getByRole('button', { name: 'Resume pipeline mg' })).toBeVisible();
  await d.getByRole('button', { name: 'Resume pipeline mg' }).click();
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  // Revert to spec: every field returns to its spec value, every badge clears, the count says zero, the entry is gone
  await d.getByRole('button', { name: 'Revert pipeline mg to the spec values' }).click();
  await expect(d.locator('.pl-mg-row.chg')).toHaveCount(0);
  await expect(row('every').locator('.pl-mg-inp')).toHaveValue('3600');
  await expect(row('onShrink').locator('.pn-step-n')).toHaveValue('1');
  await expect(d.locator('.pl-mg-count')).toHaveText('0 fields overridden');
  await expect(d.locator('.pl-mg-foot .btn')).toHaveCount(0);
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', ws, 'pipeline-overrides.json'), 'utf8'))).toEqual({}); // the whole entry cleared in one action
});

// Task 3.4, the metric targets picker (Q10 A): the effective targets as compact rows with live value
// chips read from the collectors list payload, the inline "+ Add target" picker of the collectors
// this workspace shows, every edit through the manage route at once (no Save). The same
// {name, actionRow} pair twice is refused, the floor of 1 and the cap of 10 are the spec schema's
// own numbers, one collector may appear twice with two different actionRows, and Revert clears the
// target overrides too.
test('the metric targets picker: add and remove write the override layer, the live chips follow, revert clears', async ({ page }) => {
  const name = uniq('pdlgtgt');
  const src = fakeMetricCollector();
  src.set([
    { id: 'action', label: 'Script action', value: 'grow' },
    { id: 'queue', label: 'Pending tasks', value: 7 },
  ]);
  const bare = fakeMetricCollector();
  bare.set([]); // a collector this workspace shows but that prints no row
  const hidden = fakeMetricCollector();
  hidden.set([{ id: 'x', label: 'X', value: 'hold' }]);
  await src.approve(page);
  await bare.approve(page);
  await hidden.approve(page);
  const wsName = uniq('ptgt'), ws = await createWs(page, wsName);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name, bare.name] })).ok()).toBe(true); // hidden stays approved but is not shown here
  await open(page, wsName);
  const call = caller(page, ws);
  const auto = SPEC('tgt', `\npool_autoscale: {metrics: [{name: ${src.name}, actionRow: action}], every: 3600, min: 1, max: 3}`);
  expect(await call('pipeline_start', { spec: specFile('tgt', auto) })).toContain('started tgt');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'tgt').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  // the spec's own target: one compact row - collector, the words, the row id, the live value chip
  const tgtRow = d.locator('.pl-tgt-row');
  await expect(tgtRow).toHaveCount(1);
  await expect(tgtRow).toContainText(src.name);
  await expect(tgtRow).toContainText('action row');
  await expect(tgtRow.locator('.pl-tgt-id')).toHaveText('action');
  await expect(tgtRow.locator('.chip')).toHaveText('grow');
  await expect(tgtRow.locator('.chip')).toHaveClass(/ok/);
  await expect(tgtRow).not.toHaveClass(/chg/); // the spec names it: no amber tint
  await expect(d.locator('.pl-mg-count')).toHaveText('0 fields overridden');
  // the add button sits BELOW the box, its own row 10px under the block - not inside the table look
  const addBtn = d.getByRole('button', { name: 'Pick a metric target for pipeline tgt' });
  await expect(d.locator('.pl-mg-box .pl-tgt-add')).toHaveCount(0);
  const addGap = await d.evaluate(() => {
    const box = document.querySelector('#pipelinesDlg .pl-mg-box') as HTMLElement;
    const add = document.querySelector('#pipelinesDlg .pl-tgt-add') as HTMLElement;
    return add.getBoundingClientRect().top - box.getBoundingClientRect().bottom;
  });
  expect(addGap).toBeLessThanOrEqual(10.5);
  expect(addGap).toBeGreaterThanOrEqual(9.5);
  // Add target unfolds the collectors this workspace shows; the one it does not show is not offered
  await addBtn.click();
  await expect(addBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(d.locator('.pl-tgt-col')).toHaveCount(2);
  await expect(d).not.toContainText(hidden.name);
  // a collector with no rows: its state, no pickable rows
  await d.getByRole('button', { name: `Show the rows of collector ${bare.name}` }).click();
  await expect(d.locator('.pl-tgt-norow')).toHaveText('The collector is ok: no rows to pick.');
  await expect(d.locator('.pl-tgt-pick')).toHaveCount(0);
  // the rows of the source collector: id, label, the live value chip; the pair already picked is refused
  await d.getByRole('button', { name: `Show the rows of collector ${src.name}` }).click();
  await expect(d.locator('.pl-tgt-pick')).toHaveCount(2);
  const pickRow = (id: string) => d.locator('.pl-tgt-pick', { hasText: id });
  await expect(pickRow('queue').locator('.chip')).toHaveText('7');
  await expect(pickRow('action').getByRole('button')).toBeDisabled(); // the same pair twice: refused in the picker
  await pickRow('queue').getByRole('button').click();
  // the added target: a compact row with the live chip, the amber tint (the spec does not name it, the batch stages it)
  await expect(tgtRow).toHaveCount(2);
  const added = d.locator('.pl-tgt-row', { hasText: 'queue' });
  await expect(added).toHaveClass(/chg/);
  await expect(added.locator('.pl-tgt-id')).toHaveText('queue');
  await expect(added.locator('.chip')).toHaveText('7');
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  const ov = async () => (await (await page.request.get(`/api/pipelines?ws=${ws}`)).json()).pipelines[0].overrides;
  expect(await ov(), 'a staged target writes nothing until Confirm').toBeUndefined();
  // Confirm: the staged list lands in one write
  await d.getByRole('button', { name: 'Apply the staged values of pipeline tgt' }).click();
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field overridden');
  await expect.poll(async () => JSON.stringify((await ov())?.metrics)).toBe(JSON.stringify([{ name: src.name, actionRow: 'action' }, { name: src.name, actionRow: 'queue' }]));
  // the server keeps refusing the same pair twice, whatever wrote it
  expect((await post(page, '/api/pipelines/tgt/manage', { ws, metrics: [{ name: src.name, actionRow: 'action' }, { name: src.name, actionRow: 'action' }] })).ok()).toBe(false);
  // the live chip follows the payload: the row's value changes, the chip changes
  src.set([
    { id: 'action', label: 'Script action', value: 'grow' },
    { id: 'queue', label: 'Pending tasks', value: 'hold' },
  ]);
  await expect.poll(() => added.locator('.chip').textContent(), { timeout: 15_000 }).toBe('hold');
  await expect(added.locator('.chip')).toHaveClass(/warn/);
  // the picker folds back into the one add button
  await addBtn.click();
  await expect(d.locator('.pl-tgt-col')).toHaveCount(0);
  await expect(addBtn).toHaveAttribute('aria-expanded', 'false');
  // the cap of 10: a full list turns Add target off with the reason
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: i % 2 ? src.name : bare.name, actionRow: `r${i}` }));
  expect((await post(page, '/api/pipelines/tgt/manage', { ws, metrics: ten })).ok()).toBe(true);
  await expect(tgtRow).toHaveCount(10);
  await expect(addBtn).toBeDisabled();
  expect(await addBtn.getAttribute('title')).toBe('The cap is 10 metric entries.');
  // remove: the x of a row stages the list without it, the count shrinks, Confirm writes it
  await d.getByRole('button', { name: `Remove the metric target ${src.name} row r1 of pipeline tgt` }).click();
  await expect(tgtRow).toHaveCount(9);
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  await d.getByRole('button', { name: 'Apply the staged values of pipeline tgt' }).click();
  await expect.poll(async () => JSON.stringify((await ov())?.metrics)).toBe(JSON.stringify(ten.filter((_, i) => i !== 1)));
  // the floor of 1: the last remaining row keeps its x off with the reason
  expect((await post(page, '/api/pipelines/tgt/manage', { ws, metrics: [{ name: src.name, actionRow: 'action' }] })).ok()).toBe(true);
  await expect(tgtRow).toHaveCount(1);
  const x = d.getByRole('button', { name: `Remove the metric target ${src.name} row action of pipeline tgt` });
  await expect(x).toBeDisabled();
  expect(await x.getAttribute('title')).toBe('At least one metric target must stay.');
  // Revert clears the target override too: the spec's own entry is the whole list again
  await d.getByRole('button', { name: 'Revert pipeline tgt to the spec values' }).click();
  await expect(tgtRow).toHaveCount(1);
  await expect(d.locator('.pl-mg-count')).toHaveText('0 fields overridden');
  await expect(d.locator('.pl-mg-foot .btn')).toHaveCount(0);
  await expect.poll(async () => (await ov()) === undefined).toBe(true);
});

test('arbiter escalations are read-only everywhere; a rule may route one item to the user', async ({ page }) => {
  const name = uniq('pdarbit'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const plain = SPEC('plain').replace('escalate: {to: user}', 'escalate: {to: arbiter}');
  expect(await call('pipeline_start', { spec: specFile('plain', plain) })).toContain('started plain');
  await escalated(page, ws, call, 'plain', 'd1');
  await page.setViewportSize({ width: 1400, height: 900 });
  const row = line(page, 'plain', 'd1');
  await expect(row.locator('.pdecide')).toHaveCount(0); // no Decide button in the panel
  const d = dlg(page);
  await block(page, 'plain').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const need = d.locator('.esc-item', { hasText: 'd1' });
  await expect(need.locator('.esc-who')).toHaveText('Waiting for Jarvis (arbiter)');
  await expect(need.locator('.ans')).toHaveCount(0);
  await expect(need.locator('button')).toHaveCount(0);
  // escalate.rules: the matching item gets answers, the others stay read-only
  await d.locator('.dlg-x').click();
  const routed = SPEC('rule').replace('escalate: {to: user}', 'escalate: {to: arbiter, rules: [{signature: pay-limit, to: user}]}').replace('pool: 1', 'pool: 2'); // both items escalate together: each holds its own slot
  expect(await call('pipeline_start', { spec: specFile('rule', routed) })).toContain('started rule');
  await block(page, 'rule').locator('.pn-tog').click(); // several pipelines: all folded until opened
  await call('pipeline_advance', { pipeline: 'rule', item: 'd1', verdict: 'failed', agent: agentOf(ws, 'd1'), signature: 'pay-limit' });
  await escalated(page, ws, call, 'rule', 'd2');
  await expect(line(page, 'rule', 'd1').locator('.pdecide')).toBeVisible();
  await expect(line(page, 'rule', 'd2').locator('.pdecide')).toHaveCount(0);
  await block(page, 'rule').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d.locator('.esc-item', { hasText: 'd1' }).locator('.esc-who')).toHaveText('Waiting for you');
  await expect(d.locator('.esc-item', { hasText: 'd1' }).locator('.ans .btn')).toHaveCount(5);
  await expect(d.locator('.esc-item', { hasText: 'd2' }).locator('.esc-who')).toHaveText('Waiting for Jarvis (arbiter)');
  await expect(d.locator('.esc-item', { hasText: 'd2' }).locator('.ans')).toHaveCount(0);
  await d.locator('.dlg-x').click();
  // the user answers the user-routed one through the escalation dialog: the item is skipped
  await line(page, 'rule', 'd1').getByRole('button', { name: 'Decide on d1 of rule' }).click();
  const esc = page.locator('#escalateDlg');
  await expect(esc.locator('.esc-who')).toHaveText('Waiting for you');
  await esc.getByRole('button', { name: 'Skip item d1 of pipeline rule' }).click();
  await expect(esc).toBeHidden();
  await expect.poll(async () => (await data(page, ws, 'rule')).skipped).toBe(1);
});

// A resolve in flight locks every answer of the pipeline, also inside an open Move box: the Needs
// you section keeps its nodes and only its buttons go disabled, so a second click cannot fire a
// second resolve while the first one runs (the Move and Cancel of the open box lock too).
test('an in-flight resolve locks the answers, also inside an open Move box: Move and Cancel go disabled until it lands', async ({ page }) => {
  const name = uniq('pdlglock'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('lock', SPEC('lock').replace('pool: 1', 'pool: 2')) });
  await escalated(page, ws, call, 'lock', 'd1');
  await escalated(page, ws, call, 'lock', 'd2');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'lock').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  // the Move box of d1 is open when the resolve of d2 starts
  await d.getByRole('button', { name: 'Move to a step item d1 of pipeline lock' }).click();
  const mv = d.locator('.ans-move');
  const go = mv.getByRole('button', { name: 'Move item d1 of pipeline lock to a step' });
  const cancel = mv.getByRole('button', { name: 'Cancel moving item d1 of pipeline lock to a step' });
  await expect(go).toBeEnabled();
  await expect(cancel).toBeEnabled();
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await page.route('**/api/pipelines/lock/resolve', async (route) => { await gate; const r = await route.fetch(); await route.fulfill({ response: r }); }); // the resolve never lands while the gate is shut
  await d.getByRole('button', { name: 'Skip item d2 of pipeline lock' }).click();
  await expect(go).toBeDisabled(); // the open box locks
  await expect(cancel).toBeDisabled();
  await expect(d.getByRole('button', { name: 'Skip item d2 of pipeline lock' })).toBeDisabled(); // and the five answers of the other item too
  release();
  await expect(d.getByRole('button', { name: 'Retry item d1 of pipeline lock' })).toBeEnabled(); // the resolve landed: the lock lifts, d1 gets its five answers back
});
