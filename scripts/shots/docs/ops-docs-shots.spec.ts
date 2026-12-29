// The docs screenshots of the ops surfaces: docs/screenshots/pipelines-dialog.png (the master-detail with
// the Needs-you answers and the queue on the RUNS tab), pipeline-autoscale.png (the MANAGE tab with its
// pool line and the Auto toggle), pipelines-manage-staged.png (the same tab with a staged batch: one
// amber row, the staged footer with Confirm and Revert, the over-ceiling strip), pipelines-spec-tab.png
// (the read-only SPEC tab with a script step and the overridden markers), pipelines-runs-finished.png
// (the RUNS tab with its Skipped and Done sections unfolded),
// context-compact.png (the amber context figure of an agent near its soft bound, with the COMPACT and RESET
// slots) and open-items.png (the Open items panel of a notes workspace). Same rules as the rest of the docs
// family: DOM asserts before every shot, generic readable fixtures, self-check at the end.
// Not part of `npm run e2e`. Usage: SHOTS_DIR=<folder> E2E_PORT=4747 npm run shots:docs
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, patch, tmp, DATA, metricsUiOff, fakeRunnerSource, fakeMetricCollector, type Page } from '../../../e2e/helpers.ts';
import { caller, specFile, agentOf, block, line } from '../../../e2e/pipeline/panel-support.ts';
import { seedWs, user, said } from './scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4747 npm run shots:docs');
if (dir) mkdirSync(dir, { recursive: true });
const chips = (page: Page, pid: string) => block(page, pid).locator('.pn-sum .chip');

// The density check of a RUNS-tab capture: the fullest Title cell (1fr of the 240px 190px 1fr
// max-content grid) must reach near its track's right edge, else the dialog is wider than its
// content and the png shows a dead band. A clipped title (the cell's own ellipsis) lands past the
// cell edge and reads as filled. The dialog is 86vw of the viewport (dlgkit's wide frame), so the
// viewport is the width the shots tune.
const density = async (d: import('@playwright/test').Locator) => {
  let tail = -1;
  const read = () => d.locator('.pl-scroll').evaluate((el) => {
    const cells = [...el.querySelectorAll<HTMLElement>('.pl-trow > .pl-ttitle')];
    const t = (c: HTMLElement) => {
      const r = c.getBoundingClientRect();
      const rng = document.createRange();
      rng.selectNodeContents(c);
      return r.right - rng.getBoundingClientRect().right;
    };
    return cells.length ? Math.min(...cells.map(t)) : -1; // the fullest row defines the fill: a short title in one row is content, not a dead band
  });
  try {
    await expect.poll(async () => (tail = await read()), { timeout: 10_000 }).toBeLessThanOrEqual(40);
  } catch (e) {
    console.log(`runs-table title tail ${Math.round(tail)}px at viewport ${d.page().viewportSize()!.width}`);
    throw e;
  }
  console.log(`runs-table title tail ${Math.round(tail)}px at viewport ${d.page().viewportSize()!.width}`);
};

// A spec in the workspace catalog: only catalog specs can start by name and show in the dialog's Start list.
const catalogSpec = (ws: string, name: string, text: string) => {
  const d = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `${name}.yaml`), text);
};

