// The docs screenshots of the showcase story (docs/SHOWCASE.md): desk-launch.png (the workbench of the
// Bugport desk right after the walked lane's launch: the three manifest writers at work on the map
// with their context shares, the launch line and the first verdicts in the chat, the green autoscale
// grow line under them, and the dock's metrics cards with their morning of polled history behind the
// lane's first minutes, two cards of six tiles each, both rows of the panel full, the pods card green
// and the cluster card honest-with-friction, its verdict amber past its KV warn line and its token
// pace red past the 40 ms line, the lane's pipeline panel and the crons of the
// watch above the log), lane-midrun-panel.png (the mid-run pipeline panel of the walked lane: the
// chips counting the whole pass, the pool at 5 under the AUTO tag, the healed rerun with its badge,
// the fleet check columns), eval-metrics.png (the Metrics panel of the walked lane at its mid-run hour:
// the Harness pods, Inference cluster and Ticket board cards, thirty tiles, ten to a card, the green ok
// verdict beside the amber warn and the red bad, the day of history behind every number), crons-panel.png
// (the read-only Crons panel of a watched lane shot wide, every description and prompt line whole in
// its cell, the one-shot that closes the matrix says so in its own line), runners-batch.png (the Runners dialog on the
// harness-runs batch source whose one batch covers every due harness run), jobs-panel.png (the Jobs
// panel of the harness board: the failed run with its error inline, the live runs with their spends,
// the header chips counting them), pipeline-autoscale-panel.png (the cyan AUTO tag beside the stepper
// of the walked lane's pool) and pipeline-autoscale-manual.png (the same pool after a manual change,
// the stepper amber with the Auto button), collectors-dialog.png (the Metric collectors dialog of
// the lane's watch: the Harness pods collector selected with its healthy strip and the sparkline of
// its day of history, the Inference cluster and Ticket board rows beside it, the failing Verifier
// status row with its 503), collectors-dependents.png (the review pane of an update proposal of the
// Inference cluster collector, one of the two the walked lane's pool ticks on: the cyan pipeline
// chip, the muted pipeline names line under the head, the amber warning bar) and watch-desk.png (the
// watch desk of the lane at its mid-run hour: three pins of the daily asks on the orbit, the lane
// panel and the crons grown in the dock, the Status pin's turn answered in the chat with the green
// autoscale episode, its grow, hold and shrink lines inside the visible window), escalation-eval.png (the
// escalation dialog of the rate-limited submit of instance 0338: the cause, the graded ledger, the run
// spend, the attempt and the last log line, routed to the user by the spec's rule), docs-dialog-report.png
// (the Docs dialog with the matrix report open - the model table and the harness table of the
// model+harness pairs - and the summary still unread behind its dot) and memory-promote.png (the
// global promote of the run's durable rules waiting for approval). The scenes agree on one number
// universe with the panels spec (bugport-universe.ts): 500 frozen instances over five repos, benchmark
// instance ids, the eight model+harness lanes of the matrix, the nine live and recent harness runs,
// verdict counts and spends that every shot and every paragraph of the doc quote the same way. Same
// rules as the rest of the docs family: DOM asserts before every shot, generic readable fixtures, the
// self-check at the end. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4754 npm run shots:docs docs/showcase-docs-shots.spec.ts
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, expect, open, post, patch, DATA, callTool, createWs, tmp, fakeRunnerSource, fakeMetricCollector, watchRunners, jobRow, metricsUiOn, metricsCleanup, archivePolling, type Page } from '../../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME } from '../../../playwright.config.ts';
import { block, line } from '../../../e2e/pipeline/panel-support.ts';
import { setHidden } from '../../../e2e/panels/columns-support.ts';
import { seedWs, seedDocsGateway, user, said, reported, spawned, finished, session, settled, centerCore, wideChat, expectChatWide, expectChatHistory, growZones, draftFolder, OPUS, HAIKU, type Ev } from './scene.ts';
import { inst, laneMidRunEvents, metricDay, PIPE_COLS, TICKETS, REPO_OF, REPOS, CRONS, WALKED, MODEL_LANES, HARNESS_LANES, MATRIX_SPEND, MATRIX_VERIFIED, pairLabel } from './bugport-universe.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4754 npm run shots:docs');
if (dir) { mkdirSync(dir, { recursive: true }); seedDocsGateway(DATA_HOME, CONFIG_HOME); } // the priced class: the desk runs on the Anthropic login, its turns cost cents, the way the showcase tells it
// The showcase pngs live in their own committed subfolder (docs/screenshots/showcase/), so every
// capture of this spec lands in <SHOTS_DIR>/showcase/, like the voice spec's own subdir.
const out = (name: string) => { mkdirSync(join(dir!, 'showcase'), { recursive: true }); return join(dir!, 'showcase', name); };
const PID = WALKED.pipeline; // the walked lane of the story: Meridian 4.2 + Loom
// One harness batch source serves every due run of the lanes. The three live collectors of the story
// are created inside the scene that shows them (metricsCleanup of an earlier test would remove
// module-level ones before their scene ever ran); their names are the pipeline-known ones the seeded
// pool autoscale ticks on. Each scene writes its own sample history before its workspace's sink reads
// the log: the desk scene's day is the idle morning at the story's pre-launch anchors with the lane's
// first minutes ramping to the launch values at the newest edge, and the metrics scene replaces it
// whole with the mid-run day, so the history a sink reads is always one time-ordered series.
// Created inside the first scene that needs it, never at module load: the docs family shares one
// server, and a module-level folder lands on it before the dialogs spec's three-source shot runs
// (its Runners dialog counts the rows), the trap the app spec's own source dodges by its cleanup.
let src: ReturnType<typeof fakeRunnerSource> | undefined;
const batchSrc = () => (src ??= fakeRunnerSource({ label: 'Harness runs', description: 'Every due harness run of the Bugport lanes, one row per run, polled in one batch.', pollS: 5, batch: true, batchPollS: 5, args: ['{ids}'] }, undefined, 'harness-runs'));
test.describe.configure({ mode: 'serial' });
test.afterEach(async ({ page }) => {
  // Leave nothing staged for a later run on the shared server: a promote nobody decided keeps its pane.
  const r = await page.request.get('/api/memory-promotes').then((x) => x.ok() ? x.json() : null, () => null).catch(() => null) as { proposals?: { name: string; hash: string }[] } | null;
  for (const p of r?.proposals ?? []) await post(page, '/api/memory-promotes/reject', { name: p.name, hash: p.hash }).catch(() => {});
  await metricsCleanup(page);
  await page.keyboard.press('Escape'); // close a dialog or menu a failed test left open
  await archivePolling(page);
});
// A collector re-created under its own name on the same server hashes the same as its first copy
// (metricsCleanup removes the folders, the approval record survives), so the scene that shows a
// collector a second time approves only what is not approved yet, never twice.
const approveColl = async (page: Page, c: ReturnType<typeof fakeMetricCollector>) => {
  const p = await c.info(page);
  if (p?.status === 'not-approved') expect((await post(page, '/api/metric-collectors/approve', { name: c.name, hash: p.hash })).ok()).toBe(true);
};
// The batch source is approved where a test needs it, never twice: a fixed name on a shared server
// rewrites the manifest (a fresh jobs dir in every re-creation, so a new hash), and the record follows
// the folder - a not-approved one approves, a changed one re-approves at its current hash (the route
// records whatever hash it is handed, so a plain approve would only fail its own not-approved assert).
const approveIf = async (page: Page) => {
  const s = batchSrc();
  const p = await s.info(page);
  if (p && (p.status === 'not-approved' || p.status === 'changed')) expect((await post(page, '/api/runner-sources/approve', { name: s.name, hash: p.hash })).ok()).toBe(true);
};

// The lane's pipeline section alone at the width the story's desk keeps: the width goes through the
// product's own geometry hook (a late resize re-applies the remembered box, so a bare css var write
// is gone the moment it lands), the zone grows to its content the way a user's grip drag stores it,
// and no dead band sits under the last row. A tol turns on the density check of the wide shots, the
// one the panels spec's shootPipeline runs: the Title track is the one flexible column, so its
// widest row must reach near the track's right edge before the capture, else the panel is wider
// than its content and the png shows a dead band.
async function shootLane(page: Page, ws: string, file: string, width: number, tol?: number) {
  const rows = block(page, PID);
  await expect.poll(async () => {
    await page.evaluate((w) => { const h = window as unknown as { setPanel: (p: { w: number }) => void; panelBox: object }; h.setPanel({ ...h.panelBox, w }); }, width);
    return Math.abs((await rows.boundingBox())!.width - width);
  }).toBeLessThan(30);
  await growZones(page, ws, [`pipeline:${PID}`]);
  await expect.poll(() => page.evaluate((id) => { const b = document.getElementById(`pnb-${id}`)!; return b.clientHeight - b.scrollHeight; }, `pipeline:${PID}`)).toBeLessThan(40);
  if (tol !== undefined) {
    const tail = () => rows.locator('.pn-list').evaluate((l) => {
      const cells = [...l.querySelectorAll<HTMLElement>('li.pi .pt')];
      const tailOf = (c: HTMLElement) => { const r = c.getBoundingClientRect(); const rng = document.createRange(); rng.selectNodeContents(c); return r.right - rng.getBoundingClientRect().right; };
      return cells.length ? Math.min(...cells.map(tailOf)) : -1;
    });
    await expect.poll(tail, { timeout: 10_000 }).toBeLessThanOrEqual(tol);
  }
  await page.mouse.move(1, 1);
  await rows.screenshot({ path: out(file) });
}

// The lane spec the story runs: submit, wait, grade, three steps and no chat per instance, the
// escalation rules that split money questions from infra hiccups, and the pool autoscale on the two
// action rows. `checks` rides only where a scene shows the check columns.
const laneSpec = (withChecks: boolean) => ({
  pipeline: PID, version: 2,
  description: 'Bugport lane Meridian 4.2 + Loom: one full pass over the 500 frozen instances, submit every instance, wait on its harness run, grade the verifier rewards.',
  source: { kind: 'list', items: TICKETS }, goal: { done: 'all' }, pool: 4, arbiter: false,
  escalate: { to: 'arbiter', rules: [{ signature: 'rate-limit', to: 'user' }, { signature: 'oom-*', to: 'step:submit' }], same_failure: 3, open_escalations: 2 },
  start: 'submit',
  steps: {
    submit: { kind: 'script', command: ['bugport-submit', '{{item.id}}'], max_attempts: 3, on_exhausted: 'escalate', on: { verified: 'wait', '12': 'wait', else: 'escalate' } },
    wait: { kind: 'watch', status_source: 'harness-runs', on: { verified: 'grade', failed: 'grade' } },
    grade: { kind: 'script', command: ['bugport-grade', '{{item.id}}', '{{ref}}'], on: { verified: 'done', failed: 'done', else: 'escalate' } },
  },
  ...(withChecks ? { checks: { fleet: { source: 'harness-runs', id: '{{ref}}', steps: ['wait'], columns: [{ key: 'runner', label: 'Runner', field: 'fields.runner' }, { key: 'tests', label: 'Tests', field: 'progress' }, { key: 'region', label: 'Region', field: 'fields.region' }] } } } : {}),
  pool_autoscale: { metrics: [{ name: 'harness-pods', actionRow: 'action' }, { name: 'inference-health', actionRow: 'action' }], every: 300, min: 4, max: 12, on_grow: 1, on_shrink: 1 },
});

// A context record of an agent (the share of its window in use): the node subtitle ends in its
// percent, the way a working agent with history behind it reads on the map.
const ctx = (id: string, tokens: number): Ev => ({ type: 'context', agentId: id, tokens, max: 200000, window: 200000, soft: 100000, cap: 120000 });
// The three manifest writers of the desk at work: the step each one is on, the line its live stream
// ends with, so the activity label under the node name reads what the agent is doing. The writers are
// the smart agents of the cast: Opus 5.6 at high effort, the planner class of the squad.
const AT_WORK: [id: string, task: string, activity: string, tokens: number, cost: number, model: string][] = [
  ['spec-writer', 'Draft the bugport lane spec', 'Lane spec drafted: 500 instances, submit, wait, grade, autoscale 4 to 12', 34000, 0.12, OPUS],
  ['batch-author', 'Write the harness-runs batch source', 'Batch source ready: one batch covers every due harness run', 18000, 0.09, OPUS],
  ['fleet-author', 'Write the pod, cluster and board collectors', 'Collectors ready: the pods, the cluster, the ticket board, one action row each', 62000, 0.11, OPUS],
];
// The green line the product posts on a pool grow, the exact wording of pipeline-wiring's announce:
// the proof the autoscale moved, quoted by the doc's desk chapter.
const autoLine = (text: string): Ev => ({ type: 'text', agentId: 'arbiter', notice: true, pipe: true, pn: true, text });

