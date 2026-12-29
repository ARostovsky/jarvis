// The docs screenshots of the two server-wide dialogs: docs/screenshots/runners-dialog.png (the Runners
// dialog: sources with their running counts, the detail with its tabs and the inline Cancel confirm),
// collectors-dialog.png (the Metric collectors dialog of the Bugport lane's watch: the Harness pods
// collector selected with the healthy verdict strip, the headline pod count, the sparkline of a day
// of history and the Settings tab with the stored env row, the Inference cluster and Ticket board
// collectors beside it, and the failing Verifier status one, its HTTP 503 in the detail, in the
// list beside them),
// collectors-proposal.png (the update proposal of an installed collector: its row in the list, the review
// pane with the opened-files count) and collectors-dependents.png (the same review pane with the dependents
// chip, the muted pipeline names line and the amber warning bar). The collectors agree on the Bugport
// number universe of the showcase story (bugport-universe.ts). Same rules as the rest of the docs
// family: DOM asserts before every shot, generic readable fixtures, self-check at the end. Not part of
// `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4746 npm run shots:docs
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, expect, createWs, open, post, patch, tmp, DATA, callTool, fakeRunnerSource, fakeMetricCollector, watchRunners, archivePolling } from '../../../e2e/helpers.ts';
import { draftFolder } from './scene.ts';
import { metricDay } from './bugport-universe.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4746 npm run shots:docs');
if (dir) mkdirSync(dir, { recursive: true });
// A day of history for the three live collectors of the lane, written into the sample log at load
// time, before the server boots and its first metrics sink reads the file: one sample per source
// every 300 seconds, every series piecewise monotone, so the sparkline of the pods' headline count
// spans the idle morning and the lane's ramp the way the live UI renders its own days (never a
// zigzag: a square wave reads as two rails plus pickets, the fence the user's live panels never
// show). A later append would miss the read: the sample history is loaded once per server, at the
// first sink, and every workspace of the run holds one alive.
if (dir) {
  const samples = join(DATA, 'metric-collector-samples.jsonl');
  mkdirSync(dirname(samples), { recursive: true });
  appendFileSync(samples, `${metricDay().join('\n')}\n`);
}
test.afterEach(({ page }) => archivePolling(page));

