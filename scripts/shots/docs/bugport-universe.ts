// The Bugport number universe of the showcase story (docs/SHOWCASE.md), shared by the docs specs that
// shoot it: the one every shot and paragraph of the doc quotes the same way. The experiment is a
// benchmark matrix: the task set is Bugport, 500 frozen instances over five invented repos with
// self-explaining names, interleaved the way the fixed shuffle starts them, so every stretch of a
// lane spans every repo. The unit of the experiment is the model+harness pair: one lane is one full
// pass over the 500 instances under one pair, eight lanes in all, and the results tables read both
// ways (how the models compare under the same harness, how the harnesses compare over the same model).
// The walked lane of the shots is Meridian 4.2 + Loom; every model and harness name is an invented
// stand-in, the way every other name of the story is. An instance id follows the benchmark convention,
// owner__repo-NNNN, with the repo's own name doubled the way the public benchmark sets name theirs.
// Pure data, no side effects: a spec imports it at module load.
export const REPOS = [
  { name: 'stream-engine', n: 116, tests: 34, fixes: ['the windowed reader drops the last row', 'the retry loop double-counts a batch', 'the late partition skips its flush', 'the backfill reads past the window', 'the checksum misses a reordered block', 'the offset lands on the wrong shard'], lane: { v: 68, p: 27, f: 21, pass: '58.6%', spend: 47.60 }, meridian39: { v: 55 } },
  { name: 'billing-ledger', n: 110, tests: 22, fixes: ['the rounding rule skips a cent on refunds', 'the trial balance hides a voided fee', 'the export truncates the memo column', 'the ledger close double-books a transfer', 'the audit trail loses its timezone', 'the reconciliation matches a stale entry'], lane: { v: 73, p: 20, f: 17, pass: '66.4%', spend: 44.90 }, meridian39: { v: 64 } },
  { name: 'push-gateway', n: 100, tests: 24, fixes: ['the fanout drops a subscriber on resize', 'the presence sync misses a reconnect', 'the queue redelivers a cancelled push', 'the topic filter drops a wildcard', 'the backlog trim forgets a snapshot', 'the broker swap stalls a partition'], lane: { v: 66, p: 21, f: 13, pass: '66.0%', spend: 41.20 }, meridian39: { v: 57 } },
  { name: 'cms-platform', n: 92, tests: 18, fixes: ['the draft autosave overwrites a block', 'the footnote counter skips a page', 'the import loses an image crop', 'the style sheet drops a margin note', 'the revision diff swaps two blocks', 'the scheduled post misses its slot'], lane: { v: 64, p: 13, f: 15, pass: '69.6%', spend: 36.90 }, meridian39: { v: 57 } },
  { name: 'timeseries-db', n: 82, tests: 26, fixes: ['the compaction window skips a shard', 'the retention sweep holds a tombstone', 'the downsampler folds a spike flat', 'the rollup loses a late write', 'the wal replay skips a checkpoint', 'the query planner picks the cold index'], lane: { v: 39, p: 25, f: 18, pass: '47.6%', spend: 32.90 }, meridian39: { v: 28 } },
];
// The benchmark instance id of ticket n: the repo's own name doubled, the way the public benchmark
// sets name theirs, with the ticket's four-digit number.
export const inst = (n: number) => { const s = (REPO_OF[n] ?? REPOS[0]).name; return `${s}__${s}-${String(n).padStart(4, '0')}`; };
export const TICKETS: { id: string; ticket: string; title: string; link: string }[] = [];
export const REPO_OF: Record<number, { name: string; tests: number }> = {};
{ // round-robin interleave: the fixed shuffle's start order, every repo in every stretch of the run
  const rest = REPOS.map((r) => ({ ...r, left: r.n }));
  while (rest.some((r) => r.left > 0)) for (const r of rest) {
    if (!r.left) continue;
    r.left--;
    const n = TICKETS.length + 1;
    REPO_OF[n] = { name: r.name, tests: r.tests };
    TICKETS.push({ id: inst(n), ticket: inst(n), title: `${r.name}: ${r.fixes[(n - 1) % r.fixes.length]}`, link: `https://tracker.test/${inst(n)}` });
  }
}
{ // the visible nine keep hand-picked titles, the ones the doc and the shots quote
  const HAND: Record<number, string> = {
    210: 'timeseries-db: the compaction window skips a shard',
    211: 'stream-engine: the windowed reader drops the last row',
    212: 'billing-ledger: the rounding rule skips a cent on refunds',
    213: 'push-gateway: the fanout drops a subscriber on resize',
    214: 'cms-platform: the draft autosave overwrites a block',
    215: 'timeseries-db: the retention sweep holds a tombstone',
    216: 'stream-engine: the retry loop double-counts a batch',
    217: 'billing-ledger: the trial balance hides a voided fee',
    218: 'push-gateway: the queue redelivers a cancelled push',
  };
  for (const [n, t] of Object.entries(HAND)) TICKETS[+n - 1].title = t;
}