// The desk scene's own day of collector history, the desk chapter's own state: the two steering
// collectors polled through the idle morning at the story's pre-launch anchors (the same anchors the
// universe's mid-run day starts its lanes from, so the desk png and the mid-run png tell one
// morning), then the lane's first minutes ramping to the launch values the current poll prints. One
// sample per source every 300 seconds, the universe's own cadence; the scene's live polls extend the
// newest edge at the same values, so every sparkline reads one continuous series.
const lKF = (anchors: [number, number][]) => (m: number) => {
  if (m <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) if (m <= anchors[i][0]) {
    const [m0, v0] = anchors[i - 1], [m1, v1] = anchors[i];
    return v0 + (v1 - v0) * (m - m0) / (m1 - m0);
  }
  return anchors[anchors.length - 1][1];
};
// The day's texture is measured off the user's own live collectors (25 h of the real sample log), not
// invented: the count metrics step and then sit still for a few polls (the real pod and run counts
// move a median 1 per poll but hold a third of the polls flat), the KV percent jitters within +-4 of
// its drift line (the real kv series moves a median 5 per poll on a mean of 34), the latencies
// jitter and spike in stretches of three polls (the real collector's own reason line: "above 40 ms
// for 3 samples in a row"), a poll goes missing here and there (the real log's one-poll hiccups, and
// its hour-long dropouts of the older file) and a latency metric drops out of a poll on its own (the
// real itl and ttft rows sit out about 1% of the polls). All deterministic, so a retake redraws the
// same day.
const launchDay = (): string[] => {
  const S = 300, LANE_MIN = 30, morning = 15 * 3600 / S, n = morning + LANE_MIN * 60 / S; // 180 idle samples, then the lane's first six
  const t0 = Date.now();
  const n1 = (seed: number, k: number) => { const x = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
  const jit = (seed: number, k: number, a: number) => Math.round((n1(seed, k) * 2 - 1) * a); // integer jitter in [-a, a]
  const wander = (seed: number, k: number, a: number, period: number) => Math.round(a * Math.sin(2 * Math.PI * k / period + seed)); // the slow drift around an anchor
  const stair = (k: number, win: [number, number, number][]) => win.find(([a, b]) => k >= a && k < b)?.[2] ?? 0; // holds a value for a stretch of polls, then steps
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const ramp = {
    pods: lKF([[0, 0], [8, 1], [15, 3], [25, 5], [LANE_MIN, 5]]), // the pool grew on its first tick, the five runs up inside the first half hour
    kv: lKF([[0, 22], [LANE_MIN, 59]]), // the morning's own 22 percent, the lane's first minutes loading the cluster past its 58 warn line
    itl: lKF([[0, 16], [LANE_MIN, 44]]), // the token pace rides over its 40 ms line, the way its own morning bump's spikes already did
    ttft: lKF([[0, 88], [LANE_MIN, 210]]), // the tail latency rises with the load and stays under its 250 ms warn line
  };
  // Value of sample k (0 = the oldest) at minute m since the launch; m <= 0 is the idle morning, k = n - 1
  // the newest sample, which carries the exact launch values the live polls extend.
  const pods: Record<string, (k: number, m: number) => number> = {
    pods_running: (k, m) => m <= 0 ? 0 : k === n - 1 ? 5 : clamp(Math.round(ramp.pods(m)) + jit(11, k, 1), 0, 6),
    pods_pending: (k, m) => m <= 0 ? stair(k, [[18, 34, 1], [70, 88, 2], [118, 142, 1]]) : 0, // the cluster's own small churn before the lane
    pods_queued: (k, m) => m <= 0 ? stair(k, [[40, 58, 1], [92, 108, 2], [148, 163, 1], [170, 178, 2]]) : 0,
    pod_restarts: () => 0, pods_evicted: () => 0, // zero the whole day, the way the real restart counts are
    node_budget: (k, m) => m <= 0 ? (stair(k, [[14, 38, 11], [71, 112, 11]]) || 12) : m < 10 ? 12 : m < 18 ? 11 : m < 25 ? 10 : 9, // settles at 9, the figure the reason quotes
    node_count: (k) => k < 90 ? 13 : 14, // a node joined before the launch, the morning held one fewer
  };
  const clu: Record<string, (k: number, m: number) => number> = {
    grow_budget: (k, m) => m <= 0 ? 8 + stair(k, [[20, 34, -1], [57, 71, 1], [90, 104, -1], [128, 142, -1], [155, 168, 1]]) : 8, // the real budget staircases around its level
    running: (k, m) => m <= 0 ? stair(k, [[30, 44, 1], [105, 118, 1], [163, 171, 2]]) : k === n - 1 ? 5 : clamp(Math.round(ramp.pods(m)) + jit(23, k, 1), 0, 6),
    queued: (k, m) => m <= 0 ? stair(k, [[51, 66, 1], [132, 145, 2], [173, 178, 1]]) : 0,
    kv_used: (k, m) => k === n - 1 ? 59 : clamp(Math.round((m <= 0 ? 22 + wander(31, k, 3, 53) : ramp.kv(m)) + jit(37, k, 4)), 5, 60),
    lost_runs: () => 0, // zero the whole day, the way the real retracted and rejected counts are
    itl_p95: (k, m) => k === n - 1 ? 44 : k === 76 ? 64 : k === 77 ? 88 : k === 78 ? 57 : k === 149 ? 38 : k === 150 ? 55 : k === 151 ? 36
      : clamp(Math.round((m <= 0 ? 16 + wander(41, k, 3, 31) : ramp.itl(m)) + jit(43, k, m <= 0 ? 4 : 3)), 6, 200),
    ttft_p95: (k, m) => k === n - 1 ? 210 : k === 108 ? 760 : k === 109 ? 905 : k === 110 ? 640
      : clamp(Math.round((m <= 0 ? 88 + wander(47, k, 15, 47) : ramp.ttft(m)) + jit(53, k, m <= 0 ? 30 : 34)), 40, 1200),
  };
  const miss: Record<string, number[]> = { 'harness-pods': [61, 103, 104], 'inference-health': [37, 142, 143] }; // polls the day loses, one hiccup and one two-poll dropout each
  const dropout: Record<string, number[]> = { itl_p95: [44, 127], ttft_p95: [19, 88] }; // polls a latency metric sits out on its own
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    // Minutes since the launch: the idle morning clamps at the pre-launch anchors, the lane's stretch
    // ramps to the launch values, and the newest sample sits at the desk shot's own moment.
    const at = t0 - (n - 1 - i) * S * 1000, m = Math.max(0, (i - morning + 1) * S / 60);
    const val = (set: Record<string, (k: number, m: number) => number>, ids: string[]) => Object.fromEntries(ids.map((id) => [id, set[id](i, m)]));
    const pv = val(pods, ['pods_running', 'pods_pending', 'pods_queued', 'pod_restarts', 'pods_evicted', 'node_budget', 'node_count']);
    if (!miss['harness-pods']!.includes(i))
    lines.push(JSON.stringify({ type: 'metrics_sample', at, source: 'harness-pods',
      v: { verdict: 'healthy', reason: 'node budget has room for 9 more harness pods', action: 'grow', ...pv },
      m: { verdict: { label: 'Verdict', state: 'ok' }, reason: { label: 'Reason', text: true }, action: { label: 'Pool action' }, pods_running: { label: 'Pods running', unit: 'pods', headline: true, state: 'ok' }, pods_pending: { label: 'Pods pending', unit: 'pods', state: 'ok' }, pods_queued: { label: 'Pods queued', unit: 'pods', state: 'ok' }, pod_restarts: { label: 'Pod restarts', state: pv.pod_restarts > 0 ? 'warn' : 'ok' }, pods_evicted: { label: 'Pods evicted', unit: 'pods', state: pv.pods_evicted > 0 ? 'warn' : 'ok' }, node_budget: { label: 'Node budget', unit: 'pods', state: 'ok' }, node_count: { label: 'Nodes', state: 'ok' } } }));
    if (!miss['inference-health']!.includes(i)) {
      const cv = val(clu, ['grow_budget', 'running', 'queued', 'kv_used', 'lost_runs', 'itl_p95', 'ttft_p95']);
      const warn = cv.kv_used >= 58; // the lane's first minutes load the cluster past its KV warn line, and the verdict turns with it
      const v: Record<string, unknown> = { verdict: warn ? 'warn' : 'healthy', reason: warn ? 'KV past its warn line, room for 8 more runs' : m <= 5 ? 'KV at 31 percent, room for 8 more runs' : 'KV below the warn line, the queue drains before more pods help', action: m <= 5 ? 'grow' : 'hold', ...cv };
      for (const [id, ks] of Object.entries(dropout)) if (ks.includes(i)) delete v[id]; // the metric sits this poll out, the way the real latency rows do
      lines.push(JSON.stringify({ type: 'metrics_sample', at, source: 'inference-health',
        v,
        m: { verdict: { label: 'Verdict', state: warn ? 'warn' : 'ok' }, reason: { label: 'Reason', text: true }, action: { label: 'Pool action' }, grow_budget: { label: 'Grow budget', unit: 'runs', state: 'ok' }, running: { label: 'Running', state: 'ok' }, queued: { label: 'Queued', state: 'ok' }, kv_used: { label: 'KV used', unit: '%', state: warn ? 'warn' : 'ok' }, lost_runs: { label: 'Lost runs', state: cv.lost_runs > 0 ? 'bad' : 'ok' }, itl_p95: { label: 'ITL p95', unit: 'ms', state: cv.itl_p95 > 40 ? 'bad' : 'ok' }, ttft_p95: { label: 'TTFT p95', unit: 'ms', state: cv.ttft_p95 > 4000 ? 'bad' : cv.ttft_p95 > 250 ? 'warn' : 'ok' } } }));
    }
  }
  return lines;
};

