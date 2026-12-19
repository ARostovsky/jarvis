import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, DATA, open, post, panelsOf, uniq, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';
import { box, expectSameHeights } from '../ux-support.ts';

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

test.afterEach(({ page }) => archivePolling(page));

test('the master-detail frame: widths, the rail with chips, the detail head, the steps flow, the Needs you answers', async ({ page }) => {
  const name = uniq('pdlg'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'cat', SPEC('dlg'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'cat' })).toContain('started dlg');
  await escalated(page, ws, call, 'dlg', 'd1');
  await page.setViewportSize({ width: 1400, height: 900 });
  await block(page, 'dlg').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = dlg(page);
  await expect(d).toBeVisible();
  // the frame: the wide dialog width, the 280 px list column, the footer hint (no Save, no Cancel)
  expect((await box(d)).width).toBeGreaterThan(1200);
  expect((await box(d)).width).toBeLessThan(1209);
  expect((await box(rail(page))).width).toBe(280);
  await expect(d.locator('.dlg-foot')).toContainText('Every action here applies at once');
  await expect(d.locator('.dlg-foot').getByRole('button')).toHaveCount(0);
  // the rail: the running pipeline with its chips, then the catalog with Start
  await expect(rail(page).locator('.md-cap')).toHaveText(['Pipelines', 'Start a pipeline']);
  const runRow = rail(page).locator('.md-row.sel');
  await expect(runRow).toHaveText(/dlg/);
  await expect(runRow.locator('.chip')).toHaveText(['Running', '1 need you']);
  const catRow = rail(page).locator('.md-row[data-name="cat"]');
  await expect(catRow.getByRole('button', { name: 'Start pipeline cat' })).toBeEnabled();
  // the detail head: pid, state chip, Pause
  await expect(d.locator('.md-detail h4')).toHaveText('dlg');
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await expect(d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Pause pipeline dlg' })).toBeEnabled();
  // the steps flow: two names and a chevron, no button, no border anywhere in it
  await expect(d.locator('.pl-fname')).toHaveText(['a', 'b']);
  await expect(d.locator('.pl-flow').locator('button')).toHaveCount(0);
  expect(await d.locator('.pl-flow').evaluate((el) => [...el.querySelectorAll('*'), el].every((x) => getComputedStyle(x).borderLeftWidth === '0px' && getComputedStyle(x).borderTopWidth === '0px'))).toBe(true);
  // needs you: the warn count, the reason, the who-decides line, five answers of equal height, each with a hint
  const need = d.locator('.esc-item', { hasText: 'd1' });
  await expect(d.locator('.pl-lbl', { hasText: 'Needs you' }).locator('.chip')).toHaveText('1');
  await expect(need.locator('.esc-why')).toContainText('step a verdict failed: no transition');
  await expect(need.locator('.esc-who')).toHaveText('Waiting for you');
  const answers = need.locator('.ans .btn');
  await expect(answers).toHaveText(['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun']);
  await expect(need.locator('.ans-h')).toHaveText(['run the failed step again', 'pass the item on to the next step', 'pick any step to continue from', 'close the item as finished', 'start over from the first step']);
  await expectSameHeights([...await answers.all()]);
  expect((await box(answers.first())).height).toBeGreaterThan(38.5);
  expect((await box(answers.first())).height).toBeLessThan(41.5);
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
  // Start from the list: the answer is JSON, the id comes from the parsed text, never from the raw response
  await d.locator('.md-row[data-name="cat"]').getByRole('button', { name: 'Start pipeline cat' }).click();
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
  const start = bad.getByRole('button', { name: 'Start pipeline zbad' });
  await expect(start).toBeDisabled();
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
  const start = row.getByRole('button', { name: 'Start pipeline off' });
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
  expect((await box(close)).height).toBeLessThan(39); // smaller than the 40 px answers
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
  const fin = dd.locator('.pl-fin');
  await expect(fin).toContainText('Done: 1 (1 done, 0 skipped)');
  expect(await fin.getAttribute('aria-expanded')).toBe('false');
  await fin.click();
  await expect(fin).toHaveAttribute('aria-expanded', 'true');
  await expect(dd.locator('li.pi[data-item="d1"]')).toHaveAttribute('data-state', 'done');
});

test('the queue summary and Add next from queue: one click while running, armed while paused', async ({ page }) => {
  const name = uniq('pdlgq'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('dlgq', SPEC('dlgq')) });
  for (const item of ['d1', 'd2']) await escalated(page, ws, call, 'dlgq', item); // both escalated: the cap holds every new item, the pool slot is free
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x1', title: 'Extra' } }); // waits in the queue
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'dlgq').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await expect(d.locator('.pl-lbl', { hasText: 'Queued' })).toBeVisible();
  await expect(d.locator('.pl-qsum')).toHaveText('2 queued: x1, d3');
  await d.getByRole('button', { name: 'Start the head item of the queue of pipeline dlgq' }).click();
  await expect(line(page, 'dlgq', 'x1')).toHaveAttribute('data-state', 'running');
  await expect(d.locator('.pl-qsum')).toHaveText('1 queued: d3');
  // while paused: the first click only arms it
  expect((await post(page, '/api/pipelines/dlgq/pause', { ws })).status()).toBe(200);
  await escalated(page, ws, call, 'dlgq', 'x1'); // x1 escalates while paused: the slot frees, the queue is held
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x2', title: 'Also' } }); // queues while paused
  await expect(d.locator('.pl-qsum')).toHaveText('2 queued: x2, d3');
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

test('the pool line, the Auto toggle and the limits text; a plain spec has no auto affordances', async ({ page }) => {
  const name = uniq('pauto'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('auto', '\npool_autoscale: {metrics: [load], every: 60, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('auto', auto) })).toContain('started auto');
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = dlg(page);
  await block(page, 'auto').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  const poolTxt = d.locator('.pl-pool-t');
  await expect(poolTxt).toHaveText(/^Pool: auto \(\d+\)$/);
  const autoBtn = d.getByRole('button', { name: 'Hand the pool of pipeline auto back to autoscale' });
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 1 to 3, max 50');
  // a manual change: the line says manual, the toggle is off
  await d.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(poolTxt).toHaveText('Pool: manual (2)');
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'false');
  // Auto hands the pool back: the toggle is pressed again
  await autoBtn.click();
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(poolTxt).toHaveText(/^Pool: auto \(2\)$/);
  // a spec without a pool_autoscale section: manual, no toggle, just the max
  const plain = SPEC('plain');
  expect(await call('pipeline_start', { spec: specFile('plain', plain) })).toContain('started plain');
  await d.locator('.md-row', { hasText: 'plain' }).first().click();
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: manual (1)');
  await expect(d.getByRole('button', { name: 'Hand the pool of pipeline plain back to autoscale' })).toHaveCount(0);
  await expect(d.locator('.pl-plim')).toHaveText('Max 50');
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
  const routed = SPEC('rule').replace('escalate: {to: user}', 'escalate: {to: arbiter, rules: [{signature: pay-limit, to: user}]}');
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