// The lanes of the matrix: one model+harness pair each, every lane one full pass over the 500
// instances, the walked lane (WALKED) the one the shots walk. The `pass` and spend figures are the
// closed-lane numbers the finale tables quote; the model table holds the Loom lanes, the harness
// table the Meridian 3.9 ones, and the two tables share the meridian-3.9 + loom row.
export type Lane = { pipeline: string; model: string; modelLabel: string; harness: string; harnessLabel: string; v: number; p: number; f: number; pass: string; spend: number };
export const pairLabel = (l: Pick<Lane, 'modelLabel' | 'harnessLabel'>) => `${l.modelLabel} + ${l.harnessLabel}`;
export const WALKED: Lane = { pipeline: 'bugport-meridian42-loom', model: 'meridian-4.2', modelLabel: 'Meridian 4.2', harness: 'loom', harnessLabel: 'Loom', v: 310, p: 106, f: 84, pass: '62.0%', spend: 203.50 };
const lane = (key: string, model: string, modelLabel: string, harness: string, harnessLabel: string, v: number, p: number, f: number, spend: number): Lane => ({ pipeline: `bugport-${key}`, model, modelLabel, harness, harnessLabel, v, p, f, pass: `${(v / 5).toFixed(1)}%`, spend });
export const LANES: Lane[] = [
  lane('meridian39-loom', 'meridian-3.9', 'Meridian 3.9', 'loom', 'Loom', 268, 107, 125, 236.50),
  lane('meridian39-anvil', 'meridian-3.9', 'Meridian 3.9', 'anvil', 'Anvil', 251, 106, 143, 221.90),
  lane('meridian39-kestrel', 'meridian-3.9', 'Meridian 3.9', 'kestrel', 'Kestrel', 243, 102, 155, 214.30),
  lane('pebble-loom', 'pebble-2.4', 'Pebble 2.4', 'loom', 'Loom', 247, 118, 135, 151.40),
  lane('sable-loom', 'sable-6.1', 'Sable 6.1', 'loom', 'Loom', 316, 96, 88, 198.70),
  WALKED,
  lane('corvid-loom', 'corvid-8.5', 'Corvid 8.5', 'loom', 'Loom', 342, 84, 74, 361.30),
  lane('solstice-loom', 'solstice-9.3', 'Solstice 9.3', 'loom', 'Loom', 355, 79, 66, 412.80),
];
export const MODEL_LANES = LANES.filter((l) => l.harness === 'loom'); // the model table: same harness, how the models compare
export const HARNESS_LANES = LANES.filter((l) => l.model === 'meridian-3.9'); // the harness table: same model, how the harnesses compare
export const MATRIX_SPEND = LANES.reduce((s, l) => s + l.spend, 0); // 2000.40, the whole matrix's harness spend
export const MATRIX_VERIFIED = LANES.reduce((s, l) => s + l.v, 0); // 2332 verified runs over the eight lanes