// pipelines-dialog.png: the rail with the running pipeline, its amber chip, the catalog (three specs and one
// Invalid), and the detail of the running one: the step tabs with the current dot, the Needs-you block with
// its five answers, two running rows (one watched build with its live time) and the queue under them.
test('pipelines-dialog.png: the rail, the Needs you block with five answers, the queue @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const name = 'Release flow', ws = await createWs(page, name); // not 'Release checks': the panels spec owns that tab on the shared server
  await open(page, name);
  const farm = fakeRunnerSource({ label: 'Build farm', description: 'Build farm runs: queued, running or failed, with the failing step, refreshed every second.' }, undefined, 'build-farm');
  await farm.approve(page);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  farm.set('build-233', { state: 'running', label: 'build/namespace-editor', progress: { done: 3, total: 7 }, startedAt: ago(4) });
  farm.set('build-612', { state: 'running', label: 'build/webhook-retry', progress: { done: 1, total: 3 }, startedAt: ago(1.5) });
  const ITEM = (id: string, title: string) => `{id: ${id}, title: "${title}", link: "https://tracker.test/${id}"}`;
  const release = `pipeline: release\nversion: 2\nescalate: {to: both}\nsource: {kind: list, items: [${ITEM('PROJ-379', 'Gradle daemon OOM in CI')}, ${ITEM('PROJ-233', 'Show the active namespace in the editor')}, ${ITEM('PROJ-612', 'Add retry to webhook sender')}, ${ITEM('PROJ-647', 'Rename config keys')}, ${ITEM('PROJ-731', 'Update the release docs')}, ${ITEM('PROJ-758', 'Warm the build cache')}]}\ngoal: {done: all}\npool: 3\nstart: build\nsteps:\n  build:\n    agent: {name: builder, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    max_attempts: 2\n    on: {verified: soak, partial: build, failed: escalate}\n  soak:\n    kind: watch\n    status_source: build-farm\n    on: {verified: done, failed: escalate}\n`;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('release', release) })).toContain('started release');
  await expect(block(page, 'release').locator('li.pi')).toHaveCount(3, { timeout: 30_000 }); // pool 3: the first three tickets at the builder
  expect(await call('pipeline_advance', { pipeline: 'release', item: 'PROJ-379', verdict: 'partial', agent: agentOf(ws, 'PROJ-379') })).toContain('PROJ-379 build -> build'); // the row keeps its retry badge
  const bp = line(page, 'release', 'PROJ-379'); // the row names the agent it is bound to now; a refused advance changes nothing, so poll it
  await expect.poll(async () => await call('pipeline_advance', { pipeline: 'release', item: 'PROJ-379', verdict: 'failed', agent: (await bp.locator('.pa').textContent()) ?? '' }), { timeout: 60_000 }).toContain('ESCALATE');
  await expect.poll(async () => await call('pipeline_advance', { pipeline: 'release', item: 'PROJ-233', verdict: 'verified', agent: agentOf(ws, 'PROJ-233'), ref: 'build-233' }), { timeout: 60_000 }).toContain('PROJ-233 build -> soak'); // the escalated one holds its slot now, so no refill: the three tickets that started are all the rows
  await expect(block(page, 'release').locator('li.pi')).toHaveCount(3); // the escalated one (it holds its slot), the watched soak, the third ticket at the builder
  await expect(line(page, 'release', 'PROJ-612').locator('.pa')).toBeVisible({ timeout: 30_000 }); // the third ticket runs at the builder now
  await expect.poll(async () => await call('pipeline_advance', { pipeline: 'release', item: 'PROJ-612', verdict: 'verified', agent: agentOf(ws, 'PROJ-612'), ref: 'build-612' }), { timeout: 60_000 }).toContain('PROJ-612 build -> soak'); // both running rows sit at the watched soak, their times live
  await expect(block(page, 'release').locator('li.pi')).toHaveCount(3);
  for (const [n, t] of [['tickets', 'Collect the release tickets'], ['migrate', 'Migrate the build to the new framework'], ['benchmark-loop', 'Run the benchmark loop over the release'], ['nightly-reports', 'Collect the nightly report failures'], ['dependency-audit', 'Audit the release dependencies'], ['docs-refresh', 'Refresh the release docs pages'], ['perf-baseline', 'Re-run the release perf baseline']] as const)
    catalogSpec(ws, n, `pipeline: ${n}\nversion: 2\nsource: {kind: list, items: [{id: REL-101, title: ${JSON.stringify(t)}}]}\ngoal: {done: all}\npool: 1\nstart: run\nsteps:\n  run:\n    agent: {name: runner, role: coder}\n    workdir: none\n    prompt: say working on {{item.id}}\n    on: {verified: done, failed: escalate}\n`);
  catalogSpec(ws, 'broken-loop', `pipeline: broken-loop\nversion: 2\nsource: {kind: list, items: [{id: REL-102, title: One}]}\ngoal: {done: all}\nstart: nope\nsteps:\n  a:\n    agent: {name: x, role: coder}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n`);
  // 1340 keeps the wide dialog (86vw = 1152, over the 900px two-column fold) while the runs table
  // fills its Title track: the density check below pins it, no dead band in the png
  await page.setViewportSize({ width: 1340, height: 880 }); // the dialog hugs its content: no empty band under the table
  await block(page, 'release').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  const rail = d.locator('.md-list');
  const runRow = rail.locator('.md-row[data-name="release"]'); // keyed by pid, so the row survives another selection
  await expect(runRow).toContainText('release');
  await expect(runRow.locator('.chip')).toHaveText(['Running', '1 need you']);
  for (const n of ['tickets', 'migrate', 'benchmark-loop', 'nightly-reports', 'dependency-audit', 'docs-refresh', 'perf-baseline']) await expect(rail.locator(`.md-row[data-name="${n}"]`)).toBeVisible(); // a lived-in catalog fills the rail: plain rows, the START lives in the detail's head band
  const bad = rail.locator('.md-row[data-name="broken-loop"]');
  await expect(bad.locator('.chip')).toHaveText('Invalid'); // the broken spec sorts last and cannot start
  await bad.click();
  await expect(d.locator('.md-detail > .pl-head').getByRole('button', { name: 'Start pipeline broken-loop' })).toBeDisabled(); // the broken spec cannot start
  await runRow.click(); // back on the running pipeline, its detail
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await expect(d.locator('.pl-tab').first()).toContainText('All'); // the step tabs, the current one dotted
  await expect(d.locator('.pl-tab .dot')).toHaveCount(1);
  const need = d.locator('.esc-item', { hasText: 'PROJ-379' });
  await expect(need).toContainText('Gradle daemon OOM in CI');
  await expect(need.locator('.esc-why')).toContainText('verdict failed');
  await expect(need.locator('.esc-who')).toHaveText('Waiting for you or Jarvis (first answer wins)');
  await expect(need.locator('.ans .btn')).toHaveText(['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun']); // the five answers
  await expect(d.locator('.pl-trow.run .pl-tid')).toHaveText(['PROJ-233', 'PROJ-612']); // both at the watched soak, the earlier ticket first
  await expect(d.locator('.pl-trow.run .pl-ttime').first()).toHaveText(/\d/); // the watched build ticks its live time
  await expect(d.locator('.pl-trow.run .pl-ttime').last()).toHaveText(/\d/); // every running row carries a live time, never a dash
  await expect(d.locator('.pl-trow.run .pl-ttitle').first()).toContainText('Show the active namespace in the editor'); // a real title, never a dash
  await expect(d.locator('.pl-trow.run .pl-ttitle').last()).toContainText('Add retry to webhook sender');
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 3'); // the queue under the running rows, a folded accordion section
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline release' }).click(); // the queue rows read like item rows
  await expect(d.locator('.pl-trow.q .pl-tid')).toHaveText(['PROJ-647', 'PROJ-731', 'PROJ-758']);
  await expect(d.locator('.pl-trow.q .pl-ttitle')).toHaveText(['Rename config keys', 'Update the release docs', 'Warm the build cache']); // the queue rows read like item rows
  await expect.poll(() => d.locator('.pl-scroll').evaluate((el) => el.clientHeight - el.scrollHeight)).toBeLessThan(48); // the list owns its pane without a dead band under the table
  // The density check of the runs-table shots: the Title track (1fr of 240px 190px 1fr max-content)
  // must be filled by its widest row before the capture, else the dialog is wider than its content
  // and the png shows a dead band. A clipped title lands past the cell edge and reads as filled.
  await density(d);
  await page.mouse.move(1, 1);
  await d.screenshot({ path: join(dir!, 'pipelines-dialog.png') });
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// pipeline-autoscale.png: the MANAGE tab of a spec with pool_autoscale - the state chip, Pool: auto, the
// stepper, the pressed Auto toggle and the limits line; a manual step in between shows the manual look.
// The load-shed queue fills the RUNS tab: four replays run at their watch (run chips with live times), eight
// wait, so no row reads as a placeholder id and the whole detail carries real content.
test('pipeline-autoscale.png: the pool line, the Auto toggle, the limits text @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const name = 'CI load', ws = await createWs(page, name);
  // The autoscale reads a pair of metric targets here too, the way the doc tells it: the build verdict
  // of the CI health feed and the action row of the queue-depth collector.
  const depth = fakeMetricCollector({ label: 'Queue depth', description: 'The CI queue: waiting, running and done counts, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'queue-depth', 'CI_QUEUE_URL');
  await depth.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [depth.name] })).ok()).toBe(true);
  depth.set([
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'waiting', label: 'Waiting', value: 6 },
    { id: 'running', label: 'Running', value: 4 },
  ]);
  await open(page, name);
  const replays = fakeRunnerSource({ label: 'CI replays', description: 'CI replay runs: queued, running or failed, with the replayed scenario, refreshed every second.' }, undefined, 'ci-replays');
  await replays.approve(page);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, label: string, min: number, done: number, total: number) => replays.set(ref, { state: 'running', label, progress: { done, total }, startedAt: ago(min) });
  RUN('replay-514', 'replay/peak-traffic', 3.5, 2, 7); RUN('replay-521', 'replay/queue-depth', 12, 5, 9); RUN('replay-533', 'replay/worker-scale', 1.5, 1, 4); RUN('replay-547', 'replay/timings', 6, 4, 12);
  const LOAD = (id: string, title: string) => `{id: ${id}, title: "${title}"}`;
  const load = `pipeline: load-shed\nversion: 2\nsource: {kind: list, items: [${LOAD('LOAD-514', 'Replay the peak traffic')}, ${LOAD('LOAD-521', 'Watch the queue depth')}, ${LOAD('LOAD-533', 'Scale the workers')}, ${LOAD('LOAD-547', 'Collect the timings')}, ${LOAD('LOAD-558', 'Replay the checkout storm')}, ${LOAD('LOAD-562', 'Profile the slow endpoints')}, ${LOAD('LOAD-577', 'Drain the canary pool')}, ${LOAD('LOAD-581', 'Capture the latency snapshot')}, ${LOAD('LOAD-590', 'Replay the midnight batch')}, ${LOAD('LOAD-603', 'Shadow the payment flows')}, ${LOAD('LOAD-617', 'Soak the new cache layer')}, ${LOAD('LOAD-628', 'Measure the tail latency')}]}\ngoal: {done: all}\npool: 4\npool_autoscale: {metrics: [{name: ci-health, actionRow: build verdict}, {name: queue-depth, actionRow: action}], every: 300, min: 4, max: 8}\nstart: replay\nsteps:\n  replay:\n    agent: {name: replayer, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: watch, failed: escalate}\n  watch:\n    kind: watch\n    status_source: ci-replays\n    on: {verified: done, failed: escalate}\n`;
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('load-shed', load) });
  const rows = block(page, 'load-shed');
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // pool 4: the first four replays at the replayer
  // The agent an item is bound to right now; a refused advance changes nothing, so poll it.
  const agentNow = async (item: string) => { let a = ''; await expect.poll(async () => { a = (await line(page, 'load-shed', item).locator('.pa').textContent()) ?? ''; return a; }, { timeout: 30_000 }).toBeTruthy(); return a; };
  const advanceOk = async (input: () => Promise<object>, want: string) => { await expect.poll(async () => await call('pipeline_advance', { pipeline: 'load-shed', ...await input() }), { timeout: 60_000 }).toContain(want); };
  for (const [item, ref] of [['LOAD-514', 'replay-514'], ['LOAD-521', 'replay-521'], ['LOAD-533', 'replay-533'], ['LOAD-547', 'replay-547']] as const)
    await advanceOk(async () => ({ item, verdict: 'verified', agent: await agentNow(item), ref }), `${item} replay -> watch`);
  await page.setViewportSize({ width: 1860, height: 760 }); // the dialog hugs its content: no half-empty pane
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await expect(d.locator('.pl-vtab')).toHaveText(['RUNS', 'MANAGE', 'SPEC']); // the three top-level tabs, RUNS first
  // RUNS first: the four watched replays with their live times, the queue folded under them
  await expect(d.locator('.pl-trow.run')).toHaveCount(4); // the four watched replays
  await expect.poll(async () => d.locator('.pl-trow.run .pl-ttime').evaluateAll((els) => els.every((e) => /\d/.test(e.textContent ?? '')))).toBe(true); // every running row carries its replay's live time, never a dash (the watch rows need their first poll)
  await expect(d.locator('.pl-trow.run .pl-ttitle').first()).toContainText('Replay the peak traffic');
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 8'); // the rest of the evening's replays
  await d.getByRole('button', { name: 'Unfold the Queued section of pipeline load-shed' }).click();
  await expect(d.locator('.pl-trow.q')).toHaveCount(6); // the queue's head rows
  await expect(d.locator('.pl-more')).toHaveText('and 2 more');
  await expect(d.locator('.pl-trow.q .pl-ttitle').first()).toContainText('Replay the checkout storm'); // the queue rows carry their items' titles
  // MANAGE: the pool line, the Auto toggle and the limits text
  const poolTxt = d.locator('.pl-pool-t');
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click(); // the pool line sits on the MANAGE tab
  await expect(poolTxt).toHaveText('Pool: auto'); // autoscale owns the pool
  const autoBtn = d.getByRole('button', { name: 'Hand the pool of pipeline load-shed back to autoscale' });
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 4 to 8, max 50'); // the spec range; the cap is the server's max pool
  await d.getByRole('button', { name: 'Pool: increase' }).click(); // a manual step stages into the batch: the line says manual, the server still owns the pool until Confirm (the toggle keeps its pressed state)
  await expect(poolTxt).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('5'); // the stepper number cell is an editable field now
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged');
  await d.getByRole('button', { name: 'Apply the staged values of pipeline load-shed' }).click(); // Confirm lands the manual pool, the toggle pops
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(poolTxt).toHaveText('Pool: manual');
  await autoBtn.click(); // and back on autoscale for the shot
  await expect(poolTxt).toHaveText('Pool: auto');
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  // The pool step started LOAD-558 at the replayer; give it its watched run too, so every running row
  // the RUNS tab holds carries a live time and the queue is the only place a dash never was.
  RUN('replay-558', 'replay/checkout-storm', 2.5, 1, 5);
  await expect.poll(async () => await call('pipeline_advance', { pipeline: 'load-shed', item: 'LOAD-558', verdict: 'verified', agent: await agentNow('LOAD-558'), ref: 'replay-558' }), { timeout: 60_000 }).toContain('LOAD-558 replay -> watch');
  await d.locator('.pl-vtab').filter({ hasText: 'RUNS' }).click();
  await expect(d.locator('.pl-trow.run')).toHaveCount(5); // the four replays and the checkout storm, all watched
  await expect.poll(async () => d.locator('.pl-trow.run .pl-ttime').evaluateAll((els) => els.every((e) => /\d/.test(e.textContent ?? '')))).toBe(true); // live times on every running row
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 7');
  await expect(d.locator('.pl-trow.q .pl-ttitle').first()).toContainText('Profile the slow endpoints'); // the queue rows carry their items' titles
  await expect(d.locator('.pl-more')).toHaveText('and 1 more');
  // the shot itself: the autoscale work on its own tab
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  await expect(poolTxt).toHaveText('Pool: auto');
  await page.mouse.move(1, 1);
  // the dialog redraws on its 2 s refetch and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try { await d.locator('.md-detail').screenshot({ path: join(dir!, 'pipeline-autoscale.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// context-compact.png: the chat pane of a seeded agent past its soft context bound - the amber ctx figure in