// desk-launch.png: the workbench of the walked lane right after launch. Jarvis in the middle with the
// three manifest writers at work on the spec, the batch source and the collectors, the report writer
// fresh from its skeleton draft, the chat on the launch line with the first verdicts and the green
// autoscale grow line under them, and the dock above the log holding the watch the lane lives on: the
// two steering collector cards with their morning of polled history behind the lane's first minutes,
// the lane's pipeline panel with its five live rows and the fleet check columns, and the crons panel
// with the three timers, every panel of the rich desk the user runs.
test('desk-launch.png: the workbench after launch, the writers at work, the panels of the watch @docs', async ({ page }) => {
  test.setTimeout(150_000);
  const src = batchSrc(); // the batch source of the desk scene, created here and shared by the serial chain
  await page.setViewportSize({ width: 2560, height: 1440 });
  const name = 'Bugport desk';
  { // the desk's own day, on disk before this scene's first sink reads the sample log: the idle
    // morning of polls behind the lane's first minutes, the desk chapter's own state
    const samples = join(DATA, 'metric-collector-samples.jsonl');
    mkdirSync(dirname(samples), { recursive: true });
    writeFileSync(samples, `${launchDay().join('\n')}\n`);
  }
  // The watch of the lane, at the launch moment's own values: the pool grew to 5 on its first tick and
  // the cluster's KV climb holds it there, the whole day long. Each card carries six metrics, so the
  // desk panel lays one full row of six tiles per card, twelve all told, no gap tile at the row's end;
  // the seeded day behind them keeps the universe's own ten ids per source (the history of a tile the
  // desk hides still reads), and its newest line lands at exactly these values, so the lane's first
  // minutes sit at the newest edge of the morning. (The collectors are re-created by the metrics scene
  // of this spec; the sample log is replaced there.) Every numeric metric also carries its state the
  // way the real collectors emit one per poll, read off the value against the story's own thresholds
  // (kv warn at 58, itl bad past 40 ms, ttft warn past 250 ms), so its sparkline reads the state colour
  // (the lv-* tints of the tiles: ok green, warn amber, bad red) and the line and the tile agree. The
  // launch is honest-with-friction: the lane's first minutes ride the KV share past its warn line and
  // the token pace over its 40 ms line (the morning bump's own spikes already sat there), so the
  // cluster reads warn with one red tile, while the pods card stays green and the tail latency holds
  // under its warn line.
  const pods = fakeMetricCollector({ label: 'Harness pods', description: 'Harness pods of the Bugport lanes: verdict, budget reason, the pod counts, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'harness-pods', 'HARNESS_API_URL');
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'inference-health', 'INFERENCE_API_URL');
  await approveColl(page, pods); await approveColl(page, cluster); // idempotent: the dialogs spec of a family run approves the same names before this scene ever runs
  pods.set([
    { id: 'verdict', label: 'Verdict', value: 'healthy', state: 'ok' },
    { id: 'reason', label: 'Reason', value: 'node budget has room for 9 more harness pods', text: true },
    { id: 'action', label: 'Pool action', value: 'grow' },
    { id: 'pods_running', label: 'Pods running', unit: 'pods', headline: true, value: 5, state: 'ok' },
    { id: 'node_budget', label: 'Node budget', unit: 'pods', value: 9, state: 'ok' },
    { id: 'node_count', label: 'Nodes', value: 14, state: 'ok' },
  ]);
  cluster.set([
    { id: 'verdict', label: 'Verdict', value: 'warn', state: 'warn' },
    { id: 'reason', label: 'Reason', value: 'KV past its warn line, room for 8 more runs', text: true },
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'kv_used', label: 'KV used', unit: '%', value: 59, state: 'warn' }, // over its 58 warn line
    { id: 'itl_p95', label: 'ITL p95', unit: 'ms', value: 44, state: 'bad' }, // past its 40 ms line, riding its morning bump
    { id: 'ttft_p95', label: 'TTFT p95', unit: 'ms', value: 210, state: 'ok' }, // under the 250 ms warn line
  ]);
  await approveIf(page); // the check columns of the five live rows read the same batch source
  // the first five harness runs of the lane, the refs the graded stretch of the later scenes names
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-8809', 9, 'patch', 3, 8, 0.11, 'east-2');
  RUN('pb-8810', 10, 'verify', 9, 7, 0.16, 'west-1');
  RUN('pb-8811', 11, 'patch', 12, 6, 0.14, 'east-4');
  RUN('pb-8812', 12, 'setup', 2, 5, 0.04, 'west-3');
  RUN('pb-8813', 13, 'patch', 7, 4, 0.12, 'east-1');
  // the launch moment's own lane: eight graded (5 verified, 2 partial, 1 failed), five at their
  // first harness runs, the pool grown to 5 on its first tick
  const t0 = Date.now() - 30 * 60_000;
  const GRADED = ['verified', 'verified', 'verified', 'verified', 'verified', 'partial', 'partial', 'failed'];
  const evs: Ev[] = [
    { type: 'pipeline_started', pid: PID, name: PID, spec: laneSpec(true), at: t0 },
    { type: 'pipeline_pool', pid: PID, pool: 5, source: 'auto', at: t0 + 5 * 60_000 }, // the first tick grew it, both action rows said grow
  ];
  const mv = (at: number, item: string, from: string, to: string, verdict: string, o: object = {}) => evs.push({ type: 'pipeline_moved', pid: PID, item, from, to, verdict, attempt: 1, at, ...o });
  for (let n = 1; n <= 13; n++) {
    const id = inst(n), added = t0 + (n - 1) * 150_000;
    evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[n - 1], branch: `${PID}/${id}`, at: added });
    mv(added + 30_000, id, 'submit', 'wait', 'verified', { ref: `pb-${8800 + n}` });
    if (n <= 8) { // the graded stretch: 5 verified, 2 partial, 1 failed of the first eight
      mv(added + 690_000, id, 'wait', 'grade', 'verified');
      mv(added + 720_000, id, 'grade', 'done', GRADED[n - 1]);
    }
  }
  // The done costs are the running totals of the session (the way a real result event carries its
  // cumulative costUsd), so the header's workspace sum is the true sum of the spend on screen: the
  // arbiter's sixteen cents of planning, the three writers' opus-high artifacts, the report writer's
  // haiku-cheap skeleton, fifty cents all told.
  const ws = await seedWs(page, name, [
    user('The Bugport set is frozen at 500 instances across five repos, and the start order is shuffled. How do we run the matrix?'),
    said('arbiter', 'One lane per model+harness pair, one full pass over the frozen list each: submit an instance, wait on its harness run, grade the verifier rewards. Eight lanes: Meridian 3.9 on Loom, Anvil and Kestrel to compare harnesses, then six models on Loom to compare models.'),
    reported('arbiter', '', 0.01),
    user('Why is the pair the unit of the experiment?'),
    said('arbiter', 'A benchmark is the task set; a harness is the runner paired with a model. The same model answers differently under different harnesses, so a lane is always a pair and the results tables read both ways: which model wins under the same harness, which harness gets more out of the same model.'),
    reported('arbiter', '', 0.03),
    user('What does a lane cost end to end?'),
    said('arbiter', 'The Meridian 4.2 lane on Loom runs about 41 cents an instance at these rates, so the full pass nears $205. Its ceiling is $240. The frontier lanes carry their own ceilings, priced by their model.'),
    reported('arbiter', '', 0.04),
    user('Where do the graded verdicts land?'),
    said('arbiter', 'One matrix report: the model table, the harness table, the per-repo detail of the walked lane. The chat stays flat, counts only, the per-instance detail goes into the report.'),
    reported('arbiter', '', 0.05),
    user('What did the finished lanes land at?'),
    said('arbiter', 'Loom got the most out of Meridian 3.9: 268 verified, 53.6 percent, against Anvil at 251 and Kestrel at 243. Under Loom the finished models rank Sable 6.1 first at 316, Pebble 2.4 last at 247. Meridian 4.2 is the lane that runs now.'),
    reported('arbiter', '', 0.06),
    user('What is the timeseries-db story?'),
    said('arbiter', 'Its compaction fixes never landed in time for the Meridian 3.9 lane, which verified 28 of its 82 instances. The Meridian 4.2 build carries the fixes, and the shuffle starts its instances early, so the first hour answers it.'),
    reported('arbiter', '', 0.07),
    user('And if the benchmark gateway rate limits a submit?'),
    said('arbiter', 'That is money class: the spec routes it to you, never into a retry loop. An oom-evicted harness pod is the other kind, it heals itself back into submit and nobody is asked.'),
    reported('arbiter', '', 0.08),
    user('Who watches the lanes while they run?'),
    said('arbiter', 'A cron checks every fifteen minutes, the batch source polls the harness runs, two collectors watch the pods and the inference cluster, a third the ticket board. Nothing needs you until something escalates.'),
    reported('arbiter', '', 0.09),
    user('How does the pool decide its width?'),
    said('arbiter', 'The pod and cluster collectors each print an action row, grow, hold or shrink. The autoscale reads the worst of the two every five minutes and moves the pool one step inside 4 to 12.'),
    reported('arbiter', '', 0.10),
    user('What if the box reboots mid-lane?'),
    said('arbiter', 'The event log is the source of truth: the restart rebuilds the lane from its events, the orphaned instances get a free retry, the missed cron fires once.'),
    reported('arbiter', '', 0.11),
    user('Do the five repos see each other\'s work?'),
    said('arbiter', 'No. Every instance runs alone against its repo checkout; the only shared state is the tracker and the harness queue, so one repo\'s flake cannot lean on another\'s pass.'),
    reported('arbiter', '', 0.11),
    user('Who writes the spec, the source and the collectors?'),
    said('arbiter', 'The desk does, before launch: spec-writer drafts the lane spec, batch-author the harness batch source, fleet-author the pod, cluster and board collectors. draft-writer holds the report skeleton until the verdicts come.'),
    reported('arbiter', '', 0.12),
    user('How will I know the spend without asking?'),
    said('arbiter', 'Every harness run carries its cost in the jobs board, the escalation note sums the run spend, the morning digest compares it with the lane\'s ceiling.'),
    reported('arbiter', '', 0.13),
    user('Why grade every instance when the harness already ran it?'),
    said('arbiter', 'The harness reports progress, the grade reads the verifier rewards: an instance is verified only when the rewards prove the fix, not when the run merely finished.'),
    reported('arbiter', '', 0.14),
    user('Run the Meridian 4.2 lane.'),
    said('arbiter', 'Lane launched: Bugport lane Meridian 4.2 + Loom, submit, wait and grade, pool of 4 with autoscale 4 to 12 on the pod and cluster action rows, ceiling $240. First verdicts in a few minutes.'),
    reported('arbiter', '', 0.15),
    ...evs,
    autoLine(`autoscale grows the pool of ${PID}: 4 -> 5`), // the green line of the first tick, the proof the autoscale moved
    ...AT_WORK.map(([id, task, text, tokens, cost, model]) => [spawned(id, task, { text, cost, model }), ctx(id, tokens), session(id, model)] as Ev[]).flat(),
    spawned('draft-writer', 'Draft the matrix report skeleton', { model: HAIKU, effort: 'medium', text: 'Report skeleton drafted: the model table, the harness table, the per-repo detail', cost: 0.02 }),
    finished('draft-writer', 'Report skeleton drafted: the model table, the harness table, the per-repo detail'),
    reported('draft-writer', '', 0.02),
    ctx('draft-writer', 22000),
    session('draft-writer', HAIKU),
    said('arbiter', 'First verdicts are in: 5 of the first 8 graded instances verified, 2 partial, 1 failed. The pool grew to 5 on its first tick and the cluster holds it there.'),
    reported('arbiter', '', 0.16),
    session('arbiter'),
  ], { freshMs: 2 * 60_000 }); // a fresh scene: the idle writer sits bright on the ring, not behind the gray handle
  // the watch of the desk: the collectors this workspace may show, the Metrics panel back on, the
  // three timers of the matrix (with their descriptions, the way the panel's own cell reads them)
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [pods.name, cluster.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  for (const [cron, prompt, description, recurring] of CRONS) expect((await post(page, '/api/crons', { ws, cron, prompt, description, ...(recurring ? {} : { recurring: false }) })).ok()).toBe(true);
  await open(page, name);
  // the column order the user's own machine keeps: the instance id first, the title second
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(PIPE_COLS)]);
  // A seeded record reads idle after the restore (the server parks everyone at boot), so each session
  // resumes live on a sleep script - the nodes hold 'running' with their activity label, and the
  // script line lands in the agent's own log, never in the chat the picture shows.
  for (const [id, , activity] of AT_WORK) expect((await post(page, '/api/send', { ws, id, text: `say ${activity}\npace 40\nsleep 30000` })).ok()).toBe(true);
  await expect(page.locator('#nodes .node.running')).toHaveCount(3, { timeout: 30_000 }); // the three writers at work
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await expectChatHistory(page); // the planning talk overflows the pane, the scrollbar's thumb shows
  await expect(page.locator('#nodes .node')).toHaveCount(4); // the three writers, the report writer fresh from its draft
  await expect(page.locator('#log')).toContainText('Lane launched: Bugport lane Meridian 4.2 + Loom'); // the launch line
  await expect(page.locator('#log')).toContainText(`autoscale grows the pool of ${PID}: 4 -> 5`); // the green autoscale line, the pool's first move on record
  await expect(page.locator('#log')).toContainText('5 of the first 8 graded instances verified'); // and the first verdicts under it
  await expect(page.locator('#log')).toContainText('The pool grew to 5 on its first tick'); // the autoscale's move, readable in frame
  // the working agents carry their context share in the node subtitle: a running desk, not an idle one
  const subs = () => page.locator('#nodes text.sub').evaluateAll((els) => els.map((e) => e.textContent).join('|'));
  await expect.poll(subs).toContain('17%');
  await expect.poll(subs).toContain('9%');
  await expect.poll(subs).toContain('31%'); // the collectors writer works behind the other two
  await expect.poll(subs).toContain('claude-opus-5-6'); // the manifest writers: the squad's smart class, Opus at high effort
  await expect.poll(subs).toContain('claude-haiku-5-5'); // and the report writer on the cheap skeleton draft
  // every node name fits whole: no label cut to its first 12 characters
  const names = await page.locator('#nodes g.node > text:not(.sub):not(.act)').evaluateAll((els) => els.map((e) => e.textContent));
  expect(names.some((t) => t!.includes('…'))).toBe(false);
  // the activity labels read under the names: the tail of each agent's live line
  const acts = () => page.locator('#nodes text.act').evaluateAll((els) => els.map((e) => e.textContent).join('|'));
  await expect.poll(acts).toContain('every due harness run');
  await expect.poll(acts).toContain('one action row each');
  // the header's workspace total is the true sum of the spend on screen: the arbiter's 0.16 of planning
  // and the writers' 0.12 + 0.09 + 0.11 + 0.02, and the line fits the pane whole, nothing cut
  await expect(page.locator('#pmeta')).toContainText('claude-sonnet-5-6'); // the arbiter on the login's default model
  await expect(page.locator('#pmeta')).toContainText('medium'); // at the default effort
  await expect(page.locator('#pmeta')).toContainText('(Σ $0.50 / $50)');
  expect(await page.locator('#pmeta').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)'); // the plain default login, the squad's own setup
  // the Metrics panel of the desk: two cards of six tiles each, the desk's own field set, the launch
  // moment's numbers with the morning of polled history behind them
  const tiles = page.locator('#panels section.pn[data-panel="metrics"]');
  await expect(tiles.locator('.ms')).toHaveCount(2, { timeout: 30_000 });
  const f = tiles.locator('.ms[data-src="harness-pods"]'), k2 = tiles.locator('.ms[data-src="inference-health"]');
  const tile = (card: ReturnType<typeof f.locator>, label: string) => card.locator('.mt', { hasText: label });
  await expect(f.locator('.mt')).toHaveCount(6); // six tiles a card: one full row of the desk panel's own six-column grid, no gap tile
  await expect(k2.locator('.mt')).toHaveCount(6); // and the cluster's own six
  await expect(tiles.locator('.mt')).toHaveCount(12); // twelve all told, both rows complete
  await expect(tile(f, 'Verdict').locator('.vl .chip')).toHaveText('healthy'); // the pods card green, the pool's first input
  await expect(tile(f, 'Verdict').locator('.vl .chip')).toHaveClass(/ok/);
  await expect(tile(f, 'Pods running').locator('.vl')).toContainText('5');
  await expect(tile(f, 'Nodes').locator('.vl')).toContainText('14'); // the morning's own node count, untouched by the lane
  await expect(tile(k2, 'Verdict').locator('.vl .chip')).toHaveText('warn'); // the cluster amber, the launch honest-with-friction
  await expect(tile(k2, 'Verdict').locator('.vl .chip')).toHaveClass(/warn/);
  await expect(tile(k2, 'KV used').locator('.vl')).toContainText('59'); // over its 58 warn line
  await expect(tile(k2, 'ITL p95').locator('.vl')).toContainText('44'); // past its 40 ms line
  await expect(tile(f, 'Reason').locator('.txt')).toContainText('node budget has room for 9 more harness pods');
  await expect(tile(k2, 'Reason').locator('.txt')).toContainText('KV past its warn line');
  await expect(tile(k2, 'Pool action').locator('.vl .chip')).toHaveText('hold'); // the cluster holds the pool at 5 from the first hour
  for (const t of [tile(f, 'Pods running'), tile(k2, 'KV used')]) await expect(t.locator('svg')).toBeVisible({ timeout: 30_000 }); // the morning of history draws behind the values
  { // every numeric metric carries its state, so its sparkline reads the colour of the verdict its
    // value sits in and the line and the tile agree: green under the lines, the KV amber past its
    // warn line, the token pace red past its 40 ms line
    const GREEN = 'rgb(95, 211, 154)', AMBER = 'rgb(240, 180, 90)', RED = 'rgb(242, 120, 120)';
    for (const [t, cls, c] of [[tile(f, 'Pods running'), /lv-ok/, GREEN], [tile(k2, 'KV used'), /lv-warn/, AMBER], [tile(k2, 'ITL p95'), /lv-bad/, RED], [tile(k2, 'TTFT p95'), /lv-ok/, GREEN]] as const) {
      await expect(t).toHaveClass(cls);
      await expect(t.locator('.sp')).toHaveCSS('color', c);
    }
  }
  { // both rows of the panel full: every card's six tiles sit on one bottom, two rows of six, no gap
    await expect.poll(() => page.evaluate(() => {
      const b = document.getElementById('pnb-metrics')!;
      const rows = [...b.querySelectorAll('.mt')].map((m) => Math.round(m.getBoundingClientRect().bottom));
      return [...new Set(rows)].sort((x, y) => x - y).map((btm) => rows.filter((r) => r === btm).length).join(',');
    })).toBe('6,6');
  }
  { // the served history of the desk's own day, downsampled the way a tile sparkline gets it: the
    // idle morning at its anchors (the oldest bucket means pure morning samples), the lane's first
    // minutes at the newest edge
    const pts: [number, number][] = await (await page.request.get(`/api/metric-collectors/hist?ws=${ws}&name=harness-pods&id=pods_running`)).json();
    expect(pts.length, `the desk day serves ${pts.length} points`).toBeGreaterThanOrEqual(50);
    expect(pts[0]![1]).toBe(0); // the oldest bucket sits at the morning's own anchor
    expect(pts.at(-1)![1]).toBe(5); // the newest at the lane's five pods, the current poll's own value
  }
  { // the real day's texture survives the downsample into the served points: the head of every
    // history is the bucket means, which no live poll can shift, and there the morning wanders and
    // jitters instead of sitting on its anchor, the latencies spike the way the live collector's
    // own log does, and the counts staircase
    const served = async (name: string, id: string) => (await (await page.request.get(`/api/metric-collectors/hist?ws=${ws}&name=${name}&id=${id}`)).json()) as [number, number][];
    const head = (pts: [number, number][]) => pts.slice(0, 30).map((p) => p[1]);
    const distinct = (vs: number[]) => new Set(vs.map((v) => Math.round(v * 10) / 10)).size;
    const moves = (vs: number[]) => vs.filter((v, i) => i > 0 && Math.abs(v - vs[i - 1]!) > 1e-9).length;
    const kv = head(await served('inference-health', 'kv_used'));
    expect(distinct(kv)).toBeGreaterThanOrEqual(20); // a wandering, jittering morning, never the anchor's flat line
    expect(moves(kv)).toBeGreaterThanOrEqual(20);
    const itl = head(await served('inference-health', 'itl_p95'));
    expect(Math.max(...itl)).toBeGreaterThanOrEqual(30); // the three-poll latency spike survives its bucket mean
    expect(moves(itl)).toBeGreaterThanOrEqual(20);
    expect(Math.max(...head(await served('inference-health', 'ttft_p95')))).toBeGreaterThanOrEqual(200); // the TTFT spike, the biggest thing on the tile
    expect(moves(head(await served('inference-health', 'grow_budget')))).toBeGreaterThanOrEqual(8); // the budget staircases around its level
    expect(moves(head(await served('harness-pods', 'pods_queued')))).toBeGreaterThanOrEqual(6); // and so does the pre-launch queue churn
    expect(Math.min(...head(await served('harness-pods', 'node_count')))).toBe(13); // the morning held a node fewer before the cluster filled up
  }
  // the pipeline panel of the desk: the chips of the launch moment, the pool under the AUTO tag, the
  // five live rows with their check columns, the title second
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '487 queued', '8 done', '500 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('5');
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO');
  await expect(rows.locator('.ch .chc')).toHaveText(['Ticket', 'Title', 'Step', 'Steps', 'Agent / run', 'Runner', 'Tests', 'Region', 'Time']); // the user's own order with the title second; no Retry column at launch: the lane is minutes old, nothing has retried, the product hides an empty column until a row fills it
  for (const [n, pod, zone, tests] of [[9, 'east-2', 'east', '3/18'], [10, 'west-1', 'west', '9/26'], [11, 'east-4', 'east', '12/34'], [12, 'west-3', 'west', '2/22'], [13, 'east-1', 'east', '7/24']] as const) {
    const row = line(page, PID, inst(n));
    await expect(row.locator('[data-ck="c-fleet-runner"]')).toHaveText(pod, { timeout: 30_000 });
    await expect(row.locator('[data-ck="c-fleet-tests"]')).toHaveText(tests);
    await expect(row.locator('[data-ck="c-fleet-region"]')).toHaveText(zone);
    await expect(row.locator('.dur')).toHaveText(/\d/); // the live run time ticks
  }
  // the crons panel of the desk: the three timers, every description in its own cell
  const crons = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(crons.locator('li.cr')).toHaveCount(3);
  await expect(crons.locator('li.cr').first().locator('.cr-description')).toHaveText('The lane heartbeat');
  // the zones grown to their content, the way the user's own desk keeps them: every tile and row on screen
  await growZones(page, ws, ['metrics', `pipeline:${PID}`, 'crons']);
  await settled(page);
  await centerCore(page);
  await page.screenshot({ path: out('desk-launch.png') });
  // the sleep scripts run past the shot: stop the three turns the way a user would, then archive
  for (const [id] of AT_WORK) await post(page, '/api/stop', { ws, id });
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
  await post(page, '/api/workspaces/archive', { ws }); // the desk's own picture is taken: its sink goes, so the metrics history of the next scene reads fresh
});

// lane-midrun-panel.png: the walked lane at its mid-run hour, nine hours in, the showcase-owned twin
// of the panels spec's root spare. The lane is seeded the way a restart rebuilds it (laneMidRunEvents:
// 213 graded, five at their watched harness runs, one of them through its oom death and heal), the
// panel holds every number the doc caption quotes: the chips counting the whole pass (5 running, 282
// queued, 213 done, 500 total), the pool at 5 under the cyan AUTO tag, the healed rerun of instance
// 214 with its badge and its own run ref, and the fleet check columns (Runner, Tests, Region) the
// same batch source feeds, live times on every row.
test('lane-midrun-panel.png: the walked lane at its mid-run hour, the healed rerun and the fleet checks @docs', async ({ page }) => {
  test.setTimeout(180_000);
  const src = batchSrc();
  await page.setViewportSize({ width: 2200, height: 1400 });
  await approveIf(page); // the check columns of the five live rows read the same batch source
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  const name = 'Bugport lane', ws = await seedWs(page, name, laneMidRunEvents());
  await open(page, name);
  // the column order the user's own machine keeps: the instance id first, the title second
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(PIPE_COLS)]);
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '282 queued', '213 done', '500 total']); // the chips counting the whole pass
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO'); // autoscale owns the pool
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the pool the first tick grew
  await expect(rows.locator('.ch button.cb b')).toBeHidden(); // nothing hidden: every column of the shot is on screen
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
  await expect(rows.locator('.ch .chc')).toHaveText(['Ticket', 'Title', 'Step', 'Retry', 'Steps', 'Agent / run', 'Runner', 'Tests', 'Region', 'Time']); // the user's own order with the title second, the healed badge keeps the Retry column on screen
  await shootLane(page, ws, 'lane-midrun-panel.png', 1010);
  await post(page, '/api/workspaces/archive', { ws });
});

