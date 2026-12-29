// The docs screenshots of the showcase story's light scenes (docs/SHOWCASE.md), the showcase-owned twins
// of the app, ops and misc families' shots. The three pipeline dialogs: pipelines-dialog.png (the Pipelines
// dialog of the walked lane at the one hand answer of the matrix: the rail with the running lane and the
// desk's catalog, the Needs you block of the rate-limited submit of instance 0338 with its five
// answers, the four running rows at their submit scripts with live times, the queue under them),
// pipelines-spec-tab.png (the read-only SPEC tab of the lane: the three flow steps with the script
// step's exit-code routes, the pool autoscale config with its overridden markers) and
// pipeline-autoscale.png (the MANAGE tab of the lane-side CI pipeline whose pool ticks on a CI
// health verdict and a queue-depth action row: the state chip, Pool: auto, the stepper, the pressed
// Auto toggle, the limits text, both metric targets live). The four log scenes of the story's
// evidence chapters: agent.png (the log of the lane's rerun lead at the mid-run hour: the task, the
// messages to and from its helpers, the board note, the cost), agent-tools.png (the rerun grader's
// tool calls: the bugport-submit and bugport-grade lines, each with its wall time), context-compact.png
// (the coordinating chat past its soft bound: the amber ctx figure in the header with the COMPACT and
// RESET slots) and approve.png (the Questions dialog on a desk writer's shell command, ALLOW and DENY
// below it; a permission pane only exists as live server memory, so that one scene drives a real
// fake-SDK turn, the only live agent turn of the spec). The six light dialog scenes of the story's desk
// chapters: status-bar.png (the status strip of the Bugport board workspace, shot at 4x like the misc
// family's strip: the via line with the squad and connection, the health dot green after the probe run
// its own click fires), new-workspace.png (the New workspace form: the name, the project and notes
// placeholders, the squad picker with the desk's Default squad preselected and the story's Board watch
// squad beside it), workspace-setup.png (the Panel metrics tab of the Bugport desk's Workspace setup:
// the three watch collectors, Harness pods, Inference cluster and Ticket board, ten metrics and their
// shown counts each, the Find a metric search), connections-dialog.png (the Connections dialog on the
// story's own seeded registry, never the real registry the root png of the same name mirrors: the login
// row, the Benchmark gateway picked with its priced Meridian pair and unpriced air sibling, the effort
// map), squad-edit.png (the General tab of the Default squad's edit dialog: the arbiter on the plain
// login, the $50 ceiling, the lit 500 turns chip, the lit 10 chip of the $10 budget) and open-items.png
// (the Open items panel of the story's notes desk: the you badge first, the parked reason, the header
// counts). Every scene stands alone on the shared server: its own workspace, its preconditions forced
// through the API (the dialog scenes through pipeline_start and the collector and source approvals,
// the log scenes seeded through the family's scene helper the way the app and ops specs shoot the
// same subjects, the light dialog scenes through the squad API and the collector and notes seeds the
// misc and ops families use for the same subjects), the workspace archived in afterEach pass or fail,
// runner source and collector approvals idempotent, and every source, collector and workspace name
// distinct from the rest of the docs family (a shared server lists every folder in its dialogs).
// The scenes agree on the Bugport number universe (bugport-universe.ts) the showcase doc quotes. Same
// rules as the rest of the docs family: DOM asserts before every shot, generic readable fixtures,
// self-check at the end. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4755 npx playwright test -c scripts/shots/shots.config.ts scripts/shots/docs/showcase-desk-shots.spec.ts
import { mkdirSync, statSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, openSetup, post, patch, tmp, DATA, metricsUiOff, fakeRunnerSource, fakeMetricCollector, callTool, events, type Page } from '../../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME } from '../../../playwright.config.ts';
import { caller, specFile, block, line } from '../../../e2e/pipeline/panel-support.ts';
import { inst, TICKETS, WALKED } from './bugport-universe.ts';
import { seedWs, seedDocsGateway, spawned, said, user, finished, reported, usedContext, note, session, tool, toolDone, wideChat, expectChatWide, expectChatHistory, settled, centerCore } from './scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4755 npx playwright test -c scripts/shots/shots.config.ts scripts/shots/docs/showcase-desk-shots.spec.ts');
// The desk squad and login catalog of the docs family (scene.ts): the log scenes' costs and labels read
// from it, and the live writer spawn resolves its coder role from it. Idempotent, so the family run
// that app-docs-shots already seeded and the solo run of this spec see the same server.
if (dir) seedDocsGateway(DATA_HOME, CONFIG_HOME);
// The showcase pngs live in their own committed subfolder (docs/screenshots/showcase/), so every
// capture of this spec lands in <SHOTS_DIR>/showcase/, like the voice spec's own subdir.
const out = (name: string) => { mkdirSync(join(dir!, 'showcase'), { recursive: true }); return join(dir!, 'showcase', name); };
const PID = WALKED.pipeline; // the walked lane of the story: Meridian 4.2 + Loom

// The status bar of every full-page log scene shows the same via line, the plain default login of the
// desk squad (the app family's own assert of its full-page log shots, the twin formation).
const via = (page: Page) => expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');

// The full-page log scenes carry the whole tab strip: no tab may wear the red cross of an error badge (a
// failed job, a failing collector). The strip reads as the desk's tabs, and a leak from an earlier spec on
// the shared server (a collector left failing marks every workspace that inherits it) must fail here, not
// land in the png as a state the story never tells.
const noRedTab = (page: Page) => expect(page.locator('#tabs .pbadge.error')).toHaveCount(0);

// The workspace of the running scene: archived by afterEach, pass or fail, so the shared server's
// tab bar and panel registry never accumulate this spec's workspaces.
let mine: string | undefined;
test.afterEach(async ({ page }) => {
  await page.keyboard.press('Escape'); // close a dialog or menu a failed test left open
  if (mine) { const ws = mine; mine = undefined; await post(page, '/api/workspaces/archive', { ws }).catch(() => {}); }
});

// The batch source of the lane's harness runs, this spec's own name on the shared server (the
// story's harness-runs name belongs to the showcase spec's scenes, and two specs must not recreate
// one folder). A re-creation under the same name rewrites the manifest (a fresh jobs dir in every
// copy, so a new hash), so a source or collector approves only what is not approved at its current
// hash, never twice: a not-approved one approves, a changed one re-approves, an approved one stays.
const laneRuns = () => fakeRunnerSource({ label: 'Lane harness watch', description: 'The due harness runs of the walked lane, one row per run, polled in one batch.', pollS: 1, batch: true, batchPollS: 1, args: ['{ids}'] }, undefined, 'lane-harness-watch');
const approveSrc = async (page: Page, s: ReturnType<typeof fakeRunnerSource>) => {
  const p = await s.info(page);
  if (p && (p.status === 'not-approved' || p.status === 'changed')) expect((await post(page, '/api/runner-sources/approve', { name: s.name, hash: p.hash })).ok()).toBe(true);
};
const approveColl = async (page: Page, c: ReturnType<typeof fakeMetricCollector>) => {
  const p = await c.info(page);
  if (p && p.status !== 'approved') expect((await post(page, '/api/metric-collectors/approve', { name: c.name, hash: p.hash })).ok()).toBe(true);
};