// its header with the COMPACT and RESET slots beside it, over the audit talk that filled the record. The
// whole pane is the subject: a strip of the input alone says nothing about the context record.
test('context-compact.png: the amber context figure of an agent past its soft bound @docs', async ({ page }) => {
  const name = 'Context watch';
  await seedWs(page, name, [
    user('How far are we into the log audit?'),
    said('arbiter', 'Two thirds in: 4,120 CI log files, the last 1,400 still unscanned. My context holds the whole trail so far, the soft bound is behind us already.'),
    user('What did the staging token finding cost in context?'),
    said('arbiter', 'The deploy batch alone: three long log excerpts pasted whole. Worth it, they were the evidence.'),
    user('Does the soft bound change how you work?'),
    said('arbiter', 'Not yet: the cap sits at 90k, the window at 100k. Past the cap, COMPACT folds the trail into a summary and the audit keeps going.'),
    user('What happens if you hit the hard cap mid-batch?'),
    said('arbiter', 'The turn stops cleanly. COMPACT brings the room back, or RESET starts fresh from the notes with a short summary.'),
    user('Keep going, the smoke batch is next.'),
    said('arbiter', 'On it. The ctx figure in my header is the live watch: 30k of the 90k cap, 30 percent of the window.'),
    { type: 'context', agentId: 'arbiter', tokens: 30_000, max: 200_000, window: 100_000, soft: 20_000, cap: 90_000 },
    { type: 'session', agentId: 'arbiter', sessionId: 'c1e9d0a4-7b3f-4e6a-9c2d-5f8b1a3d6e7c', connection: '' },
  ]);
  await open(page, name);
  const meta = page.locator('#pmeta');
  await expect(meta).toContainText('ctx 30k/90k/100k (30%)');
  await expect(meta).toHaveClass(/\bfull\b/); // over the soft bound: the figure turns amber
  await expect(page.locator('#pcompact')).toBeVisible(); // the COMPACT slot of the header
  await expect(page.locator('#preset')).toBeVisible(); // the RESET slot of the header
  await page.mouse.move(1, 1);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The pane the way a user keeps it on a desk (the 440px default is a phone-width strip): the header's
  // meta line - model, effort, cost and the amber ctx figure, the shot's subject - fits whole, and the
  // composer keeps its full placeholder. setPanel is the user's own grip drag, so a later resize
  // re-applies this box instead of stomping the width back to the default.
  await expect.poll(() => page.evaluate(() => { (window as any).setPanel({ ...(window as any).panelBox, w: 860 }); return Math.abs(document.querySelector<HTMLElement>('#panel')!.getBoundingClientRect().width - 860); })).toBeLessThan(2);
  await expect.poll(() => page.evaluate(() => { const m = document.getElementById('pmeta')!; return m.scrollWidth <= m.clientWidth; })).toBe(true); // the ctx figure is in frame, not ellipsized away
  expect(await page.evaluate(() => document.getElementById('dinput')!.clientWidth)).toBeGreaterThan(500); // the placeholder reads whole
  await expect(page.locator('#log')).toContainText('soft bound is behind us'); // the audit talk the record holds
  const pane = page.locator('#panel');
  expect((await pane.boundingBox())!.height).toBeGreaterThan(600); // the whole chat pane, not a strip of it
  await pane.screenshot({ path: join(dir!, 'context-compact.png') });
});