// The walked lane at its mid-run hour, as the server would have logged it: the event shapes of a live
// events.jsonl, folded back at restore. All 500 instances listed, 213 of them through submit, wait and
// grade to done, five at their watched harness runs - one of them through its oom death and heal - and
// the pool the first tick grew from 4 to 5. Shared by the panels spec (the mid-run board) and the app
// spec's watch desk, so every png of the mid-run hour tells one lane. `checks` rides where a scene shows
// the fleet check columns; the watch desk keeps the lane compact without them. `source` names the batch
// runner source the watch reads: the specs that share one server of a family run must not share the
// folder (every re-creation embeds a fresh jobs dir in the manifest, so a shared name reads 'changed'
// against the earlier approval), so the watch desk names its own.
export function laneMidRunEvents(checks = true, source = 'harness-runs'): Record<string, unknown>[] {
  const PID = WALKED.pipeline, t0 = Date.now() - 9 * 3600_000;
  const spec = {
    pipeline: PID, version: 2,
    description: 'Bugport lane Meridian 4.2 + Loom: one full pass over the 500 frozen instances, submit every instance, wait on its harness run, grade the verifier rewards.',
    source: { kind: 'list', items: TICKETS },
    goal: { done: 'all' }, pool: 4, arbiter: false,
    escalate: { to: 'arbiter', rules: [{ signature: 'rate-limit', to: 'user' }, { signature: 'oom-*', to: 'step:submit' }], same_failure: 3, open_escalations: 2 },
    start: 'submit',
    steps: {
      submit: { kind: 'script', command: ['bugport-submit', '{{item.id}}'], max_attempts: 3, on_exhausted: 'escalate', on: { verified: 'wait', '12': 'wait', else: 'escalate' } },
      wait: { kind: 'watch', status_source: source, on: { verified: 'grade', failed: 'grade' } },
      grade: { kind: 'script', command: ['bugport-grade', '{{item.id}}', '{{ref}}'], on: { verified: 'done', failed: 'done', else: 'escalate' } },
    },
    ...(checks ? { checks: { fleet: { source, id: '{{ref}}', steps: ['wait'], columns: [{ key: 'runner', label: 'Runner', field: 'fields.runner' }, { key: 'tests', label: 'Tests', field: 'progress' }, { key: 'region', label: 'Region', field: 'fields.region' }] } } } : {}),
    pool_autoscale: { metrics: [{ name: 'harness-pods', actionRow: 'action' }, { name: 'inference-health', actionRow: 'action' }], every: 300, min: 4, max: 12, on_grow: 1, on_shrink: 1 },
  };
  const evs: Record<string, unknown>[] = [
    { type: 'pipeline_started', pid: PID, name: PID, spec, at: t0 },
    { type: 'pipeline_pool', pid: PID, pool: 5, source: 'auto', at: t0 + 5 * 60_000 }, // the first tick grew it, both action rows said grow
  ];
  const mv = (at: number, item: string, from: string, to: string, verdict: string, o: object = {}) => evs.push({ type: 'pipeline_moved', pid: PID, item, from, to, verdict, attempt: 1, at, ...o });
  for (let n = 1; n <= 213; n++) {
    const id = inst(n), added = t0 + (n - 1) * 144_000;
    evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[n - 1], branch: `${PID}/${id}`, at: added });
    mv(added + 30_000, id, 'submit', 'wait', 'verified', { ref: `pb-${8800 + n}` });
    mv(added + 660_000, id, 'wait', 'grade', n === 213 ? 'failed' : 'verified'); // 213's run died at the cluster reload
    mv(added + 690_000, id, 'grade', 'done', n % 5 === 0 ? 'failed' : 'verified'); // the grade reads the rewards: both verdicts land as done
  }
  for (const [n, min] of [[214, 52], [215, 47], [216, 41], [217, 34], [218, 12]] as const)
    evs.push({ type: 'pipeline_item_added', pid: PID, item: TICKETS[n - 1], branch: `${PID}/${inst(n)}`, at: Date.now() - min * 60_000 });
  // the oom death and the heal of instance 214: the first run lost its pod, the grade named the class,
  // the rule reran the instance into submit, the second run is the one the board holds
  mv(Date.now() - 51.5 * 60_000, inst(214), 'submit', 'wait', 'verified', { ref: 'pb-9033' });
  mv(Date.now() - 35 * 60_000, inst(214), 'wait', 'grade', 'failed');
  mv(Date.now() - 34.9 * 60_000, inst(214), 'grade', 'submit', 'failed', { signature: 'oom-evicted', resolve: true, heal: true });
  mv(Date.now() - 34 * 60_000, inst(214), 'submit', 'wait', 'verified', { ref: 'pb-9045' });
  for (const [n, ref, min] of [[215, 'pb-9041', 51.5], [216, 'pb-9042', 46.5], [217, 'pb-9043', 40.5], [218, 'pb-9044', 11.5]] as const)
    mv(Date.now() - min * 60_000, inst(n), 'submit', 'wait', 'verified', { ref });
  return evs;
}

