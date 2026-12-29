// The docs screenshots of the panels: docs/screenshots/metrics-tiles.png, pipeline-panel.png, pipeline-checks.png,
// pipeline-queue.png, pipeline-autoscale-panel.png and pipeline-autoscale-manual.png (the AUTO tag of an
// autoscaled pool and the manual state with the amber Auto button), lane-midrun-panel.png and jobs-panel.png
// (the mid-run pipeline panel and its jobs board of the showcase story's Bugport lane), by their
// committed names. The wide pipeline pictures follow the real wide-dock
// usage: the Step and Steps columns hidden through the product's own columns mechanism (jarvis.colhidden,
// the key the "#" button writes, its badge counting the hidden columns some row fills), the width spent on
// Ticket, Title, Agent / run, two or three custom columns a runner source feeds (the checks of the spec)
// and Time. Every row element the list can paint appears at least once: a needs-you row with its reason and
// DECIDE, a watched run with its run chip and duration, a failed run with its error inline, a retry badge,
// an agent button and the gray in-line rows of a serial step. The chat of metrics-tiles.png is seeded (scene.ts),
// never a fake-SDK script, and so is its pipeline: the pipeline_* events are seeded into the same log, and the
// panel folds them back at restore. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4740 npm run shots:docs
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, patch, tmp, fakeRunnerSource, fakeMetricCollector, jobsWorkspace, metricsUiOn, metricsUiOff, metricsCleanup, watchRunners, jobRow, archivePolling, type Page } from '../../../e2e/helpers.ts';
import { caller, specFile, block, line, agentOf } from '../../../e2e/pipeline/panel-support.ts';
import { setHidden } from '../../../e2e/panels/columns-support.ts';
import { seedWs, spawned, user, said, reported, session, seedDocsGateway, expectChatWide, expectChatHistory, centerCore, GLM, DOCS_GATEWAY, type Ev } from './scene.ts';
import { inst, laneMidRunEvents, PIPE_COLS, TICKETS, REPO_OF, WALKED } from './bugport-universe.ts';
import { CONFIG_HOME, DATA_HOME, ORIGIN } from '../../../playwright.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4740 npm run shots:docs');
if (dir) { mkdirSync(dir, { recursive: true }); seedDocsGateway(DATA_HOME, CONFIG_HOME, true); } // the free class: the whole gateway without pricing, so this spec's chats show $0.000 turns
test.afterEach(({ page }) => archivePolling(page));

// The pipeline section alone at a given width. The zone is grown to its content first: a dragged-tall zone
// (a stored height, the same preference a user's grip drag writes) wins over the six-row default, so every
// row the header counts is on screen and the last one keeps a breath of room under it.
async function shootPipeline(page: Page, ws: string, pid: string, file: string, width: number, tol = 40) {
  await page.setViewportSize({ width: 2200, height: 1400 });
  // The width goes through the product's own geometry hook, not the bare css var: a late resize event
  // re-applies the workspace's remembered box, and a bare --panel-w write is gone the moment it lands
  // (the eval lane caught it: the stepped default of the pre-shot viewport folded the panel back to its
  // floor between the last poll try and the capture). The hook makes the shot's width the remembered
  // one, so every later re-apply keeps it.
  await expect.poll(async () => {
    await page.evaluate((w) => { const h = window as unknown as { setPanel: (p: { w: number }) => void; panelBox: object }; h.setPanel({ ...h.panelBox, w }); }, width);
    return Math.abs((await block(page, pid).boundingBox())!.width - width);
  }).toBeLessThan(30);
  // The zone is measured at its natural height (the inline height cleared first: a set box reads its own
  // clientHeight as scrollHeight and grows by the breath on every pass) and only a measurement of the
  // wide dock layout is stored: a redraw mid-measure reports the two-line narrow layout, twice as tall,
  // and a stored height from that pass leaves a dead band that survives every later redraw.
  await expect.poll(() => page.evaluate(([k, id]) => {
    const b = document.getElementById(`pnb-${id}`)!;
    const wide = getComputedStyle(b.querySelector('.pn-list')!).display === 'grid';
    b.style.height = '';
    const h = Math.ceil(b.scrollHeight) + 12; // the whole content and a breath of room under the last row
    const all = JSON.parse(localStorage.getItem(k) ?? '{}');
    all[id] = { ...all[id], h }; // a stored height wins over the six-row default on every later redraw
    localStorage.setItem(k, JSON.stringify(all));
    b.style.height = `${h}px`; // applied at once too: the next panel update re-reads the stored value
    return wide && b.scrollHeight - b.clientHeight <= 1 && b.clientHeight - b.scrollHeight < 40; // every row inside the zone, no dead band under the last one
  }, [`jarvis.panels.${ws}`, `pipeline:${pid}`])).toBe(true);
  await expect.poll(() => page.evaluate((id) => { const b = document.getElementById(`pnb-${id}`)!; return b.clientHeight - b.scrollHeight; }, `pipeline:${pid}`)).toBeLessThan(40); // and no dead band under the last row
  await expect.poll(() => page.evaluate((id) => { const b = document.getElementById(`pnb-${id}`)!; return b.clientHeight - b.scrollHeight; }, `pipeline:${pid}`)).toBeLessThan(40); // and no dead band under the last row
  // The density check of every runs-table shot: the Title track is the one flexible column of the
  // wide dock, so its widest row must reach near the track's right edge before the capture, else
  // the panel is wider than its content and the png shows a dead band. A clipped title (the
  // content-locked ellipsis) lands past the cell edge and reads as filled.
  const titleTail = () => block(page, pid).locator('.pn-list').evaluate((l) => {
    const cells = [...l.querySelectorAll<HTMLElement>('li.pi .pt')];
    const tail = (c: HTMLElement) => {
      const r = c.getBoundingClientRect();
      const rng = document.createRange();
      rng.selectNodeContents(c);
      return r.right - rng.getBoundingClientRect().right;
    };
    // the fullest row defines the fill: a short title in one row is content, not a dead band
    return cells.length ? Math.min(...cells.map(tail)) : -1;
  });
  let tail = -1;
  try {
    await expect.poll(async () => (tail = await titleTail()), { timeout: 10_000 }).toBeLessThanOrEqual(tol);
  } catch (e) {
    console.log(`${file}: title tail ${Math.round(tail)}px at panel width ${width}`);
    throw e;
  }
  console.log(`${file}: title tail ${Math.round(tail)}px at panel width ${width}`);
  console.log(`${file}: capture bbox ${JSON.stringify(await block(page, pid).boundingBox())}, --panel-w ${await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel-w'))}, innerWidth ${await page.evaluate(() => innerWidth)}`);
  await block(page, pid).screenshot({ path: join(dir!, file) });
}
const chips = (page: Page, pid: string) => block(page, pid).locator('.pn-sum .chip');
const badge = (page: Page, pid: string) => block(page, pid).locator('.ch button.cb b'); // the hidden-columns count on the "#" button

