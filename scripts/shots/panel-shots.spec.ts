// Screenshots of the Jobs and Pipelines panels for a human to look at (and the docs images). Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4740 npm run shots:panels   (starts its own fake-SDK server, see scripts/shots/shots.config.ts)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, fakeRunnerSource, jobsBlock, jobsWorkspace, watchRunners, archivePolling, type Page } from '../../e2e/helpers.ts';
import { setup, setHidden, popover } from '../../e2e/panels/columns-support.ts';
import { caller, specFile, agentOf, block, line, TIX } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4740 npm run shots:panels');
test.afterEach(({ page }) => archivePolling(page));

// The panels at a given width: set on every try, a late resize event clamps the panel and resets --panel-w.
async function shootPanels(page: Page, file: string, width: number) {
  await page.setViewportSize({ width: 2200, height: 1400 });
  await expect.poll(async () => { await page.evaluate((w) => document.documentElement.style.setProperty('--panel-w', `${w}px`), width); return Math.abs((await page.locator('#panels').boundingBox())!.width - width); }).toBeLessThan(30);
  await page.locator('#panels').screenshot({ path: join(dir!, file) });
}

// The columns button and the popover: Jobs with three columns hidden, Pipelines with two, the popover open.
test('columns button and popover', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  const s = await setup(page);
  await setHidden(page, s.ws, 'jobs', '["runnerSource","id","cost"]'); await setHidden(page, s.ws, 'pipeline:tix', '["retry","who"]');
  await s.reload();
  await expect(s.J.locator('.ch .cb-slot b')).toHaveText('3'); // the count is the round badge at the glyph's corner
  await expect(s.J.locator('.ch .cb')).toHaveAttribute('aria-label', 'Columns'); // the wording lives in the aria-label and title, not in the glyph
  await s.J.screenshot({ path: join(dir!, 'hide-cols-jobs.png') });
  await s.P.screenshot({ path: join(dir!, 'hide-cols-pipelines.png') });
  await s.J.locator('.ch .cb').click();
  await expect(popover(page)).toBeVisible();
  const b = (await s.J.boundingBox())!, pb = (await popover(page).boundingBox())!;
  await page.screenshot({ path: join(dir!, 'hide-cols-popover.png'), clip: { x: Math.max(0, pb.x - 700), y: b.y, width: 800 + Math.min(0, pb.x - 700) + 700 > 0 ? Math.min(1100, 1800 - Math.max(0, pb.x - 700)) : 800, height: Math.max(pb.y + pb.height - b.y + 40, 260) } });
});