// eval-metrics.png: the Metrics panel of the walked lane at its mid-run hour. Three collector cards
// in the three verdict colors, the story the colors tell: the Harness pods card green (its verdict
// healthy, the pool's first input), the Inference cluster card amber (its verdict warn, the KV past
// the warn line, one run lost at the reload) and the Ticket board card red (its verdict bad, the board
// sync lost graded rows), thirty tiles all told, ten to a card and every panel row full, the way a
// real setup's twenty to forty collected metrics read. The day of history is written into the sample
// log here, whole and time-ordered, the way a day of real polls writes it (one sample per source
// every 300 seconds), so the pipeline that feeds the sparklines sees the same shape a live day gives
// it: every sparkline spans the idle morning and the nine hours of the lane, the series breathe -
// long rises, real dips at the oom eviction and the cluster reload - and they carry the live
// collectors' own texture (the KV and the latencies wander and spike, the counts staircase, a poll
// goes missing here and there), never the flat monotone ramp of a lazy seed. Every numeric metric
// also emits the state a real collector prints per poll, read off its own value against the story's
// own lines (kv warn at 58, itl bad past 40 ms, ttft warn past 250 ms, the event counts warn or bad
// from their first row), so every sparkline reads the colour of the verdict its value sits in: green
// lines under the lines, the KV and TTFT amber past theirs, the ITL and the event counts red.
test('eval-metrics.png: the pods, cluster and board cards of the lane, every tile with its day behind it @docs', async ({ page }) => {
  test.setTimeout(90_000);
  { // the mid-run day, replacing the launch scene's own day: the last sink of that scene
    // is gone (its workspace archived), so this scene's first sink reads exactly this file
    const samples = join(DATA, 'metric-collector-samples.jsonl');
    mkdirSync(dirname(samples), { recursive: true });
    writeFileSync(samples, `${metricDay().join('\n')}\n`);
  }
  const pods = fakeMetricCollector({ label: 'Harness pods', description: 'Harness pods of the Bugport lanes: verdict, budget reason, the pod counts, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'harness-pods', 'HARNESS_API_URL');
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'inference-health', 'INFERENCE_API_URL');
  const board = fakeMetricCollector({ label: 'Ticket board', description: 'The tracker board of the Bugport lanes: open, graded and stuck instances, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'ticket-board', 'TRACKER_BOARD_URL');
  await approveColl(page, pods); // the launch scene's approval of the same name and hash survives: approve only what asks
  await approveColl(page, cluster);
  await board.approve(page);
  // the current poll agrees with the last line of the seeded history: the lane nine hours in, the
  // cluster past its KV warn line, the board sync behind. Ten metrics per source, the universe's own
  // field sets, and every state flag read off the value against the story's own lines, the same rule
  // the seeded day marks every one of its samples with
  pods.set([
    { id: 'verdict', label: 'Verdict', value: 'healthy', state: 'ok' },
    { id: 'reason', label: 'Reason', value: 'node budget has room for 9 more harness pods', text: true },
    { id: 'action', label: 'Pool action', value: 'grow' },
    { id: 'pods_running', label: 'Pods running', unit: 'pods', headline: true, value: 5, state: 'ok' },
    { id: 'pods_pending', label: 'Pods pending', unit: 'pods', value: 1, state: 'ok' },
    { id: 'pods_queued', label: 'Pods queued', unit: 'pods', value: 1, state: 'ok' },
    { id: 'pod_restarts', label: 'Pod restarts', value: 1, state: 'warn' }, // the oom-evicted pod of the healed instance
    { id: 'pods_evicted', label: 'Pods evicted', unit: 'pods', value: 1, state: 'warn' },
    { id: 'node_budget', label: 'Node budget', unit: 'pods', value: 9, state: 'ok' },
    { id: 'node_count', label: 'Nodes', value: 15, state: 'ok' },
  ]);
  cluster.set([
    { id: 'verdict', label: 'Verdict', value: 'warn', state: 'warn' },
    { id: 'reason', label: 'Reason', value: 'KV past the warn line, room for 0 more runs', text: true },
    { id: 'action', label: 'Pool action', value: 'hold' },
    { id: 'grow_budget', label: 'Grow budget', unit: 'runs', value: 0, state: 'ok' },
    { id: 'running', label: 'Running', value: 5, state: 'ok' },
    { id: 'queued', label: 'Queued', value: 3, state: 'ok' },
    { id: 'kv_used', label: 'KV used', unit: '%', value: 62, state: 'warn' }, // over its 58 warn line
    { id: 'lost_runs', label: 'Lost runs', value: 1, state: 'bad' }, // the run the cluster reload took
    { id: 'itl_p95', label: 'ITL p95', unit: 'ms', value: 46, state: 'bad' }, // past its 40 ms line, the threshold change the tile now reads
    { id: 'ttft_p95', label: 'TTFT p95', unit: 'ms', value: 310, state: 'warn' }, // over the 250 ms warn line, under its 4 s bad one
  ]);
  board.set([
    { id: 'verdict', label: 'Verdict', value: 'bad', state: 'bad' },
    { id: 'reason', label: 'Reason', value: 'the board sync lost graded rows, the oldest for over an hour', text: true },
    { id: 'open', label: 'Open instances', value: 287, state: 'ok' },
    { id: 'graded', label: 'Graded', value: 213, state: 'ok' },
    { id: 'failed', label: 'Failed', value: 42, state: 'ok' },
    { id: 'reopened', label: 'Reopened', value: 3, state: 'ok' },
    { id: 'stuck', label: 'Stuck rows', value: 3, state: 'warn' },
    { id: 'stuck_over_1h', label: 'Stuck over 1h', value: 2, state: 'bad' },
    { id: 'stuck_over_4h', label: 'Stuck over 4h', value: 1, state: 'bad' },
    { id: 'sync_lag_min', label: 'Sync lag', unit: 'min', value: 75, state: 'ok' },
  ]);
  const name = 'Lane metrics', ws = await seedWs(page, name, []);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [pods.name, cluster.name, board.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, name);
  await page.setViewportSize({ width: 2200, height: 1400 });
  const tiles = page.locator('#panels section.pn[data-panel="metrics"]');
  await expect(tiles.locator('.ms')).toHaveCount(3, { timeout: 30_000 }); // one card per collector, the three colors of the hour
  const f = tiles.locator('.ms[data-src="harness-pods"]'), k = tiles.locator('.ms[data-src="inference-health"]'), b = tiles.locator('.ms[data-src="ticket-board"]');
  await expect(f.locator('.ms-tag')).toContainText('Harness pods'); // the identity tag, the label reads
  await expect(k.locator('.ms-tag')).toContainText('Inference cluster');
  await expect(b.locator('.ms-tag')).toContainText('Ticket board');
  await expect(f.locator('.mt')).toHaveCount(10); // the pods card's own ten, every tile the universe emits
  await expect(k.locator('.mt')).toHaveCount(10); // the cluster's own ten
  await expect(b.locator('.mt')).toHaveCount(10); // the board's own ten
  await expect(tiles.locator('.mt')).toHaveCount(30); // thirty tiles all told, the story's own count
  const tile = (card: ReturnType<typeof f.locator>, label: string) => card.locator('.mt', { hasText: label });
  // the green card: the pods healthy, the pool's first input
  await expect(tile(f, 'Verdict').locator('.vl .chip')).toHaveText('healthy');
  await expect(tile(f, 'Verdict').locator('.vl .chip')).toHaveClass(/ok/);
  await expect(tile(f, 'Reason').locator('.txt')).toContainText('node budget has room for 9 more harness pods');
  await expect(tile(f, 'Pool action').locator('.vl .chip')).toHaveText('grow');
  for (const [label, value] of [['Pods running', '5'], ['Pods pending', '1'], ['Pods queued', '1'], ['Pod restarts', '1'], ['Pods evicted', '1'], ['Node budget', '9'], ['Nodes', '15']] as const) {
    await expect(tile(f, label).locator('.vl')).toContainText(value); // every pods tile carries the story's number
  }
  await expect(tile(f, 'Pod restarts')).toHaveClass(/lv-warn/); // the amber tile of the oom eviction
  await expect(tile(f, 'Pods evicted')).toHaveClass(/lv-warn/); // its second amber tile, the eviction itself
  // the amber card: the cluster past its warn line, the pool's binding input, the hold the pool obeys
  await expect(tile(k, 'Verdict').locator('.vl .chip')).toHaveText('warn');
  await expect(tile(k, 'Verdict').locator('.vl .chip')).toHaveClass(/warn/);
  await expect(tile(k, 'Reason').locator('.txt')).toContainText('KV past the warn line, room for 0 more runs');
  await expect(tile(k, 'Pool action').locator('.vl .chip')).toHaveText('hold');
  for (const [label, value] of [['Grow budget', '0'], ['Running', '5'], ['Queued', '3'], ['KV used', '62'], ['ITL p95', '46'], ['TTFT p95', '310']] as const) {
    await expect(tile(k, label).locator('.vl')).toContainText(value); // every cluster tile carries the story's number
  }
  await expect(tile(k, 'Lost runs').locator('.vl')).toContainText('1');
  await expect(tile(k, 'Lost runs')).toHaveClass(/lv-bad/); // the red tile of the reload casualty
  await expect(tile(k, 'KV used')).toHaveClass(/lv-warn/); // the KV tile, amber with its own warn line
  await expect(tile(k, 'ITL p95')).toHaveClass(/lv-bad/); // the token pace past its 40 ms line, the threshold change the tile now reads
  await expect(tile(k, 'TTFT p95')).toHaveClass(/lv-warn/); // and the tail latency over its warn line, under its 4 s bad one
  // the red card: the board's own verdict, its sync behind, the numbers still read
  await expect(tile(b, 'Verdict').locator('.vl .chip')).toHaveText('bad');
  await expect(tile(b, 'Verdict').locator('.vl .chip')).toHaveClass(/crit/);
  await expect(tile(b, 'Reason').locator('.txt')).toContainText('the board sync lost graded rows');
  for (const [label, value] of [['Open instances', '287'], ['Graded', '213'], ['Failed', '42'], ['Reopened', '3'], ['Stuck rows', '3'], ['Stuck over 1h', '2'], ['Stuck over 4h', '1'], ['Sync lag', '75']] as const) {
    await expect(tile(b, label).locator('.vl')).toContainText(value);
  }
  await expect(tile(b, 'Stuck rows')).toHaveClass(/lv-warn/);
  await expect(tile(b, 'Stuck over 1h')).toHaveClass(/lv-bad/);
  await expect(tile(b, 'Stuck over 4h')).toHaveClass(/lv-bad/); // the oldest stuck rows, the deepest red
  for (const t of [tile(k, 'KV used'), tile(k, 'TTFT p95'), tile(f, 'Pods running'), tile(b, 'Graded')]) await expect(t.locator('svg')).toBeVisible({ timeout: 40_000 }); // the day of history behind the values
  // every numeric tile's sparkline reads the lv-* --sp token of its state, the colour a live chart
  // takes from its collector's own per-poll state: green under the story's lines, the KV and the
  // TTFT amber past theirs, the ITL and the event counts red
  const GREEN = 'rgb(95, 211, 154)', AMBER = 'rgb(240, 180, 90)', RED = 'rgb(242, 120, 120)';
  for (const [t, c] of [[tile(f, 'Pods running'), GREEN], [tile(f, 'Pods evicted'), AMBER], [tile(k, 'KV used'), AMBER], [tile(k, 'Lost runs'), RED], [tile(k, 'ITL p95'), RED], [tile(k, 'TTFT p95'), AMBER], [tile(b, 'Open instances'), GREEN], [tile(b, 'Stuck rows'), AMBER], [tile(b, 'Stuck over 1h'), RED]] as const) {
    await expect(t).toHaveClass(/lv-(ok|warn|bad)/);
    await expect(t.locator('.sp')).toHaveCSS('color', c);
  }
  // The shape guard, the lesson of the round the seeded day was written for: the served history is
  // the exact series the sparkline draws (the downsampled [at, value] pairs of the hist endpoint).
  // A live day renders smooth and breathes - the oldest stretch as bucket means, a real metric
  // drifting through its rises and dips - so a seeded one must too: at least fifty points, no more
  // than twelve direction turns, and never a zigzag that turns back on itself after a single step
  // (a square wave renders as two rails plus pickets, the fence the user's own live UI never shows).
  for (const [srcName, ids] of [['harness-pods', ['pods_running', 'pods_pending', 'pods_queued', 'pod_restarts', 'pods_evicted', 'node_budget', 'node_count']], ['inference-health', ['grow_budget', 'running', 'queued', 'kv_used', 'lost_runs', 'itl_p95', 'ttft_p95']], ['ticket-board', ['open', 'graded', 'failed', 'reopened', 'stuck', 'stuck_over_1h', 'stuck_over_4h', 'sync_lag_min']]] as const) {
    for (const id of ids) {
      const pts: [number, number][] = await (await page.request.get(`/api/metric-collectors/hist?ws=${ws}&name=${srcName}&id=${id}`)).json();
      expect(pts.length, `${srcName}/${id} serves ${pts.length} points`).toBeGreaterThanOrEqual(50);
      const runs: number[] = []; let prevDir = 0, run = 0, prevV: number | null = null;
      for (const [, v] of pts) {
        if (prevV !== null) {
          const d = Math.sign(v - prevV);
          if (d !== 0) { if (d === prevDir) run++; else { if (prevDir !== 0) runs.push(run); prevDir = d; run = 1; } }
        }
        prevV = v;
      }
      if (prevDir) runs.push(run);
      const turns = Math.max(0, runs.length - 1);
      expect(turns, `${srcName}/${id} changes direction ${turns} times`).toBeLessThanOrEqual(12);
      expect(Math.min(...runs), `${srcName}/${id} holds no direction for ${Math.min(...runs)} point(s), a fence the live UI never shows`).toBeGreaterThanOrEqual(2);
    }
  }
  { // the mid-run day's own texture, the traits the desk day carries too: the KV and the latencies
    // wander around their keyframe lines and spike, the counts staircase, the morning holds the
    // pre-launch churn and a poll goes missing here and there. The head is the bucket means, which
    // no live poll can shift; the tail is the raw newest edge, where the latency spikes sit.
    const served = async (name: string, id: string) => (await (await page.request.get(`/api/metric-collectors/hist?ws=${ws}&name=${name}&id=${id}`)).json()) as [number, number][];
    const head = (pts: [number, number][]) => pts.slice(0, 30).map((p) => p[1]), tail = (pts: [number, number][]) => pts.slice(-30).map((p) => p[1]);
    const distinct = (vs: number[]) => new Set(vs.map((v) => Math.round(v * 10) / 10)).size;
    const moves = (vs: number[]) => vs.filter((v, i) => i > 0 && Math.abs(v - vs[i - 1]!) > 1e-9).length;
    const kv = head(await served('inference-health', 'kv_used'));
    expect(distinct(kv)).toBeGreaterThanOrEqual(20); // a wandering day, never the keyframe's straight rails
    expect(moves(kv)).toBeGreaterThanOrEqual(20);
    const itl = await served('inference-health', 'itl_p95');
    expect(Math.max(...tail(itl))).toBeGreaterThanOrEqual(55); // the latency spike above the 40 ms line, raw at the newest edge
    expect(Math.max(...head(itl))).toBeGreaterThanOrEqual(24); // the morning's own bump survives its bucket means
    expect(Math.max(...tail(await served('inference-health', 'ttft_p95')))).toBeGreaterThanOrEqual(390); // the TTFT spike, the biggest thing on the card
    expect(Math.min(...head(await served('harness-pods', 'node_count')))).toBe(13); // the morning held a node fewer before the cluster filled up
    expect(distinct(head(await served('harness-pods', 'pods_pending')))).toBeGreaterThanOrEqual(4); // the morning's pending churn, held stretches not a flat zero
    expect(distinct(tail(await served('ticket-board', 'graded')))).toBeGreaterThanOrEqual(8); // the graded rows land in bursts, a staircase not a ramp
  }
  { // every seeded sample carries the state a real collector prints per poll, and it agrees with its
    // own value against the story's own lines: kv warn at 58, itl bad past 40 ms, ttft warn past
    // 250 ms and bad past 4 s, the event counts warn or bad from their first row, ok everywhere else
    const seeded = readFileSync(join(DATA, 'metric-collector-samples.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { source: string; at: number; v: Record<string, unknown>; m: Record<string, { state?: string }> });
    const rules: [string, string, (v: number) => string][] = [
      ['harness-pods', 'pod_restarts', (v) => (v > 0 ? 'warn' : 'ok')], ['harness-pods', 'pods_evicted', (v) => (v > 0 ? 'warn' : 'ok')],
      ['inference-health', 'kv_used', (v) => (v >= 58 ? 'warn' : 'ok')], ['inference-health', 'lost_runs', (v) => (v > 0 ? 'bad' : 'ok')],
      ['inference-health', 'itl_p95', (v) => (v > 40 ? 'bad' : 'ok')], ['inference-health', 'ttft_p95', (v) => (v > 4000 ? 'bad' : v > 250 ? 'warn' : 'ok')],
      ['ticket-board', 'stuck', (v) => (v > 0 ? 'warn' : 'ok')], ['ticket-board', 'stuck_over_1h', (v) => (v > 0 ? 'bad' : 'ok')], ['ticket-board', 'stuck_over_4h', (v) => (v > 0 ? 'bad' : 'ok')],
    ];
    for (const s of seeded) {
      for (const [src, id, rule] of rules) {
        if (s.source !== src || typeof s.v[id] !== 'number') continue; // a latency row sits a poll out, the way the real ones do
        expect(s.m[id]?.state, `${src}/${id} state at ${s.at}`).toBe(rule(s.v[id] as number));
      }
      for (const [id, v] of Object.entries(s.v)) {
        if (typeof v !== 'number' || rules.some(([src2, id2]) => src2 === s.source && id2 === id)) continue;
        expect(s.m[id]?.state, `${s.source}/${id} carries its own ok state`).toBe('ok');
      }
    }
  }
  // the panel at the width that lays a card's ten tiles out as two full rows of five (the minmax
  // tile grid drops to five columns under 1120px of content), then the zone grown to its content:
  // the auto height caps at two tile rows, and the thirty tiles of the story need six
  await expect.poll(async () => {
    await page.evaluate(() => (window as unknown as { setPanel: (p: { w: number; x: number; t: number; b: number }) => void }).setPanel({ w: 1040, x: 16, t: 56, b: 16 }));
    return Math.abs((await tiles.boundingBox())!.width - 1040);
  }).toBeLessThan(30);
  await expect.poll(() => page.evaluate((key) => {
    const b = document.getElementById('pnb-metrics')!;
    const wide = getComputedStyle(b.querySelector('.ms')!).display === 'grid';
    b.style.height = '';
    const h = Math.ceil(b.scrollHeight) + 12; // the whole content and a breath of room under the last row
    const all = JSON.parse(localStorage.getItem(key) ?? '{}');
    all.metrics = { ...all.metrics, h }; // a stored height wins over the two-row default on every later redraw
    localStorage.setItem(key, JSON.stringify(all));
    b.style.height = `${h}px`; // applied at once too: the next panel update re-reads the stored value
    return wide && b.scrollHeight - b.clientHeight <= 1; // every tile inside the zone
  }, `jarvis.panels.${ws}`)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const b = document.getElementById('pnb-metrics')!;
    const rows = [...b.querySelectorAll('.mt')].map((m) => Math.round(m.getBoundingClientRect().bottom));
    const sizes = [...new Set(rows)].sort((x, y) => x - y).map((btm) => rows.filter((r) => r === btm).length);
    return b.scrollHeight - b.clientHeight <= 1 ? sizes.join(',') : '';
  })).toBe('5,5,5,5,5,5'); // six tile rows of five: every row of the panel full, thirty tiles
  await page.mouse.move(1, 1);
  await tiles.screenshot({ path: out('eval-metrics.png') });
  await post(page, '/api/workspaces/archive', { ws });
});

// crons-panel.png: the read-only Crons panel of a watched lane, wide enough that every line reads
// whole: the schedule in mono, the description of each timer in its own cell (the description column
// is fixed 24ch by design, so the universe keeps one-line descriptions that fit it), the full prompt
// of every timer in its cell, the next fire, and the one-shot that closes the matrix says so in its
// own line, not only behind a hover. The width goes through the product's own geometry hook, the way
// a user's grip drag widens the dock.
test('crons-panel.png: three timers of a watched lane, every description and prompt line whole, the one-shot close in its own line @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 800 });
  const name = 'Lane watch';
  const ws = await seedWs(page, name, []);
  for (const [cron, prompt, description, recurring] of CRONS)
    expect((await post(page, '/api/crons', { ws, cron, prompt, description, ...(recurring ? {} : { recurring: false }) })).ok(), `${cron} created`).toBe(true);
  await open(page, name);
  const panel = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(panel).toBeVisible();
  // the wide dock: the panel through the product's own geometry hook (a late resize re-applies the
  // remembered box, so a bare css var write is gone the moment it lands), wide enough that the
  // longest prompt lands whole in its cell
  await expect.poll(async () => {
    await page.evaluate(() => (window as unknown as { setPanel: (p: { w: number; x: number; t: number; b: number }) => void }).setPanel({ w: 1260, x: 16, t: 56, b: 16 }));
    return Math.abs((await panel.boundingBox())!.width - 1260);
  }).toBeLessThan(30);
  await expect(panel.locator('.pn-title')).toHaveText('Crons');
  await expect(panel.locator('.pn-sum .chip')).toHaveText(['3 crons', '1 once']); // the header counts, the one-shot its own chip
  const rows = panel.locator('li.cr');
  await expect(rows).toHaveCount(3);
  // The rows sort by their next fire, a clock-dependent order: assert per schedule, never per place.
  const rowOf = (sched: string) => rows.filter({ hasText: sched });
  await expect(rowOf('*/15 * * * *').locator('.cr-sched')).toHaveText('*/15 * * * *'); // the schedule in mono
  await expect(rowOf('*/15 * * * *').locator('.cr-description')).toHaveText('The lane heartbeat'); // the note in its own cell
  await expect(rowOf('*/15 * * * *').locator('.cr-prompt')).toHaveText('Run check: the graded counts, the stuck instances, the pod and cluster verdicts.'); // the prompt in the cell
  await expect(rowOf('30 9 * * *').locator('.cr-description')).toHaveText('What the payer reads');
  await expect(rowOf('30 9 * * *').locator('.cr-prompt')).toHaveText('Morning digest: pass rates per lane, spend against each ceiling, the pod and cluster verdicts.');
  // the one-shot says so in its own line: the close timer is visibly a single fire, no hover needed
  await expect(rowOf('0 21 * * *').locator('.cr-description')).toHaveText('The one-shot close');
  await expect(rowOf('0 21 * * *').locator('.cr-prompt')).toHaveText('Close the matrix once, then this timer deletes itself: fold the final lanes and send the matrix report.');
  for (const sched of ['*/15 * * * *', '30 9 * * *', '0 21 * * *']) await expect(rowOf(sched).locator('.cr-meta')).toHaveText(/^next /); // the visible meta is the next fire
  await expect(rowOf('0 21 * * *')).toHaveAttribute('title', /once/); // and the once flag rides the hover too
  // the readability self-check: no cell clipped to its ellipsis, every description and prompt line
  // whole on screen, the shot needs no hover to read
  const clipped = await panel.evaluate((p) => [...p.querySelectorAll('.cr-sched, .cr-description, .cr-prompt, .cr-meta')]
    .filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.className));
  expect(clipped).toEqual([]);
  await page.mouse.move(1, 1);
  await panel.screenshot({ path: out('crons-panel.png') });
  await post(page, '/api/workspaces/archive', { ws });
});

// runners-batch.png: the Runners dialog on the harness-runs batch source. One batch of the source
// covers every due harness run of the Bugport lanes (the manifest's batch flag), so a poll costs
// one process however many runs are due; the Jobs tab shows the watch of the mid-run hour: five
// live runs at their patch, verify and setup steps, the healed rerun among them, and the two
// freshest graded runs, one done, the cluster-reload failure with its cause inline. The three
// counters of the source (the row chip, the tab badge and the Running now count) agree.
// The same scene then grows the board to all nine runs of the mid-run hour and shoots jobs-panel.png,
// the flat Jobs panel the doc's watching chapter embeds: the failed run with its error inline, the
// live runs with their spends, the header chips counting them.
// The jobs board's own column order, the pipeline's pattern on the flat board: the run id first,
// the job's title second, then the run's own facts, the three runner columns grouped after the
// progress, the time and the cost last. The keys are the column system's own (columns.js), the
// saved order of `jarvis.colorder.<ws>.jobs`.
const JOBS_COLS = ['id', 'name', 'step', 'det', 'prog', 'runnerSource', 'f-runner', 'f-region', 'dur', 'cost'];
test('runners-batch.png + jobs-panel.png: the batch source dialog, then the flat board of all nine runs @docs', async ({ page }) => {
  test.setTimeout(150_000);
  const src = batchSrc();
  await approveIf(page);
  const name = 'Harness board', ws = await seedWs(page, name, []);
  // The mid-run hour of the number universe, the same rows jobs-panel.png carries. The dialog's
  // 860px frame holds the five live runs and two graded ones whole; the board of jobs-panel.png
  // keeps all nine, it lives in a panel that grows.
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  src.set('pb-9040', { state: 'done', label: TICKETS[210].title, progress: { done: 34, total: 34 }, startedAt: ago(17), finishedAt: ago(6), costUsd: 0.44, link: 'https://bugport.test/runs/pb-9040', fields: { runner: 'east-3', region: 'east' } });
  src.set('pb-9039', { state: 'failed', label: TICKETS[212].title, error: 'the harness lost the run at the cluster reload, no verifier rewards', progress: { done: 16, total: 24 }, startedAt: ago(34), finishedAt: ago(21), costUsd: 0.35, link: 'https://bugport.test/runs/pb-9039', fields: { runner: 'west-4', region: 'west' } });
  const RUNS = ['pb-9041', 'pb-9042', 'pb-9043', 'pb-9044', 'pb-9045', 'pb-9039', 'pb-9040'];
  await open(page, name);
  // the board's own saved order, before the first rows render: the run id first, the job's title
  // second, the same preference a drag of the header writes
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.jobs`, JSON.stringify(JOBS_COLS)]);
  await watchRunners(page, ws, src.name, RUNS);
  await expect(page.locator('#panels li.jr').filter({ hasText: 'pb-9041' })).toBeVisible(); // the Jobs panel holds the runs before the dialog opens
  await expect(page.locator('#panels li.jr').filter({ hasText: 'pb-9045' })).toContainText('cms-platform: the draft autosave overwrites a block'); // the panel's Job column carries the instance, the dialog's rows stay ids
  // One batch already served every due run: the fake source logs one process line per batch.
  const sweeps = readFileSync(join(src.jobs, 'sweeps.log'), 'utf8').split('\n').filter(Boolean);
  expect(sweeps.some((l) => l.split(' ').sort().join(' ') === [...RUNS].sort().join(' ')), `sweeps.log holds no one-batch line: ${sweeps.join(' | ')}`).toBe(true);
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.evaluate(async (id) => { const W = window as any; await W.loadRunnerSources(); W.openRunnerSources((await (await fetch('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, ws);
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  const row = dlg.locator(`.md-row[data-name="${src.name}"]`);
  await expect(row).toContainText('Harness runs'); // the label reads, not the folder id
  await expect(row.locator('.chip')).toHaveText(['Approved', '5 running']); // the approval pin and the live count of the five harness runs
  await row.click();
  const jobsTab = dlg.getByRole('tab', { name: 'Jobs' });
  await jobsTab.click();
  await expect(jobsTab).toContainText('5'); // the tab badge counts the same five as the row chip
  const detail = dlg.locator('.md-detail');
  await expect(detail.locator('.rd-h5', { hasText: 'Running now' }).locator('small')).toHaveText('5 jobs'); // and the heading counts them too: the counters agree
  for (const id of RUNS) await expect(dlg.locator(`.jr-tab[data-job="${id}"]`)).toBeVisible(); // one row per run of the lane, every row on screen
  // every row sits whole inside the pane: nothing cut at the bottom edge, the finished runs included
  expect(await dlg.evaluate((d) => {
    const pane = d.querySelector('.md-detail')!.getBoundingClientRect();
    return [...d.querySelectorAll('.jr-tab')].every((r) => { const b = r.getBoundingClientRect(); return b.top >= pane.top - 1 && b.bottom <= pane.bottom + 1; });
  })).toBe(true);
  expect(await detail.locator('.rd-h5', { hasText: 'Recent finished' }).isVisible()).toBe(true);
  const subOf = (id: string) => dlg.locator(`.jr-tab[data-job="${id}"] .jr-sub`);
  // the progress and the spend ride every row that carries them
  for (const [id, prog, cost] of [['pb-9041', '14/26', '$0.34'], ['pb-9042', '26/34', '$0.29'], ['pb-9043', '9/22', '$0.36'], ['pb-9044', '2/24', '$0.08'], ['pb-9045', '11/18', '$0.41'], ['pb-9040', '34/34', '$0.44'], ['pb-9039', '16/24', '$0.35']] as const) {
    await expect(subOf(id)).toContainText(prog);
    await expect(subOf(id)).toContainText(cost);
  }
  await expect(subOf('pb-9040')).toContainText('ran 11 min'); // the finished runs keep their span, the way jobs-panel.png tells it
  await expect(subOf('pb-9039')).toContainText('ran 13 min');
  await expect(dlg.locator('.jr-tab[data-job="pb-9039"]')).toContainText('the harness lost the run at the cluster reload'); // the failure reads inline
  await expect(dlg.locator('.jr-tab[data-job="pb-9039"] .chip')).toHaveText('Failed'); // the failed run of the lane
  await expect(dlg.locator('.jr-tab[data-job="pb-9041"] .chip')).toHaveText('Running'); // and the patch run still at work
  // no id, sub or error line clips: every row reads whole
  expect(await dlg.evaluate((d) => [...d.querySelectorAll('.jr-id, .jr-sub, .jr-err')].every((e) => e.scrollWidth <= e.clientWidth + 1))).toBe(true);
  // no fixture vocabulary and no second row under the same label: the dialog tells the product story only
  await expect(dlg).not.toContainText('Deterministic');
  await expect(dlg).not.toContainText('FAKE_');
  await expect(dlg.locator('.md-list .md-name', { hasText: 'Harness runs' })).toHaveCount(1);
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: out('runners-batch.png') });
  await page.keyboard.press('Escape');
  // jobs-panel.png: the same moment's flat board, all nine runs of the mid-run hour. The two graded
  // runs the dialog's 860px frame left out join the watch, the board grows to its content, and the
  // header chips count what the caption quotes: the failed run with its error inline, the live runs
  // with their spends, the finished runs with their spans and their spends.
  src.set('pb-9037', { state: 'done', label: TICKETS[211].title, progress: { done: 22, total: 22 }, startedAt: ago(23), finishedAt: ago(14), costUsd: 0.42, link: 'https://bugport.test/runs/pb-9037', fields: { runner: 'west-1', region: 'west' } });
  src.set('pb-9038', { state: 'done', label: TICKETS[209].title, progress: { done: 26, total: 26 }, startedAt: ago(36), finishedAt: ago(28), costUsd: 0.38, link: 'https://bugport.test/runs/pb-9038', fields: { runner: 'east-3', region: 'east' } });
  await watchRunners(page, ws, src.name, ['pb-9037', 'pb-9038']);
  const jobs = page.locator('#panels section.pn[data-panel="jobs"]');
  await expect(jobs.locator('li.jr')).toHaveCount(9, { timeout: 30_000 }); // the flat board of all nine runs, live and finished
  await page.setViewportSize({ width: 2200, height: 1400 });
  await expect.poll(async () => {
    // the product's own geometry hook, not the bare css var: a resize event re-applies the
    // module's panelBox, and a bare --panel-w write would fold the panel back to its stepped
    // default mid-shot
    await page.evaluate(() => (window as unknown as { setPanel: (p: { w: number; x: number; t: number; b: number }) => void }).setPanel({ w: 1120, x: 16, t: 56, b: 16 }));
    return Math.abs((await jobs.boundingBox())!.width - 1120);
  }).toBeLessThan(30);
  await growZones(page, ws, ['jobs']);
  await expect(jobs.locator('.pn-sum')).toHaveAttribute('title', '1 failed, 5 running, 3 done'); // the summary's title carries every count, a folded chip too
  await expect(jobs.locator('.pn-sum .chip').first()).toHaveText('1 failed'); // failed sorts first
  await expect(jobs.locator('.pn-sum .chip').filter({ hasText: 'running' })).toHaveText('5 running'); // the five live harness runs
  for (const [id, cost] of [['pb-9041', '$0.34'], ['pb-9042', '$0.29'], ['pb-9043', '$0.36'], ['pb-9044', '$0.08'], ['pb-9045', '$0.41'], ['pb-9037', '$0.42'], ['pb-9038', '$0.38'], ['pb-9039', '$0.35'], ['pb-9040', '$0.44']] as const) {
    await expect(jobRow(page, src.name, id).locator('.cost')).toHaveText(cost, { timeout: 30_000 }); // the spend of every row, the caption's own list
  }
  const failed = jobRow(page, src.name, 'pb-9039');
  await expect(failed).toHaveClass(/\bst-failed\b/); // the red state edge
  await expect(failed.locator('.err')).toContainText('the harness lost the run at the cluster reload'); // the cause rides the row's own line
  await expect(failed.locator('.dur')).toContainText('finished'); // an ended run keeps its stamp
  for (const ref of ['pb-9041', 'pb-9042', 'pb-9043', 'pb-9044', 'pb-9045']) await expect(jobRow(page, src.name, ref).locator('.dur')).toHaveText(/^running \d+m$/, { timeout: 30_000 }); // the live time of every running row
  for (const ref of ['pb-9041', 'pb-9042', 'pb-9043', 'pb-9044', 'pb-9045', 'pb-9037', 'pb-9038', 'pb-9039', 'pb-9040']) await expect(jobRow(page, src.name, ref).locator('.id')).toHaveAttribute('href', `https://bugport.test/runs/${ref}`); // every job id links to its run, the finished and failed rows too: one tracker, every ticket
  await expect(jobRow(page, src.name, 'pb-9045').locator('.lab')).toHaveText('cms-platform: the draft autosave overwrites a block'); // the healed rerun's instance
  await expect(jobRow(page, src.name, 'pb-9040').locator('.prog .bar')).toHaveAttribute('aria-label', '34 of 34 Done'); // the freshest finished run, all 34 of 34 tests, the chip's own word
  await expect(jobRow(page, src.name, 'pb-9040')).toHaveClass(/\bst-done\b/); // the dim done edge of a graded instance
  await expect(jobRow(page, src.name, 'pb-9040').locator('.xb')).toBeVisible(); // a finished row keeps its remove button
  await expect(jobs.locator('.jf')).toHaveCount(0); // the runner filter button renders only with two or more runners: one source, no footer
  await expect(jobs.locator('.ch .chc')).toHaveText(['Id', 'Job', 'Step', 'Detail', 'Progress', 'Runner', 'runner', 'region', 'Time', 'Cost']); // the user's own order: the run id first, the job's title second, the runner trio grouped after the progress
  await page.mouse.move(1, 1);
  await jobs.screenshot({ path: out('jobs-panel.png') });
  await post(page, '/api/workspaces/archive', { ws });
});

// collectors-dialog.png: the Metric collectors dialog of the lane's watch at the mid-run hour, the
// showcase-owned twin of the dialogs spec's root spare. The Harness pods collector is selected: the
// healthy verdict strip with the headline pod count and the sparkline of the day of history behind it
// (the sample log still holds the mid-run day the metrics scene wrote, so this scene's sink reads it
// whole), the Inference cluster and Ticket board rows beside it, and the failing Verifier status row:
// its refused poll reads in the row itself and its detail carries the HTTP 503 for anyone who clicks.
// The day's numbers agree with the universe, and a failed collector never reaches a Metrics panel
// card: the panel behind the dialog shows three cards while all four collectors are polled.
test('collectors-dialog.png: the healthy strip with its day of history, the failing Verifier row with its 503 @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const src = batchSrc();
  const pods = fakeMetricCollector({ label: 'Harness pods', description: 'Harness pods of the Bugport lanes: verdict, budget reason, the pod counts, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'harness-pods', 'HARNESS_API_URL');
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'inference-health', 'INFERENCE_API_URL');
  const board = fakeMetricCollector({ label: 'Ticket board', description: 'The tracker board of the Bugport lanes: open, graded and stuck instances, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'ticket-board', 'TRACKER_BOARD_URL');
  const verifier = fakeMetricCollector({ label: 'Verifier status', description: 'The verifier status board of the Bugport lanes: graded and pending verifications, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'verifier-status', 'VERIFIER_STATUS_URL');
  await approveColl(page, pods); await approveColl(page, cluster); await approveColl(page, board); await approveColl(page, verifier); // idempotent: the dialogs spec of a family run approves the same names before this scene ever runs
  // the mid-run hour's own poll, the values the day's newest edge already carries: the three live rows of the watch
  pods.set([
    { id: 'verdict', label: 'Verdict', value: 'healthy', state: 'ok' },
    { id: 'reason', label: 'Reason', value: 'node budget has room for 9 more harness pods', text: true },
    { id: 'action', label: 'Pool action', value: 'grow' },
    { id: 'pods_running', label: 'Pods running', unit: 'pods', headline: true, value: 5, state: 'ok' },
    { id: 'pods_pending', label: 'Pods pending', unit: 'pods', value: 1, state: 'ok' },
    { id: 'pods_queued', label: 'Pods queued', unit: 'pods', value: 1, state: 'ok' },
    { id: 'pod_restarts', label: 'Pod restarts', value: 1, state: 'warn' },
    { id: 'pods_evicted', label: 'Pods evicted', unit: 'pods', value: 1, state: 'warn' },
    { id: 'node_budget', label: 'Node budget', unit: 'pods', value: 9, state: 'ok' },
    { id: 'node_count', label: 'Nodes', value: 15, state: 'ok' },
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
    { id: 'open', label: 'Open instances', value: 287, state: 'ok' },
    { id: 'graded', label: 'Graded', value: 213, state: 'ok' },
    { id: 'failed', label: 'Failed', value: 42, state: 'ok' },
    { id: 'reopened', label: 'Reopened', value: 3, state: 'ok' },
    { id: 'stuck', label: 'Stuck rows', value: 3, state: 'warn' },
    { id: 'stuck_over_1h', label: 'Stuck over 1h', value: 2, state: 'bad' },
    { id: 'stuck_over_4h', label: 'Stuck over 4h', value: 1, state: 'bad' },
    { id: 'sync_lag_min', label: 'Sync lag', unit: 'min', value: 75, state: 'ok' },
  ]);
  verifier.set([{ id: 'graded', label: 'Graded verifications', value: 213 }, { id: 'pending', label: 'Pending verifications', value: 4 }]); // the samples dir needs its out.json, or the script reads the wrong folder once it fails
  verifier.mode('exit:HTTP 503 from the verifier status board, the poll backs off'); // the verifier feed refuses the poll, the failure reads in the row
  const name = 'Lane watch', ws = await seedWs(page, name, []);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [pods.name, cluster.name, board.name, verifier.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws); // the panel behind the dialog: three cards, the failed one never reaches it
  await open(page, name);
  await expect.poll(async () => (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'metrics')?.data?.sources?.length).toBe(4); // all four polled at least once, the failed one rides the payload's badge
  await expect.poll(async () => (await (await page.request.get(`/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === verifier.name)?.fail?.error, { timeout: 40_000 }).toContain('HTTP 503'); // the refused poll is on record
  const tiles = page.locator('#panels section.pn[data-panel="metrics"]');
  await expect(tiles.locator('.ms')).toHaveCount(3, { timeout: 30_000 }); // a failed collector never reaches a Metrics panel card
  await expect(tiles.locator('.ms[data-src="verifier-status"]')).toHaveCount(0);
  await page.setViewportSize({ width: 1860, height: 1160 });
  await page.evaluate(async (id) => { const W = window as any; await W.loadMetricCollectors(); W.openMetricCollectors((await (await fetch('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, ws);
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  const podsRow = dlg.locator(`.md-row[data-name="${pods.name}"]`), failRow = dlg.locator(`.md-row[data-name="${verifier.name}"]`);
  await expect(podsRow).toBeVisible();
  await expect(podsRow).toContainText('Harness pods'); // the label reads, not the folder id
  await expect(dlg.locator(`.md-row[data-name="${cluster.name}"]`)).toContainText('Inference cluster');
  await expect(dlg.locator(`.md-row[data-name="${board.name}"]`)).toContainText('Ticket board');
  await expect(failRow).toContainText('Verifier status');
  await expect(failRow.locator('.chip')).toHaveText('Failed'); // the red verdict chip of the refused poll
  await expect(failRow.locator('.chip')).toHaveClass(/crit/);
  await expect(failRow).toContainText('HTTP 503'); // the 503 of the refused poll reads in the row itself
  await failRow.click(); // the error sits in its detail for anyone who clicks
  await expect(dlg.locator('.fail-box')).toContainText('HTTP 503 from the verifier status board, the poll backs off');
  await podsRow.click(); // the shot shows the healthy one selected, the failing row stays in the list
  await expect(podsRow).toHaveClass(/sel/);
  const strip = dlg.locator('.coll-live');
  await expect(strip.locator('.coll-verdict')).toHaveText('healthy'); // the green verdict chip
  await expect(strip.locator('.coll-verdict')).toHaveClass(/ok/);
  await expect(strip.locator('.coll-lastpoll')).toHaveText(/^(just now|\d+ min ago)$/); // the age of the last poll
  await expect(strip.locator('.coll-value')).toHaveText('5 pods'); // the headline value of the mid-run hour
  await expect(strip.locator('.coll-spark svg')).toBeVisible({ timeout: 40_000 }); // the sparkline of the day of history behind the value
  { // the day behind the sparkline: the served series the strip draws, the mid-run day whole
    const pts: [number, number][] = await (await page.request.get(`/api/metric-collectors/hist?ws=${ws}&name=harness-pods&id=pods_running`)).json();
    expect(pts.length, `the day serves ${pts.length} points`).toBeGreaterThanOrEqual(50);
    expect(pts.at(-1)![1]).toBe(5); // the newest at the mid-run hour's five pods
  }
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: out('collectors-dialog.png') });
  await page.keyboard.press('Escape');
  // The failing feed is this shot's story only: the collector stays approved on the shared server, and the
  // telegram spec's full-page shots after this one would carry its red cross badge on every inherited tab.
  verifier.mode('ok');
  await post(page, '/api/workspaces/archive', { ws });
});

// collectors-dependents.png: the review pane of an update proposal of the Inference cluster
// collector, one of the two the walked lane's pool ticks on. The lane's catalog spec names both
// collectors in its pool_autoscale, so the proposal carries the dependents guard: the cyan pipeline
// chip beside the head, the muted pipeline names line under it, the amber warning bar above the
// buttons - informational, never a refusal. The pane also holds the code-first review with the
// opened-files count, and the review viewer shows the proposal's own files word for word, so they
// read like a live operator's draft, never like a fixture.
test('collectors-dependents.png: the review pane of a proposal the lane ticks on, the dependents guard @docs', async ({ page }) => {
  test.setTimeout(120_000);
  const cluster = fakeMetricCollector({ label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue and latency, one sample per poll.', pollS: 15, timeoutS: 30 }, undefined, 'inference-health', 'INFERENCE_API_URL');
  await approveColl(page, cluster); // idempotent: the scene before this one approved the same name and hash
  const name = 'Collector review', notes = tmp('cnotes'), ws = await createWs(page, name, { notes });
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [cluster.name] })).ok()).toBe(true);
  cluster.set([ // the lane's watch reads the mid-run hour, the story's own numbers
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
  // the walked lane's catalog spec ticks its autoscale on the two collectors: the dependents join
  // names the lane. JSON is the YAML parser's own subset, and the shape is the lane spec itself with
  // the mid-run hour's three instances as its visible stretch; the lane is never started here.
  const pipes = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(pipes, { recursive: true });
  writeFileSync(join(pipes, `${PID}.yaml`), `${JSON.stringify({ ...laneSpec(false), source: { kind: 'list', items: [TICKETS[213], TICKETS[214], TICKETS[215]] } }, null, 2)}\n`);
  // the update: the same collector name from a hand-written draft folder, one new metric row in its
  // program - a real-looking manifest (a plausible stored endpoint, no fixture paths) and a sample
  // script with none of the e2e vocabulary, because the review viewer shows both files word for word
  const upd = {
    name: cluster.name,
    dir: draftFolder(cluster.name, {
      'manifest.json': JSON.stringify({ schema: 1, name: cluster.name, label: 'Inference cluster', description: 'The inference cluster the lanes drive: verdict, grow budget, queue, latency and the new KV headroom, one sample per poll.', command: ['node', 'sample.js'], pollS: 15, timeoutS: 30, env: { set: { INFERENCE_API_URL: 'http://inference-internal:8080' } } }, null, 2) + '\n',
      'sample.js': '// Samples the inference cluster once per poll: grow budget, queue, latency and the new KV headroom.\n// The endpoint is the INFERENCE_API_URL env the manifest stores; a refused poll exits 1, so the panel\n// names the failed poll instead of showing stale rows.\nasync function main() {\n  const r = await fetch(`${process.env.INFERENCE_API_URL}/stats`);\n  if (!r.ok) { console.error(\'inference stats endpoint refused the poll\'); process.exit(1); }\n  const s = await r.json();\n  console.log(JSON.stringify({ schema: 1, metrics: [\n    { id: \'grow_budget\', label: \'Grow budget\', unit: \'runs\', value: s.growBudget },\n    { id: \'running\', label: \'Running\', value: s.running },\n    { id: \'queued\', label: \'Queued\', value: s.queued },\n    { id: \'kv_used\', label: \'KV used\', unit: \'%\', value: s.kvUsed },\n    { id: \'kv_headroom\', label: \'KV headroom\', unit: \'runs\', value: s.kvHeadroom },\n    { id: \'lost_runs\', label: \'Lost runs\', value: s.lostRuns },\n    { id: \'itl_p95\', label: \'ITL p95\', unit: \'ms\', value: s.itlP95 },\n    { id: \'ttft_p95\', label: \'TTFT p95\', unit: \'ms\', value: s.ttftP95 },\n  ] }));\n}\nmain();\n',
    }),
  };
  await open(page, name);
  expect(await callTool(page, ws, 'propose_metric_collector', { name: upd.name, dir: upd.dir, report: 'metric-collector-check OK: 8 rows, no warnings' })).toContain('waiting');
  await expect(page.locator(`#asks [data-metric-collector="${upd.name}"]`)).toBeVisible(); // the approval card above the chat
  await page.setViewportSize({ width: 1860, height: 1160 });
  await page.evaluate(() => { const W = window as any; W.loadMetricCollectors(); W.openMetricCollectors(); }); // the global view: every collector of the server
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  const instRow = dlg.locator(`.md-row[data-name="${cluster.name}"]`);
  await expect(instRow).toContainText('Inference cluster'); // the installed row keeps its place
  const propRow = dlg.locator(`.md-row[data-name^="${cluster.name}:"]`); // a proposal keys on name and hash
  await expect(propRow).toContainText('Inference cluster'); // the update proposal reads as the same collector
  await expect(propRow.locator('.chip')).toHaveText('Not approved');
  await propRow.click(); // the proposal's own review pane
  const detail = dlg.locator('.md-detail');
  await expect(detail.locator('.coll-head .coll-name')).toHaveText('Inference cluster');
  await expect(detail.locator('.coll-head .chip.dep')).toHaveText('1 pipeline'); // the cyan dependents chip: the lane ticks on this collector
  await expect(detail.locator('.coll-head .chip.dep')).toHaveCSS('color', 'rgb(79, 216, 255)');
  await expect(detail.locator('.coll-deps')).toHaveText(`pipelines: ${PID}`); // the muted names line under the head
  await expect(detail.locator('.coll-deps')).toHaveCSS('color', 'rgb(147, 169, 185)');
  await expect(detail.locator('.rd-desc')).toContainText('KV headroom'); // the updated description
  await expect(detail.locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible(); // the files load into the viewer
  await expect(detail.locator('.code-pre')).toContainText('INFERENCE_API_URL'); // the manifest is the file on screen, not a stub
  for (const bad of ['/tmp', 'FAKE_', 'e2e']) await expect(detail.locator('.code-pre')).not.toContainText(bad); // no scratch paths, no fixture vocabulary
  await expect(detail.locator('.rd-apwhy')).toHaveText('Both files opened (1 of 2)'); // the opened-file count, one file seen so far
  await expect(detail.getByRole('button', { name: 'Approve' })).toBeDisabled(); // the review gate holds until every file was opened
  await expect(detail.getByRole('button', { name: 'Reject' })).toBeVisible();
  const warn = detail.locator('.warnbar');
  await expect(warn).toContainText(`Changing this collector affects 1 pipeline: ${PID}`); // the amber warning bar, the guard is informational
  await expect(warn).toHaveCSS('border-left-color', 'rgb(240, 180, 90)');
  // the second file opened: the count reaches its goal, Approve unlocks, the pane keeps the chip and the line
  await detail.locator('.code-tab[aria-selected="false"]').first().click();
  await expect(detail.locator('.code-pre')).toContainText('kv_headroom'); // the program file is the file on screen now
  for (const bad of ['/tmp', 'FAKE_', 'e2e']) await expect(detail.locator('.code-pre')).not.toContainText(bad); // the same clean-read rule on the script
  await expect(detail.locator('.rd-apwhy')).toHaveText('Both files opened');
  await expect(detail.getByRole('button', { name: 'Approve' })).toBeEnabled();
  await expect(detail.locator('.coll-head .chip.dep')).toHaveText('1 pipeline'); // still in frame at the top of the pane
  await page.mouse.move(1, 1);
  // the dialog rebuilds on its 15 s poll and replaces the detail node: a capture that dies on the
  // detach is a retry, the poll runs until one lands on a live node
  await expect.poll(async () => {
    try { await detail.screenshot({ path: out('collectors-dependents.png') }); return true; }
    catch { return false; }
  }, { timeout: 30_000 }).toBe(true);
  await page.keyboard.press('Escape');
  // the decision is the user's alone: reject the update from here, so the installed version stays
  const p = (await (await page.request.get('/api/metric-collectors')).json()).proposals.find((x: any) => x.name === upd.name);
  expect((await post(page, '/api/metric-collectors/reject', { name: upd.name, hash: p.hash, reason: 'the KV headroom row lands with the reload fix' })).ok()).toBe(true);
  await post(page, '/api/workspaces/archive', { ws });
});

// The column order of the lane's panel for the two autoscale shots: the walked lane's own keys
// without its fleet checks (PIPE_COLS minus the three c-fleet entries), the instance id first, the
// title second, the same preference the mid-run scene stores.
const POOL_COLS = ['ticket', 'title', 'status', 'retry', 'prog', 'who', 'dur'];

// pipeline-autoscale-panel.png + pipeline-autoscale-manual.png: the ops loop of the walked lane. The
// same seeded lane without its checks block (the ops chapter watches the pool, not the scoreboard),
// the panel at the wide dock's own width with the Step and Steps columns behind the "#" button the
// way the family's wide pictures keep them: first the cyan AUTO tag beside the stepper while
// autoscale owns the pool, then the same pool after a manual change, the stepper amber and the Auto
// button beside it.
test('pipeline-autoscale-panel.png + pipeline-autoscale-manual.png: the AUTO tag, then the amber manual state with the Auto button @docs', async ({ page }) => {
  test.setTimeout(150_000);
  const src = batchSrc();
  await page.setViewportSize({ width: 2200, height: 1400 });
  await approveIf(page); // the watch of the five live rows reads the same batch source
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  const name = 'Pool watch', ws = await seedWs(page, name, laneMidRunEvents(false));
  await open(page, name);
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(POOL_COLS)]);
  await setHidden(page, ws, `pipeline:${PID}`, '["status","prog"]'); // the Step and Steps columns stay behind the "#" button, the way a wide dock keeps them
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '282 queued', '213 done', '500 total']); // the chips of the same mid-run hour
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO'); // the cyan tag: autoscale owns the pool
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the pool the first tick grew
  await expect(rows.locator('.ch button.cb b')).toHaveText('2'); // the "#" badge counts the hidden Step and Steps columns, both filled
  await expect(rows.locator('.ch .chc')).toHaveText(['Ticket', 'Title', 'Retry', 'Agent / run', 'Time']); // no check columns in this lane's spec, the healed badge keeps the Retry column on screen
  for (const [n, ref] of [[215, 'pb-9041'], [216, 'pb-9042'], [217, 'pb-9043'], [218, 'pb-9044'], [214, 'pb-9045']] as const) {
    await expect(line(page, PID, inst(n)).locator('.pwho')).toContainText(ref); // every row carries its harness run
  }
  await expect(line(page, PID, inst(214)).locator('.prt')).toHaveText('healed 1'); // the healed rerun tells its auto-heal count
  await shootLane(page, ws, 'pipeline-autoscale-panel.png', 860, 60); // the wide dock's width, the density check keeps the Title track filled
  // a manual value suspends autoscale: the tag goes, the stepper turns amber and the Auto button appears
  expect((await post(page, `/api/pipelines/${PID}/pool`, { ws, value: 4 })).ok()).toBe(true);
  await expect(rows.locator('.pn-auto')).toHaveCount(0);
  await expect(rows.locator('.pn-step')).toHaveClass(/\bmanual\b/); // the amber tint of a suspended autoscale
  await expect(rows.locator('.pn-step-n')).toHaveValue('4');
  await expect(rows.getByRole('button', { name: `Hand the pool of pipeline ${PID} back to autoscale` })).toBeVisible(); // the amber Auto button
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '282 queued', '213 done', '500 total']); // a smaller pool stops no agent, starts nothing new
  await shootLane(page, ws, 'pipeline-autoscale-manual.png', 860, 60);
  await post(page, '/api/workspaces/archive', { ws });
});

// watch-desk.png: the watch desk of the walked lane at its mid-run hour, the showcase-owned twin of
// the app spec's root spare. Three pins of the daily asks on the orbit around Jarvis (the Status ask,
// the freeze check, the digest request), the lane's panel and the crons of the watch grown in the
// dock, and the chat carrying the green autoscale episode of the day in the product's own words and
// the doc's own order - the grow of the first tick, the hold on the cluster's row, the shrink
// through the reload, the hold that kept it at 4 and the grow back when the queue refilled - closed
// by the Status pin's turn. The Pipeline notices filter hides those lines by default (the root spare
// shows none of them for exactly that reason), so this scene turns the filter on for this workspace
// first, and the capture proves the episode in frame: every green line's bounding box sits inside
// the log's visible window before the shot.
test('watch-desk.png: three pins on the orbit, the green autoscale episode in the visible chat window @docs', async ({ page }) => {
  test.setTimeout(180_000);
  const src = batchSrc();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await approveIf(page); // the five watch rows read the same batch source
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  // The day's episode, the product's own words (pipeline-wiring's announce) and the doc's own order.
  // The five lines are the last block of the chat above the Status pin's turn, so the whole episode
  // sits inside the visible window with the turn under it; the matching pipeline_pool events carry
  // the reasons, and the pool's own last event leaves it at 5.
  const HOLD = 'collector inference-health row "action" says hold', SHRINK = 'collector inference-health row "action" says shrink';
  const poolAt = (min: number, o: object) => ({ type: 'pipeline_pool', pid: PID, at: Date.now() - min * 60_000, source: 'auto', ...o });
  const name = 'Bugport watch';
  const ws = await seedWs(page, name, [
    user('The matrix is frozen at eight lanes. Start the walked one, Meridian 4.2 on Loom, and keep me out of it unless money is involved.'),
    said('arbiter', 'Lane launched: one full pass over the 500 frozen instances, submit, wait and grade, pool of 4 with autoscale 4 to 12 on the pod and cluster action rows, ceiling $240. The watch is mine, you read the digest.'),
    reported('arbiter', '', 0.01),
    user('The pods have room for nine more. Why does the pool sit at five?'),
    said('arbiter', 'The cluster is the binding side: its KV share leaves room for zero more runs at this width, so its action row says hold. The autoscale reads the worst of the two rows, and five is the widest the lane honestly runs.'),
    reported('arbiter', '', 0.03),
    user('Why is the queue chip at 282?'),
    said('arbiter', 'The pool holds five at a time and the shuffle spreads the five repos across every stretch, so the queue drains at about eleven minutes an instance. At this pace the pass closes before the evening digest.'),
    reported('arbiter', '', 0.06),
    user('Did the freeze check pass this morning?'),
    said('arbiter', 'It did: every due instance id matched the frozen list, no drift. The check rides the afternoon batch again, the digest carries its line.'),
    reported('arbiter', '', 0.10),
    user('The tracker board fell behind on graded rows. Did we lose grades?'),
    said('arbiter', 'No: the board sync is behind, the grades are safe on the lane\'s own ledger. The board collector says so in red, the digest names the counts, and the sync heals on its own.'),
    reported('arbiter', '', 0.15),
    user('What reaches me, under the rule book?'),
    said('arbiter', 'Money class only: a rate limit, a quota, an expired key. The oom class heals itself, the reload class reruns, and nothing else wakes you.'),
    reported('arbiter', '', 0.21),
    user('An oom took a harness pod around noon. What happened?'),
    said('arbiter', 'The pod died mid-patch, the grade named the class, the heal rule reran the instance into submit and the rerun took the freed slot. Nobody was asked; the healed badge tells it on the board.'),
    reported('arbiter', '', 0.28),
    user('And the cluster reload that lost a run?'),
    said('arbiter', 'The pool breathed exactly once: the cluster said shrink through the reload, the pool stepped to 4 for ten minutes, then grew back when the queue refilled. The lines sit below, each with its reason.'),
    reported('arbiter', '', 0.36),
    autoLine(`autoscale grows the pool of ${PID}: 4 -> 5`), // the first tick, both action rows said grow
    autoLine(`autoscale holds the pool of ${PID}: ${HOLD}`), // the cluster binds from the second tick on
    autoLine(`autoscale shrinks the pool of ${PID}: ${SHRINK}, 5 -> 4`), // the reload episode
    autoLine(`autoscale holds the pool of ${PID}: ${HOLD}`),
    autoLine(`autoscale grows the pool of ${PID}: 4 -> 5`), // the queue refilled, the pool grew back
    user('Status of the lane please.'), // the Status pin's turn: the prompt the pin sends
    said('arbiter', 'Mid-run hour: 213 of the 500 graded, five harness runs live, the pool back at 5 under the cluster hold, spend on pace under the ceiling. Nothing waits on you.'),
    reported('arbiter', '', 0.45),
    session('arbiter'),
    ...laneMidRunEvents(false), // the compact lane: no check columns, the same watch source
    poolAt(38, { pool: 4, reason: SHRINK }),
    poolAt(33, { pool: 4, reason: HOLD }),
    poolAt(28, { pool: 5 }), // the grow event carries no reason, the way the product writes it
  ]);
  // The pins of the daily asks, the story's own three. A family run shares the server with the app
  // spec, whose watch desk leaves its pins in the global list: this desk starts from the empty list,
  // so the orbit tells this scene alone.
  for (const p of (await (await (await page.request.get(`/api/pins?ws=${ws}`)).json() as { pins?: { id: string }[] }).pins ?? [])) expect((await post(page, '/api/pins/delete', { ws, id: p.id })).ok(), `pin ${p.id} removed`).toBe(true);
  const add = (label: string, text: string, side: string) => post(page, '/api/pins/add', { ws, label, text, side });
  for (const [label, text, side] of [
    ['Status', 'Status of the lane please.', 'right'],
    ['Freeze check', 'Run the freeze check: every due instance id against the frozen list, report any drift.', 'right'],
    ['Digest', 'Send the morning digest: pass rate so far, spend against the ceiling, the pod and cluster verdicts.', 'left'],
  ] as const) expect((await add(label, text, side)).ok()).toBe(true);
  for (const [cron, prompt, description, recurring] of CRONS) expect((await post(page, '/api/crons', { ws, cron, prompt, description, ...(recurring ? {} : { recurring: false }) })).ok()).toBe(true);
  // the Pipeline notices filter hides the autoscale lines by default: this desk shows them, the
  // saved view is read when the open selects the arbiter and applies the log filters. The page sits
  // on about:blank until the first open, and localStorage reads are denied there: land on the origin
  // first, the key survives the navigation the open does.
  await page.goto('/');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`jarvis.view.${ws}`, JSON.stringify({ arbiter: { pn: true } })]);
  await open(page, name);
  // the column order the user's own machine keeps: the instance id first, the title second
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(POOL_COLS)]);
  // the chat pane the way a widescreen desk keeps it, BEFORE the panel asserts read it: the dock
  // lives inside the pane column, so at the pane's stepped default the lane panel sits in the
  // narrow layout and hides the very cells the asserts pin
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  // the lane's panel: the mid-run chips, the pool under AUTO, the healed rerun with its watch row
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '282 queued', '213 done', '500 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the pool the grow-back left it at
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO');
  const healed = line(page, PID, inst(214));
  await expect(healed.locator('.prt')).toHaveText('healed 1');
  await expect(healed.locator('.pwho')).toContainText('pb-9045', { timeout: 30_000 }); // the watch row reads the batch source
  // the crons of the watch: the three timers, the heartbeat's description in its own cell
  const crons = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(crons.locator('li.cr')).toHaveCount(3);
  await expect(crons.locator('li.cr', { hasText: '*/15 * * * *' }).locator('.cr-description')).toHaveText('The lane heartbeat');
  // the watch panels grown to their content BEFORE the history assert reads the pane: the grown dock
  // is what leaves the log window its height, and the log re-pins its bottom the way the product's
  // resize handler does for a parked view
  await growZones(page, ws, [`pipeline:${PID}`, 'crons']);
  await page.evaluate(() => { const l = document.getElementById('log')!; l.scrollTop = l.scrollHeight; });
  await expectChatHistory(page); // the watch talk overflows the pane above the pin turn
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  // the green autoscale episode: five lines, each green, each fully inside the log's visible window
  expect(await page.locator('#log').evaluate((e) => e.classList.contains('hide-pn'))).toBe(false); // the filter never hides them
  const pipes = page.locator('#log .pipe');
  await expect(pipes).toHaveCount(5);
  const logBox = await page.locator('#log').boundingBox();
  const DAY = [
    `autoscale grows the pool of ${PID}: 4 -> 5`,
    `autoscale holds the pool of ${PID}: ${HOLD}`,
    `autoscale shrinks the pool of ${PID}: ${SHRINK}, 5 -> 4`,
    `autoscale holds the pool of ${PID}: ${HOLD}`,
    `autoscale grows the pool of ${PID}: 4 -> 5`,
  ];
  for (let i = 0; i < DAY.length; i++) {
    const l = pipes.nth(i);
    await expect(l).toContainText(DAY[i]); // the day's own order, the doc's own words
    await expect(l).toBeVisible();
    await expect(l).toHaveCSS('color', 'rgb(95, 211, 154)'); // the green of --ok, the pipe line's own colour
    const b = await l.boundingBox();
    expect(b, `line ${i} has a box`).toBeTruthy();
    expect(b!.y, `line ${i} sits above the window top at ${b!.y}, the window starts at ${logBox!.y}`).toBeGreaterThanOrEqual(logBox!.y - 1);
    expect(b!.y + b!.height, `line ${i} runs past the window bottom at ${b!.y + b!.height}, the window ends at ${logBox!.y + logBox!.height}`).toBeLessThanOrEqual(logBox!.y + logBox!.height + 1);
  }
  // the Status pin's turn, the block under the episode, in frame with it
  for (const text of ['Status of the lane please.', 'Nothing waits on you.']) {
    const l = page.locator('#log > div', { hasText: text }).last();
    await expect(l).toBeVisible();
    const b = await l.boundingBox();
    expect(b, `${text} has a box`).toBeTruthy();
    expect(b!.y).toBeGreaterThanOrEqual(logBox!.y - 1);
    expect(b!.y + b!.height).toBeLessThanOrEqual(logBox!.y + logBox!.height + 1);
  }
  await expect(page.locator('#log')).toContainText('■ done · $0.450'); // the closing turn's cost, the session's running total
  await expect(page.locator('#pmeta')).toContainText('$0.45 / $50'); // the open session's running total against the ceiling
  // three pins on the orbit, the daily asks, and no faint no-pins arc
  const tags = page.locator('#orbit .sat:not(.add)');
  await expect(tags).toHaveCount(3);
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(0);
  expect(await page.locator('#orbit .sat:not(.add) .lbl').evaluateAll((els) => els.map((e) => e.textContent).sort().join('|'))).toBe('DIGEST|FREEZE CHECK|STATUS');
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  await settled(page);
  await centerCore(page);
  await page.screenshot({ path: out('watch-desk.png') });
  // the lane's watches stop with the archive, the way the family leaves the shared server
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
});