// The scene of pipeline-panel.png: a release train of model-trial builds, ten tickets at pool 8, the wide dock of a release engineer.
// One ticket went through the whole graph and is done, one was skipped out of the serial review line, one
// review failed and waits for a decision, one build is on its second attempt, two builds sit on the soak
// watch (one run healthy, one failed with its error inline), one review runs on the serial reviewer, one
// waits in its line. Every running row carries its live duration: the soak from its watched run, the
// build and the review from their step start. The custom columns (Checks passed, Checks failed, Flaky
// tests) come from a runner source the way a real CI one feeds them.
test('pipeline-panel.png: ten items, every row element, custom CI columns, the wide column set @docs', async ({ page }) => {
  test.setTimeout(180_000);
  const soak = fakeRunnerSource({ label: 'Soak runs', description: 'Soak runs of the nightly cluster, refreshed every second.' }, undefined, 'soak-cluster');
  const stats = fakeRunnerSource({ label: 'Build stats', description: 'Build statistics of the last runs, refreshed every second.' }, undefined, 'build-stats');
  await soak.approve(page); await stats.approve(page);
  const name = 'Release checks', ws = await createWs(page, name);
  await open(page, name); // the page must be loaded: the columns key lives in its localStorage
  await setHidden(page, ws, 'pipeline:release-checks', '["status","prog"]'); // the Step and Steps columns stay behind the "#" button, the way a wide dock keeps them
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  soak.set('soak-9', { state: 'running', label: 'nightly/soak-9', progress: { done: 4, total: 7 }, startedAt: ago(2.5) });
  soak.set('soak-12', { state: 'failed', label: 'nightly/soak-12', error: 'The soak pod hit the node memory limit in the staging cluster, batch 7', progress: { done: 2, total: 7 }, startedAt: ago(7), finishedAt: ago(1) });
  soak.set('soak-15', { state: 'done', label: 'nightly/soak-15', progress: { done: 7, total: 7 }, startedAt: ago(26), finishedAt: ago(5) });
  const CI = (id: string, passed: number, failed: number, commit: string) => stats.set(id, { state: 'done', fields: { passed, failed, commit } });
  CI('PROJ-745', 24, 0, 'f3c9a1e'); CI('PROJ-104', 12, 2, 'b71d04c'); CI('PROJ-233', 8, 1, 'e5a90f2'); CI('PROJ-379', 19, 0, 'c418b3d'); CI('PROJ-412', 14, 1, 'd92e6a0'); CI('PROJ-501', 11, 0, 'a06f5c8'); CI('PROJ-647', 3, 0, '7be31ad'); CI('PROJ-731', 0, 0, '1c8d4f6'); CI('PROJ-758', 2, 0, '9ab2e47'); CI('PROJ-766', 5, 1, '37c1f8d');
  const yaml = `pipeline: release-checks
version: 2
source: {kind: list, items: [{id: PROJ-745, title: "meridian-4.2 CI gate trial 4 EU", link: "https://tracker.test/PROJ-745"}, {id: PROJ-104, title: "meridian-4.2-air dependency freeze trial 2 EU", link: "https://tracker.test/PROJ-104"}, {id: PROJ-233, title: "meridian-4.2 flaky backport trial 3 EU", link: "https://tracker.test/PROJ-233"}, {id: PROJ-379, title: "meridian-4.2-air base image bump trial 1 EU", link: "https://tracker.test/PROJ-379"}, {id: PROJ-412, title: "meridian-4.2 release notes trial 2 EU", link: "https://tracker.test/PROJ-412"}, {id: PROJ-501, title: "meridian-4.2 rollback rehearsal trial 1 EU", link: "https://tracker.test/PROJ-501"}, {id: PROJ-647, title: "meridian-4.2-air artifact signing trial 2 EU", link: "https://tracker.test/PROJ-647"}, {id: PROJ-731, title: "meridian-4.2-air deploy docs trial 1 EU", link: "https://tracker.test/PROJ-731"}, {id: PROJ-758, title: "meridian-4.2 soak extension trial 5 EU", link: "https://tracker.test/PROJ-758"}, {id: PROJ-766, title: "meridian-4.2-air cache tuning trial 2 EU", link: "https://tracker.test/PROJ-766"}]}
goal: {done: all}
pool: 8
escalate: {to: both}
start: review
steps:
  review:
    agent: {name: reviewer, role: reviewer, reuse: true, serial: true}
    workdir: none
    prompt: sleep 60000
    on: {verified: build, failed: escalate}
  build:
    agent: {name: builder, role: coder}
    workdir: none
    prompt: sleep 60000
    max_attempts: 3
    on: {verified: soak, partial: build, failed: escalate}
  soak:
    kind: watch
    status_source: soak-cluster
    on: {verified: done, failed: escalate}
checks:
  stats:
    source: build-stats
    id: "{{item.id}}"
    columns:
      - {key: passed, label: Checks passed, field: fields.passed}
      - {key: failed, label: Checks failed, field: fields.failed}
      - {key: commit, label: Commit, field: fields.commit}
`;
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('release-checks', yaml) });
  const rows = block(page, 'release-checks');
  await expect(rows.locator('li.pi')).toHaveCount(8, { timeout: 30_000 }); // pool 8: one ticket at the reviewer, seven in its line
  // The agent an item is bound to right now: the row's agent button names it (a later move rebinds, the log does not).
  // A refused advance changes nothing, so a poll that rereads the agent and retries is the honest way through a respawn.
  const agentNow = async (item: string) => { let a = ''; await expect.poll(async () => { a = (await line(page, 'release-checks', item).locator('.pa').textContent()) ?? ''; return a; }, { timeout: 30_000 }).toBeTruthy(); return a; };
  const advanceOk = async (input: () => Promise<object>, want: string) => { await expect.poll(async () => await call('pipeline_advance', { pipeline: 'release-checks', ...await input() }), { timeout: 60_000 }).toContain(want); };
  for (const [cur, nxt] of [['PROJ-745', 'PROJ-104'], ['PROJ-104', 'PROJ-233'], ['PROJ-233', 'PROJ-379'], ['PROJ-379', 'PROJ-412'], ['PROJ-412', 'PROJ-501']] as const) {
    await advanceOk(async () => ({ item: cur, verdict: 'verified', agent: await agentNow(cur) }), `${cur} review -> build`);
    await expect(line(page, 'release-checks', nxt).locator('.pa')).toBeVisible({ timeout: 30_000 }); // the freed serial slot went to the next ticket
  }
  await advanceOk(async () => ({ item: 'PROJ-745', verdict: 'verified', agent: await agentNow('PROJ-745'), ref: 'soak-15' }), 'PROJ-745 build -> soak');
  await advanceOk(async () => ({ item: 'PROJ-745', verdict: 'verified', ref: 'soak-15' }), 'PROJ-745 soak -> done'); // the first ticket finished the whole graph
  expect(await call('pipeline_advance', { pipeline: 'release-checks', item: 'PROJ-731', resolve: 'skip' })).toContain('PROJ-731'); // one ticket leaves the line without a review
  await advanceOk(async () => ({ item: 'PROJ-104', verdict: 'failed', agent: await agentNow('PROJ-104') }), 'ESCALATE');
  await advanceOk(async () => ({ item: 'PROJ-233', verdict: 'partial', agent: await agentNow('PROJ-233') }), 'PROJ-233 build -> build');
  await advanceOk(async () => ({ item: 'PROJ-379', verdict: 'verified', agent: await agentNow('PROJ-379'), ref: 'soak-9' }), 'PROJ-379 build -> soak');
  await advanceOk(async () => ({ item: 'PROJ-412', verdict: 'verified', agent: await agentNow('PROJ-412'), ref: 'soak-12' }), 'PROJ-412 build -> soak');
  const esc = line(page, 'release-checks', 'PROJ-104');
  await expect(rows.locator('li.pi')).toHaveCount(8); // the done one folded into its chip, the skipped one gone, the freed slots took the last two tickets
  await expect(rows.locator('li.pi').first().locator('.ptk')).toHaveText('PROJ-104'); // the needs-you row sorts first
  await expect(esc).toHaveAttribute('data-state', 'escalated');
  await expect(esc.locator('.pwhy')).toContainText('verdict failed'); // the reason rides the Title cell's one line
  await expect(esc.getByRole('button', { name: /decide/i })).toBeVisible(); // the answer is one click away
  for (const [item, passed, failed, commit] of [['PROJ-104', '12', '2', 'b71d04c'], ['PROJ-233', '8', '1', 'e5a90f2'], ['PROJ-379', '19', '0', 'c418b3d'], ['PROJ-412', '14', '1', 'd92e6a0'], ['PROJ-501', '11', '0', 'a06f5c8'], ['PROJ-647', '3', '0', '7be31ad'], ['PROJ-758', '2', '0', '9ab2e47'], ['PROJ-766', '5', '1', '37c1f8d']] as const) {
    const l = line(page, 'release-checks', item);
    await expect(l.locator('[data-ck="c-stats-passed"]')).toHaveText(passed); // the custom columns the runner source feeds
    await expect(l.locator('[data-ck="c-stats-failed"]')).toHaveText(failed);
    await expect(l.locator('[data-ck="c-stats-commit"]')).toHaveText(commit);
  }
  const s9 = line(page, 'release-checks', 'PROJ-379');
  await expect(s9.locator('.pwho')).toContainText('soak-9'); // the run chip with its ref
  await expect(s9.locator('.pwho .plab')).toHaveText('nightly/soak-9'); // and the job name the source polled
  await expect(s9.locator('.dur')).toHaveText(/\d/); // the live duration of the run
  const s12 = line(page, 'release-checks', 'PROJ-412');
  await expect(s12.locator('.pst')).toHaveText('Run failed'); // a failed run tells it in the Step cell
  await expect(s12.locator('.err')).toContainText('memory limit'); // its error rides the title line
  await expect(s12.locator('.dur')).toContainText('finished'); // a finished run keeps its stamp
  const retry = line(page, 'release-checks', 'PROJ-233');
  await expect(retry.locator('.prt')).toHaveText('retry 2/3'); // the second attempt carries its badge
  await expect(retry.locator('.pa')).toBeVisible(); // the agent button of the running build
  await expect(line(page, 'release-checks', 'PROJ-501').locator('.pa')).toBeVisible(); // the serial reviewer at work
  // Every running row carries its live duration: the agent rows count from their step start, a time no
  // seed can backdate, so the scene waits a minute and the 30 s text tick rolls them past 0m into the
  // minute tier beside the soak (a bare 60 s wait can still read "running 0m" for up to 30 s).
  await page.waitForTimeout(60_000);
  for (const id of ['PROJ-233', 'PROJ-379', 'PROJ-501']) await expect(line(page, 'release-checks', id).locator('.dur')).toHaveText(/^running [1-9]\d*m$/, { timeout: 35_000 });
  await expect(rows.locator('li.pi.st-queued')).toHaveCount(3); // the gray in-line rows of the serial step
  for (const id of ['PROJ-647', 'PROJ-758', 'PROJ-766']) await expect(line(page, 'release-checks', id)).toHaveClass(/st-queued/);
  await expect(chips(page, 'release-checks')).toHaveText(['1 needs you', '7 running', '1 done', '1 skipped', '10 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('8'); // the pool of the train, an editable field now
  await expect(rows.getByRole('button', { name: /pause pipeline release-checks/i })).toBeVisible();
  await expect(rows.getByRole('button', { name: 'Open the Pipelines dialog' })).toBeVisible();
  await expect(badge(page, 'release-checks')).toHaveText('2'); // the "#" badge counts the hidden Step and Steps columns
  await expect(rows.locator('.ch .chc')).toHaveCount(8); // Ticket, Retry, Agent / run, Title, Time, Checks passed, Checks failed, Commit
  await shootPipeline(page, ws, 'release-checks', 'pipeline-panel.png', 1410);
  // the serial reviewer and the builders still work their seeded sleeps: stop them first, the archive
  // refuses while agents run ('agents are still working'), the cleanup after them can take another moment
  await post(page, '/api/stopall', { ws });
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
});