// Wide and narrow of: one pipeline with items running; the same with an escalated item and a waiting run (the docs images); two pipelines.
test('pipeline panels', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  const src = await jobsWorkspace(page, {}, {}, 'zenml-runs'), { ws } = src;
  const call = caller(page, ws);
  const ultimate = `pipeline: ultimate\nversion: 2\nsource: {kind: list, items: [{id: IDEA-379106, title: "Spring 7: prepare the migration of the build to the new framework", link: "https://tracker.test/IDEA-379106"}, {id: IJPL-67480, title: "Kubernetes: show and choose the active namespace from the editor", link: "https://tracker.test/IJPL-67480"}, {id: IJPL-71002, title: "Gradle: keep the daemon alive between two sync runs", link: "https://tracker.test/IJPL-71002"}, {id: IDEA-380221, title: "Refactoring: rename a record component in the call hierarchy", link: "https://tracker.test/IDEA-380221"}]}\ngoal: {done: all}\npool: 4\nstart: launch\nsteps:\n  launch:\n    agent: {name: launch, role: coder}\n    workdir: none\n    prompt: say launching {{item.id}}\n    on: {verified: wait, partial: launch, failed: escalate}\n  wait:\n    kind: watch\n    status_source: ${src.name}\n    max_attempts: 3\n    on: {verified: done, failed: launch}\n`;
  const shoot = async (file: string, width: number) => {
    await page.setViewportSize({ width: 2200, height: 1400 });
    // set the width on every try: a late resize event clamps the panel and resets --panel-w
    await expect.poll(async () => { await page.evaluate((w) => document.documentElement.style.setProperty('--panel-w', `${w}px`), width); return Math.abs((await page.locator('#panels').boundingBox())!.width - width); }).toBeLessThan(30);
    await page.locator('#panels').screenshot({ path: join(dir!, file) });
  };
  // plain jobs in the Jobs panel above, to compare the rows
  src.set('nightly-4127', { state: 'running', label: 'Nightly build', step: 'compile', progress: { done: 3, total: 8 }, startedAt: new Date(Date.now() - 1_500_000).toISOString(), link: 'https://zenml.test/runs/nightly' });
  src.set('lint-88', { state: 'waiting', label: 'Lint and format', step: 'queue', startedAt: new Date(Date.now() - 300_000).toISOString() });
  await watchRunners(page, ws, src.name, ['nightly-4127', 'lint-88']);
  // 1: one pipeline, four items running
  await call('pipeline_start', { spec: specFile('ultimate', ultimate) });
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(2);
  await shoot('1-running-wide.png', 1800);
  await shoot('1-running-narrow.png', 440);
  // 2: one item waits on a run, one is escalated, two keep running
  src.set('8c574c9e-4f3a', { state: 'running', step: 'generate_examples', progress: { done: 0, total: 8 }, startedAt: new Date(Date.now() - 180_000).toISOString(), link: 'https://zenml.test/runs/8c574c9e' });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IDEA-379106', verdict: 'verified', ref: '8c574c9e-4f3a', agent: agentOf(ws, 'IDEA-379106') });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IJPL-67480', verdict: 'failed', agent: agentOf(ws, 'IJPL-67480') });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IJPL-71002', verdict: 'partial', agent: agentOf(ws, 'IJPL-71002') });
  await expect(line(page, 'ultimate', 'IJPL-71002').locator('.prt')).toHaveText('retry 2/2');
  await expect(line(page, 'ultimate', 'IDEA-379106').locator('.pst')).toHaveText('zenml-runs');
  await expect(line(page, 'ultimate', 'IDEA-379106').locator('.prog .bar')).toHaveAttribute('title', '0 of 8 Running');
  await shoot('2-escalated-wide.png', 1800);
  await shoot('2-escalated-narrow.png', 440);
  // the status column dragged wider, the mouse on its resize line (back to the wide layout, where the handles are)
  await shoot('2-escalated-wide.png', 1800);
  const edge = block(page, 'ultimate').locator('.pn-cr').nth(1);
  await expect(edge).toBeVisible();
  const g = (await edge.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + 32);
  await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + 120, g.y + 32, { steps: 5 }); await page.mouse.up();
  await page.locator('#panels').screenshot({ path: join(dir!, '2-escalated-wide-status-dragged.png') });
  await edge.dblclick();
  // 3: two pipelines, both open
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await expect(block(page, 'tix')).toBeVisible();
  for (const pid of ['ultimate', 'tix']) if ((await block(page, pid).locator('.pn-tog').getAttribute('aria-expanded')) === 'false') await block(page, pid).locator('.pn-tog').click();
  await shoot('3-two-wide.png', 1800);
  await shoot('3-two-narrow.png', 440);
});

// A pipeline with two checks (docs image pipeline-checks.png): generic cluster and rollout sources, the columns beside the items.
async function checksPipeline(page: Page) {
  mkdirSync(dir!, { recursive: true });
  const a = await jobsWorkspace(page), b = fakeRunnerSource(); await b.approve(page);
  const items = [['api-1', 'Roll out the API service'], ['web-2', 'Roll out the web frontend'], ['jobs-3', 'Roll out the batch workers']];
  a.set('api-1', { state: 'running', fields: { ready: '3/3', namespace: 'prod-eu' } });
  a.set('web-2', { state: 'running', fields: { ready: '1/4', namespace: 'prod-eu' } });
  b.set('api-1', { state: 'done', progress: { done: 4, total: 4 } });
  b.set('web-2', { state: 'running', progress: { done: 1, total: 4 } });
  const yaml = `pipeline: deploys\nversion: 2\nsource: {kind: list, items: [${items.map(([id, title]) => `{id: ${id}, title: ${title}}`).join(', ')}]}\ngoal: {done: all}\npool: 3\nstart: deploy\nsteps:\n  deploy:\n    agent: {name: deployer, role: coder}\n    workdir: none\n    prompt: say deploying {{item.id}}\n    on: {verified: done, failed: escalate}\nchecks:\n  pods:\n    source: ${a.name}\n    id: "{{item.id}}"\n    columns:\n      - {key: ready, label: Pods ready, field: fields.ready}\n      - {key: ns, label: Namespace, field: fields.namespace}\n  rollout:\n    source: ${b.name}\n    id: "{{item.id}}"\n    columns:\n      - {key: state, label: Rollout, field: state}\n      - {key: prog, label: Waves, field: progress}\n`;
  await caller(page, a.ws)('pipeline_start', { spec: specFile('deploys', yaml) });
  await expect(line(page, 'deploys', 'web-2').locator('[data-ck="c-pods-ready"]')).toHaveText('1/4');
  await expect(line(page, 'deploys', 'web-2').locator('[data-ck="c-rollout-prog"]')).toHaveText('1/4');
  await expect(line(page, 'deploys', 'jobs-3').locator('[data-ck="c-pods-ready"]')).toHaveText('-');
}
test('pipeline-checks.png: the checks columns beside the pipeline items @docs', async ({ page }) => {
  await checksPipeline(page);
  await shootPanels(page, 'pipeline-checks.png', 1100);
});