// The three timers of the watch, one row per tuple: the schedule, the prompt the fire delivers, the
// description the panel shows in its own cell, and whether it repeats. Shared by the workbench shot
// (the crons panel of the desk), the crons close-up and the watch desk of the pins shot. The
// descriptions sit in the panel's fixed 24ch description column, so each one is a short line that
// fits the column whole instead of clipping to a hover.
export const CRONS: [cron: string, prompt: string, description: string, recurring: boolean][] = [
  ['*/15 * * * *', 'Run check: the graded counts, the stuck instances, the pod and cluster verdicts.', 'The lane heartbeat', true],
  ['30 9 * * *', 'Morning digest: pass rates per lane, spend against each ceiling, the pod and cluster verdicts.', 'What the payer reads', true],
  ['0 21 * * *', 'Close the matrix once, then this timer deletes itself: fold the final lanes and send the matrix report.', 'The one-shot close', false],
];

// The pipeline column order the user's own machine keeps: the instance id first, the title second,
// then the run's own facts. The keys are the column system's own (columns.js), the saved order of
// `jarvis.colorder.<ws>.pipeline:<pid>`; the pinned act and cross columns follow on their own.
export const PIPE_COLS = ['ticket', 'title', 'status', 'retry', 'prog', 'who', 'c-fleet-runner', 'c-fleet-tests', 'c-fleet-region', 'dur'];