// open-items.png: the Open items panel of a notes workspace: the you badge first, the parked line with its
// reason, the done lines with their evidence, and the header counts.
test('open-items.png: five items, one you badge, the parked reason, the header counts @docs', async ({ page }) => {
  const name = 'Notes desk'; // the demo spec leaves a 'Release notes' tab in the bar on the shared server: a distinct name keeps the tab locator strict
  const notes = tmp('oinotes'), ws = await createWs(page, name, { notes });
  await metricsUiOff(page, ws); // the Metrics panel ships on by default and takes the dock's room, which squeezed the Open items zone to two of its five rows: off in the workspace's own layout, the shot is about this panel
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${pad(new Date().getDate())}-${pad(new Date().getMonth() + 1)}-${new Date().getFullYear()}`;
  const line = (text: string, o: { you?: boolean; kind?: ' ' | '~' } = {}) => `- [${o.kind ?? ' '}] ${today} ${o.you ? '(you) ' : ''}${text}`;
  const done = (text: string) => `- [x] ${text} verified 02-02-2026: ran npm test`;
  writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), [
    line('Review the migration plan with the team'),
    line('Sign off the release checklist', { you: true }),
    line('Wait for the staging deploy (waiting on user)', { kind: '~' }),
    done('Cut the release notes'),
    done('Bump the version file'),
  ].join('\n') + '\n');
  await open(page, name);
  const panel = page.locator('#panels section.pn[data-panel="open-items"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.pn-title')).toHaveText('Open items');
  await expect(panel.locator('.pn-sum .chip')).toHaveText(['1 for you', '3 open']); // the warn chip first: the parked line counts as open
  await expect(panel.locator('li.ci')).toHaveCount(5);
  await expect(panel.locator('li.ci').first()).toContainText('Sign off the release checklist'); // the you badge sorts first
  await expect(panel.locator('.you')).toHaveCount(1);
  await expect(panel.locator('li.ci', { hasText: 'Wait for the staging deploy' }).locator('.why')).toHaveText('waiting on user'); // the parked reason
  await expect(panel.locator('li.ci').nth(4)).toBeVisible(); // all five rows on screen: the panel keeps its full height
  await page.mouse.move(1, 1);
  await panel.screenshot({ path: join(dir!, 'open-items.png') });
  await post(page, '/api/workspaces/archive', { ws });
});

// pipelines-manage-staged.png: the MANAGE tab of a suspended autoscale - the pool was raised by hand
// above the spec ceiling (the amber over-ceiling strip), and one more edit is staged: the every field
// sits in the batch (its amber row, the footer's "1 field staged") with the live Confirm and Revert.
// The shot lands before Confirm: the batch is the subject, so nothing applies yet.
test('pipelines-manage-staged.png: the amber staged row, the staged footer with Confirm and Revert, the over-ceiling strip @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const name = 'Autoscale tuning', ws = await createWs(page, name);
  await open(page, name);
  const TUNE = (id: string, title: string) => `{id: ${id}, title: "${title}", link: "https://tracker.test/${id}"}`;
  const tune = `pipeline: autoscale-tuning\nversion: 2\nsource: {kind: list, items: [${TUNE('TUNE-41', 'Trace the worker scale-out under load')}, ${TUNE('TUNE-44', 'Collect the queue depth samples')}, ${TUNE('TUNE-47', 'Replay the evening traffic burst')}, ${TUNE('TUNE-52', 'Check the pool warm-up timings')}, ${TUNE('TUNE-55', 'Watch the tail latency after the grow')}, ${TUNE('TUNE-58', 'Audit the scale decision log')}, ${TUNE('TUNE-61', 'Soak the new pool ceiling')}, ${TUNE('TUNE-63', 'Compare the two tick intervals')}]}\ngoal: {done: all}\npool: 4\npool_autoscale: {metrics: [{name: ci-health, actionRow: action}], every: 300, min: 4, max: 8}\nstart: work\nsteps:\n  work:\n    agent: {name: tuner, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: done, failed: escalate}\n`;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('autoscale-tuning', tune) })).toContain('started autoscale-tuning');
  const rows = block(page, 'autoscale-tuning');
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // pool 4: the first four items at the tuner
  await page.setViewportSize({ width: 1860, height: 760 }); // the dialog hugs its content: no half-empty pane
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  const poolTxt = d.locator('.pl-pool-t');
  await expect(poolTxt).toHaveText('Pool: auto');
  const autoBtn = d.getByRole('button', { name: 'Hand the pool of pipeline autoscale-tuning back to autoscale' });
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 4 to 8, max 50'); // the spec range; the cap is the server's max pool
  // the pool raised by hand to 12, above the ceiling of 8: the stepper number stages into the batch, Confirm lands it
  const num = d.locator('.pl-pool .pn-step-n');
  await num.click();
  await num.fill('12');
  await page.keyboard.press('Enter');
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged'); // the pool rides the batch too
  await d.getByRole('button', { name: 'Apply the staged values of pipeline autoscale-tuning' }).click();
  await expect.poll(async () => autoBtn.getAttribute('aria-pressed')).toBe('false'); // the manual pool suspended autoscale
  await expect(poolTxt).toHaveText('Pool: manual');
  await expect(num).toHaveValue('12');
  await expect(rows.locator('li.pi')).toHaveCount(8, { timeout: 30_000 }); // every item of the source runs now
  await expect(d.locator('.pl-mg-warn')).toHaveText('Pool 12 sits above autoscale max 8'); // the amber over-ceiling strip
  // one more edit staged into the batch: the every field through its own preset chip, still before Confirm
  await d.getByRole('button', { name: 'Set the tick of pipeline autoscale-tuning to 120 seconds' }).click();
  const everyRow = d.locator('.pl-mg-row[data-field="every"]');
  await expect(everyRow).toHaveClass(/\bchg\b/); // the amber tint of a staged row
  await expect(everyRow.locator('.pl-mg-inp')).toHaveValue('120');
  await expect(everyRow.locator('.pl-mg-h')).toHaveText('120 staged, 300 until Confirm'); // the staged hint names the staged value and the one in force
  await expect(d.locator('.pl-mg-count')).toHaveText('1 field staged'); // the pool landed, the every field is the batch
  await expect(d.getByRole('button', { name: 'Apply the staged values of pipeline autoscale-tuning' })).toBeVisible(); // Confirm, live
  await expect(d.getByRole('button', { name: 'Discard the staged values of pipeline autoscale-tuning' })).toBeVisible(); // and Revert
  await expect(d.locator('.pl-mg-warn')).toHaveText('Pool 12 sits above autoscale max 8'); // still in frame under the section
  await page.mouse.move(1, 1);
  // The batch is the subject, so the whole of it must be in frame: the pane scrolls to its bottom and
  // every part of the story (the staged row, the strip, the footer with its buttons) is proven inside
  // the detail's box before the capture - an element screenshot shows only what the scroll position holds.
  const detail = d.locator('.md-detail');
  await detail.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const inFrame = async (loc: any) => {
    const db = (await detail.boundingBox())!, b = (await loc.boundingBox())!;
    expect(b.y, `${String(await loc.textContent())} out of frame`).toBeGreaterThanOrEqual(db.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(db.y + db.height + 1);
  };
  await inFrame(everyRow);
  await inFrame(d.locator('.pl-mg-warn'));
  await inFrame(d.locator('.pl-mg-foot'));
  await inFrame(d.getByRole('button', { name: 'Apply the staged values of pipeline autoscale-tuning' }));
  await inFrame(d.getByRole('button', { name: 'Discard the staged values of pipeline autoscale-tuning' }));
  // the dialog redraws on its 2 s refetch and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try {
      await detail.evaluate((el) => { el.scrollTop = el.scrollHeight; }); // a rebuilt node starts scrolled to its top
      await detail.screenshot({ path: join(dir!, 'pipelines-manage-staged.png') });
      return true;
    }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// pipelines-spec-tab.png: the read-only SPEC tab of a pipeline whose workspace overrides change two
// autoscale fields: one block per flow step in the order the spec walks from start (an agent step, a
// script step with its exit-code routes, a watch step), then the pool_autoscale config with the
// "overridden" markers that name the spec values. No inputs anywhere.
test('pipelines-spec-tab.png: the flow steps with a script step, the overridden markers of the autoscale config @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const farm = fakeRunnerSource({ label: 'Release gates', description: 'Release gate runs: the build, package and publish steps, refreshed every second.' }, undefined, 'spec-farm');
  await farm.approve(page);
  const name = 'Spec reader', ws = await createWs(page, name);
  await open(page, name);
  const ITEM = (id: string, title: string) => `{id: ${id}, title: "${title}", link: "https://tracker.test/${id}"}`;
  const gates = `pipeline: release-gates\nversion: 2\nescalate: {to: user}\nsource: {kind: list, items: [${ITEM('GATE-11', 'Trace the artifact checksum through the build')}, ${ITEM('GATE-14', 'Sign the release candidate bundle')}, ${ITEM('GATE-17', 'Publish the signed bundle to the channel')}]}\ngoal: {done: all}\npool: 3\nstart: build\nsteps:\n  build:\n    agent: {name: builder, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: package, partial: build, failed: escalate}\n  package:\n    kind: script\n    command: [node, -e, "setTimeout(() => console.log('VERDICT: verified'), 60000)"]\n    on: {0: watch, else: escalate}\n  watch:\n    kind: watch\n    status_source: spec-farm\n    on: {verified: done, failed: escalate}\nchecks:\n  ci:\n    source: spec-farm\n    id: "{{item.id}}"\n    columns: [{key: st, label: State, field: state}]\npool_autoscale: {metrics: [{name: ci-health, actionRow: action}], every: 3600, min: 3, max: 9, on_shrink: 2}\n`;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('release-gates', gates) })).toContain('started release-gates');
  // two workspace overrides that differ from the spec: their markers name the spec values on the SPEC tab
  expect((await post(page, '/api/pipelines/release-gates/manage', { ws, every: 120, min: 5 })).ok()).toBe(true);
  const rows = block(page, 'release-gates');
  await expect(rows.locator('li.pi')).toHaveCount(3, { timeout: 30_000 });
  await page.setViewportSize({ width: 1860, height: 900 });
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  const sv = d.locator('.pl-spec');
  await expect(sv.locator('.pl-spec-n')).toHaveText(['build', 'package', 'watch']); // the walk order from start
  await expect(sv.locator('.pl-spec-k')).toHaveText(['agent', 'script', 'watch']); // the script step reads as one
  await expect(sv.locator('.pl-spec-step').nth(1).locator('.pl-spec-t')).toHaveText(['on 0 -> watch', 'on else -> escalate', 'exhausted -> escalate', 'checks: ci']); // the exit-code routes, the exhausted route and the checks of the script step
  const cfg = sv.locator('.pl-spec-auto');
  await expect(cfg.locator('.pl-spec-cl')).toHaveText(['tick every', 'min', 'max', 'on grow', 'on shrink', 'metric targets']);
  await expect(cfg.locator('.pl-spec-cv')).toHaveText(['120 s', '5', '9', '+1', '-2', 'ci-health row action']); // the effective values
  await expect(cfg.locator('.pl-spec-ov')).toHaveText(['overridden (spec value 3600 s)', 'overridden (spec value 3)']); // the two markers, the rest matches the spec
  await expect(d.locator('.md-detail > :not(.pl-head) button:not(.pl-vtab), .md-detail > :not(.pl-head) input, .md-detail > :not(.pl-head) select')).toHaveCount(0); // read-only: no control anywhere but the head band's action
  await page.mouse.move(1, 1);
  await expect.poll(async () => {
    try { await d.locator('.md-detail').screenshot({ path: join(dir!, 'pipelines-spec-tab.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// pipelines-runs-finished.png: the RUNS tab with its finished sections unfolded: the serial review line
// (two in review or in line, one queued behind them) above the Skipped row and the two Done rows, every
// section header carrying its live count. The queue and the finished rows live in this tab, not the panel.
test('pipelines-runs-finished.png: the Skipped and Done sections unfolded under the running rows @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const name = 'Review board', ws = await createWs(page, name);
  await open(page, name);
  const REV = (id: string, title: string) => `{id: ${id}, title: "${title}", link: "https://tracker.test/${id}"}`;
  const board = `pipeline: review-board\nversion: 2\nescalate: {to: user}\nsource: {kind: list, items: [${REV('REV-21', 'Review the retry budget for the webhook sender')}, ${REV('REV-24', 'Review the flaky date parser fix')}, ${REV('REV-27', 'Review the config key rename')}, ${REV('REV-31', 'Review the socket test rewrite')}, ${REV('REV-34', 'Review the golden file coverage')}, ${REV('REV-37', 'Review the checklist refresh')}, ${REV('REV-39', 'Review the changelog rebuild')}]}\ngoal: {done: all}\npool: 3\nstart: review\nsteps:\n  review:\n    agent: {name: reviewer, role: reviewer, reuse: true, serial: true}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: done, failed: escalate}\n`;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('review-board', board) })).toContain('started review-board');
  const rows = block(page, 'review-board');
  await expect(rows.locator('li.pi')).toHaveCount(3, { timeout: 30_000 }); // pool 3 at the serial step: one review, two in line
  await expect(rows.locator('li.pi .pst', { hasText: 'In line for review' })).toHaveCount(2);
  // The agent an item is bound to right now; a refused advance changes nothing, so poll it.
  const agentNow = async (item: string) => { let a = ''; await expect.poll(async () => { a = (await line(page, 'review-board', item).locator('.pa').textContent()) ?? ''; return a; }, { timeout: 30_000 }).toBeTruthy(); return a; };
  const advanceOk = async (input: () => Promise<object>, want: string) => { await expect.poll(async () => await call('pipeline_advance', { pipeline: 'review-board', ...await input() }), { timeout: 60_000 }).toContain(want); };
  await advanceOk(async () => ({ item: 'REV-21', verdict: 'verified', agent: await agentNow('REV-21') }), 'REV-21 review -> done'); // the first review lands, the next ticket enters
  await advanceOk(async () => ({ item: 'REV-24', verdict: 'verified', agent: await agentNow('REV-24') }), 'REV-24 review -> done'); // and the second: two done rows
  expect(await call('pipeline_advance', { pipeline: 'review-board', item: 'REV-31', resolve: 'skip' })).toContain('REV-31'); // one in-line ticket leaves without a review
  await expect(rows.locator('li.pi')).toHaveCount(3); // the freed slots took the next tickets: one review, two in line
  await expect(chips(page, 'review-board')).toHaveText(['3 running', '1 queued', '2 done', '1 skipped', '7 total']);
  await page.setViewportSize({ width: 1300, height: 760 }); // 86vw = 1118: the runs table fills its Title track, the density check below pins it
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await expect(d.locator('.pl-vtab').first()).toHaveText('RUNS'); // a fresh open starts on RUNS
  await expect(d.locator('.pl-sec-t').filter({ hasText: 'Running' })).toHaveText('Running 3'); // one review and the two in line
  await expect(d.locator('.pl-sec-t').filter({ hasText: 'Queued' })).toHaveText('Queued 1');
  await expect(d.locator('.pl-sec-t').filter({ hasText: 'Skipped' })).toHaveText('Skipped 1'); // the folded sections carry their counts
  await expect(d.locator('.pl-sec-t').filter({ hasText: 'Done' })).toHaveText('Done 2');
  await d.getByRole('button', { name: 'Unfold the Skipped section of pipeline review-board' }).click();
  await d.getByRole('button', { name: 'Unfold the Done section of pipeline review-board' }).click();
  await expect(d.locator('.pl-trow[data-item="REV-31"]')).toBeVisible(); // the skipped row, its state bar on the left edge
  await expect(d.locator('.pl-trow[data-item="REV-31"] .pl-ttitle')).toContainText('Review the socket test rewrite');
  await expect(d.locator('.pl-trow[data-item="REV-21"]')).toBeVisible(); // the first done row
  await expect(d.locator('.pl-trow[data-item="REV-24"]')).toBeVisible(); // the second
  await expect(d.locator('.pl-trow')).toHaveCount(6); // three running, one queued, one skipped, two done: one row per alive or finished item
  await expect(d.locator('.pl-trow.run .pl-ttime').first()).toHaveText(/^running \d+[sm]$/); // the running review counts from its step start, never a dash; the in-line rows keep theirs
  await density(d); // the runs table fills its Title track at this viewport
  await page.mouse.move(1, 1);
  await expect.poll(async () => {
    try { await d.locator('.md-detail').screenshot({ path: join(dir!, 'pipelines-runs-finished.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// The self-check of the family: every png of this spec exists and is non-trivially sized.
const SHOTS = ['pipelines-dialog.png', 'pipeline-autoscale.png', 'pipelines-manage-staged.png', 'pipelines-spec-tab.png', 'pipelines-runs-finished.png', 'context-compact.png', 'open-items.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of SHOTS) {
    const size = statSync(join(dir, s)).size;
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`${s} -> ${join(dir, s)} (${size} bytes)`);
  }
});