// runners-dialog.png: three sources, the one with a running job selected; its Jobs tab holds the row and the
// armed inline Cancel confirm (Keep / Cancel job), the Settings tab the poll and timeout fields.
test('runners-dialog.png: the sources, the running count, the Jobs tab with the Cancel confirm armed @docs', async ({ page }) => {
  test.setTimeout(90_000);
  const ci = fakeRunnerSource({ label: 'CI runs', description: 'CI workflow runs: queued, running, done or failed, with the failing step, refreshed every minute.', pollS: 60 }, undefined, 'ci-runs');
  const prs = fakeRunnerSource({ label: 'GitHub PRs', description: 'GitHub pull requests: review state, CI rollup and conflicts, refreshed every minute.', pollS: 60, cancel: { command: ['node', 'fake.ts'], args: ['{id}'] } }, undefined, 'github-prs');
  const dep = fakeRunnerSource({ label: 'Deploy watch', description: 'Deploy watch: the rollout state of each service, refreshed every minute.', pollS: 60 }, undefined, 'deploy-watch');
  await ci.approve(page); await prs.approve(page); await dep.approve(page);
  const name = 'Release ops', ws = await createWs(page, name);
  prs.set('pr-481', { state: 'running', label: 'PR 481 Add retry to webhook sender', step: 'tests', startedAt: new Date(Date.now() - 300_000).toISOString() });
  await open(page, name);
  await watchRunners(page, ws, prs.name, ['pr-481']);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(async (id) => { const W = window as any; await W.loadRunnerSources(); W.openRunnerSources((await (await fetch('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, ws);
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row')).toHaveCount(3);
  const row = dlg.locator(`.md-row[data-name="${prs.name}"]`);
  await expect(row).toContainText('GitHub PRs');
  await expect(row.locator('.chip')).toHaveText(['Approved', '1 running']); // the approval state, then the count of the watched jobs
  await row.click();
  for (const t of ['Settings', 'Jobs', 'Logs']) await expect(dlg.getByRole('tab', { name: t })).toBeVisible(); // the detail tabs
  await dlg.getByRole('tab', { name: 'Jobs' }).click();
  const job = dlg.locator('.jr-tab[data-job="pr-481"]');
  await expect(job).toBeVisible();
  await job.getByRole('button', { name: 'Cancel job' }).click(); // the inline confirm arms in place
  await expect(job.getByRole('button', { name: 'Keep' })).toBeVisible();
  await expect(job.getByRole('button', { name: 'Cancel job' })).toBeVisible();
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: join(dir!, 'runners-dialog.png') });
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// collectors-dialog.png: four collectors of the Bugport lane's watch, the Harness pods one selected:
// the verdict chip, the headline pod count with the sparkline of a full day of history behind it, the age
// of the last poll, and the Settings tab with its label, its seconds fields on preset values and its
// stored env row. The list holds the Inference cluster and Ticket board collectors beside it and the
// failing Verifier status one, its red verdict in the row, the HTTP 503 of the refused poll in its
// detail. The wide 1860x1160 frame of the ops dialogs: at a narrow one the preset chips of the seconds
// fields wrap under their boxes.
test('collectors-dialog.png: the healthy verdict strip with its day of history, the failing row, the stored env row @docs', async ({ page }) => {
  test.setTimeout(120_000);
  // The manifests read like a live setup: a label, seconds the preset chips cover, an env key a real
  // operator would type (a scrape URL, not an internal plumbing name) - no test-only wording or
  // placeholder value lands in the shot. The live three agree with the last line of the seeded day
  // (the mid-run hour of the walked lane); the Verifier status board is the fourth, its feed refusing
  // the poll - the dialog-only honesty beat, a failed collector never reaches a Metrics panel card.
  const pods = fakeMetricCollector({ label: 'Harness pods', description: 'Harness pods of the Bugport lanes: verdict, budget reason, the pod counts, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'harness-pods', 'HARNESS_API_URL');
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'inference-health', 'INFERENCE_API_URL');
  const board = fakeMetricCollector({ label: 'Ticket board', description: 'The tracker board of the Bugport lanes: open, graded and stuck instances, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'ticket-board', 'TRACKER_BOARD_URL');
  const verifier = fakeMetricCollector({ label: 'Verifier status', description: 'The verifier status board of the Bugport lanes: graded and pending verifications, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'verifier-status', 'VERIFIER_STATUS_URL');
  await pods.approve(page); await cluster.approve(page); await board.approve(page); await verifier.approve(page);
  pods.set([ // the current poll agrees with the last line of the seeded day: the universe's ten-field set
    { id: 'verdict', label: 'Verdict', value: 'healthy', state: 'ok' },
    { id: 'reason', label: 'Reason', value: 'node budget has room for 9 more harness pods', text: true },
    { id: 'action', label: 'Pool action', value: 'grow' },
    { id: 'pods_running', label: 'Pods running', unit: 'pods', headline: true, value: 5 },
    { id: 'pods_pending', label: 'Pods pending', unit: 'pods', value: 1 },
    { id: 'pods_queued', label: 'Pods queued', unit: 'pods', value: 1 },
    { id: 'pod_restarts', label: 'Pod restarts', value: 1 },
    { id: 'pods_evicted', label: 'Pods evicted', unit: 'pods', value: 1 },
    { id: 'node_budget', label: 'Node budget', unit: 'pods', value: 9 },
    { id: 'node_count', label: 'Nodes', value: 15 },
  ]);
  cluster.set([
    { id: 'verdict', label: 'Verdict', value: 'warn', state: 'warn' },
    { id: 'reason', label: 'Reason', value: 'KV past the warn line, room for 0 more runs', text: true },
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'grow_budget', label: 'Grow budget', unit: 'runs', value: 0, state: 'ok' },
    { id: 'running', label: 'Running', value: 5, state: 'ok' },
    { id: 'queued', label: 'Queued', value: 3, state: 'ok' },
    { id: 'kv_used', label: 'KV used', unit: '%', value: 62, state: 'warn' },
    { id: 'lost_runs', label: 'Lost runs', value: 1, state: 'bad' },
    { id: 'itl_p95', label: 'ITL p95', unit: 'ms', value: 46, state: 'bad' },
    { id: 'ttft_p95', label: 'TTFT p95', unit: 'ms', value: 310, state: 'warn' },
  ]);
  board.set([
    { id: 'verdict', label: 'Verdict', value: 'bad', state: 'bad' },
    { id: 'reason', label: 'Reason', value: 'the board sync lost graded rows, the oldest for over an hour', text: true },
    { id: 'open', label: 'Open instances', value: 287 },
    { id: 'graded', label: 'Graded', value: 213 },
    { id: 'failed', label: 'Failed', value: 42 },
    { id: 'reopened', label: 'Reopened', value: 3 },
    { id: 'stuck', label: 'Stuck rows', value: 3, state: 'warn' },
    { id: 'stuck_over_1h', label: 'Stuck over 1h', value: 2, state: 'bad' },
    { id: 'stuck_over_4h', label: 'Stuck over 4h', value: 1, state: 'bad' },
    { id: 'sync_lag_min', label: 'Sync lag', unit: 'min', value: 75 },
  ]);
  verifier.set([{ id: 'graded', label: 'Graded verifications', value: 213 }, { id: 'pending', label: 'Pending verifications', value: 4 }]); // the samples dir needs its out.json, or the script reads the wrong folder once it fails
  verifier.mode('exit:HTTP 503 from the verifier status board, the poll backs off'); // the verifier feed refuses the poll, the failure reads in the row
  const name = 'Lane watch', ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [pods.name, cluster.name, board.name, verifier.name] })).ok()).toBe(true);
  await open(page, name);
  await expect.poll(async () => (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics')?.data?.sources?.length).toBe(4); // all four polled at least once (the failed one rides the payload's badge, never a card: cardSources drops state failed)
  await expect.poll(async () => (await (await page.request.get(`/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === verifier.name)?.fail?.error, { timeout: 40_000 }).toContain('HTTP 503'); // the refused poll is on record
  await page.setViewportSize({ width: 1860, height: 1160 });
  await page.evaluate(async (id) => { const W = window as any; await W.loadMetricCollectors(); W.openMetricCollectors((await (await fetch('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, ws);
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row')).toHaveCount(4);
  const podsRow = dlg.locator(`.md-row[data-name="${pods.name}"]`);
  const failRow = dlg.locator(`.md-row[data-name="${verifier.name}"]`);
  await expect(podsRow).toContainText('Harness pods'); // the label reads, not the folder id
  await expect(dlg.locator(`.md-row[data-name="${cluster.name}"]`)).toContainText('Inference cluster');
  await expect(dlg.locator(`.md-row[data-name="${board.name}"]`)).toContainText('Ticket board');
  await expect(failRow).toContainText('Verifier status');
  await failRow.click(); // the failing collector tells its cause in the detail first
  await expect(dlg.locator('.fail-box')).toContainText('HTTP 503 from the verifier status board, the poll backs off');
  await podsRow.click(); // the shot shows the healthy one selected, the failing row stays in the list
  const strip = dlg.locator('.coll-live');
  await expect(strip.locator('.coll-verdict')).toHaveText('healthy'); // the green verdict chip
  await expect(strip.locator('.coll-verdict')).toHaveClass(/chip ok/);
  await expect(strip.locator('.coll-lastpoll')).toHaveText(/^(just now|\d+ min ago)$/); // the age of the last poll
  await expect(strip.locator('.coll-value')).toHaveText('5 pods'); // the headline value
  await expect(strip.locator('.coll-sync')).toBeVisible(); // the Sync now glyph at the end of the strip
  await expect(strip.locator('.coll-sync')).toHaveAttribute('aria-label', 'Sync now');
  await expect(strip.locator('.coll-spark svg')).toBeVisible({ timeout: 40_000 }); // the sparkline of the day of history behind the value
  for (const t of ['Settings', 'Manifests']) await expect(dlg.getByRole('tab', { name: t })).toBeVisible();
  await expect(dlg.getByLabel('Label')).toHaveValue('Harness pods'); // the Settings tab carries the label too
  await expect(dlg.getByLabel('Poll every')).toHaveValue('15'); // on the first preset chip
  await expect(dlg.getByLabel('Timeout')).toHaveValue('30'); // on the first preset chip
  await expect(dlg.getByLabel('env HARNESS_API_URL')).toHaveAttribute('placeholder', 'stored, leave empty to keep'); // a stored secret keeps its hint
  // the seconds fields keep their preset chips on the input's own line, not wrapped under it
  const oneLine = await dlg.locator('.se-row[data-field="pollS"]').evaluate((r) => Math.abs(r.querySelector('.pchips')!.getBoundingClientRect().top - r.querySelector('.numwrap')!.getBoundingClientRect().top) < 4);
  expect(oneLine).toBe(true);
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: join(dir!, 'collectors-dialog.png') });
  await page.keyboard.press('Escape');
  // The collector stays approved on the shared server, and a workspace without its own list inherits every
  // approved one: a still-failing verifier would paint the red cross badge of its Metrics panel on the tab
  // of every such workspace in the later specs' shots. The failure is this dialog's story, not the server's
  // lasting state, so the feed recovers the moment the png holds it.
  verifier.mode('ok');
  await post(page, '/api/workspaces/archive', { ws });
});

// collectors-proposal.png and collectors-dependents.png: an update proposal of the installed cache-health
// collector, offered by the arbiter from a notes workspace. The global dialog lists the installed row and
// the proposal row under it (the same name, a Not approved chip); the proposal's review pane holds the
// code-first review with the opened-files count next to Approve, and - because a catalog spec of the
// workspace ticks its pool_autoscale on this collector - the cyan dependents chip, the muted pipeline
// names line and the amber warning bar.
test('collectors-proposal.png + collectors-dependents.png: the proposal row, the review pane with the opened-file count, the dependents chip @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const inst = fakeMetricCollector({ label: 'Cache health', description: 'Hit rate, eviction and memory of the staging cache cluster, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'cache-health', 'REDIS_URL');
  await inst.approve(page);
  const name = 'Collector review', notes = tmp('cnotes'), ws = await createWs(page, name, { notes });
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [inst.name] })).ok()).toBe(true);
  inst.set([{ id: 'hit_rate', label: 'Hit rate', unit: '%', value: 94.1 }, { id: 'evictions', label: 'Evictions per minute', value: 12 }]);
  // a catalog spec of this workspace ticks its autoscale on the collector: the dependents join names it
  const pipes = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(pipes, { recursive: true });
  writeFileSync(join(pipes, 'cache-watch.yaml'), 'pipeline: cache-watch\nversion: 2\nsource: {kind: list, items: [{id: CACHE-7, title: "Watch the cache tier under the evening load"}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: cache-health, actionRow: action}], every: 300, min: 2, max: 6}\nstart: watch\nsteps:\n  watch:\n    agent: {name: watcher, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: done, failed: escalate}\n');
  // the update: the same collector name from a hand-written draft folder, one new metric row in its
  // program - a real-looking manifest (a plausible stored endpoint, no fixture paths) and a sample
  // script with none of the e2e vocabulary, because the review viewer shows both files word for word
  const upd = {
    name: inst.name,
    dir: draftFolder(inst.name, {
      'manifest.json': JSON.stringify({ schema: 1, name: inst.name, label: 'Cache health', description: 'Hit rate, eviction, memory and the new miss budget of the staging cache cluster, one sample per poll.', command: ['node', 'sample.js'], pollS: 15, timeoutS: 30, env: { set: { REDIS_URL: 'redis://staging-cache.internal:6379' } } }, null, 2) + '\n',
      'sample.js': '// Samples the staging cache cluster once per poll: hit rate, evictions, memory and the new miss budget.\n// The endpoint is the REDIS_URL env the manifest stores; a refused poll exits 1, so the panel names\n// the failed poll instead of showing stale rows.\nasync function main() {\n  const r = await fetch(`${process.env.REDIS_URL}/stats`);\n  if (!r.ok) { console.error(\'cache stats endpoint refused the poll\'); process.exit(1); }\n  const s = await r.json();\n  console.log(JSON.stringify({ schema: 1, metrics: [\n    { id: \'hit_rate\', label: \'Hit rate\', unit: \'%\', value: s.hitRate },\n    { id: \'evictions\', label: \'Evictions per minute\', value: s.evictionsPerMin },\n    { id: \'memory\', label: \'Memory in use\', unit: \'GB\', value: s.memoryGb },\n    { id: \'miss_budget\', label: \'Miss budget left\', value: s.missBudgetLeft },\n  ] }));\n}\nmain();\n',
    }),
  };
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: upd.name, dir: upd.dir, report: 'metric-collector-check OK: 4 rows, no warnings' });
  await expect(page.locator(`#asks [data-metric-collector="${upd.name}"]`)).toBeVisible(); // the approval card above the chat
  await page.setViewportSize({ width: 1860, height: 1160 });
  await page.evaluate(() => { const W = window as any; W.loadMetricCollectors(); W.openMetricCollectors(); }); // the global view: every collector of the server
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  const instRow = dlg.locator(`.md-row[data-name="${inst.name}"]`);
  await expect(instRow).toContainText('Cache health'); // the installed row keeps its place
  await expect(instRow.locator('.chip')).toHaveCount(0); // an approved healthy row carries no chip
  const propRow = dlg.locator(`.md-row[data-name^="${inst.name}:"]`); // a proposal keys on name and hash
  await expect(propRow).toContainText('Cache health'); // the update proposal reads as the same collector
  await expect(propRow.locator('.chip')).toHaveText('Not approved');
  await propRow.click(); // the proposal's own review pane
  const detail = dlg.locator('.md-detail');
  await expect(detail.locator('.coll-head .coll-name')).toHaveText('Cache health');
  await expect(detail.locator('.coll-head .chip.dep')).toHaveText('1 pipeline'); // the cyan dependents chip
  await expect(detail.locator('.coll-deps')).toHaveText('pipelines: cache-watch'); // the muted names line under the head
  await expect(detail.locator('.rd-desc')).toContainText('miss budget'); // the updated description
  await expect(detail.locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible(); // the files load into the viewer
  await expect(detail.locator('.code-pre')).toContainText('REDIS_URL'); // the manifest is the file on screen, not a stub
  for (const bad of ['/tmp', 'FAKE_', 'e2e']) await expect(detail.locator('.code-pre')).not.toContainText(bad); // no scratch paths, no fixture vocabulary
  await expect(detail.locator('.rd-apwhy')).toHaveText('Both files opened (1 of 2)'); // the opened-file count, one file seen so far
  await expect(detail.getByRole('button', { name: 'Approve' })).toBeDisabled(); // the review gate holds until every file was opened
  await expect(detail.getByRole('button', { name: 'Reject' })).toBeVisible();
  await expect(detail.locator('.warnbar')).toContainText('Changing this collector affects 1 pipeline: cache-watch'); // the amber warning bar
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: join(dir!, 'collectors-proposal.png') }); // the list with both rows and the review pane beside it
  // the second file opened: the count reaches its goal, Approve unlocks, the pane keeps the chip and the line
  await detail.locator('.code-tab[aria-selected="false"]').first().click();
  await expect(detail.locator('.code-pre')).toContainText('miss budget'); // the program file is the file on screen now
  for (const bad of ['/tmp', 'FAKE_', 'e2e']) await expect(detail.locator('.code-pre')).not.toContainText(bad); // the same clean-read rule on the script
  await expect(detail.locator('.rd-apwhy')).toHaveText('Both files opened');
  await expect(detail.getByRole('button', { name: 'Approve' })).toBeEnabled();
  await expect(detail.locator('.coll-head .chip.dep')).toHaveText('1 pipeline'); // still in frame at the top of the pane
  // the dialog rebuilds on its 15 s poll and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try { await detail.screenshot({ path: join(dir!, 'collectors-dependents.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  // the decision is the user's alone: reject the update from here, so the installed version stays
  const p = (await (await page.request.get('/api/metric-collectors')).json()).proposals.find((x: any) => x.name === upd.name);
  expect((await post(page, '/api/metric-collectors/reject', { name: upd.name, hash: p.hash, reason: 'the miss budget row lands with the next release' })).ok()).toBe(true);
  await post(page, '/api/workspaces/archive', { ws });
});

// The self-check of the family: every png of this spec exists and is non-trivially sized.
const SHOTS = ['runners-dialog.png', 'collectors-dialog.png', 'collectors-proposal.png', 'collectors-dependents.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of SHOTS) {
    const size = statSync(join(dir, s)).size;
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`${s} -> ${join(dir, s)} (${size} bytes)`);
  }
});