// escalation-eval.png: the escalation dialog of the rate-limited submit of instance 0338, the one hand
// answer of the matrix. Fourteen hours into the walked lane, 333 instances graded, the benchmark
// gateway answered the submit with HTTP 429, the spec's rule routed the money question to the user,
// and the reason line carries the whole ledger: the cause, the graded counts, the run spend against
// the ceiling, the attempt and the last line of the submit log. Seeded as the server would have logged
// it, so the dialog reads the way a real escalation does; no runner source is watched in this scene,
// the four running instances sit at their submit scripts and the escalated one holds its slot as a
// question.
test('escalation-eval.png: the rate-limited submit routed to the user, the ledger in the reason @docs', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = 'Bugport escalation';
  // the graded ledger of the moment: 205 verified, 71 partial, 57 failed of the 333 graded, spread
  // over the done instances the way the lane would grade them
  const GRADED: string[] = [];
  { const quota: [string, number][] = [['verified', 205], ['partial', 71], ['failed', 57]];
    const left = new Map(quota);
    while (GRADED.length < 333) for (const [v] of quota) { const l = left.get(v)!; if (l) { left.set(v, l - 1); GRADED.push(v); } }
  }
  const t0 = Date.now() - 14 * 3600_000;
  const evs: Ev[] = [
    { type: 'pipeline_started', pid: PID, name: PID, spec: laneSpec(false), at: t0 },
    { type: 'pipeline_pool', pid: PID, pool: 5, source: 'auto', at: t0 + 5 * 60_000 }, // the first tick grew it, both action rows said grow
  ];
  const mv = (at: number, item: string, from: string, to: string, verdict: string, o: object = {}) => evs.push({ type: 'pipeline_moved', pid: PID, item, from, to, verdict, attempt: 1, at, ...o });
  for (let n = 1; n <= 333; n++) { // the graded stretch: an instance every two and a half minutes, each through submit, wait and grade
    const id = inst(n), added = t0 + (n - 1) * 150_000;
    evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[n - 1], branch: `${PID}/${id}`, at: added });
    mv(added + 30_000, id, 'submit', 'wait', 'verified', { ref: `pb-${8800 + n}` });
    mv(added + 690_000, id, 'wait', 'grade', 'verified'); // the harness run answers in about eleven minutes
    mv(added + 720_000, id, 'grade', 'done', GRADED[n - 1]); // the grade reads the rewards: every verdict lands as done
  }
  for (const [n, min] of [[334, 12], [335, 9], [336, 6], [337, 3]] as const) // four instances in flight at their submit scripts
    evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[n - 1], branch: `${PID}/${inst(n)}`, at: Date.now() - min * 60_000 });
  // the money question of the matrix: the benchmark gateway refused the submit of instance 0338 with HTTP 429
  evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[337], branch: `${PID}/${inst(338)}`, at: Date.now() - 15 * 60_000 });
  mv(Date.now() - 10 * 60_000, inst(338), 'submit', 'escalate', 'failed', {
    signature: 'rate-limit',
    note: `submit of ${inst(338)}: the benchmark gateway answered HTTP 429, rate limit. 205 verified, 71 partial, 57 failed of the 333 graded. Run spend $135.50, on pace under the $240 ceiling. Attempt 1 of 3. Last log: submit: HTTP 429 from the benchmark gateway, backoff queued.`,
  });
  const ws = await seedWs(page, name, evs);
  await open(page, name);
  const esc = line(page, PID, inst(338));
  await expect(esc).toHaveAttribute('data-state', 'escalated', { timeout: 30_000 });
  await expect(esc.locator('.pwhy')).toContainText('HTTP 429'); // the reason rides the Title cell's one line
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5); // the four at their submit scripts and the question, the graded instances folded into the done chip
  await expect(rows.locator('.pn-sum .chip').first()).toHaveText('1 needs you'); // the question sorts first in the header
  await expect(rows.locator('.pn-step-n')).toHaveValue('5'); // the pool the first tick grew
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO'); // autoscale still owns it
  const decide = esc.getByRole('button', { name: /decide/i });
  await expect(decide).toBeVisible();
  await decide.click();
  const d = page.locator('#escalateDlg');
  await expect(d).toBeVisible();
  await expect(page.locator('#escTitle')).toHaveText(`${inst(338)} needs you`);
  await expect(page.locator('#escSub')).toHaveText(`pipeline ${PID}, step submit`);
  await expect(d.locator('.esc-why')).toContainText('the benchmark gateway answered HTTP 429, rate limit'); // the cause
  await expect(d.locator('.esc-why')).toContainText('205 verified, 71 partial, 57 failed of the 333 graded'); // the graded ledger
  await expect(d.locator('.esc-why')).toContainText('Run spend $135.50, on pace under the $240 ceiling'); // the spend against the ceiling
  await expect(d.locator('.esc-why')).toContainText('Attempt 1 of 3'); // the retry counter
  await expect(d.locator('.esc-why')).toContainText('Last log: submit: HTTP 429'); // the last log line
  await expect(d.locator('.esc-who')).toHaveText('Waiting for you'); // the rule routed the money question to the payer
  await expect(d.locator('.ans .btn')).toHaveText(['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun']);
  await page.mouse.move(1, 1);
  await d.screenshot({ path: out('escalation-eval.png') });
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// The per-repo rows of the walked lane's detail table, straight from the universe so the report file
// and the doc quote one source.
const REPO_ROWS = REPOS.map((r) => [r.name, String(r.lane.v), String(r.lane.p), String(r.lane.f), r.lane.pass, `$${r.lane.spend.toFixed(2)}`]);