// The scene of pipeline-checks.png: a k8s rollout of eight services at pool 6, the wide dock of a platform engineer.
// Every check column a rollout source feeds is filled on every row: one service soaked green and finished,
// one soaks at a quarter, two rollouts escalated for decisions (one off a crashed soak), four still
// run at their deployer agents - every visible bar matches a legend chip: needs-you amber, running cyan.
test('pipeline-checks.png: six services, the k8s columns filled on every row, rows in four states @docs', async ({ page }) => {
  test.setTimeout(180_000);
  const a = await jobsWorkspace(page, { label: 'Rollout status', description: 'Rollout status of every service, refreshed every minute.' }, {}, 'rollout-status');
  await setHidden(page, a.ws, 'pipeline:deploys', '["status","prog","retry"]'); // Ticket, Title, Agent / run, Pods running, Pods pending, Region, Time
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  a.set('PROJ-501', { state: 'done', label: 'rollout/proj-501', fields: { pods_running: 3, pending: 0, region: 'eu' }, progress: { done: 3, total: 3 }, startedAt: ago(24), finishedAt: ago(2) });
  a.set('PROJ-502', { state: 'running', label: 'rollout/proj-502', fields: { pods_running: 1, pending: 3, region: 'eu' }, progress: { done: 1, total: 4 }, startedAt: ago(4) });
  a.set('PROJ-503', { state: 'failed', label: 'rollout/proj-503', error: 'CrashLoopBackOff on the api pods', fields: { pods_running: 2, pending: 2, region: 'us' }, progress: { done: 2, total: 4 }, startedAt: ago(15), finishedAt: ago(1) });
  a.set('PROJ-504', { state: 'running', label: 'rollout/proj-504', fields: { pods_running: 2, pending: 1, region: 'eu' }, startedAt: ago(6) });
  a.set('PROJ-505', { state: 'running', label: 'rollout/proj-505', fields: { pods_running: 0, pending: 3, region: 'ap' }, startedAt: ago(0.5) });
  a.set('PROJ-506', { state: 'running', label: 'rollout/proj-506', fields: { pods_running: 1, pending: 2, region: 'eu' }, startedAt: ago(9) });
  a.set('PROJ-507', { state: 'running', label: 'rollout/proj-507', fields: { pods_running: 0, pending: 3, region: 'eu' }, startedAt: ago(0.2) });
  a.set('PROJ-508', { state: 'running', label: 'rollout/proj-508', fields: { pods_running: 1, pending: 2, region: 'us' }, startedAt: ago(0.1) });
  const yaml = `pipeline: deploys
version: 2
source: {kind: list, items: [{id: PROJ-501, title: "Roll out the API service", link: "https://tracker.test/PROJ-501"}, {id: PROJ-502, title: "Roll out the web frontend", link: "https://tracker.test/PROJ-502"}, {id: PROJ-503, title: "Roll out the batch workers", link: "https://tracker.test/PROJ-503"}, {id: PROJ-504, title: "Roll out the ingest gateway replicas", link: "https://tracker.test/PROJ-504"}, {id: PROJ-505, title: "Roll out the grpc edge", link: "https://tracker.test/PROJ-505"}, {id: PROJ-506, title: "Roll out the metrics relay", link: "https://tracker.test/PROJ-506"}, {id: PROJ-507, title: "Roll out the rate limiter", link: "https://tracker.test/PROJ-507"}, {id: PROJ-508, title: "Roll out the admin console", link: "https://tracker.test/PROJ-508"}]}
goal: {done: all}
pool: 7
escalate: {to: both}
start: rollout
steps:
  rollout:
    agent: {name: deployer, role: coder}
    workdir: none
    prompt: sleep 60000
    on: {verified: soak, failed: escalate}
  soak:
    kind: watch
    status_source: rollout-status
    on: {verified: done, failed: escalate}
checks:
  pods:
    source: rollout-status
    id: "{{item.id}}"
    columns:
      - {key: running, label: Pods running, field: fields.pods_running}
      - {key: pending, label: Pods pending, field: fields.pending}
      - {key: region, label: Region, field: fields.region}
`;
  const call = caller(page, a.ws);
  await call('pipeline_start', { spec: specFile('deploys', yaml) });
  const rows = block(page, 'deploys');
  await expect(rows.locator('li.pi')).toHaveCount(7, { timeout: 30_000 }); // pool 7: every service starts
  for (const item of ['PROJ-501', 'PROJ-502', 'PROJ-503'])
    expect(await call('pipeline_advance', { pipeline: 'deploys', item, verdict: 'verified', agent: agentOf(a.ws, item), ref: item })).toContain(`${item} rollout -> soak`);
  expect(await call('pipeline_advance', { pipeline: 'deploys', item: 'PROJ-501', verdict: 'verified', ref: 'PROJ-501' })).toContain('PROJ-501 soak -> done'); // the green rollout finished the graph
  expect(await call('pipeline_advance', { pipeline: 'deploys', item: 'PROJ-503', verdict: 'failed', ref: 'PROJ-503' })).toContain('ESCALATE'); // the crashed soak waits on the user too, not on a red bar the header still counts as running
  expect(await call('pipeline_advance', { pipeline: 'deploys', item: 'PROJ-504', verdict: 'failed', agent: agentOf(a.ws, 'PROJ-504') })).toContain('ESCALATE');
  const esc = line(page, 'deploys', 'PROJ-504');
  await expect(rows.locator('li.pi')).toHaveCount(7); // the green rollout folded into its chip; an escalated item holds its slot, so every alive service stays a row
  await expect(rows.locator('li.pi').first().locator('.ptk')).toHaveText('PROJ-503'); // the escalated rows sort first, by start order
  await expect(esc).toHaveAttribute('data-state', 'escalated');
  await expect(esc.locator('.pwhy')).toContainText('verdict failed');
  await expect(esc.getByRole('button', { name: /decide/i })).toBeVisible();
  const esc2 = line(page, 'deploys', 'PROJ-503');
  await expect(esc2).toHaveAttribute('data-state', 'escalated');
  await expect(esc2.locator('.pwhy')).toContainText('verdict failed');
  for (const [item, running, pending, region] of [['PROJ-502', '1', '3', 'eu'], ['PROJ-503', '2', '2', 'us'], ['PROJ-504', '2', '1', 'eu'], ['PROJ-505', '0', '3', 'ap'], ['PROJ-506', '1', '2', 'eu'], ['PROJ-507', '0', '3', 'eu'], ['PROJ-508', '1', '2', 'us']] as const) {
    const l = line(page, 'deploys', item);
    await expect(l.locator('[data-ck="c-pods-running"]')).toHaveText(running); // every Pods running cell has its value
    await expect(l.locator('[data-ck="c-pods-pending"]')).toHaveText(pending); // every Pods pending cell too
    await expect(l.locator('[data-ck="c-pods-region"]')).toHaveText(region); // and every Region cell
  }
  const live = line(page, 'deploys', 'PROJ-502');
  await expect(live.locator('.pwho')).toContainText('PROJ-502'); // the run chip of the watched rollout
  await expect(live.locator('.pwho .plab')).toHaveText('rollout/proj-502');
  await expect(live.locator('.dur')).toHaveText(/\d/); // its live duration ticks
  for (const id of ['PROJ-505', 'PROJ-506', 'PROJ-507', 'PROJ-508']) await expect(line(page, 'deploys', id).locator('.pa')).toBeVisible(); // the agents still deploying
  // Every running row carries its live duration: the deployer rows count from their step start, a time
  // no seed can backdate, so the scene waits a minute and the 30 s text tick rolls them past 0m into
  // the minute tier of the soaks.
  await page.waitForTimeout(60_000);
  for (const id of ['PROJ-502', 'PROJ-505', 'PROJ-506', 'PROJ-507', 'PROJ-508']) await expect(line(page, 'deploys', id).locator('.dur')).toHaveText(/^running [1-9]\d*m$/, { timeout: 35_000 });
  await expect(chips(page, 'deploys')).toHaveText(['2 needs you', '5 running', '1 done', '8 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('7'); // pool 7: an escalated item holds its slot, so every service stays a row
  await expect(rows.getByRole('button', { name: /pause pipeline deploys/i })).toBeVisible();
  await expect(badge(page, 'deploys')).toHaveText('2'); // the hidden Step and Steps columns, both filled
  await expect(rows.locator('.ch .chc')).toHaveCount(7); // Ticket, Title, Agent / run, Pods running, Pods pending, Region, Time
  await shootPipeline(page, a.ws, 'deploys', 'pipeline-checks.png', 1150);
});

// The scene of pipeline-queue.png: a serial reviewer, eight tickets at pool 7 - every ticket is a row, none waits
// in the invisible source queue, so each header count maps to a row or to the skip chip. The first review came
// back for a second pass and then failed for a decision, the next ticket took the freed slot, one left the
// line without a review, five wait in the line. The dock keeps six columns in the order a drag of the header
// writes: Ticket, Title, Review state, Conflicts, Retry, Time - every in-line row carries its live wait.
test('pipeline-queue.png: a serial step, a needs-you with its retry badge, the next ticket running, three in line @docs', async ({ browser }) => {
  test.setTimeout(150_000);
  // the queue picture is the narrowest of the family: a 2x raster keeps it crisp at the same layout,
  // wide enough that the escalated row's reason fits its Title cell whole
  const ctx = await browser.newContext({ baseURL: ORIGIN, deviceScaleFactor: 2, viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const name = 'Code reviews', q = await createWs(page, name);
  const stats = fakeRunnerSource({ label: 'Review stats', description: 'Review statistics of the open reviews, refreshed every second.' }, undefined, 'review-stats');
  await stats.approve(page);
  // The dock the way its narrow-dock user keeps it: the pane at the 440 drag floor (a fresh workspace
  // starts at the 650 stepped default now), so the zone stays a narrow row for the scene's asserts - the
  // hidden Agent / run column renders in the narrow layout, the wide grid would display:none it away.
  await page.goto('/'); // a document is needed before localStorage: a fresh context sits on about:blank
  await page.evaluate((ws) => localStorage.setItem(`jarvis.panel.${ws}`, JSON.stringify({ w: 440, x: 16, t: 56, b: 16 })), q);
  await open(page, name);
  await setHidden(page, q, 'pipeline:code-reviews', '["prog","who","status"]'); // Ticket, Title, Review state, Conflicts, Retry, Time
  const REV = (id: string, state: string, conflicts: string) => stats.set(id, { state: 'done', fields: { state, conflicts } });
  REV('PROJ-612', 'changes asked', '2 files'); REV('PROJ-633', 'in review', 'none'); REV('PROJ-647', 'new', 'none'); REV('PROJ-699', 'new', '3 files'); REV('PROJ-731', 'blocked', 'none'); REV('PROJ-745', 'new', 'none'); REV('PROJ-758', 'new', 'none'); REV('PROJ-766', 'blocked', 'none');
  const queue = `pipeline: code-reviews
version: 2
source: {kind: list, items: [{id: PROJ-612, title: "Add retry to the webhook sender queue", link: "https://tracker.test/PROJ-612"}, {id: PROJ-633, title: "Fix flaky date parser", link: "https://tracker.test/PROJ-633"}, {id: PROJ-647, title: "Rename config keys", link: "https://tracker.test/PROJ-647"}, {id: PROJ-699, title: "Guard the migration against empty input", link: "https://tracker.test/PROJ-699"}, {id: PROJ-731, title: "Rewrite the flaky socket test", link: "https://tracker.test/PROJ-731"}, {id: PROJ-745, title: "Cover the parser with golden files", link: "https://tracker.test/PROJ-745"}, {id: PROJ-758, title: "Add the retry budget test", link: "https://tracker.test/PROJ-758"}, {id: PROJ-766, title: "Document the review checklist", link: "https://tracker.test/PROJ-766"}]}
goal: {done: all}
pool: 7
escalate: {to: both}
start: review
steps:
  review:
    agent: {name: reviewer, role: reviewer, reuse: true, serial: true}
    workdir: none
    prompt: sleep 60000
    max_attempts: 3
    on: {verified: done, partial: review, failed: escalate}
checks:
  stats:
    source: review-stats
    id: "{{item.id}}"
    columns:
      - {key: state, label: Review state, field: fields.state}
      - {key: conflicts, label: Conflicts, field: fields.conflicts}
`;
  const call = caller(page, q);
  await call('pipeline_start', { spec: specFile('code-reviews', queue) });
  const rows = block(page, 'code-reviews');
  await expect(rows.locator('li.pi')).toHaveCount(7, { timeout: 30_000 }); // pool 7: the serial step holds one agent, six line up, one waits in the source queue
  // The column order a drag of the header writes (the same preference, `jarvis.colorder`): Ticket, Title,
  // Review state, Conflicts, Retry, Time. Written after the first render so the check columns exist; the
  // next panel update applies it.
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${q}.pipeline:code-reviews`, JSON.stringify(['ticket', 'title', 'c-stats-state', 'c-stats-conflicts', 'retry', 'dur'])]);
  await expect(rows.locator('li.pi .pst', { hasText: 'In line for review' })).toHaveCount(6);
  // The row's agent button names the agent the item is bound to right now; a refused advance changes nothing, so poll it.
  const agentNow = async (item: string) => { let a = ''; await expect.poll(async () => { a = (await line(page, 'code-reviews', item).locator('.pa').textContent()) ?? ''; return a; }, { timeout: 30_000 }).toBeTruthy(); return a; };
  const advanceOk = async (input: () => Promise<object>, want: string) => { await expect.poll(async () => await call('pipeline_advance', { pipeline: 'code-reviews', ...await input() }), { timeout: 60_000 }).toContain(want); };
  await advanceOk(async () => ({ item: 'PROJ-612', verdict: 'partial', agent: await agentNow('PROJ-612') }), 'PROJ-612 review -> review');
  await advanceOk(async () => ({ item: 'PROJ-612', verdict: 'failed', agent: await agentNow('PROJ-612') }), 'ESCALATE');
  expect(await call('pipeline_advance', { pipeline: 'code-reviews', item: 'PROJ-731', resolve: 'skip' })).toContain('PROJ-731'); // one ticket leaves the line without a review
  const esc = line(page, 'code-reviews', 'PROJ-612');
  await expect(rows.locator('li.pi').first().locator('.ptk')).toHaveText('PROJ-612'); // the needs-you row sorts first
  await expect(esc).toHaveAttribute('data-state', 'escalated');
  await expect(esc.locator('.pwhy')).toContainText('verdict failed');
  await expect(esc.locator('.prt')).toHaveText('retry 2/3'); // the badge survives the escalation: attempt 2 of 3
  await expect(esc.getByRole('button', { name: /decide/i })).toBeVisible();
  for (const [item, state, conflicts] of [['PROJ-612', 'changes asked', '2 files'], ['PROJ-633', 'in review', 'none'], ['PROJ-647', 'new', 'none'], ['PROJ-699', 'new', '3 files'], ['PROJ-745', 'new', 'none'], ['PROJ-758', 'new', 'none']] as const) {
    const l = line(page, 'code-reviews', item);
    await expect(l.locator('[data-ck="c-stats-state"]')).toHaveText(state); // the review columns the runner source feeds
    await expect(l.locator('[data-ck="c-stats-conflicts"]')).toHaveText(conflicts);
  }
  await expect(line(page, 'code-reviews', 'PROJ-633').locator('.pa')).toBeVisible({ timeout: 30_000 }); // the freed slot went to the next ticket
  await expect(rows.locator('li.pi')).toHaveCount(7); // the skipped one is gone, the freed slot took the last ticket: every alive item is a row
  await expect(rows.locator('li.pi .pst', { hasText: 'In line for review' })).toHaveCount(5);
  for (const id of ['PROJ-647', 'PROJ-699', 'PROJ-745', 'PROJ-758', 'PROJ-766']) await expect(line(page, 'code-reviews', id)).toHaveClass(/st-queued/);
  await expect(chips(page, 'code-reviews')).toHaveText(['1 needs you', '6 running', '1 skipped', '8 total']); // no queued chip: nothing waits out of sight
  await expect(rows.locator('.pn-step-n')).toHaveValue('7');
  await expect(rows.getByRole('button', { name: /pause pipeline code-reviews/i })).toBeVisible();
  await expect(badge(page, 'code-reviews')).toHaveText('2'); // the hidden Step and Agent / run columns, their cells filled
  await expect(rows.locator('.ch .chc')).toHaveText(['Ticket', 'Title', 'Review state', 'Conflicts', 'Retry', 'Time']); // the saved order, asserted before the capture
  await expect(line(page, 'code-reviews', 'PROJ-633').locator('.dur')).toHaveText(/^running \d+[sm]$/); // the running review counts from its step start
  for (const id of ['PROJ-647', 'PROJ-699', 'PROJ-745', 'PROJ-758', 'PROJ-766']) await expect(line(page, 'code-reviews', id).locator('.dur')).toHaveText(/^in line \d+[sm]$/); // every in-line row carries its wait, from the moment it entered the line
  // 1060 keeps the escalated row's reason whole in its Title cell; the Time column the in-line rows
  // fill leaves a ~77px tail, the tightest that width allows, so the density check tolerates it here.
  await shootPipeline(page, q, 'code-reviews', 'pipeline-queue.png', 1060, 90);
  await post(page, '/api/workspaces/archive', { ws: q });
  await ctx.close();
});

// The scene of metrics-tiles.png: a widescreen desk (1920x1080) with the panels dock dragged wide (920px, the way a
// 27-inch user keeps it), so the four metric tiles sit in one row of four columns and the chat keeps a
// comfortable width. Two panels only, each readable: the Metrics tiles of a live gateway feed and one release
// pipeline with five rows in three states, its four running rows ticking their live times, above a chat that
// answers what the panels show. The whole evening is
// written into the workspace log: the chat like every other docs shot, and the pipeline as the pipeline_* events
// the server itself writes, which the panel folds back at restore - so no fake-SDK turn runs, and the chat holds
// the evening's talk alone, never a script line.
test('metrics-tiles.png: the Metrics tiles and one pipeline above the chat, widescreen @docs', async ({ page }) => {
  test.setTimeout(90_000);
  const name = 'Release board';
  const metrics = fakeMetricCollector({ label: 'Gateway' }, undefined, 'gateway-metrics'); await metrics.approve(page);
  // release-14 as the server would have logged it: five items at one publish step, one on its second attempt
  // (the retry badge), one escalated the same evening (the needs-you row), three still worked by their agents.
  const pid = 'release-14';
  const rel = (id: string, title: string) => ({ id, title, link: `https://tracker.test/${id}` });
  const items = [
    rel('REL-21', 'Rebuild the changelog'),
    rel('REL-22', 'Bump the version and refresh the lockfile'),
    rel('REL-23', 'Run the release checks on the candidate build'),
    rel('REL-24', 'Bake the release image and push it to the registry'),
    rel('REL-25', 'Publish the docs site with the new version'),
  ];
  const spec = { pipeline: pid, version: 2, source: { kind: 'list', items }, goal: { done: 'all' }, pool: 5, escalate: { to: 'both' }, start: 'publish',
    steps: { publish: { agent: { name: 'releaser', role: 'coder' }, workdir: 'none', prompt: 'sleep 60000', max_attempts: 3, on: { verified: 'done', partial: 'publish', failed: 'escalate' } } } };
  const AG = ['releaser-o4t8k', 'releaser-i2w6v', 'releaser-q9b5c', 'releaser-e7x2m', 'releaser-u6j3p', 'releaser-w8d4n'];
  const worker = (n: number, attempt: number, text: string): Ev => ({ type: 'spawned',
    agent: { id: AG[n], name: 'releaser', task: `Item "${items[n === 5 ? 1 : n].id}" at step publish, attempt ${attempt} of 3. Follow your system instructions.`, cwd: tmp('seed'), status: 'idle', lastText: text, costUsd: 0, parentId: 'arbiter', model: GLM, effort: 'medium', lead: false, role: 'coder', connectionId: DOCS_GATEWAY.id } }); // the free class: the board is a GLM story, its $0.000 turns and node subtitles agree
  // The board as one stretch of logged history, the shape of the events in a live events.jsonl.
  const board: Ev[] = [
    { type: 'pipeline_started', pid, name: pid, spec },
    ...items.map((i) => ({ type: 'pipeline_item_added', pid, item: i, branch: `${pid}/${i.id.toLowerCase()}` })),
    ...items.map((i, n) => ({ type: 'pipeline_dispatched', pid, item: i.id, step: 'publish', agent: AG[n] })),
    worker(0, 1, 'The changelog rebuild runs against the merged changes of the week.'),
    worker(1, 1, 'The first lockfile refresh left the file half-written.'),
    worker(2, 1, 'Release checks: 19 of 24 pass, the flaky socket test reruns.'),
    worker(3, 1, 'The image bake waits on the registry quota.'),
    worker(4, 1, 'The docs site build warms its cache.'),
    // REL-22 redoes the lockfile from a clean checkout: the second attempt carries the retry badge
    { type: 'pipeline_moved', pid, item: 'REL-22', from: 'publish', to: 'publish', verdict: 'partial', attempt: 2, agent: AG[5], costUsd: 0 },
    worker(5, 2, 'The lockfile refresh runs again from a clean checkout.'),
    // REL-21 burned all three attempts on the same docs site lock: it waits on the user, not on a fourth blind retry
    { type: 'pipeline_moved', pid, item: 'REL-21', from: 'publish', to: 'escalate', verdict: 'failed', attempt: 3, note: 'step publish attempts used up (3)', costUsd: 0 },
    { type: 'text', agentId: 'arbiter', notice: true, text: 'ESCALATE: step publish attempts used up (3)' },
  ];
  const ws = await seedWs(page, name, [
    // The evening the board stands on: a release started from the tracker list, one item escalated, one on its
    // second attempt, the gateway feed under watch. The tile values the later polls set are the ones the answers quote.
    user('Start the release-14 board from the tracker list.'),
    said('arbiter', 'started release-14\nrelease-14: done 0 of all, in progress 5, retrying 0, escalated 0, pool 5 - $0.00'),
    reported('arbiter', '', 0),
    ...board,
    user('Why did REL-21 escalate?'),
    said('arbiter', 'The changelog rebuild burned all three attempts on the docs site lock, so it waits on your call instead of a fourth blind retry.'),
    reported('arbiter', '', 0),
    user('What is left on the release-14 board?'),
    said('arbiter', 'Five items: the changelog rebuild with you, the version bump on its second attempt, and the checks, the bake and the docs publish at the publisher.'),
    reported('arbiter', '', 0),
    user('What do the gateway tiles say right now?'),
    said('arbiter', 'Verdict healthy, two running, TTFT p95 418 ms with the warn stripe, 98.6% cached.'),
    reported('arbiter', '', 0),
    user('Is the metrics feed healthy?'),
    said('arbiter', 'Healthy: the collector answers every second, no gaps in the history, 0 failures tonight.'),
    reported('arbiter', '', 0),
    user('Who owns the docs publish item?'),
    said('arbiter', 'The releaser role on the coder base. REL-25 waits in line behind the bake.'),
    reported('arbiter', '', 0),
    user('Which item has waited longest?'),
    said('arbiter', 'REL-23: it entered the publish line first and its agent still works it. Five wide, no starvation.'),
    reported('arbiter', '', 0),
    user('418 ms on the TTFT tile, is that a problem?'),
    said('arbiter', 'It sits over the warn line at 400 but far under the ceiling at 600. A burst from the changelog rebuild, not a trend.'),
    reported('arbiter', '', 0),
    user('Then move the warn line to 450.'),
    said('arbiter', 'Warn line moved from 400 to 450 ms. It stays a warning, not a page.'),
    reported('arbiter', '', 0),
    user('How high did the running count go at the cut?'),
    said('arbiter', 'Six for two minutes while the pool warmed up, then back to two. Nothing dropped.'),
    reported('arbiter', '', 0),
    user('What did yesterday\'s tiles show?'),
    said('arbiter', 'TTFT p95 at 350 ms, 97.4% cached, three running. Tonight is a touch busier, still in band.'),
    reported('arbiter', '', 0),
    user('Who decided the pool stays at five?'),
    said('arbiter', 'The soak run last week: six wide pushed TTFT p95 past 600. Five holds the line with room.'),
    reported('arbiter', '', 0),
    user('Summarize the release-14 state for the handover.'),
    said('arbiter', 'The board at a glance:\n- five items, one escalated, four running\n- the retry armed on REL-22 at 2 of 3\n- the warn line now at 450 ms'),
    reported('arbiter', '', 0),
    user('What happens if REL-23 times out?'),
    said('arbiter', 'One retry on its own, then it escalates to you with the publisher log attached.'),
    reported('arbiter', '', 0),
    user('Keep the docs publish last, nothing ships before the checks.'),
    said('arbiter', 'It stays the tail of the line: checks and bake first, publish after. Nothing passes it.'),
    reported('arbiter', '', 0),
    user('Did REL-22 get past the lockfile mess?'),
    said('arbiter', 'On its second attempt now. The first run left the lockfile half-written, the retry redoes it from a clean checkout.'),
    reported('arbiter', '', 0),
    user('What did the changelog rebuild trip over, exactly?'),
    said('arbiter', 'The docs site build waits on a lock it never gets when two rebuilds race. REL-21 hit it three times in a row, a retry would hit it a fourth time.'),
    reported('arbiter', '', 0),
    user('Archive yesterday\'s release board once the queue drains.'),
    said('arbiter', 'Queued: the board folds into the archive when REL-25 publishes. Nothing lost, the log keeps the whole evening.'),
    reported('arbiter', '', 0),
    user('What is running right now?'),
    said('arbiter', 'The release pipeline runs four items and the gateway feed is live: 0 failures tonight.'),
    reported('arbiter', '', 0),
    session('arbiter', GLM), // the free class: a live turn here would report the GLM flagship, never a paid id
  ]);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [metrics.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  // A real desk keeps a handful of workspaces open: the earlier specs' leftovers (their agents still
  // sleeping in their steps) stop and archive, four fresh plausible tabs join this one for the shot
  const list = (await (await page.request.get('/api/workspaces')).json()).workspaces as { id: string; name: string }[];
  for (const w of list) {
    if (w.name === name) continue;
    expect((await post(page, '/api/stopall', { ws: w.id })).ok(), `${w.name} stops`).toBe(true);
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws: w.id })).ok(), `${w.name} archives`).toBe(true);
  }
  for (const t of ['Nightly CI', 'Data platform', 'On-call watch', 'Perf budget']) await createWs(page, t);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page, name);
  await expect(page.locator('#tabs button .tn')).toHaveText(['Release board', 'Nightly CI', 'Data platform', 'On-call watch', 'Perf budget']); // five tabs, the desk of one engineer
  await setHidden(page, ws, 'pipeline:release-14', '["prog"]'); // Ticket, Step, Retry, Agent / run, Title, Time: the Time column stays on screen, every running row carries its live duration
  const rows = block(page, 'release-14');
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('li.pi').first().locator('.ptk')).toHaveText('REL-21'); // the needs-you row sorts first
  const esc = line(page, 'release-14', 'REL-21');
  await expect(esc).toHaveAttribute('data-state', 'escalated');
  await expect(esc.locator('.pwhy')).toContainText('attempts used up'); // the reason rides the Title cell's one line
  await expect(esc.getByRole('button', { name: /decide/i })).toBeVisible(); // the answer is one click away
  const retry = line(page, 'release-14', 'REL-22');
  await expect(retry.locator('.prt')).toHaveText('retry 2/3'); // the second attempt carries its badge
  await expect(retry.locator('.pa')).toBeVisible(); // the agent button of the second attempt
  for (const id of ['REL-23', 'REL-24', 'REL-25']) await expect(line(page, 'release-14', id).locator('.pa')).toBeVisible(); // three fresh publishes
  // The seeded step starts are half an hour old, so every running row opens deep in the minute tier of
  // its live duration, the whole evening the board story tells.
  for (const id of ['REL-22', 'REL-23', 'REL-24', 'REL-25']) await expect(line(page, 'release-14', id).locator('.dur')).toHaveText(/^running \d+m$/);
  await expect(chips(page, 'release-14')).toHaveText(['1 needs you', '4 running', '5 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the pool of the board
  await expect(rows.getByRole('button', { name: /pause pipeline release-14/i })).toBeVisible();
  await expect(rows.locator('.ch .chc')).toHaveCount(6); // Ticket, Step, Retry, Agent / run, Title, Time
  // A short history, so the tiles draw their sparklines: the gateway feed wanders once a second, five times,
  // the way a real one does. The last poll is the state the chat quotes: healthy, two running, 418 ms over
  // the warn line, 98.6% cached.
  const running = [1, 0, 2, 3, 2], ttft = [95, 210, 320, 505, 418], cached = [97.4, 98.9, 96.8, 99.1, 98.6];
  for (let i = 0; i < running.length; i++) {
    metrics.set([
      { id: 'verdict', label: 'Verdict', value: 'healthy', state: 'ok' },
      { id: 'running', label: 'Running', value: running[i] },
      { id: 'ttft_p95', label: 'TTFT p95', unit: 'ms', value: ttft[i], state: ttft[i] > 400 ? 'warn' : 'ok' },
      { id: 'cached', label: 'Cached', unit: '%', value: cached[i] },
    ]);
    await page.waitForTimeout(1100);
  }
  const tiles = page.locator('#panels section.pn[data-panel="metrics"]');
  for (const label of ['Verdict', 'Running', 'TTFT p95', 'Cached']) await expect(tiles).toContainText(label);
  // The dock dragged wide (the value a 27-inch user keeps): four tile columns and a chat that keeps its room.
  await expect.poll(async () => { await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '920px')); return Math.abs((await page.locator('#panels').boundingBox())!.width - 920); }).toBeLessThan(30); // 48% of the frame: still inside the wide band, the needs-you reason reads whole
  await expectChatWide(page); // 920 of 1920: the chat pane sits in the 40-50% band like every other docs shot
  // The needs-you reason reads whole in the wide dock (at the pane's 440px default the pipeline zone is
  // a narrow row and the reason rides its ellipsis): the whole line fits the Title column.
  await expect.poll(() => esc.locator('.pt').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectChatHistory(page); // the evening of decisions overflows the pane above the board story
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $0.000'); // the free gateway: every turn of the chat ends in a zero-cost done line
  await expect.poll(async () => {
    const tops = await tiles.locator('.mt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    return tops.length === 4 && Math.max(...tops) - Math.min(...tops) <= 1; // one row of four tiles
  }).toBe(true);
  expect((await page.locator('#direct').boundingBox())!.width, 'the chat keeps a widescreen width').toBeGreaterThan(800);
  await expect(page.locator('#log')).toContainText('0 failures tonight'); // the seeded answer, readable in frame
  await centerCore(page);
  await page.screenshot({ path: join(dir!, 'metrics-tiles.png') });
  await metricsCleanup(page);
  await post(page, '/api/workspaces/archive', { ws });
});

// The scene of pipeline-autoscale-panel.png and pipeline-autoscale-manual.png: a pipeline whose
// pool_autoscale ticks on the build-health collector, and whose first tick grew the pool from 3 to 4.
// The scene is seeded the way a restart rebuilds it (pipeline_* events folded back at restore, the
// metrics-tiles pattern), so every running row carries its own live minutes from its step start - the
// three items the spec's pool of 3 started, and the fourth the tick freed five minutes in - never the
// flat 0 of a scene started seconds before the shot. While autoscale owns the pool the panel head
// carries the cyan AUTO tag beside the stepper; a manual pool handed over the line suspends it, the
// tag goes and the amber Auto button takes its place. The manual value sits below the running width,
// so it starts nothing new: the four rows run on with their own times.
test('pipeline-autoscale-panel.png + pipeline-autoscale-manual.png: the AUTO tag, then the manual state with the Auto button @docs', async ({ page }) => {
  test.setTimeout(150_000);
  const health = fakeMetricCollector({ label: 'Build health', description: 'Verdict, pool action and worker load of the build cluster, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'build-health', 'PROMETHEUS_URL');
  await health.approve(page);
  health.set([
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'workers_busy', label: 'Busy workers', value: 3, unit: 'of 6' },
  ]);
  const name = 'Autoscale watch';
  const SCALE = (id: string, title: string) => ({ id, title, link: `https://tracker.test/${id}` });
  const items = [
    SCALE('SCALE-12', 'Watch the worker pool through the evening batch window'),
    SCALE('SCALE-15', 'Trace the queue drain after the burst'),
    SCALE('SCALE-18', 'Check the pool decision against the load'),
    SCALE('SCALE-21', 'Soak the scale range at both ends'),
    SCALE('SCALE-24', 'Collect the pool samples for the report'),
  ];
  // scale-watch as the server would have logged it: started 47 minutes ago at pool 3, its first tick
  // five minutes in saying grow, the freed slot taking the fourth list item. The dispatch times are
  // the durations the rows paint: every run minutes old, the way an evening batch window reads.
  const PID = 'scale-watch', t0 = Date.now() - 47 * 60_000, tick = t0 + 5 * 60_000;
  const spec = { pipeline: PID, version: 2, source: { kind: 'list', items }, goal: { done: 'all' }, pool: 3, escalate: { to: 'arbiter' }, pool_autoscale: { metrics: [{ name: 'build-health', actionRow: 'action' }], every: 300, min: 3, max: 6 }, start: 'work', steps: { work: { agent: { name: 'scaler', role: 'coder' }, workdir: 'none', prompt: 'sleep 60000', on: { verified: 'done', failed: 'escalate' } } } };
  const AG = ['scaler', 'scaler-2', 'scaler-3', 'scaler-4'];
  const started = (n: number, at: number) => [
    { type: 'pipeline_item_added', pid: PID, item: items[n], branch: `${PID}/${items[n].id.toLowerCase()}`, at },
    { type: 'pipeline_dispatched', pid: PID, item: items[n].id, step: 'work', agent: AG[n], at },
  ];
  const board: Ev[] = [
    { type: 'pipeline_started', pid: PID, name: PID, spec, at: t0 },
    ...AG.flatMap((a, n) => [spawned(a, `Item "${items[n].id}" at step work, attempt 1 of 2. Follow your system instructions.`, { at: t0 + n * 1000 })]),
    ...started(0, t0), ...started(1, t0 + 1000), ...started(2, t0 + 2000), // pool 3: the first three items at the scaler
    { type: 'pipeline_pool', pid: PID, pool: 4, source: 'auto', at: tick }, // the first tick said grow
    ...started(3, tick + 1000), // the wider pool started the fourth item
  ];
  const ws = await seedWs(page, name, board);
  await open(page, name);
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // the pool of 4: three from the spec, one from the tick
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO'); // the cyan tag: autoscale owns the pool
  await expect(chips(page, PID)).toHaveText(['4 running', '1 queued', '5 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('4');
  for (const id of ['SCALE-12', 'SCALE-15', 'SCALE-18', 'SCALE-21']) await expect(line(page, PID, id).locator('.dur')).toHaveText(/^running \d+m$/); // every running row counts its own minutes, never a flat 0
  // The wide dock the way pipeline-panel.png keeps it: a width the longest title fills, so the
  // density check holds without a slack tolerance.
  await shootPipeline(page, ws, PID, 'pipeline-autoscale-panel.png', 700);
  // a manual value suspends autoscale: the tag goes, the stepper turns amber and the Auto button appears
  expect((await post(page, `/api/pipelines/${PID}/pool`, { ws, value: 3 })).ok()).toBe(true);
  await expect(rows.locator('.pn-auto')).toHaveCount(0);
  await expect(rows.locator('.pn-step')).toHaveClass(/\bmanual\b/); // the amber tint of a suspended autoscale
  await expect(rows.locator('.pn-step-n')).toHaveValue('3');
  await expect(rows.getByRole('button', { name: `Hand the pool of pipeline ${PID} back to autoscale` })).toBeVisible(); // the amber Auto button
  await expect(chips(page, PID)).toHaveText(['4 running', '1 queued', '5 total']); // a hand below the running width starts nothing new
  for (const id of ['SCALE-12', 'SCALE-15', 'SCALE-18', 'SCALE-21']) await expect(line(page, PID, id).locator('.dur')).toHaveText(/^running \d+m$/); // the rows run on, their times untouched by the hand-over
  await shootPipeline(page, ws, PID, 'pipeline-autoscale-manual.png', 700);
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
});


// The scene of lane-midrun-panel.png and jobs-panel.png: the mid-run hour of the Bugport lane of the
// showcase story (docs/SHOWCASE.md), nine hours in. The pipeline panel holds the pulse: 5 running /
// 282 queued / 213 done / 500 total, the pool at 5 under the cyan AUTO tag (the autoscale grew it
// from 4 on its first tick), five rows at the watched run step - the oldest carrying its healed 1
// badge, the oom rerun - the fleet check columns (Runner, Tests, Region) fed by the same batch
// source the watch reads, and live times on every row. The Jobs panel holds the same moment's
// board: the five harness runs plus the last four finished, the cluster-reload failure with its
// cause inline, every row with its spend. One number universe everywhere: 500 instances, five runs
// live, the spends of the story. The column orders are the ones the user's own machine keeps, the
// pipeline's pattern on both boards: the instance id first and the title second on the pipeline, the
// run id first and the job's title second on the jobs board (saved orders, the same preference a
// drag of the header writes).
// The jobs board's own column order, the pipeline's pattern on the flat board: the run id first,
// the job's title second, then the run's own facts, the three runner columns grouped after the
// progress (the source, the pod, the zone, the way the pipeline groups its fleet checks), the time
// and the cost last. The keys are the column system's own (columns.js), the saved order of
// `jarvis.colorder.<ws>.jobs`.
const JOBS_COLS = ['id', 'name', 'step', 'det', 'prog', 'runnerSource', 'f-runner', 'f-region', 'dur', 'cost'];
test('lane-midrun-panel.png + jobs-panel.png: the mid-run pipeline panel and its jobs board @docs', async ({ page }) => {
  test.setTimeout(180_000);
  // the batch source of the story: one batch covers every due harness run, never one process per
  // run. The restore enlists every watch and check of the five rows while the first poll round is
  // already in flight, and a batch call that waits behind a running one is dropped by the queue:
  // the fresh ids first read at the NEXT round, so the cadence is 5s here, and the check cells
  // below wait for that round instead of racing it.
  const src = fakeRunnerSource({ label: 'Harness runs', description: 'Every due harness run of the Bugport lanes, one row per run, polled in one batch.', pollS: 5, batch: true, batchPollS: 5, args: ['{ids}'] }, undefined, 'harness-runs');
  await src.approve(page);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  src.set('pb-9033', { state: 'failed', label: TICKETS[213].title, error: 'the harness pod hit the node memory limit mid-patch', progress: { done: 4, total: REPO_OF[214].tests }, startedAt: ago(52), finishedAt: ago(35), costUsd: 0.22, fields: { runner: 'east-2', region: 'east' } }); // the dead first run of the healed instance
  src.set('pb-9040', { state: 'done', label: TICKETS[210].title, progress: { done: 34, total: 34 }, startedAt: ago(17), finishedAt: ago(6), costUsd: 0.44, link: 'https://bugport.test/runs/pb-9040', fields: { runner: 'east-3', region: 'east' } });
  src.set('pb-9037', { state: 'done', label: TICKETS[211].title, progress: { done: 22, total: 22 }, startedAt: ago(23), finishedAt: ago(14), costUsd: 0.42, fields: { runner: 'west-1', region: 'west' } });
  src.set('pb-9039', { state: 'failed', label: TICKETS[212].title, error: 'the harness lost the run at the cluster reload, no verifier rewards', progress: { done: 16, total: 24 }, startedAt: ago(34), finishedAt: ago(21), costUsd: 0.35, fields: { runner: 'west-4', region: 'west' } });
  src.set('pb-9038', { state: 'done', label: TICKETS[209].title, progress: { done: 26, total: 26 }, startedAt: ago(36), finishedAt: ago(28), costUsd: 0.38, fields: { runner: 'east-3', region: 'east' } });
  // the seeded lane: the pipeline folded back from its event log, the way a restart rebuilds it
  const PID = WALKED.pipeline, name = 'Bugport run', ws = await seedWs(page, name, laneMidRunEvents());
  await open(page, name);
  // the column order the user's own machine keeps: the instance id first, the title second, the
  // saved order a drag of the header writes; the next poll re-render applies it
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(PIPE_COLS)]);
  await metricsUiOff(page, ws); // the Metrics panel ships on by default; both shots are about the run's own lists
  // the pipeline panel: the chips, the AUTO tag, the five rows with their check columns
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(chips(page, PID)).toHaveText(['5 running', '282 queued', '213 done', '500 total']);
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO'); // the cyan tag: autoscale owns the pool
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the second tick grew it from 4
  await expect(badge(page, PID)).toBeHidden(); // nothing hidden: every column of the shot is on screen
  const healed = line(page, PID, inst(214));
  await expect(healed.locator('.prt')).toHaveText('healed 1'); // the oom rerun tells its auto-heal count
  await expect(healed.locator('.pwho')).toContainText('pb-9045'); // the rerun's own ref
  await expect(healed.locator('.pwho a')).toHaveAttribute('href', 'https://bugport.test/runs/pb-9045'); // the run links out
  await expect(healed.locator('.ptk')).toHaveAttribute('href', `https://tracker.test/${inst(214)}`); // the explicit instance field, linked to the tracker
  await expect(healed.locator('.pt')).toHaveText('cms-platform: the draft autosave overwrites a block');
  for (const [n, ref, pod, zone, tests] of [[215, 'pb-9041', 'west-3', 'west', '14/26'], [216, 'pb-9042', 'east-1', 'east', '26/34'], [217, 'pb-9043', 'east-4', 'east', '9/22'], [218, 'pb-9044', 'west-2', 'west', '2/24'], [214, 'pb-9045', 'east-2', 'east', '11/18']] as const) {
    const row = line(page, PID, inst(n));
    await expect(row.locator('.pwho')).toContainText(ref);
    await expect(row.locator('[data-ck="c-fleet-runner"]')).toHaveText(pod, { timeout: 30_000 }); // the pod the run sits on: the check rows first read at the round after the restore's burst of enlists
    await expect(row.locator('[data-ck="c-fleet-tests"]')).toHaveText(tests); // the numeric progress cell
    await expect(row.locator('[data-ck="c-fleet-region"]')).toHaveText(zone); // the zone of the pod
    await expect(row.locator('.dur')).toHaveText(/\d/); // the live run time ticks
  }
  await expect(rows.locator('.ch .chc')).toHaveText(['Ticket', 'Title', 'Step', 'Retry', 'Steps', 'Agent / run', 'Runner', 'Tests', 'Region', 'Time']); // the user's own order: the title second
  await shootPipeline(page, ws, PID, 'lane-midrun-panel.png', 1010);
  // the jobs board of the same moment: the five live ids belong to the pipeline's own rows (an id a
  // pipeline item waits on is never a jobs row of the same workspace), so the desk keeps the flat
  // board in its own workspace and watches the same batch source there - one batch still serves
  // every due run of both workspaces
  const board = await createWs(page, 'Harness board');
  await open(page, 'Harness board');
  // the board's own saved order, before the first rows render: the run id first, the job's title
  // second (the same preference a drag of the header writes, the pipeline board's own pattern)
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${board}.jobs`, JSON.stringify(JOBS_COLS)]);
  await watchRunners(page, board, src.name, ['pb-9041', 'pb-9042', 'pb-9043', 'pb-9044', 'pb-9045', 'pb-9037', 'pb-9038', 'pb-9039', 'pb-9040']);
  const jobs = page.locator('#panels section.pn[data-panel="jobs"]');
  await expect(jobs.locator('li.jr')).toHaveCount(9, { timeout: 30_000 });
  // the shot's own geometry first: the rows, the column header and the chips are all read at the wide
  // layout the capture itself uses, so the panel takes its final width before anything is pinned
  await page.setViewportSize({ width: 2200, height: 1400 });
  await expect.poll(async () => {
    // the product's own geometry hook, not the bare css var: the resize listener re-applies the
    // module's panelBox, and a resize event landing after a bare --panel-w write would fold the
    // panel back to the stepped default mid-shot (the flake the narrow frames caught)
    await page.evaluate(() => (window as unknown as { setPanel: (p: { w: number; x: number; t: number; b: number }) => void }).setPanel({ w: 1120, x: 16, t: 56, b: 16 }));
    return Math.abs((await jobs.boundingBox())!.width - 1120);
  }).toBeLessThan(30);
  await expect(jobs.locator('.pn-sum')).toHaveAttribute('title', '1 failed, 5 running, 3 done'); // the summary's title carries every count, a folded chip too
  await expect(jobs.locator('.pn-sum .chip').first()).toHaveText('1 failed'); // failed sorts first
  await expect(jobs.locator('.pn-sum .chip').filter({ hasText: 'running' })).toHaveText('5 running'); // the five live harness runs
  const failed = jobRow(page, src.name, 'pb-9039');
  await expect(failed).toHaveClass(/\bst-failed\b/); // the red state edge
  await expect(failed.locator('.err')).toContainText('the harness lost the run at the cluster reload'); // the cause rides the row's own line
  await expect(failed.locator('.cost')).toHaveText('$0.35'); // the spend of the dead run
  await expect(failed.locator('.dur')).toContainText('finished'); // an ended run keeps its stamp
  await expect(jobRow(page, src.name, 'pb-9041').locator('.id')).toHaveAttribute('href', 'https://bugport.test/runs/pb-9041'); // the id links to the run
  await expect(jobRow(page, src.name, 'pb-9045').locator('.cost')).toHaveText('$0.41'); // the healed rerun's spend
  await expect(jobRow(page, src.name, 'pb-9045').locator('.lab')).toHaveText('cms-platform: the draft autosave overwrites a block'); // the Job column carries the instance
  for (const ref of ['pb-9041', 'pb-9042', 'pb-9043', 'pb-9044', 'pb-9045']) await expect(jobRow(page, src.name, ref).locator('.dur')).toHaveText(/^running \d+m$/); // the live time of every running row, the pipeline rows' own class and format
  await expect(jobRow(page, src.name, 'pb-9040')).toHaveClass(/\bst-done\b/); // the dim done edge of a graded instance
  await expect(jobRow(page, src.name, 'pb-9040').locator('.cost')).toHaveText('$0.44'); // the full spend of a finished run
  await expect(jobRow(page, src.name, 'pb-9040').locator('.xb')).toBeVisible(); // a finished row keeps its remove button
  await expect(jobs.locator('.jf')).toHaveCount(0); // the runner filter button renders only with two or more runners: one source, no footer
  await expect(jobs.locator('.ch .chc')).toHaveText(['Id', 'Job', 'Step', 'Detail', 'Progress', 'Runner', 'runner', 'region', 'Time', 'Cost']); // the user's own order: the run id first, the job's title second, the runner trio grouped after the progress
  // The density check: no wide column may carry a large empty tail. The Detail track (1fr) is filled
  // by the failed run's error (it clips with the ellipsis, so it reads as filled) and the Job track
  // (2fr) by the widest ticket title, the long labels the harness names its runs by; a shorter
  // scene would sit at the tracks' floors instead, the empty tail the product minimum leaves.
  const flex = await jobs.locator('.pn-list').evaluate((l) => {
    const min = (sel: string) => {
      const cells = [...l.querySelectorAll<HTMLElement>(sel)];
      const t = (c: HTMLElement) => {
        const r = c.getBoundingClientRect();
        const rng = document.createRange();
        rng.selectNodeContents(c);
        return r.right - rng.getBoundingClientRect().right;
      };
      return cells.length ? Math.min(...cells.map(t)) : -1;
    };
    const job = l.querySelector<HTMLElement>('li.jr .lab');
    return { det: min('li.jr .jx'), jobTail: min('li.jr .lab'), jobW: job ? job.getBoundingClientRect().width : -1 };
  });
  console.log(`jobs-panel.png: detail tail ${Math.round(flex.det)}px, job tail ${Math.round(flex.jobTail)}px, job cell ${Math.round(flex.jobW)}px wide`);
  expect(flex.det, `the Detail track shows a ${Math.round(flex.det)}px empty tail`).toBeLessThanOrEqual(40);
  expect(flex.jobTail, `the Job track shows a ${Math.round(flex.jobTail)}px empty tail`).toBeLessThanOrEqual(40);
  await page.mouse.move(1, 1);
  await jobs.screenshot({ path: join(dir!, 'jobs-panel.png') });
  await post(page, '/api/workspaces/archive', { ws: board });
  await post(page, '/api/workspaces/archive', { ws }); // the lane's own picture is taken: its sink goes too
});

// The self-check of the family: every png of this spec exists and is non-trivially sized.
const SHOTS = ['metrics-tiles.png', 'pipeline-panel.png', 'pipeline-checks.png', 'pipeline-queue.png', 'pipeline-autoscale-panel.png', 'pipeline-autoscale-manual.png', 'lane-midrun-panel.png', 'jobs-panel.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of SHOTS) {
    const size = statSync(join(dir, s)).size; // a missing png fails the run here
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`${s} -> ${join(dir!, s)} (${size} bytes)`);
  }
});