test('pipeline-checks-narrow.png: the checks columns at the narrow width', async ({ page }) => {
  await checksPipeline(page);
  await shootPanels(page, 'pipeline-checks-narrow.png', 440);
});

const DEMO = (extra = '') => `pipeline: demo
version: 2
source: {kind: list, items: [{id: DEMO-14, title: Add retry to webhook sender}, {id: DEMO-15, title: Fix flaky date parser}, {id: DEMO-16, title: Rename config keys}, {id: DEMO-17, title: Update the docs}, {id: DEMO-18, title: Drop the old cache}]}
goal: {done: all}
pool: 3
start: implement
steps:
  implement:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
${extra}`;
// pipeline-queue.png (docs image): a serial step with two items in line.
test('pipeline-queue.png: a serial step with two items in line @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  const qn = `shotq${Date.now().toString(36)}`, q = await createWs(page, qn);
  await open(page, qn);
  const queue = `pipeline: ultimate\nversion: 2\nsource: {kind: list, items: [{id: IDEA-380221, title: Rename a record component, link: "https://tracker.test/IDEA-380221"}, {id: IJPL-71002, title: Keep the Gradle daemon alive, link: "https://tracker.test/IJPL-71002"}, {id: IDEA-379106, title: Migrate the build to Spring 7, link: "https://tracker.test/IDEA-379106"}]}\ngoal: {done: all}\npool: 3\nstart: review\nsteps:\n  review:\n    agent: {name: reviewer, role: reviewer, reuse: true, serial: true}\n    workdir: none\n    prompt: say reviewing {{item.id}}\n    on: {verified: done, failed: escalate}\n`;
  await caller(page, q)('pipeline_start', { spec: specFile('ultimate', queue) });
  await expect(line(page, 'ultimate', 'IDEA-379106').locator('.pst')).toHaveText('In line for review');
  await shootPanels(page, 'pipeline-queue.png', 440);
  await post(page, '/api/workspaces/archive', { ws: q });
});

// The pipeline controls in each state: running, paused, pool at the minimum and the maximum, a refused request.
test('pipeline controls', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  // the controls
  const name = `shotc${Date.now().toString(36)}`, ws = await createWs(page, name);
  await open(page, name);
  await caller(page, ws)('pipeline_start', { spec: specFile('demo', DEMO()) });
  const b = block(page, 'demo'), act = (action: string, args: object = {}) => post(page, `/api/pipelines/demo/${action}`, { ws, ...args });
  await expect(b.locator('li.pi')).toHaveCount(3);
  await expect(b.locator('.pn-step-n')).toHaveValue('3');
  await shootPanels(page, 'controls-running.png', 560);
  await shootPanels(page, 'controls-running-narrow.png', 340);
  await b.getByRole('button', { name: 'Pause pipeline demo' }).click();
  await expect(b).toHaveAttribute('data-status', 'paused');
  await shootPanels(page, 'controls-paused.png', 560);
  await shootPanels(page, 'controls-paused-narrow.png', 340);
  await b.getByRole('button', { name: 'Resume pipeline demo' }).click();
  await expect(b).toHaveAttribute('data-status', 'running');
  // a refused request: the server text in the toast (a small window, so the toast and the panel are in one picture)
  await page.route('**/api/pipelines/demo/pause', (route) => route.fulfill({ status: 409, body: 'pipeline demo is paused, not running' }));
  await page.setViewportSize({ width: 1000, height: 470 });
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '560px'));
  await b.getByRole('button', { name: 'Pause pipeline demo' }).click();
  await expect(page.locator('#toast')).toContainText('Could not pause: 409');
  await page.screenshot({ path: join(dir!, 'controls-error.png') });
  await page.unroute('**/api/pipelines/demo/pause');
  await page.locator('#toastClose').click();
  await act('pool', { value: 1 });
  await expect(b.getByRole('button', { name: 'Pool: decrease' })).toBeDisabled();
  await shootPanels(page, 'controls-pool-min.png', 560);
  await act('pool', { value: 50 }); // maxPool() is 50
  await expect(b.getByRole('button', { name: 'Pool: increase' })).toBeDisabled();
  await shootPanels(page, 'controls-pool-max.png', 560);
  await act('pool', { value: 3 });
  await expect(b.locator('.pn-step-n')).toHaveValue('3');
  await post(page, '/api/workspaces/archive', { ws });
});