// The lane spec of the story, the same shape bugport-universe's laneMidRunEvents seeds for the
// restored scenes: submit, wait and grade, three steps and no chat per instance, the escalation
// rules that split money questions from infra hiccups, and the pool autoscale on the two action
// rows. The commands stand in for the story's bugport-submit and bugport-grade: an instance before
// the escalation moment (its four-digit number under 0334) submits clean, hands its harness run id
// to the wait and grades verified; the instances of the moment sit at their submit scripts. The
// SPEC tab shows no command text, so the pngs read the story's own steps, routes and config.
const laneYaml = () => {
  const items = join(tmp('lane-items'), 'items.jsonl'); // the 500 frozen instances, the universe's own order
  writeFileSync(items, `${TICKETS.map((t) => JSON.stringify(t)).join('\n')}\n`);
  return `pipeline: ${PID}\nversion: 2\ndescription: "Bugport lane Meridian 4.2 + Loom: one full pass over the 500 frozen instances, submit every instance, wait on its harness run, grade the verifier rewards."\nsource: {kind: list, file: ${items}}\ngoal: {done: all}\npool: 4\narbiter: false\nescalate: {to: arbiter, rules: [{signature: rate-limit, to: user}, {signature: 'oom-*', to: 'step:submit'}], same_failure: 3, open_escalations: 2}\nstart: submit\nsteps:\n  submit:\n    kind: script\n    workdir: none\n    command: [node, -e, "const n = Number(process.argv[1].slice(-4)); if (n >= 334) setTimeout(() => {}, 900000); else { console.log('REF: pb-' + (8800 + n)); console.log('VERDICT: verified'); }", '{{item.id}}']\n    max_attempts: 3\n    on_exhausted: escalate\n    on: {verified: wait, '12': wait, else: escalate}\n  wait:\n    kind: watch\n    status_source: lane-harness-watch\n    on: {verified: grade, failed: grade}\n  grade:\n    kind: script\n    workdir: none\n    command: [node, -e, "console.log('VERDICT: verified')"]\n    on: {verified: done, failed: done, else: escalate}\npool_autoscale: {metrics: [{name: harness-pods, actionRow: action}, {name: inference-health, actionRow: action}], every: 300, min: 4, max: 12, on_grow: 1, on_shrink: 1}\n`;
};

// The density check of a RUNS-tab capture, the ops family's own guard: the fullest Title cell (1fr of
// the 240px 190px 1fr max-content grid) must reach near its track's right edge, else the dialog is
// wider than its content and the png shows a dead band. A clipped title lands past the cell edge
// and reads as filled.
const density = async (d: import('@playwright/test').Locator) => {
  await expect.poll(() => d.locator('.pl-scroll').evaluate((el) => {
    const cells = [...el.querySelectorAll<HTMLElement>('.pl-trow > .pl-ttitle')];
    const t = (c: HTMLElement) => {
      const r = c.getBoundingClientRect();
      const rng = document.createRange();
      rng.selectNodeContents(c);
      return r.right - rng.getBoundingClientRect().right;
    };
    return cells.length ? Math.min(...cells.map(t)) : -1; // the fullest row defines the fill
  }), { timeout: 10_000 }).toBeLessThanOrEqual(40);
};

// A spec in the workspace catalog: only catalog specs can start by name and show in the dialog's
// Start a pipeline section.
const catalogSpec = (ws: string, name: string, id: string, title: string) => {
  const d = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `${name}.yaml`), `pipeline: ${name}\nversion: 2\nsource: {kind: list, items: [{id: ${id}, title: "${title}"}]}\ngoal: {done: all}\npool: 1\nstart: run\nsteps:\n  run:\n    agent: {name: runner, role: coder}\n    workdir: none\n    prompt: say working on {{item.id}}\n    on: {verified: done, failed: escalate}\n`);
};

