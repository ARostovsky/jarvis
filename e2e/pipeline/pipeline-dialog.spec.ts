import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, DATA, open, post, panelsOf, uniq, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';

// The Pipelines dialog (variant B): opened by a click on a pipeline panel head. Two steps so the passive overview has an arrow, pool 1 so the queue is easy to fill.
const SPEC = (name: string, extra = '') => `pipeline: ${name}
version: 1
escalate: {to: user}
source: {kind: list, items: [{id: d1, title: One}, {id: d2, title: Two}, {id: d3, title: Three}]}
goal: {done: all}
pool: 1${extra}
start: a
steps:
  a:
    agent: {name: ${name}a}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: ${name}b}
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

test.afterEach(({ page }) => archivePolling(page));

test('clicking the panel head opens the Pipelines dialog with the whole pipeline; the chevron folds; no Settings entry', async ({ page }) => {
  const name = uniq('pdlg'), ws = await createWs(page, name);
  await open(page, name);
  catalogSpec(ws, 'dlg', SPEC('dlg'));
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: 'dlg' })).toContain('started dlg');
  await escalated(page, ws, call, 'dlg', 'd1');
  // no gear or menu entry
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('menuitem', { name: /pipeline/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const b = block(page, 'dlg');
  await b.locator('.pn-tog').click();
  const d = dlg(page);
  await expect(d).toBeVisible();
  // the left rail: the pipeline and the compact catalog with Start
  await expect(d.locator('.pl-cat-head').first()).toHaveText('Pipelines');
  await expect(d.locator('.pl-cat-item')).toHaveCount(1);
  await expect(d.locator('.pl-cat-item')).toContainText('dlg');
  await expect(d.locator('.pl-cat-item .st')).toHaveText('running');
  await expect(d.locator('.pl-start-row .nm')).toHaveText(['dlg']);
  await expect(d.locator('.pl-start-row')).toBeEnabled();
  // the head: name, the auto-free control block, the counts
  await expect(d.locator('.pl-head h4')).toHaveText('dlg');
  await expect(d.locator('.pl-head .pl-sum')).toContainText('1 needs you');
  await expect(d.locator('.pl-head .pl-chip')).toHaveCount(0);
  // the passive step overview: two steps, nothing clickable
  await expect(d.locator('.pl-fstep .s')).toHaveText(['a', 'b']);
  await expect(d.locator('.pl-flow button')).toHaveCount(0);
  // needs you: the question and the answers
  const need = d.locator('.pl-block.atten li.jr[data-item="d1"]');
  await expect(need).toHaveAttribute('data-state', 'escalated');
  await expect(need.locator('.pneed')).toContainText('step a verdict failed: no transition');
  await expect(need.locator('.rowbtns .pn-btn')).toHaveText(['Retry', 'Skip', 'Move to a step', 'Resolve done', 'Rerun']);
  // the queue block is there and empty
  await expect(d.locator('.pl-q .id')).toHaveCount(0);
  await expect(d.locator('.pl-block', { hasText: 'Queue' })).toContainText('The queue is empty.');
  // close
  await d.locator('.dlg-x').click();
  await expect(d).toBeHidden();
  // the chevron still folds the panel
  await b.locator('.pn-chev').click();
  await expect(b).toHaveClass(/collapsed/);
});

test('the queue list and Add next from queue: one click while running, armed while paused', async ({ page }) => {
  const name = uniq('pdlgq'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('dlgq', SPEC('dlgq')) });
  for (const item of ['d1', 'd2']) await escalated(page, ws, call, 'dlgq', item); // both escalated: the cap holds every new item, the pool slot is free
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x1', title: 'Extra' } }); // waits in the queue
  const d = dlg(page);
  await block(page, 'dlgq').locator('.pn-tog').click();
  await expect(d).toBeVisible();
  // the queue list: ids in order
  await expect(d.locator('.pl-q .id')).toHaveText(['x1']);
  // while running: one click starts the head item
  await d.getByRole('button', { name: 'Start the head item of the queue of pipeline dlgq' }).click();
  await expect(line(page, 'dlgq', 'x1')).toHaveAttribute('data-state', 'running');
  await expect(d.locator('.pl-q .id')).toHaveCount(0);
  // while paused: the first click only arms it
  expect((await post(page, '/api/pipelines/dlgq/pause', { ws })).status()).toBe(200);
  await escalated(page, ws, call, 'dlgq', 'x1'); // x1 escalates while paused: the slot frees, the queue is held
  await call('pipeline_advance', { pipeline: 'dlgq', item: '@add', new_item: { id: 'x2', title: 'Also' } }); // queues while paused
  await expect(d.locator('.pl-q .id')).toHaveText(['x2']);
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

test('the escalation dialog answers a fake escalation end to end: retry, a move to a step, resolve done', async ({ page }) => {
  const name = uniq('pdlesc'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('dlge', SPEC('dlge')) });
  await escalated(page, ws, call, 'dlge', 'd1');
  await escalated(page, ws, call, 'dlge', 'd2'); // the cap holds every new item, so a resolve has a free slot
  // the panel row has the Answer button; it opens the escalation dialog with the question
  const row = line(page, 'dlge', 'd1');
  await expect(row.locator('.pneed')).toBeVisible();
  await row.getByRole('button', { name: 'Answer this escalation' }).click();
  const d = page.locator('#escalateDlg');
  await expect(d).toBeVisible();
  await expect(d.locator('#escTitle')).toHaveText('ESCALATION: d1');
  await expect(d.locator('.esc-meta')).toContainText('pipeline dlge · step a');
  await expect(d.locator('.esc-q')).toContainText('step a verdict failed: no transition');
  // Retry: the item runs its step again
  await d.getByRole('button', { name: 'Retry item d1 of pipeline dlge' }).click();
  await expect(d).toBeHidden();
  await expect(line(page, 'dlge', 'd1')).toHaveAttribute('data-state', 'running');
  // Move to a step: the picker appears, the item moves to b
  await escalated(page, ws, call, 'dlge', 'd1');
  await line(page, 'dlge', 'd1').getByRole('button', { name: 'Answer this escalation' }).click();
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Move to a step item d1 of pipeline dlge' }).click();
  await d.locator('select').selectOption('b');
  await d.getByRole('button', { name: 'Move item d1 of pipeline dlge to a step' }).click();
  await expect(d).toBeHidden();
  await expect(line(page, 'dlge', 'd1')).toHaveAttribute('data-state', 'running');
  await expect(line(page, 'dlge', 'd1').locator('.pst')).toHaveText('b');
  // Resolve done: needs the note, the item lands in the finished group
  await escalated(page, ws, call, 'dlge', 'd1');
  await line(page, 'dlge', 'd1').getByRole('button', { name: 'Answer this escalation' }).click();
  await d.getByRole('button', { name: 'Resolve done item d1 of pipeline dlge' }).click();
  await d.locator('input').fill('closed by hand');
  await d.getByRole('button', { name: 'Resolve item d1 of pipeline dlge as done' }).click();
  await expect(d).toBeHidden();
  await expect(line(page, 'dlge', 'd1')).toHaveCount(0); // no longer in the active list
  const dd = dlg(page);
  await expect((await data(page, ws, 'dlge')).done).toBe(1);
  await block(page, 'dlge').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dd).toBeVisible();
  await dd.locator('.pl-fin').click();
  await expect(dd.locator(`li.jr[data-item="d1"]`)).toHaveAttribute('data-state', 'done');
  // escalate.to: arbiter pipelines hold no answer buttons
  await call('pipeline_stop', { pid: 'dlge' });
  const plain = SPEC('plain').replace('escalate: {to: user}', 'escalate: {to: arbiter}');
  await call('pipeline_start', { spec: specFile('plain', plain) });
  await escalated(page, ws, call, 'plain', 'd1');
  await dd.locator('.dlg-x').click(); // the overlay covers the panels
  await expect(dd).toBeHidden();
  await block(page, 'plain').locator('.pn-chev').click(); // several pipelines: all folded until opened
  const prow = line(page, 'plain', 'd1');
  await expect(prow.locator('.pneed')).toBeVisible();
  await expect(prow.locator('.rowbtns')).toHaveCount(0);
  await block(page, 'plain').locator('.pn-tog').click();
  await expect(dd.locator('.pl-block.atten li.jr[data-item="d1"] .rowbtns')).toHaveCount(0);
});

test('a manual stepper change on an autoscaled pipeline: amber control, Auto button, hand-back; a plain spec shows no auto affordances', async ({ page }) => {
  const name = uniq('pauto'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const auto = SPEC('auto', '\npool_autoscale: {metrics: [load], every: 60, min: 1, max: 3}');
  expect(await call('pipeline_start', { spec: specFile('auto', auto) })).toContain('started auto');
  const b = block(page, 'auto');
  const autoBtn = b.getByRole('button', { name: 'Hand the pool of pipeline auto back to autoscale' });
  // autoscale owns the pool: the stepper keeps its default look
  await expect(b.locator('.pn-step')).not.toHaveClass(/manual/);
  await expect(autoBtn).toHaveCount(0);
  // a manual change: the control turns amber and Auto appears
  await b.getByRole('button', { name: 'Pool: increase' }).click();
  await expect(b.locator('.pn-step')).toHaveClass(/manual/);
  await expect(b.locator('.pn-step')).toHaveAttribute('title', /suspended autoscale/);
  await expect(autoBtn).toBeVisible();
  await expect((await data(page, ws, 'auto'))).toMatchObject({ pool: 2, autoscale: 'suspended' });
  // the dialog shares the control
  await b.locator('.pn-tog').click();
  const d = dlg(page);
  await expect(d.locator('.pl-head .pn-step')).toHaveClass(/manual/);
  await expect(d.locator('.pl-head')).toContainText('auto');
  await expect(d.locator('.pl-head .pl-chip.auto')).toHaveCount(0); // suspended: no chip, the amber control tells the state
  // Auto hands control back: the amber goes, the button and the chip return the default look
  await d.getByRole('button', { name: 'Hand the pool of pipeline auto back to autoscale' }).click();
  await expect(b.locator('.pn-step')).not.toHaveClass(/manual/, { timeout: 5000 });
  await expect(autoBtn).toHaveCount(0);
  await expect(d.locator('.pl-head .pn-step')).not.toHaveClass(/manual/);
  await expect(d.locator('.pl-head .pl-chip.auto')).toBeVisible();
  await expect((await data(page, ws, 'auto'))).toMatchObject({ pool: 2, autoscale: 'active' });
  // a spec without a pool_autoscale section: a plain stepper, no auto affordances at all
  const plain = SPEC('plain');
  expect(await call('pipeline_start', { spec: specFile('plain', plain) })).toContain('started plain');
  await d.locator('.dlg-x').click(); // the overlay covers the panels
  await expect(d).toBeHidden();
  const p = block(page, 'plain');
  await p.locator('.pn-tog').click(); // several pipelines: all folded until opened
  await p.getByRole('button', { name: 'Pool: increase' }).click();
  await expect.poll(async () => (await data(page, ws, 'plain')).pool).toBe(2); // the stepper value lands after its debounce
  await expect(p.locator('.pn-step')).not.toHaveClass(/manual/);
  await expect(p.getByRole('button', { name: 'Hand the pool of pipeline plain back to autoscale' })).toHaveCount(0);
  expect(await data(page, ws, 'plain')).not.toHaveProperty('autoscale');
});

test('escalate.rules: a matching signature gives one item answer buttons while the pipeline default stays arbiter', async ({ page }) => {
  const name = uniq('prule'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const routed = SPEC('rule').replace('escalate: {to: user}', 'escalate: {to: arbiter, rules: [{signature: pay-limit, to: user}]}');
  expect(await call('pipeline_start', { spec: specFile('rule', routed) })).toContain('started rule');
  // d1 escalates with a signature the spec routes to the user: its own Answer button, the pipeline default unchanged
  await call('pipeline_advance', { pipeline: 'rule', item: 'd1', verdict: 'failed', agent: agentOf(ws, 'd1'), signature: 'pay-limit' });
  const row1 = line(page, 'rule', 'd1');
  await expect(row1.locator('.pneed')).toBeVisible();
  await expect(row1.getByRole('button', { name: 'Answer this escalation' })).toBeVisible();
  expect(await data(page, ws, 'rule')).toMatchObject({ escalateTo: 'arbiter' });
  // d2 escalates without a matching signature: the pipeline default (arbiter) answers, no buttons anywhere
  await escalated(page, ws, call, 'rule', 'd2');
  const row2 = line(page, 'rule', 'd2');
  await expect(row2.locator('.pneed')).toBeVisible();
  await expect(row2.locator('.rowbtns')).toHaveCount(0);
  await block(page, 'rule').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = dlg(page);
  await expect(d.locator('.pl-block.atten li.jr[data-item="d1"] .rowbtns')).toHaveCount(1);
  await expect(d.locator('.pl-block.atten li.jr[data-item="d2"] .rowbtns')).toHaveCount(0);
  await d.locator('.dlg-x').click(); // the overlay covers the panels
  // the user answers the user-routed one through the endpoint: the item is skipped
  await row1.getByRole('button', { name: 'Answer this escalation' }).click();
  const esc = page.locator('#escalateDlg');
  await expect(esc).toBeVisible();
  await esc.getByRole('button', { name: 'Skip item d1 of pipeline rule' }).click();
  await expect(esc).toBeHidden();
  await expect.poll(async () => (await data(page, ws, 'rule')).skipped).toBe(1);
});