// The day of collector history the story's panels show, written the way a day of real polls writes
// it: one sample per source every 300 seconds (the story's own poll cadence), so the pipeline that
// feeds the sparklines (downsample: the newest 30 points raw, the older ones averaged into 30 time
// slices, src/metric-collectors/metric-collector-store.ts) sees the same shape a live day gives it.
// Three live collectors: the harness pods (green, the pool's first input), the inference cluster
// (amber past its KV warn line, the pool's binding input, one run lost at the reload) and the ticket
// board (red, its sync lost graded rows), ten metrics each, the thirty tiles the Metrics panel shows
// with every row full. Every numeric series is a keyframed day: anchor values at minute offsets
// from the launch and a straight line between them, so a series drifts and breathes - long rises,
// real dips at the oom eviction and the cluster reload, never the flat monotone ramp a lazy seed
// draws. Over the drift sits the live collectors' own texture, the same machinery the desk scene's
// day (launchDay of the docs spec) measures its morning with: the KV percent and the two latencies
// wander around their keyframe line, the latencies spike in stretches of three polls and more (the
// real collector's own reason line: "above 40 ms for 3 samples in a row"), the idle morning carries
// the pre-launch churn of the desk shot's own morning (pods pending and queued in stretches, a node
// joining before the launch, the grow budget one under its level), a poll goes missing here and
// there and the latency rows sit a poll out on their own. Every texture move is sized for the
// served shape: the wander spans whole buckets and every spike rises and falls over at least two
// served points, so the downsample never renders a one-point zigzag (the fence the live UI never
// shows), and the wander melts into the keyframe line at the newest edge, so the raw stretch the
// live polls extend reads the exact values the cards print. Every numeric metric also carries the
// state a real collector prints per poll, read off its own value against the lines the story marks
// (kv warn at 58, itl bad past 40 ms, ttft warn past 250 ms and bad past 4 s, the event counts warn
// or bad from their first row), so a tile's sparkline reads the colour its value sits in.
const RUN_MIN = 540; // the walked lane's age at the mid-run hour, in minutes
// The keyframed value of a series at run-minute m: the anchors are [minute, value] pairs, the line
// between two anchors is straight, and m outside the anchors holds the end values.
const kf = (anchors: [number, number][]) => (m: number) => {
  if (m <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) if (m <= anchors[i][0]) {
    const [m0, v0] = anchors[i - 1], [m1, v1] = anchors[i];
    return v0 + (v1 - v0) * (m - m0) / (m1 - m0);
  }
  return anchors[anchors.length - 1][1];
};
export function metricDay(): string[] {
  const lines: string[] = [];
  const S = 300; // the poll cadence
  const step = (v: (m: number) => number, until: number) => (m: number) => (m > until ? v(until) : v(m)); // a series freezes at its `until` minute
  // the run's own events land where the boards show them: the oom eviction and the reload loss in the
  // last hour, the board sync trouble after it. Every rise and dip spans at least two served points:
  // the downsample keeps the newest stretch raw and averages the rest into ~43 minute slices, so a
  // wing shorter than about 100 minutes bucket-means into a one-point zigzag, the fence the guard
  // below refuses (the shape lesson of the round: drift and breathe, never wiggle)
  const pods = step(kf([[0, 0], [20, 1], [45, 2], [70, 3], [95, 4], [120, 5], [480, 5], [500, 4], [520, 5], [RUN_MIN, 5]]), RUN_MIN);
  const pend = step(kf([[0, 0], [290, 0], [300, 1], [RUN_MIN, 1]]), RUN_MIN);
  const pqueued = step(kf([[0, 0], [45, 0], [60, 1], [150, 1], [240, 2], [420, 1], [RUN_MIN, 1]]), RUN_MIN);
  const restarts = step(kf([[0, 0], [494, 0], [500, 1], [RUN_MIN, 1]]), RUN_MIN);
  const evicted = step(kf([[0, 0], [494, 0], [500, 1], [RUN_MIN, 1]]), RUN_MIN);
  const nbudget = step(kf([[0, 12], [20, 11], [45, 10], [70, 9], [RUN_MIN, 9]]), RUN_MIN); // room for 9 more harness pods, the figure the pods card's reason quotes
  const nodes = step(kf([[0, 14], [300, 14], [320, 15], [RUN_MIN, 15]]), RUN_MIN);
  const running = step(kf([[0, 0], [25, 1], [50, 2], [75, 3], [100, 4], [125, 5], [RUN_MIN, 5]]), RUN_MIN);
  const queued = step(kf([[0, 0], [45, 0], [60, 1], [210, 1], [240, 2], [450, 2], [480, 3], [RUN_MIN, 3]]), RUN_MIN);
  const kv = step(kf([[0, 22], [60, 31], [120, 40], [180, 44], [300, 39], [420, 50], [480, 56], [505, 58], [RUN_MIN, 62]]), RUN_MIN);
  const lost = step(kf([[0, 0], [514, 0], [519, 1], [RUN_MIN, 1]]), RUN_MIN);
  const itl = step(kf([[0, 16], [60, 22], [180, 28], [300, 26], [420, 38], [505, 40], [RUN_MIN, 46]]), RUN_MIN);
  const ttft = step(kf([[0, 88], [60, 152], [180, 210], [300, 205], [420, 262], [505, 288], [RUN_MIN, 310]]), RUN_MIN);
  const budget = step(kf([[0, 8], [60, 8], [180, 4], [300, 5], [420, 3], [480, 1], [RUN_MIN, 0]]), RUN_MIN);
  const open = step(kf([[0, 500], [60, 495], [180, 470], [300, 410], [420, 350], [RUN_MIN, 287]]), RUN_MIN);
  const graded = step(kf([[0, 0], [60, 5], [180, 30], [300, 69], [420, 140], [RUN_MIN, 213]]), RUN_MIN);
  const failed = step(kf([[0, 0], [60, 1], [180, 6], [300, 13], [420, 27], [RUN_MIN, 42]]), RUN_MIN);
  const reopened = step(kf([[0, 0], [180, 0], [240, 1], [420, 2], [RUN_MIN, 3]]), RUN_MIN);
  const stuck = step(kf([[0, 0], [400, 0], [430, 2], [480, 3], [RUN_MIN, 3]]), RUN_MIN);
  const stuck1 = step(kf([[0, 0], [430, 0], [460, 1], [500, 2], [RUN_MIN, 2]]), RUN_MIN);
  const stuck4 = step(kf([[0, 0], [470, 0], [500, 1], [RUN_MIN, 1]]), RUN_MIN);
  const lag = step(kf([[0, 0], [420, 0], [450, 25], [480, 48], [RUN_MIN, 75]]), RUN_MIN);
  // The texture over the drift, measured off the user's own live collectors the same way the desk
  // scene's day measures its morning, and deterministic the same way. The sample's age k counts from
  // the newest (0 = the mid-run hour, 287 = a full day back); the idle morning is k >= 108, and it
  // carries the desk day's own churn (launchDay: pods pending and queued in stretches, a node joining
  // before the launch), so both pngs tell one morning. Every hold spans at least three served
  // buckets, every spike rises and falls over at least two raw points and every count hold wears
  // one-step shoulders, so the served shape guard of the spec holds whatever way the bucket
  // boundaries fall; the wander melts into the keyframe line over the raw newest stretch (fade),
  // so the values the cards print stay exact.
  const wander = (seed: number, k: number, a: number, period: number) => a * Math.sin(2 * Math.PI * k / period + seed); // the slow drift around the keyframe line
  const fade = (k: number) => Math.min(1, Math.max(0, (k - 30) / 12)); // zero over the raw newest stretch, full a dozen samples in
  const spike = (k: number, o: Record<number, number>) => o[k] ?? 0; // a latency spike: rise, peak, fall, never a one-sample pip
  const bump = (k: number) => (k >= 186 && k < 246 ? 9 * Math.min(1, Math.min(k - 186, 245 - k) / 18) : 0); // the morning's one latency bump, a trapezoid whose edges each span two served buckets
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const kvVal = (m: number, k: number) => clamp(kv(m) + wander(31, k, 3, 175) * fade(k), 5, 70); // the real kv series moves a few points a poll on its drift; the p95s stay real-numbered the way the real ones are
  const itlVal = (m: number, k: number) => clamp(itl(m) + wander(41, k, 2, 210) * fade(k) + bump(k) + spike(k, { 18: 7, 17: 18, 16: 21, 15: 15, 14: 8, 13: 2 }), 6, 200);
  const ttftVal = (m: number, k: number) => clamp(ttft(m) + wander(7, k, 12, 210) * fade(k) + spike(k, { 14: 90, 13: 130, 12: 120, 11: 60, 10: 15 }), 40, 1200);
  const hold = (k: number, lo: number, hi: number, v: number) => k === lo - 1 || k === hi ? v - 1 : k >= lo && k < hi ? v : null; // a count hold with one-step shoulders, so no bucket boundary can isolate a single-step edge
  const pendVal = (m: number, k: number) => hold(k, 150, 184, 2) ?? pend(m); // the morning's own pending churn, the desk shot's morning again
  const pqueuedVal = (m: number, k: number) => hold(k, 160, 194, 2) ?? pqueued(m);
  const queuedVal = (m: number, k: number) => hold(k, 140, 172, 2) ?? queued(m);
  const budgetVal = (m: number, k: number) => (k >= 230 && k < 264 ? 7 : budget(m)); // the real budget staircases around its level
  const nbudgetVal = (m: number, k: number) => (k >= 108 ? (k >= 249 && k < 273 ? 11 : 12) : nbudget(m));
  const nodesVal = (m: number, k: number) => (k >= 198 ? 13 : k >= 108 ? 14 : nodes(m)); // a node joined before the launch, the morning held one fewer
  const miss: Record<string, number[]> = { 'harness-pods': [61, 103, 104], 'inference-health': [37, 142, 143], 'ticket-board': [75, 180, 181] }; // polls the day loses, one hiccup and one two-poll dropout each
  const dropout: Record<string, number[]> = { itl_p95: [44, 127], ttft_p95: [19, 88] }; // polls a latency metric sits out on its own
  for (let k = 287; k >= 0; k--) {
    // Minutes since the run started, read off the sample's age: the newest sample sits at RUN_MIN (the
    // mid-run hour), the nine hours of the lane span the newest 108 samples, and the 15 hours before
    // them are the idle morning (m clamped at 0, every series at its pre-launch anchor), so a sparkline
    // really spans the idle morning and the lane, the way the doc tells it.
    const at = Date.now() - k * S * 1000, m = Math.max(0, (108 - k) * S / 60);
    const kvv = kvVal(m, k), itlv = itlVal(m, k), ttftv = ttftVal(m, k);
    if (!miss['harness-pods']!.includes(k))
    lines.push(JSON.stringify({ type: 'metrics_sample', at, source: 'harness-pods',
      v: { verdict: 'healthy', reason: 'node budget has room for 9 more harness pods', action: 'grow', pods_running: pods(m), pods_pending: pendVal(m, k), pods_queued: pqueuedVal(m, k), pod_restarts: restarts(m), pods_evicted: evicted(m), node_budget: nbudgetVal(m, k), node_count: nodesVal(m, k) },
      m: { verdict: { label: 'Verdict', state: 'ok' }, reason: { label: 'Reason', text: true }, action: { label: 'Pool action' }, pods_running: { label: 'Pods running', unit: 'pods', headline: true, state: 'ok' }, pods_pending: { label: 'Pods pending', unit: 'pods', state: 'ok' }, pods_queued: { label: 'Pods queued', unit: 'pods', state: 'ok' }, pod_restarts: { label: 'Pod restarts', state: restarts(m) > 0 ? 'warn' : 'ok' }, pods_evicted: { label: 'Pods evicted', unit: 'pods', state: evicted(m) > 0 ? 'warn' : 'ok' }, node_budget: { label: 'Node budget', unit: 'pods', state: 'ok' }, node_count: { label: 'Nodes', state: 'ok' } } }));
    const warn = kvv >= 58; // the cluster's KV crosses its warn line late in the day and the verdict turns with it
    if (!miss['inference-health']!.includes(k)) {
      const v: Record<string, unknown> = { verdict: warn ? 'warn' : 'healthy', reason: warn ? 'KV past the warn line, room for 0 more runs' : m <= 5 ? 'KV at 31 percent, room for 8 more runs' : 'KV below the warn line, the queue drains before more pods help', action: m <= 5 ? 'grow' : 'hold', grow_budget: budgetVal(m, k), running: running(m), queued: queuedVal(m, k), kv_used: kvv, lost_runs: lost(m), itl_p95: itlv, ttft_p95: ttftv };
      for (const [id, ks] of Object.entries(dropout)) if (ks.includes(k)) delete v[id]; // the metric sits this poll out, the way the real latency rows do
      lines.push(JSON.stringify({ type: 'metrics_sample', at, source: 'inference-health',
        v,
        m: { verdict: { label: 'Verdict', state: warn ? 'warn' : 'ok' }, reason: { label: 'Reason', text: true }, action: { label: 'Pool action' }, grow_budget: { label: 'Grow budget', unit: 'runs', state: 'ok' }, running: { label: 'Running', state: 'ok' }, queued: { label: 'Queued', state: 'ok' }, kv_used: { label: 'KV used', unit: '%', state: warn ? 'warn' : 'ok' }, lost_runs: { label: 'Lost runs', state: lost(m) > 0 ? 'bad' : 'ok' }, itl_p95: { label: 'ITL p95', unit: 'ms', state: itlv > 40 ? 'bad' : 'ok' }, ttft_p95: { label: 'TTFT p95', unit: 'ms', state: ttftv > 4000 ? 'bad' : ttftv > 250 ? 'warn' : 'ok' } } }));
    }
    const bad = stuck(m) > 0; // the board sync loses its graded rows in the afternoon, the verdict turns with them
    if (!miss['ticket-board']!.includes(k))
    lines.push(JSON.stringify({ type: 'metrics_sample', at, source: 'ticket-board',
      v: { verdict: bad ? 'bad' : 'ok', reason: bad ? 'the board sync lost graded rows, the oldest for over an hour' : 'the board sync holds every graded row', open: Math.round(open(m)), graded: Math.round(graded(m)), failed: Math.round(failed(m)), reopened: Math.round(reopened(m)), stuck: stuck(m), stuck_over_1h: stuck1(m), stuck_over_4h: stuck4(m), sync_lag_min: Math.round(lag(m)) },
      m: { verdict: { label: 'Verdict', state: bad ? 'bad' : 'ok' }, reason: { label: 'Reason', text: true }, open: { label: 'Open instances', state: 'ok' }, graded: { label: 'Graded', state: 'ok' }, failed: { label: 'Failed', state: 'ok' }, reopened: { label: 'Reopened', state: 'ok' }, stuck: { label: 'Stuck rows', state: stuck(m) > 0 ? 'warn' : 'ok' }, stuck_over_1h: { label: 'Stuck over 1h', state: stuck1(m) > 0 ? 'bad' : 'ok' }, stuck_over_4h: { label: 'Stuck over 4h', state: stuck4(m) > 0 ? 'bad' : 'ok' }, sync_lag_min: { label: 'Sync lag', unit: 'min', state: 'ok' } } }));
  }
  return lines;
}