// pipelines-dialog.png: the Pipelines dialog of the walked lane at the escalation moment of the
// story, fourteen hours in: 333 instances graded, four at their submit scripts, and the money
// question of the matrix waiting in the Needs you block, the rate-limited submit of instance 0338
// routed to the user by the spec's first rule. The graded stretch flows on its own, the way the
// lane runs (submit hands the harness run id, the watch reads the answered row, the grade lands the
// verdict), so the ledger reads one moment of a real run, never a hand-built list.
test('pipelines-dialog.png: the rail with the lane and its catalog, the needs-you block of the rate-limited submit, the queue @docs', async ({ page }) => {
  test.setTimeout(360_000);
  const name = 'Bugport ledger', ws = await createWs(page, name);
  mine = ws;
  // the desk's catalog: the lane's side specs, one of them broken the way a half-written spec is
  catalogSpec(ws, 'stuck-instances', 'BOARD-31', 'Round up the stuck instances of the ticket board');
  catalogSpec(ws, 'graded-recount', 'GRADE-12', 'Recount the graded rows after the board sync');
  catalogSpec(ws, 'nightly-smoke', 'SMOKE-4', 'Smoke the nightly benchmark run before the digest');
  catalogSpec(ws, 'repo-weights', 'WEIGHT-7', 'Weigh the per-repo pass rates of the walked lane');
  writeFileSync(join(DATA, 'workspaces', ws, 'pipelines', 'flaky-recount.yaml'), `pipeline: flaky-recount\nversion: 2\nsource: {kind: list, items: [{id: FLAKY-3, title: "Recount the flaky tests of the lane"}]}\ngoal: {done: all}\nstart: nope\nsteps:\n  a:\n    agent: {name: x, role: coder}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n`);
  // the graded stretch of the lane: every answered harness run already on the batch source, so the
  // cascade needs no chat turn
  const runs = laneRuns();
  await approveSrc(page, runs);
  for (let n = 1; n <= 333; n++) runs.set(`pb-${8800 + n}`, { state: 'done', label: TICKETS[n - 1].title });
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile(PID, laneYaml()) })).toContain(`started ${PID}`);
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // pool 4: the first four instances at their submit scripts
  // the graded stretch flows on its own until exactly the escalation moment holds: 333 done, the
  // four instances of the moment at their submit scripts, 0338 still queued behind them
  await expect.poll(async () => (await rows.locator('.pn-sum .chip').allTextContents()).join('|'), { timeout: 300_000 }).toBe('4 running|163 queued|333 done|500 total');
  // the pool's width at the moment: the four at their scripts and the question make five, the way
  // the escalation dialog of the story shows them
  expect((await post(page, `/api/pipelines/${PID}/pool`, { ws, value: 5 })).ok()).toBe(true);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 }); // instance 0338 joined the submit scripts
  // the money question: the benchmark gateway refused the submit with HTTP 429, the signature names
  // the class, the spec's first rule routes it to the user and nobody else
  expect(await call('pipeline_advance', { pipeline: PID, item: inst(338), verdict: 'failed', signature: 'rate-limit' })).toContain('escalated');
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['1 needs you', '4 running', '162 queued', '333 done', '500 total'], { timeout: 30_000 });
  await expect(line(page, PID, inst(338))).toHaveAttribute('data-state', 'escalated'); // the question holds its slot
  // the dialog: the rail with the running lane and the catalog, the ledger of the run
  await page.setViewportSize({ width: 1440, height: 1080 }); // the wide dialog holds the needs-you block, the running rows and the queue's head rows whole
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  const rail = d.locator('.md-list');
  const runRow = rail.locator(`.md-row[data-name="${PID}"]`);
  await expect(runRow.locator('.chip')).toHaveText(['Running', '1 need you']);
  for (const n of ['stuck-instances', 'graded-recount', 'nightly-smoke', 'repo-weights']) await expect(rail.locator(`.md-row[data-name="${n}"]`)).toBeVisible(); // a lived-in catalog fills the rail
  const bad = rail.locator('.md-row[data-name="flaky-recount"]');
  await expect(bad.locator('.chip')).toHaveText('Invalid'); // the broken spec sorts last and cannot start
  await runRow.click();
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running');
  await expect(d.locator('.pl-vtab')).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  await expect(d.locator('.pl-tab').first()).toContainText('All'); // the step tabs, the current one dotted
  await expect(d.locator('.pl-tab .dot')).toHaveCount(1);
  // the Needs you block with its five answers: the rate-limited submit routed to the user
  const need = d.locator('.esc-item', { hasText: inst(338) });
  await expect(need).toContainText(TICKETS[337].title); // the instance's own title, the universe's text
  await expect(need.locator('.esc-why')).toHaveText('step submit verdict failed: no transition'); // the step's own route, the server's own words
  await expect(need.locator('.esc-who')).toHaveText('Waiting for you'); // the rule routed the money question to the payer
  await expect(need.locator('.ans .btn')).toHaveText(['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun']);
  // the running rows: the four instances of the moment at their submit scripts, live times ticking
  await expect(d.locator('.pl-sec-t', { hasText: 'Running' })).toHaveText('Running 4');
  for (const n of [334, 335, 336, 337] as const) {
    const row = d.locator(`.pl-trow.run[data-item="${inst(n)}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator('.pl-tstep')).toHaveText('submit');
    await expect(row.locator('.pl-ttime')).toHaveText(/^running \d+[sm]$/);
  }
  await expect(d.locator('.pl-trow.run').first().locator('.pl-ttitle')).toContainText(TICKETS[333].title); // a real title, never a dash
  // the queue under them: the rest of the frozen list, its head rows and its count
  await expect(d.locator('.pl-sec-t', { hasText: 'Queued' })).toHaveText('Queued 162');
  await d.getByRole('button', { name: `Unfold the Queued section of pipeline ${PID}` }).click();
  const q = d.locator('.pl-trow.q');
  await expect(q).toHaveCount(6); // the queue's head rows, the rest behind "and N more"
  await expect(q.first().locator('.pl-tid')).toHaveAttribute('title', inst(339));
  await expect(q.first().locator('.pl-ttitle')).toContainText(TICKETS[338].title); // the queue rows read like item rows
  await expect(d.locator('.pl-more')).toHaveText('and 156 more');
  await expect(d.locator('.pl-sec-t', { hasText: 'Done' })).toHaveText('Done 333'); // the graded ledger, folded
  await density(d); // the runs table fills its Title track: no dead band in the png
  await page.mouse.move(1, 1);
  await d.screenshot({ path: out('pipelines-dialog.png') });
});

// pipelines-spec-tab.png: the read-only SPEC tab of the lane, the running snapshot of the spec the
// doc quotes: one block per flow step in the walk order from start (the submit script step with its
// exit-code routes, the wait watch, the grade script), then the pool autoscale config with the
// "overridden" markers of two workspace overrides that name the spec values they replace. The four
// instances of the fresh start sit at their watched harness runs, so the head band reads a live lane.
test('pipelines-spec-tab.png: the flow steps with the script step exit-code routes, the autoscale config with its overridden markers @docs', async ({ page }) => {
  test.setTimeout(150_000);
  const runs = laneRuns();
  await approveSrc(page, runs);
  const name = 'Lane spec view', ws = await createWs(page, name);
  mine = ws;
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile(PID, laneYaml()) })).toContain(`started ${PID}`);
  // two workspace overrides that differ from the spec: their markers name the spec values on the SPEC tab
  expect((await post(page, `/api/pipelines/${PID}/manage`, { ws, every: 120, min: 5 })).ok()).toBe(true);
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // the fresh start's four instances at their watched harness runs
  await page.setViewportSize({ width: 1860, height: 900 }); // the wide dialog hugs the read-only pane
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'SPEC' }).click();
  const sv = d.locator('.pl-spec');
  await expect(sv.locator('.pl-spec-n')).toHaveText(['submit', 'wait', 'grade']); // the walk order from start
  await expect(sv.locator('.pl-spec-k')).toHaveText(['script', 'watch', 'script']); // the script step reads as one
  await expect(sv.locator('.pl-spec-step').nth(0).locator('.pl-spec-t')).toHaveText(['on 12 -> wait', 'on verified -> wait', 'on else -> escalate', 'exhausted -> escalate']); // the exit-code routes and the exhausted route of the submit step: the digit key reads first, the server keeps the on map's own order
  await expect(sv.locator('.pl-spec-step').nth(1).locator('.pl-spec-t')).toHaveText(['on verified -> grade', 'on failed -> grade', 'exhausted -> escalate']); // both verdicts of the run move on to the grade, and the exhausted route the schema defaults in
  await expect(sv.locator('.pl-spec-step').nth(2).locator('.pl-spec-t')).toHaveText(['on verified -> done', 'on failed -> done', 'on else -> escalate', 'exhausted -> escalate']); // both grades land as done, only a crash escalates
  const cfg = sv.locator('.pl-spec-auto');
  await expect(cfg.locator('.pl-spec-cl')).toHaveText(['tick every', 'min', 'max', 'on grow', 'on shrink', 'metric targets']);
  await expect(cfg.locator('.pl-spec-cfg > .pl-spec-cv')).toHaveText(['120 s', '5', '12', '+1', '-1', 'harness-pods row action']); // the effective values, the two overrides in force (the second target's own line stays out: it is not a field row)
  await expect(cfg.locator('.pl-spec-ov')).toHaveText(['overridden (spec value 300 s)', 'overridden (spec value 4)']); // the two markers, the rest matches the spec
  await expect(sv.locator('.pl-spec-m')).toHaveText(['inference-health row action']); // the second target on its own line
  await expect(d.locator('.md-detail > :not(.pl-head) button:not(.pl-vtab), .md-detail > :not(.pl-head) input, .md-detail > :not(.pl-head) select')).toHaveCount(0); // read-only: no control anywhere but the head band's action
  await page.mouse.move(1, 1);
  // the dialog redraws on its 2 s refetch and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try { await d.locator('.md-detail').screenshot({ path: out('pipelines-spec-tab.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
});

// pipeline-autoscale.png: the MANAGE tab of the lane-side CI pipeline the doc tells beside the lane,
// the smaller one whose pool ticks on its own pair of targets, a CI health verdict and a
// queue-depth action row, both live in the metric targets section. The pool line owns the shot: the
// state chip, Pool: auto, the stepper, the pressed Auto toggle and the limits text with the spec
// range and the server's hard cap above it.
test('pipeline-autoscale.png: the pool line, the pressed Auto toggle, the limits text, the pair of live targets @docs', async ({ page }) => {
  test.setTimeout(150_000);
  // the pair the doc names, with the row ids the autoscale reads: a CI health verdict and a
  // queue-depth action row, each printing the word grow, hold or shrink
  const ci = fakeMetricCollector({ label: 'CI health', description: 'The CI cluster the replay pool taps: verdict, flaky suites and token pace, one sample per poll.', pollS: 5, timeoutS: 15 }, undefined, 'ci-health', 'CI_HEALTH_URL');
  const depth = fakeMetricCollector({ label: 'CI queue depth', description: 'The replay queue of the CI pool: pool action, waiting and running replays, one sample per poll.', pollS: 5, timeoutS: 15 }, undefined, 'ci-queue-depth', 'CI_QUEUE_DEPTH_URL');
  await approveColl(page, ci);
  await approveColl(page, depth);
  const name = 'CI pool watch', ws = await createWs(page, name);
  mine = ws;
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [ci.name, depth.name] })).ok()).toBe(true);
  ci.set([
    { id: 'ci-verdict', label: 'CI verdict', value: 'hold' },
    { id: 'flaky', label: 'Flaky suites', value: 2 },
  ]);
  depth.set([
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'waiting', label: 'Waiting replays', value: 6 },
    { id: 'running', label: 'Running replays', value: 4 },
  ]);
  await open(page, name);
  const call = caller(page, ws);
  const REPLAY = (id: string, title: string) => `{id: ${id}, title: "${title}"}`;
  const spec = `pipeline: ci-replay-queue\nversion: 2\nsource: {kind: list, items: [${REPLAY('CI-914', 'Replay the evening checkout flow')}, ${REPLAY('CI-921', 'Watch the queue depth under load')}, ${REPLAY('CI-933', 'Scale the workers with the traffic')}, ${REPLAY('CI-947', 'Collect the replay timings')}, ${REPLAY('CI-958', 'Replay the midnight batch run')}, ${REPLAY('CI-963', 'Soak the cache tier after the replay')}, ${REPLAY('CI-971', 'Profile the two slow endpoints')}, ${REPLAY('CI-982', 'Shadow the payment flows')}]}\ngoal: {done: all}\npool: 4\npool_autoscale: {metrics: [{name: ci-health, actionRow: ci-verdict}, {name: ci-queue-depth, actionRow: action}], every: 300, min: 4, max: 8}\nstart: replay\nsteps:\n  replay:\n    agent: {name: replayer, role: coder}\n    workdir: none\n    prompt: sleep 60000\n    on: {verified: done, failed: escalate}\n`;
  expect(await call('pipeline_start', { spec: specFile('ci-replay-queue', spec) })).toContain('started ci-replay-queue');
  const rows = block(page, 'ci-replay-queue');
  await expect(rows.locator('li.pi')).toHaveCount(4, { timeout: 30_000 }); // pool 4: the first four replays at the replayer
  await page.setViewportSize({ width: 1860, height: 760 }); // the dialog hugs its content: no half-empty pane
  await rows.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const d = page.locator('#pipelinesDlg');
  await expect(d).toBeVisible();
  await expect(d.locator('.md-detail > .pl-head .chip')).toHaveText('Running'); // the state chip
  await expect(d.locator('.pl-vtab')).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click(); // the pool line sits on the MANAGE tab
  const poolTxt = d.locator('.pl-pool-t');
  await expect(poolTxt).toHaveText('Pool: auto'); // autoscale owns the pool
  const autoBtn = d.getByRole('button', { name: 'Hand the pool of pipeline ci-replay-queue back to autoscale' });
  await expect(autoBtn).toHaveAttribute('aria-pressed', 'true'); // the pressed Auto toggle
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('4'); // the stepper: the pool's own number
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 4 to 8, max 50'); // the spec range; the cap is the server's max pool
  await expect(d.locator('.pl-tgt-name')).toHaveText(['ci-health', 'ci-queue-depth']); // the pair of targets the doc names
  await expect(d.locator('.pl-tgt-id')).toHaveText(['ci-verdict', 'action']); // the row ids the autoscale reads, id for id
  await expect(d.locator('.pl-tgt-row .chip')).toHaveText(['hold', 'hold'], { timeout: 30_000 }); // both action rows live, the word the tick reads
  await page.mouse.move(1, 1);
  // the dialog redraws on its 2 s refetch and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try { await d.locator('.md-detail').screenshot({ path: out('pipeline-autoscale.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
});

// agent.png: the log of the lane's rerun lead, the showcase twin of the app family's audit-lead shot. The
// mid-run hour of the oom chapter: the healed rerun of cms-platform__cms-platform-0214 went back through
// the gate and the lead checks it with two helpers, a verdict reader on the submit log and a board checker
// on the stuck rows. The pane holds the log the way a lived-in desk keeps it: the task as its first line
// (the routed spawn prompt), the messages to and from the helpers, the board note that carries the lesson
// of the heal, and the done cost.
test('agent.png: the rerun lead\'s log with its task, the helper reports, a board note and the cost @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'Rerun grading', ws = await seedWs(page, name, [
    user('The healed rerun of cms-platform__cms-platform-0214 goes back through the gate. Check its new harness run and the stuck board rows before the next digest.'),
    said('arbiter', 'On it. A rerun lead takes the check: a verdict reader on the submit log, a board checker on the stuck rows.'),
    reported('arbiter', '', 0.04),
    spawned('rerun-lead', 'Check the healed rerun of cms-platform__cms-platform-0214 and the stuck board rows of the lane', { lead: true, text: 'The rerun verified clean and the stuck rows drained with the board sync' }),
    { type: 'routed', from: 'arbiter', to: 'rerun-lead', text: 'Check the healed rerun of cms-platform__cms-platform-0214 and the stuck board rows of the lane' },
    spawned('verdict-reader', 'Read the submit log of the healed rerun', { parent: 'rerun-lead', text: 'The rerun ends verified on run pb-9045' }),
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Read the submit log of the healed rerun: the exit codes, the ref line, anything the oom left behind.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'The first run died at the patch step on the node memory limit, exit 137, signature oom-evicted.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'That matches the grade. Now the second run, the one the heal rule bought.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'The rerun ends verified on the second attempt: REF: pb-9045, exit 0, no retries spent.' },
    said('rerun-lead', 'pb-9045 verified clean, the oom never came back. The heal rule did its job, attempts reset and all.'),
    spawned('board-checker', 'Count the stuck rows of the ticket board', { parent: 'rerun-lead', text: 'Three stuck rows at the mid-run hour, two over the hour' }),
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'Count the stuck rows of the ticket board and their ages, the sync lag included.' },
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: `Three stuck rows: ${inst(199)}, ${inst(201)} and ${inst(202)}, two over the hour, the sync lag 75 minutes and falling.` },
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'Did the rows the last resync chased still sit there, or did it clear them too?' },
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: 'The resync cleared its rows. The three young ones remain, all mid-flight instances, none lost.' },
    said('rerun-lead', 'The stuck rows are young and the sync drains them: no escalation, the watch keeps its course.'),
    { type: 'routed', from: 'arbiter', to: 'rerun-lead', text: 'While the checks run: the digest wants the graded counts by repo, the flat total stays in the chips.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Pull the graded counts of cms-platform from the lane ledger, the digest wants them by repo.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'cms-platform holds 43 graded of its 92 at the hour: 31 verified, 7 partial, 5 failed.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Cross-check the failures against the oom and the reload, the digest names its causes.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'Two died at the cluster reload, one is the healed rerun that came back clean. No new causes.' },
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'Same pass for the digest: the open, graded and reopened counts of the board.' },
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: 'Open 287, graded 213, reopened 3 at the hour: the same counts the digest line carries.' },
    said('rerun-lead', 'The digest reads from the ledger then, no recount needed: the counts agree from both ends.'),
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'Keep the stuck watch open until the sync lag drops under an hour, then close your check.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Last check: the retry budget of the healed instance, the attempts the reset gave it.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'Attempts sit at 1 of 3 after the heal: the oom never counted, the budget is whole again.' },
    said('rerun-lead', 'The heal rule keeps its promise: the instance pays for its own mistakes only once.'),
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'One more pass: does the grade of pb-9045 read the full reward set or the reduced one?' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'Full set: 18 of 18 repo tests paid, the same rewards the first attempt was chasing.' },
    { type: 'routed', from: 'arbiter', to: 'rerun-lead', text: 'The digest also wants the lane pass so far next to the ceiling, one line, no table.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Compute the lane pass so far: verified over graded, the ceiling stays out of it.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: '131 verified of the 213 graded at the hour: 61.5 percent so far, the freshest stretch the strongest.' },
    said('rerun-lead', 'The lane pass reads 61.5 percent at the hour, on pace with the close the payer was promised.'),
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'One more board pass: does the reopened count hide a grade that flipped twice?' },
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: 'All three reopened rows flipped once and the second grade held on every one. No double counting.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Anything else the reload touched that the digest should name beyond the lost run?' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'Only the one lost run at the reload, pb-9013. The rest of the stretch graded clean through it.' },
    { type: 'routed', from: 'arbiter', to: 'rerun-lead', text: 'Close the check when the sync lag crosses under the hour, the digest carries the rest.' },
    { type: 'routed', from: 'rerun-lead', to: 'board-checker', text: 'Then the board watch closes with the digest, the stuck rows ride the sync.' },
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: 'Watch closed: the lag sits under the hour on the last poll, the stuck rows drain on their own.' },
    said('rerun-lead', 'The check closes clean: rerun verified, board drained, counts agree. Nothing for the payer.'),
    { type: 'routed', from: 'arbiter', to: 'rerun-lead', text: 'The digest line closes the hour. Fold your check into it and rest.' },
    { type: 'routed', from: 'rerun-lead', to: 'verdict-reader', text: 'Then the reader rests too: a clean hour, a clean close.' },
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: 'The per-repo table and the lane pass line read back consistent, no drift between them.' },
    said('rerun-lead', 'Folded. The rerun check rests, the board watch rides the sync, the lane rolls on.'),
    note('rerun-lead', ['board-checker'], 'A healed rerun resets its attempts: the oom class never counts against the instance.'),
    { type: 'routed', from: 'verdict-reader', to: 'rerun-lead', text: '[agent verdict-reader finished, status idle]\nThe rerun ends verified on run pb-9045' },
    reported('verdict-reader', 'The rerun ends verified on run pb-9045', 0.06),
    usedContext('verdict-reader'),
    { type: 'routed', from: 'board-checker', to: 'rerun-lead', text: '[agent board-checker finished, status idle]\nThree stuck rows at the mid-run hour, two over the hour' },
    reported('board-checker', 'Three stuck rows at the mid-run hour, two over the hour', 0.05),
    usedContext('board-checker'),
    said('rerun-lead', 'Both checks land: the rerun is clean, the board holds, $0.11 of helper time. The lane rolls on.'),
    finished('rerun-lead', 'The rerun verified clean and the stuck rows drained with the board sync'),
    reported('rerun-lead', 'The rerun verified clean and the stuck rows drained with the board sync', 0.19),
    usedContext('rerun-lead'),
    session('rerun-lead'),
  ]);
  mine = ws;
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await page.evaluate(() => (window as any).select('rerun-lead')); // the same call the Open log menu item makes
  await expectChatHistory(page); // the whole check sits in the pane's history, the scrollbar's thumb shows
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the lead's chat carries COMPACT, no RESET (not the arbiter)
  const pane = page.locator('#log');
  await expect(pane).toContainText('Check the healed rerun of cms-platform__cms-platform-0214 and the stuck board rows'); // the task, the log's first line
  await expect(pane).toContainText('⇒ verdict-reader:'); // a message to a helper
  await expect(pane).toContainText('REF: pb-9045'); // a helper's report back
  await expect(pane).toContainText('✎ board #1 → board-checker:'); // the board note with its lesson
  await expect(pane).toContainText('■ done · $0.190'); // the cost, the turn's own done line
  await settled(page);
  await via(page);
  await noRedTab(page);
  await centerCore(page);
  await page.screenshot({ path: out('agent.png') });
});

// agent-tools.png: the tool lines of the rerun grader's log, the showcase twin of the app family's
// flaky-test digger. The two calls the story names, bugport-submit and bugport-grade, each with its wall
// time on the line: the dur span a tool_done rewrites in place, the point of the shot, so the assertions
// pin every label before the capture. The lines sit behind the VIEW menu's "Tool calls" filter, off by
// default: the test ticks it the way a user does.
test('agent-tools.png: the bugport-submit and bugport-grade calls of the grader, every wall-time label on its line @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'Healed rerun', ws = await seedWs(page, name, [
    user('The grade of the healed rerun looked thin. Resubmit cms-platform__cms-platform-0214 and grade its rewards again.'),
    said('arbiter', 'On it. A rerun grader resubmits the instance and grades the fresh run.'),
    reported('arbiter', '', 0.03),
    spawned('rerun-grader', 'Resubmit the healed rerun of cms-platform__cms-platform-0214 and grade its verifier rewards', { text: 'The rerun graded verified on run pb-9045' }),
    { type: 'routed', from: 'arbiter', to: 'rerun-grader', text: 'Resubmit the healed rerun of cms-platform__cms-platform-0214 and grade its verifier rewards' },
    said('rerun-grader', 'Resubmitting the healed instance first, the gateway took it clean.'),
    tool('rerun-grader', 'bugport-submit', { instance: inst(214) }, 'toolu_sub_1'),
    toolDone('rerun-grader', 'toolu_sub_1', 12600),
    said('rerun-grader', 'REF: pb-9045. The rerun is on the harness, grading its verifier rewards now.'),
    tool('rerun-grader', 'bugport-grade', { instance: inst(214), ref: 'pb-9045' }, 'toolu_grade_1'),
    toolDone('rerun-grader', 'toolu_grade_1', 18400),
    said('rerun-grader', 'VERDICT: verified. The rewards read full: 18 of 18 repo tests paid.'),
    finished('rerun-grader', 'The rerun graded verified on run pb-9045'),
    reported('rerun-grader', 'The rerun graded verified on run pb-9045', 0.18),
    session('rerun-grader'),
  ]);
  mine = ws;
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, like agent.png
  await page.evaluate(() => (window as any).select('rerun-grader')); // the grader's own log, where its tool lines live
  await page.locator('#pview').click();
  await page.locator('#viewMenu label').filter({ hasText: 'Tool calls' }).locator('input').check();
  await page.locator('#pview').click();
  const pane = page.locator('#log');
  await expect(pane.locator('.tool')).toHaveCount(2);
  await expect(pane.locator('.tool').nth(0)).toContainText(`→ bugport-submit {"instance":"${inst(214)}"}`);
  await expect(pane.locator('.tool').nth(1)).toContainText(`→ bugport-grade {"instance":"${inst(214)}","ref":"pb-9045"}`);
  await expect(pane.locator('.tool').nth(0).locator('.dur')).toHaveText(' · 12.6 s'); // the wall time of the submit
  await expect(pane.locator('.tool').nth(1).locator('.dur')).toHaveText(' · 18.4 s'); // the wall time of the grade
  // every tool line sits inside the pane's visible window, so the capture cannot crop the labels out.
  // One evaluate reads the pane and its lines together: a rebuild that swaps the log nodes between two
  // separate measurements would answer a stale pair, so the whole check rides one poll round.
  await expect.poll(async () => pane.evaluate((el) => {
    const box = el.getBoundingClientRect(), rows = [...el.querySelectorAll('.tool')].map((t) => t.getBoundingClientRect());
    return rows.length === 2 && rows.every((r) => r.y >= box.y - 1 && r.y + r.height <= box.y + box.height + 1);
  }), { timeout: 15_000 }).toBe(true);
  await settled(page);
  await via(page);
  await noRedTab(page);
  await centerCore(page);
  await page.screenshot({ path: out('agent-tools.png') });
});

// context-compact.png: the coordinating chat of the lane past its soft bound, the showcase twin of the ops
// family's context watch. The amber ctx figure in the header with the COMPACT and RESET slots beside it,
// over the mid-run talk that filled the record. The whole pane is the subject: a strip of the input alone
// says nothing about the context record.
test('context-compact.png: the amber context figure of the lane\'s coordinating chat past its soft bound @docs', async ({ page }) => {
  test.setTimeout(90_000);
  const name = 'Lane context', ws = await seedWs(page, name, [
    user('Where does the lane stand at the mid-run hour?'),
    said('arbiter', '213 of the 500 done, the pool held at 5 on the cluster row all morning. The healed rerun sits at pb-9045.'),
    reported('arbiter', '', 0.12),
    user('Is the coordinating chat getting heavy?'),
    said('arbiter', 'Past the soft bound already: the verdicts and counts of the morning fill the trail, the cap still has room. COMPACT folds it at the next calm moment.'),
    user('What does a reset cost you?'),
    said('arbiter', 'A short summary and the agent list: the lane state lives in the events and the notes, not in my window.'),
    user('Anything you need from me before it folds?'),
    said('arbiter', 'Nothing: a money question is the only thing that needs a payer, and the gateway answered every submit so far.'),
    { type: 'context', agentId: 'arbiter', tokens: 62_000, max: 200_000, window: 100_000, soft: 20_000, cap: 90_000 },
    session('arbiter'),
  ]);
  mine = ws;
  await open(page, name);
  const meta = page.locator('#pmeta');
  await expect(meta).toContainText('ctx 62k/90k/100k (62%)'); // the figure the caption quotes: current, cap, window, the share
  await expect(meta).toHaveClass(/\bfull\b/); // over the soft bound: the figure turns amber
  await expect(page.locator('#pcompact')).toBeVisible(); // the COMPACT slot of the header
  await expect(page.locator('#preset')).toBeVisible(); // the RESET slot of the header
  await page.mouse.move(1, 1);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The pane the way a user keeps it on a desk (the 440px default is a phone-width strip): the header's
  // meta line with the amber ctx figure fits whole, and the composer keeps its full placeholder.
  // setPanel is the user's own grip drag, so a later resize re-applies this box instead of stomping the
  // width back to the default.
  await expect.poll(() => page.evaluate(() => { (window as any).setPanel({ ...(window as any).panelBox, w: 860 }); return Math.abs(document.querySelector<HTMLElement>('#panel')!.getBoundingClientRect().width - 860); })).toBeLessThan(2);
  await expect.poll(() => page.evaluate(() => { const m = document.getElementById('pmeta')!; return m.scrollWidth <= m.clientWidth; })).toBe(true); // the ctx figure is in frame, not ellipsized away
  expect(await page.evaluate(() => document.getElementById('dinput')!.clientWidth)).toBeGreaterThan(500); // the placeholder reads whole
  await expect(page.locator('#log')).toContainText('Past the soft bound'); // the mid-run talk the record holds
  const pane = page.locator('#panel');
  expect((await pane.boundingBox())!.height).toBeGreaterThan(600); // the whole chat pane, not a strip of it
  await pane.screenshot({ path: out('context-compact.png') });
});

// approve.png: the Questions dialog on a desk writer's shell command, the showcase twin of the misc
// family's permission ask. A permission pane only exists as live server memory, so this one scene drives a
// real turn: the arbiter spawns the writer through the spawn tool, and the writer's session asks for its
// Bash call, the resubmit of the rate-limited instance the story later answers with one hand. The
// arbiter's own chat holds the spawn script, out of the frame: the capture is the dialog alone.
test('approve.png: the Questions dialog on the writer\'s shell command, ALLOW and DENY in the pane @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const name = 'Submit writer', ws = await createWs(page, name);
  mine = ws;
  await open(page, name);
  await callTool(page, ws, 'spawn_agent', { name: 'submit-writer', role: 'coder', task: `The rate limit cleared. Resubmit ${inst(338)} through the benchmark gateway and report the new run id.\nperm Bash {"command":"bugport-submit ${inst(338)}"}` });
  await expect.poll(() => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'submit-writer')).toBeTruthy();
  const writer = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'submit-writer')!.agent.id as string;
  const dlg = page.locator('#askDlg');
  await expect(dlg).toBeVisible({ timeout: 30_000 }); // the writer's ask opens the dialog by itself
  const pane = page.locator('#askPanes .ask-pane:not([hidden])');
  await expect(pane.locator('.ask-pt')).toHaveText(`${writer} wants Bash`); // the desk writer, not the arbiter
  await expect(pane.locator('pre')).toContainText(`"command": "bugport-submit ${inst(338)}"`);
  await expect(pane.getByRole('button', { name: 'ALLOW' })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'DENY' })).toBeVisible();
  await expect(page.locator('#askSub')).toHaveText('1 waiting');
  await dlg.screenshot({ path: out('approve.png') });
  await pane.getByRole('button', { name: 'DENY' }).click(); // the writer's turn waits for the answer: never leave it hanging
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === writer)).toBe(true); // the denied turn landed, the writer is free to archive
});

// status-bar.png: the status strip of the Bugport board workspace, the showcase twin of the misc
// family's strip shot: the via line carries the squad and the connection of the open workspace, and
// the health dot beside it turns green on the probe run its own click fires, the way a desk that just
// worked through the plain login reads. The strip is small and flat, so it shoots at 4x like the misc
// family's own rule, and the clip keeps the 4px margin the strip's fixed 16px insets leave on a side.
test.describe(() => {
  test.use({ deviceScaleFactor: 4 });
  test('status-bar.png: the via line with the squad and connection, the health dot green @docs', async ({ page }) => {
    test.setTimeout(90_000);
    const name = 'Bugport board', ws = await createWs(page, name);
    mine = ws;
    await open(page, name);
    await via(page); // the squad and the connection of the story's desk: the plain default login
    const dot = page.locator('#health');
    await expect(dot).toBeVisible();
    await dot.click(); // the probe run paints the dot green, like a workspace that just worked
    await expect(dot).toHaveClass('ok', { timeout: 30_000 });
    const box = (await page.locator('#status').boundingBox())!;
    await page.screenshot({ path: out('status-bar.png'), clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 } });
  });
});

// new-workspace.png: the New workspace form of the + tab, the showcase twin of the misc family's form
// shot: the name, the project folder, the notes folder and the squad picker, its radio list holding
// the desk's Default squad (the file default, preselected) and the story's second squad, the board
// watch the harness board workspace runs on, both on the plain Anthropic login. The squad is created
// through the API behind a guard, so a re-run never adds a second row of the same name.
test('new-workspace.png: the New workspace form, name, project, notes folder, squad picker @docs', async ({ page }) => {
  const store = await (await page.request.get('/api/squads')).json();
  if (!store.squads.some((s: { name: string }) => s.name === 'Board watch'))
    expect((await post(page, '/api/squads/create', {
      name: 'Board watch', costCeilingUsd: 10,
      arbiter: { model: 'claude-sonnet-5-6', effort: 'medium' },
      roles: [
        { id: 'board-watcher', description: 'Reads the harness board rows and their spends.', model: 'claude-haiku-5-5', effort: 'low', base: 'searcher' },
        { id: 'digest-writer', description: 'Writes the board digest of the day from the run rows.', model: 'claude-sonnet-5-6', effort: 'medium', base: 'coder' },
        { id: 'spend-reader', description: 'Reads the run spends against the lane ceilings.', model: 'claude-sonnet-5-6', effort: 'high', base: 'reviewer' },
      ],
      logists: [
        { id: 'git-ops', description: 'Git housekeeping for the board branches.', model: 'claude-haiku-5-5', effort: 'low', scope: 'workspace' },
      ],
    })).ok()).toBe(true);
  await page.goto('/');
  await page.locator('#tabs button', { hasText: '+' }).click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('#wsName')).toBeVisible(); // the name
  await expect(dlg.locator('#wsProject')).toHaveAttribute('placeholder', '/home/you/projects/something'); // the project folder, a generic path
  await expect(dlg.locator('#wsNotes')).toHaveAttribute('placeholder', '/home/you/notes/something'); // the notes folder, the run's durable side
  const rows = dlg.locator('#wsSquads .sp-row');
  await expect(rows).toHaveCount(2); // one line per squad: the desk and the board watch
  await expect(rows.first()).toContainText('Default squad');
  await expect(rows.first().locator('.sp-sub')).toHaveText('Ceiling $50. 6 roles and 3 logists on Anthropic login. Arbiter: claude-sonnet-5-6.'); // the ceiling the story names, in the desk squad's own summary
  await expect(rows.first().locator('input[type="radio"]')).toBeChecked(); // the file default is preselected
  await expect(rows.nth(1)).toContainText('Board watch');
  await expect(rows.nth(1).locator('.sp-sub')).toHaveText('Ceiling $10. 3 roles and 1 logist on Anthropic login. Arbiter: claude-sonnet-5-6.');
  expect((await rows.first().locator('input[type="radio"]').boundingBox())!.width).toBeLessThan(30); // the radio renders as a small circle
  const dlgBox = await dlg.boundingBox();
  for (const b of ['CREATE', 'CANCEL']) {
    const btn = await dlg.getByRole('button', { name: b }).boundingBox();
    expect(btn!.y + btn!.height).toBeLessThanOrEqual(dlgBox!.y + dlgBox!.height + 1); // the footer buttons fit inside the dialog
  }
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: out('new-workspace.png') });
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// workspace-setup.png: the Panel metrics tab of the Bugport desk's Workspace setup, the showcase twin
// of the misc family's setup shot: the three watch collectors of the lane with their labels and their
// shown counts, ten metrics each the way the doc tells, and the Find a metric search over them. The
// collectors are this spec's own folders on the shared server (the story's own names belong to the
// showcase spec's server), their labels the ones the doc names, their samples the mid-run hour's own
// numbers: the pod budget of 9, the KV share of 62 percent with room for 0 more runs, the 287 open and
// 213 graded of the board. The Runners and Metric collectors tabs show only with an approved source
// and collector, so the scene approves the lane's own batch source and its three collectors first.
test('workspace-setup.png: the Panel metrics tab, the three watch collectors, the search, the shown counts @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const runs = laneRuns();
  await approveSrc(page, runs);
  const pods = fakeMetricCollector({ label: 'Harness pods', description: 'Harness pods of the Bugport lanes: verdict, budget reason, the pod counts, one sample per poll.', pollS: 1, timeoutS: 5 }, undefined, 'lane-harness', 'HARNESS_API_URL');
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 1, timeoutS: 5 }, undefined, 'lane-inference', 'INFERENCE_API_URL');
  const board = fakeMetricCollector({ label: 'Ticket board', description: 'The tracker board of the Bugport lanes: open, graded and stuck instances, one sample per poll.', pollS: 1, timeoutS: 5 }, undefined, 'lane-tickets', 'TRACKER_BOARD_URL');
  await approveColl(page, pods);
  await approveColl(page, cluster);
  await approveColl(page, board);
  pods.set([
    { id: 'verdict', label: 'Verdict', value: 'healthy' },
    { id: 'reason', label: 'Reason', value: 'node budget has room for 9 more harness pods' },
    { id: 'action', label: 'Pool action', value: 'grow' },
    { id: 'pods_running', label: 'Pods running', unit: 'pods', value: 5 },
    { id: 'pods_pending', label: 'Pods pending', unit: 'pods', value: 1 },
    { id: 'pods_queued', label: 'Pods queued', unit: 'pods', value: 1 },
    { id: 'pod_restarts', label: 'Pod restarts', value: 1 },
    { id: 'pods_evicted', label: 'Pods evicted', value: 1 },
    { id: 'node_budget', label: 'Node budget', unit: 'pods', value: 9 },
    { id: 'node_count', label: 'Nodes', value: 15 },
  ]);
  cluster.set([
    { id: 'verdict', label: 'Verdict', value: 'warn' },
    { id: 'reason', label: 'Reason', value: 'KV past the warn line, room for 0 more runs' },
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'grow_budget', label: 'Grow budget', unit: 'runs', value: 0 },
    { id: 'running', label: 'Running', value: 5 },
    { id: 'queued', label: 'Queued', value: 3 },
    { id: 'kv_used', label: 'KV used', unit: '%', value: 62 },
    { id: 'lost_runs', label: 'Lost runs', value: 1 },
    { id: 'itl_p95', label: 'ITL p95', unit: 'ms', value: 46 },
    { id: 'ttft_p95', label: 'TTFT p95', unit: 'ms', value: 310 },
  ]);
  board.set([
    { id: 'verdict', label: 'Verdict', value: 'bad' },
    { id: 'reason', label: 'Reason', value: 'the board sync lost graded rows, the oldest for over an hour' },
    { id: 'open', label: 'Open instances', value: 287 },
    { id: 'graded', label: 'Graded', value: 213 },
    { id: 'failed', label: 'Failed', value: 42 },
    { id: 'reopened', label: 'Reopened', value: 3 },
    { id: 'stuck', label: 'Stuck rows', value: 3 },
    { id: 'stuck_over_1h', label: 'Stuck over 1h', value: 2 },
    { id: 'stuck_over_4h', label: 'Stuck over 4h', value: 1 },
    { id: 'sync_lag_min', label: 'Sync lag', unit: 'min', value: 75 },
  ]);
  const name = 'Bugport desk', ws = await createWs(page, name);
  mine = ws;
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [pods.name, cluster.name, board.name] })).ok()).toBe(true);
  await open(page, name);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSetup(page, ws, 'metrics');
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('#wsSetupSub')).toHaveText(`Workspace ${name}`);
  const tabs = dlg.locator('.ws-tabs .dtab');
  await expect(tabs).toHaveCount(6);
  for (const [i, label] of ['Squad', 'Runners', 'Metric collectors', 'Panel metrics', 'Crons', 'Settings'].entries()) await expect(tabs.nth(i)).toHaveText(label);
  await expect(dlg.getByText('Cost ceiling')).toHaveCount(1); // the Squad tab's head: the squad's ceiling with its per-workspace Override row
  const top = dlg.locator('.mt-top');
  await expect(top.locator('.mt-search')).toBeVisible(); // the Find a metric search
  await expect(top.locator('.mt-graphs')).toBeVisible(); // the graphs-by-default switch
  for (const b of ['Show all', 'Reset defaults', 'Reset order']) await expect(top.getByRole('button', { name: b })).toBeVisible();
  const rows = dlg.locator('.mt-crow');
  await expect(rows).toHaveCount(3, { timeout: 15_000 }); // the left pane: one row per watch collector, in panel order
  for (const [i, label] of ['Harness pods', 'Inference cluster', 'Ticket board'].entries()) await expect(rows.nth(i).locator('.mt-cname')).toHaveText(label);
  for (let i = 0; i < 3; i++) await expect(rows.nth(i).locator('.mt-csub')).toHaveText('10 of 10 shown'); // the shown counts, ten metrics each
  await expect(rows.first().locator('.mt-grip')).toBeVisible(); // the drag handle of the panel order
  const pane = dlg.locator('.mt-rpane');
  await expect(pane.locator('.mt-rname')).toHaveText('Harness pods'); // the right pane: the selected collector, the first row
  await expect(pane.locator('.mt-rhead small')).toHaveText('10 metrics');
  await expect(pane.locator('.mt-mrow')).toHaveCount(10);
  await expect(pane.locator('.mt-mname').first()).toHaveText('Verdict'); // its first metric, the collector's own order
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: out('workspace-setup.png') });
});

// connections-dialog.png: the Connections dialog of the story, the showcase-owned twin of the root
// docs png of the same name: the login row and the story's Benchmark gateway, the seeded registry the
// whole docs family tells (the root png keeps the real registry, and this scene never writes the
// file). The gateway picked: its three model rows, the priced Meridian pair the lanes drive and the
// unpriced air sibling, and the Settings block of the pane, the effort map. No squad member runs on
// the gateway and the row says so: the lanes drive it, the desk never does.
test('connections-dialog.png: the login row, the Benchmark gateway, its model table and the Settings block @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1300 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const d = page.locator('#connections');
  await expect(d).toBeVisible();
  await expect(d.locator('.cd-row.login .cd-name')).toHaveText('Anthropic login'); // the built-in login the desk runs on
  await expect(d.locator('.cd-row:not(.login) .cd-name')).toHaveText(['Benchmark gateway']);
  const row = d.locator('.cd-row:has(.cd-name:text-is("Benchmark gateway"))');
  await expect(row).toContainText('3 models, Claude Code');
  await expect(row).toContainText('Not used by any squad'); // no squad counts a benchmarked model as a member
  await row.click();
  for (const t of ['Identity', 'Endpoint', 'Models', 'Effort map', 'Context prompt']) await expect(d.locator('.se-sec-t', { hasText: t })).toBeVisible();
  await expect(d.getByLabel('Name')).toHaveValue('Benchmark gateway');
  const models = d.locator('.cf-model');
  await expect(models).toHaveCount(3);
  await expect(models.nth(0).getByLabel('Model id')).toHaveValue('meridian-4.2');
  await expect(models.nth(0).getByLabel('Display label')).toHaveValue('Meridian 4.2'); // the walked lane's own model
  await expect(models.nth(1).getByLabel('Model id')).toHaveValue('meridian-3.9');
  await expect(models.nth(1).getByLabel('Display label')).toHaveValue('Meridian 3.9'); // the harness comparison's model
  await expect(models.nth(2).getByLabel('Model id')).toHaveValue('meridian-4.2-air');
  await expect(models.nth(2).getByLabel('Display label')).toHaveValue(''); // the unpriced sibling: an empty label shows the id
  await expect(models.nth(0).getByLabel('Input price, USD per million tokens')).toHaveValue('0.6'); // the priced pair: the harness side's money is counted from these blocks
  await expect(models.nth(0).getByLabel('Output price, USD per million tokens')).toHaveValue('2.2');
  await expect(models.nth(1).getByLabel('Input price, USD per million tokens')).toHaveValue('0.5');
  await expect(models.nth(1).getByLabel('Output price, USD per million tokens')).toHaveValue('1.9');
  await expect(models.nth(2).getByLabel('Input price, USD per million tokens')).toHaveValue(''); // no pricing block: the free class costs $0
  await expect(d.locator('#connDetail .cf-ro').first()).toHaveText('Claude Code'); // the read-only harness
  await expect(d.getByLabel('low sends')).toHaveValue('low'); // the Settings block: the effort map, the words the gateway understands
  await expect(d.getByLabel('medium sends')).toHaveValue('high');
  await expect(d.getByLabel('high sends')).toHaveValue('max');
  await expect(d.locator('#connDetail').getByLabel('System prompt')).toHaveValue(''); // the gateway carries no extra prompt
  await expect(d.locator('#connDetail .se-count')).toHaveText('0 / 4000');
  await expect(d.getByRole('button', { name: 'TEST CONNECTION' })).toHaveCount(1);
  await expect(d.locator('.cd-add')).toBeEnabled(); // a selected connection never disables ADD
  await expect(d.locator('.dlg-foot')).toContainText('DELETE CONNECTION');
  await expect(d.locator('.dlg-foot')).toContainText('SAVE');
  // nothing runs past the right edge, and the dialog's height cap must not cut the form: stretch it
  expect(await d.evaluate((el) => [el, ...el.querySelectorAll('#connDetail, .cf-models')].every((n) => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
  await d.evaluate((el) => { el.style.height = 'fit-content'; el.style.maxHeight = 'none'; });
  expect(await d.evaluate((el) => { const dd = el.querySelector('#connDetail'); return dd!.scrollHeight <= dd!.clientHeight + 1; })).toBe(true);
  await expect(d.getByRole('button', { name: 'ADD MODEL' })).toBeVisible(); // the png carries the whole form
  await page.mouse.move(1, 1);
  await d.screenshot({ path: out('connections-dialog.png') });
});

// squad-edit.png: the edit dialog of the Default squad, the priced desk the showcase tells (the misc
// family's own shot of the same subject, this spec's server telling the same story). The General tab
// whole: the name and the $50 ceiling, the arbiter on the plain Anthropic login at its raw id and the
// product's default effort, the limit rows with their preset chips (the 500 turns chip lit, the $10
// budget on its own lit chip), and the Effective efforts block holding every member.
test('squad-edit.png: the Default squad, the General tab with the arbiter, the ceiling and the limit chips @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const list = page.locator('#squads');
  await expect(list).toBeVisible();
  await list.locator('.sq-row', { hasText: 'Default squad' }).getByRole('button', { name: 'EDIT' }).click();
  const g = page.locator('#squadEdit');
  await expect(g).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('Default squad');
  for (const t of ['General', 'Roles', 'Logists', 'Skills', 'Tools']) await expect(g.getByRole('tab', { name: t })).toBeVisible();
  await expect(g.getByLabel('Squad name')).toHaveValue('Default squad');
  await expect(g.getByLabel('Cost ceiling, USD')).toHaveValue('50'); // the ceiling the story names, five dollars per agent of the squad's ten members
  await expect(g.locator('.se-unit', { hasText: 'USD' }).first()).toBeVisible(); // the ceiling unit tag
  await expect(g.getByLabel('Arbiter connection')).toHaveValue(''); // the plain Anthropic login
  await expect(g.getByLabel('Arbiter model')).toHaveValue('claude-sonnet-5-6'); // the login's raw id, the product's default pair
  await expect(g.getByLabel('Arbiter effort')).toHaveValue('medium'); // the product's own default
  await expect(g.getByLabel('Max turns')).toHaveValue('500');
  await expect(g.getByLabel('Max budget, USD')).toHaveValue('10');
  const turnsRow = g.locator('.se-row', { hasText: 'Max turns' }); // the maxTurns preset chips
  for (const v of ['100', '250', '500', '1000', '2000']) await expect(turnsRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(turnsRow.locator('.pchip.on', { hasText: '500' })).toBeVisible(); // the chip of the current value lights
  const budgetRow = g.locator('.se-row', { hasText: 'Max budget per agent' }); // the maxBudget preset chips
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(budgetRow.locator('.pchip.on', { hasText: '10' })).toBeVisible(); // the session budget the story names, on its own lit chip
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(g.getByRole('button', { name: 'DELETE SQUAD' })).toBeVisible();
  await expect(g.locator('.se-effsum-r')).toHaveCount(10); // the arbiter, six roles and three logists of the desk
  await g.evaluate((el) => { el.style.height = 'fit-content'; el.style.maxHeight = 'none'; }); // the block rides below the fold of the capped frame: stretch it
  await page.mouse.move(1, 1); // the EDIT click parks the pointer on the row: no hover state in the shot
  await g.screenshot({ path: out('squad-edit.png') });
  await g.getByRole('button', { name: 'CANCEL' }).click(); // nothing was edited: no guard
  await expect(g).not.toBeVisible();
});

// open-items.png: the Open items panel of the story's notes desk, the showcase twin of the ops family's
// panel shot: the promises the run tracked the whole way, the you badge first on the promote approval
// the finale leaves waiting, the parked reason on the next matrix, the done lines with their evidence
// and the header counts over them.
test('open-items.png: the you badge, the parked reason, the header counts @docs', async ({ page }) => {
  const name = 'Bugport notes'; // the story's notes desk: a distinct tab on the shared server
  const notes = tmp('bnotes'), ws = await createWs(page, name, { notes });
  mine = ws;
  await metricsUiOff(page, ws); // the shot is about this panel, the Metrics panel takes the dock's room
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${pad(new Date().getDate())}-${pad(new Date().getMonth() + 1)}-${new Date().getFullYear()}`;
  const item = (text: string, o: { you?: boolean; kind?: ' ' | '~' } = {}) => `- [${o.kind ?? ' '}] ${today} ${o.you ? '(you) ' : ''}${text}`;
  const doneItem = (text: string, date: string, check: string) => `- [x] ${text} verified ${date}: ${check}`;
  writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), [
    item('Approve the promoted lane rules in the Questions dialog', { you: true }),
    item('Keep the archived lanes restorable with their reports'),
    item('Run the next matrix only when the payer asks (waiting on user)', { kind: '~' }),
    doneItem('Grade the verifier rewards of the walked lane', '27-12-2026', 'the finale table counts 310 verified'),
    doneItem('Send the matrix report that reads both ways', '28-12-2026', 'the three tables carry the whole matrix'),
  ].join('\n') + '\n');
  await open(page, name);
  const panel = page.locator('#panels section.pn[data-panel="open-items"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.pn-title')).toHaveText('Open items');
  await expect(panel.locator('.pn-sum .chip')).toHaveText(['1 for you', '3 open']); // the warn chip first: the parked line counts as open
  await expect(panel.locator('li.ci')).toHaveCount(5);
  await expect(panel.locator('li.ci').first()).toContainText('Approve the promoted lane rules'); // the you badge sorts first
  await expect(panel.locator('.you')).toHaveCount(1);
  await expect(panel.locator('li.ci', { hasText: 'Run the next matrix' }).locator('.why')).toHaveText('waiting on user'); // the parked reason
  await expect(panel.locator('li.ci').nth(4)).toBeVisible(); // all five rows on screen: the panel keeps its full height
  await page.mouse.move(1, 1);
  await panel.screenshot({ path: out('open-items.png') });
});

// The self-check of the family: every png of this spec exists, is non-trivially sized, and the mapping
// lands in manifest.json next to the pngs, inside the showcase subfolder.
const SHOTS = ['pipelines-dialog.png', 'pipelines-spec-tab.png', 'pipeline-autoscale.png', 'agent.png', 'agent-tools.png', 'context-compact.png', 'approve.png', 'status-bar.png', 'new-workspace.png', 'workspace-setup.png', 'connections-dialog.png', 'squad-edit.png', 'open-items.png'];
test.afterAll(() => {
  if (!dir) return;
  const mf = out('manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const size = statSync(out(s)).size; // a missing png fails the run here
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = out(s);
    console.log(`${s} -> ${out(s)} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