// docs-dialog-report.png: the Docs dialog at the close of the matrix. The report is open in its pane with
// the two result tables of the pair framing - the model table (every lane on Loom, how the models
// compare) and the harness table (Meridian 3.9 on every harness, how the harnesses compare) -
// plus the per-repo detail of the walked lane, and the summary still unread behind its amber dot,
// one strip of tabs for both. The report is the finale: the tables ARE the deliverable.
test('docs-dialog-report.png: the matrix report open, the summary still unread behind its dot @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 950 });
  const name = 'Matrix report';
  const ws = await seedWs(page, name, []);
  const shared = join(DATA, 'workspaces', ws, 'shared');
  mkdirSync(shared, { recursive: true });
  const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
  const money = (v: number) => `$${v.toFixed(2)}`;
  writeFileSync(join(shared, 'matrix-report.md'), [
    '# Bugport matrix report',
    '',
    `VERDICT: verified. Eight lanes closed, 4000 harness runs graded, ${MATRIX_VERIFIED} verified.`,
    '',
    '## The model table: every lane on Loom',
    '',
    ...table(['Pair', 'Verified', 'Partial', 'Failed', 'Pass', 'Spend'], MODEL_LANES.map((l) => [pairLabel(l), String(l.v), String(l.p), String(l.f), l.pass, money(l.spend)])),
    '',
    '## The harness table: Meridian 3.9 on every harness',
    '',
    ...table(['Pair', 'Verified', 'Partial', 'Failed', 'Pass', 'Spend'], HARNESS_LANES.map((l) => [pairLabel(l), String(l.v), String(l.p), String(l.f), l.pass, money(l.spend)])),
    '',
    '## The walked lane per repo: Meridian 4.2 + Loom',
    '',
    ...table(['Repo', 'Verified', 'Partial', 'Failed', 'Pass', 'Spend'], [...REPO_ROWS, ['all five', '310', '106', '84', '62.0%', '$203.50']]),
    '',
    `- matrix spend: ${money(MATRIX_SPEND)} across the eight lanes, every lane under its own ceiling`,
    '- Meridian 4.2 beats Meridian 3.9 by 42 verified under the same harness, broad across the five repos',
    '- Loom gets the most out of Meridian 3.9: +17 verified over Anvil, +25 over Kestrel',
    `- one hand answer in the whole matrix: the rate-limit Retry at ${inst(338)} of the walked lane`,
  ].join('\n') + '\n');
  writeFileSync(join(shared, 'matrix-summary.md'), [
    '# Matrix summary',
    '',
    'VERDICT: verified. The matrix answers both questions: how the models compare under Loom, and how the harnesses compare over Meridian 3.9.',
    '',
    '- under Loom: Solstice 9.3 first at 71.0 percent, Pebble 2.4 last at 49.4, Meridian 4.2 beats Meridian 3.9 by 42 verified',
    '- under Meridian 3.9: Loom first at 53.6 percent, Anvil at 50.2, Kestrel at 48.6',
    `- spend: ${money(MATRIX_SPEND)} across the eight lanes, the walked Meridian 4.2 lane $203.50 of its $240 ceiling`,
    `- one hand answer in the whole matrix: the rate-limit Retry at ${inst(338)}`,
  ].join('\n') + '\n');
  await open(page, name);
  const report = join(shared, 'matrix-report.md'), summary = join(shared, 'matrix-summary.md');
  expect(await callTool(page, ws, 'send_report', { path: report, title: 'Matrix report' })).toContain('DOCS inbox');
  expect(await callTool(page, ws, 'send_report', { path: summary, title: 'Matrix summary' })).toContain('DOCS inbox');
  await expect(page.locator('#docsPill')).toBeVisible();
  await expect(page.locator('#docsPill')).toHaveAttribute('title', '2 sent report files to read');
  await page.locator('#docsPill').click(); // the pill click opens the dialog on the unread tabs
  const dlg = page.locator('#mdview');
  await expect(dlg).toBeVisible();
  await expect(page.locator('#mdSub')).toHaveText('2 unread');
  const rep = page.locator(`#mdStrip .md-tab[data-p="${report}"]`);
  const sum = page.locator(`#mdStrip .md-tab[data-p="${summary}"]`);
  await expect(rep.locator('.tn')).toHaveText('Matrix report');
  await expect(sum.locator('.tn')).toHaveText('Matrix summary');
  await rep.click(); // the click serves the report and clears its own dot, the summary keeps its
  await expect(page.locator('#mdPanes')).toContainText(`Eight lanes closed, 4000 harness runs graded, ${MATRIX_VERIFIED} verified.`);
  await expect(page.locator('#mdPanes')).toContainText('Solstice 9.3 + Loom'); // the model table's headline row, the frontier lane of the six
  await expect(page.locator('#mdPanes')).toContainText('$412.80'); // the frontier lane's spend
  await expect(page.locator('#mdPanes')).toContainText('Meridian 3.9 + Anvil'); // the harness table's rows
  await expect(page.locator('#mdPanes')).toContainText('62.0%'); // the walked lane's pass rate
  await expect(page.locator('#mdPanes')).toContainText(`matrix spend: ${money(MATRIX_SPEND)}`); // and the spend line the doc quotes
  await expect(rep.locator('.md-dot')).toBeHidden();
  await expect(sum.locator('.md-dot')).toBeVisible(); // the unread dot of the summary
  await expect(page.locator('#mdSub')).toHaveText('1 open · 1 unread');
  await expect(dlg.locator('.dlg-head .dlg-x')).toHaveCount(0); // no head close cross: the chevron is the head's one button
  await expect(page.locator('#mdClose')).toHaveText('Close All');
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: out('docs-dialog-report.png') });
  await page.keyboard.press('Escape');
  await post(page, '/api/workspaces/archive', { ws });
});

// memory-promote.png: the close of the run. The arbiter promotes the lane's durable rules into
// the global rule book; the promote waits for the user in the Questions dialog, the staged file
// shown whole, every rule line short enough to fit the pane without a scroll.
test('memory-promote.png: the staged global promote of the run rules, waiting for approval @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const name = 'Lane lessons';
  const ws = await seedWs(page, name, []);
  await open(page, name);
  const promoteSrc = join(DATA, 'workspaces', ws, 'promote-src.md');
  writeFileSync(promoteSrc, [
    '# Bugport run rules',
    '',
    'Durable rules of a Bugport lane, kept after the matrix.',
    '',
    '- a lane is one harness plus one model, read both ways',
    '- the harness works the pods, the grade reads the rewards',
    '- counts in the chat, detail in the report file',
    '- a rate limit routes to the user, never a retry loop',
    '- an oom-evicted pod reruns into submit, nobody asked',
  ].join('\n') + '\n');
  expect(await callTool(page, ws, 'memory_promote', { file: promoteSrc, to: 'global', name: 'bugport-run-rules.md', summary: 'How a Bugport lane runs: a pair is a harness plus a model, the harness works the pods, the grade reads the rewards, money-class failures go to the user' })).toContain('waiting');
  const pane = page.locator('#askPanes .ask-pane[data-memory-promote="bugport-run-rules.md"]');
  await expect(page.locator('#askDlg')).toBeVisible();
  await expect(page.locator('#askPill')).toHaveClass(/promote/); // the pill carries the promote tint
  await expect(pane).toBeVisible();
  await expect(pane).toContainText('Global memory: bugport-run-rules.md');
  await expect(pane).toContainText('How a Bugport lane runs');
  await expect(pane).toContainText(`From workspace ${name}`);
  await expect(pane.locator('pre')).toContainText('never a retry loop'); // the staged file on screen
  await expect(pane.locator('pre')).toHaveText(/nobody asked\n$/); // the whole file fits, no line cut
  await expect(await pane.locator('pre').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true); // and nothing scrolls sideways
  await page.mouse.move(1, 1);
  await page.locator('#askDlg').screenshot({ path: out('memory-promote.png') });
  // the decision stays with the user in a real run; here the cleanup hands it back so the server holds nothing staged
  const p = (await (await page.request.get('/api/memory-promotes')).json()).proposals.find((x: any) => x.name === 'bugport-run-rules.md');
  expect((await post(page, '/api/memory-promotes/reject', { name: 'bugport-run-rules.md', hash: p.hash })).ok()).toBe(true);
  await post(page, '/api/workspaces/archive', { ws });
});

// The self-check of the family: every png of this spec exists, is non-trivially sized, and the mapping
// lands in manifest.json next to the pngs, inside the showcase subfolder.
const SHOTS = ['desk-launch.png', 'lane-midrun-panel.png', 'eval-metrics.png', 'crons-panel.png', 'runners-batch.png', 'jobs-panel.png', 'collectors-dialog.png', 'collectors-dependents.png', 'pipeline-autoscale-panel.png', 'pipeline-autoscale-manual.png', 'watch-desk.png', 'escalation-eval.png', 'docs-dialog-report.png', 'memory-promote.png'];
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
