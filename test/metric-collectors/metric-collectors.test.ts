import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMetricCollectors, createMetricCollectorsHub, runMetricCollector, type SourceView } from '../../src/metric-collectors/metric-collectors.ts';
import { editMetricCollectorConfig } from '../../src/metric-collectors/metric-collector-edit.ts';
import { createMetricCollectorRegistry } from '../../src/metric-collectors/metric-collector-sources.ts';
import { hashCollectorFolder, loadMetricCollector } from '../../src/metric-collectors/metric-collector-sources.ts';
import { MEM_CAP, readSamples, RETENTION_MS, seriesAll, toSample } from '../../src/metric-collectors/metric-collector-store.ts';
import { getCollectorConfig, resolveCollectorConfig, setCollectorConfig } from '../../src/metric-collectors/metric-collectors-config.ts';
import { testCollectorConfig } from '../../e2e/runners-config-file.ts';

// The settings module writes $XDG_DATA_HOME/jarvis/metric-collector-settings.json: keep this test away from the real data dir.
process.env.XDG_DATA_HOME = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-coll-settings-')));

// The metric collectors config of these tests: on, with the low limits of the test config (minPollS 1).
const cfgDir = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-collectors-test-')));
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(join(cfgDir, 'src')), []));
// The off-switch of the collectors: the enabled flag of their own config.
const collectorsOff = () => { const on = getCollectorConfig(); setCollectorConfig({ ...on, enabled: false }); return () => setCollectorConfig(on); };

// A metric collector whose answer comes from a control file outside its folder (the hash stays put) and that logs every run.
const SCRIPT = `
import { readFileSync, appendFileSync } from 'node:fs';
const ctl = JSON.parse(readFileSync(process.env.CTL, 'utf8'));
appendFileSync(process.env.LOG, 'run\\n');
if (ctl.sleepMs) await new Promise((r) => setTimeout(r, ctl.sleepMs));
if (ctl.mode === 'badjson') { console.log('nope'); process.exit(0); }
if (ctl.mode === 'exit') { console.error('first\\nboom last line'); process.exit(3); }
if (ctl.mode === 'nometrics') { console.log('{"schema":1}'); process.exit(0); }
console.log(JSON.stringify({ schema: 1, metrics: ctl.metrics ?? [{ id: 'up', label: 'Up', value: 1 }] }));
appendFileSync(process.env.LOG, 'done\\n');
`;
type Ctl = { mode?: string; sleepMs?: number; metrics?: object[] };

function fixture(names: string[] = ['m1'], manifest: object = {}) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metrics-')));
  const ctlFile = join(r, 'ctl.json'), logFile = join(r, 'log.txt');
  const ctl = (c: Ctl) => writeFileSync(ctlFile, JSON.stringify(c));
  ctl({});
  for (const n of names) {
    const d = join(r, 'src', n);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: n, description: n, command: [process.execPath, 'm.mjs'], pollS: 10, timeoutS: 5, env: { set: { CTL: ctlFile, LOG: logFile } }, ...manifest }));
    writeFileSync(join(d, 'm.mjs'), SCRIPT);
  }
  const registry = createMetricCollectorRegistry({ data: join(r, 'data'), dir: join(r, 'src'), locations: () => ({ data: join(r, 'data'), notes: [], projects: [] }) });
  const approve = (n: string) => registry.approve(n, hashCollectorFolder(join(r, 'src', n)).sha256);
  for (const n of names) approve(n);
  let t = 1_000_000;
  const clock = { now: () => t, set: (x: number) => { t = x; }, add: (ms: number) => { t += ms; } };
  const runs = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'run').length : 0);
  const sink = (hub: ReturnType<typeof createMetricCollectorsHub>, ws: string, allowed?: string[]) => {
    const seen: SourceView[][] = [];
    const file = join(r, 'metrics-samples.jsonl'); // one log for the server: the history is shared by all workspaces
    const m = createMetricCollectors({ hub, file, allowed: allowed ? () => allowed : undefined, now: clock.now, onChange: (v) => seen.push(v) });
    return { m, file, seen };
  };
  return { r, ctl, registry, approve, clock, runs, sink, hub: () => createMetricCollectorsHub({ registry, now: clock.now, timers: false }) };
}
const one = (m: { views: () => SourceView[] }, name = 'm1') => m.views().find((v) => v.name === name)!;
const settle = () => new Promise((r) => setTimeout(r, 20));

test('the hub polls an approved source at start, then each pollS', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1);
  assert.deepEqual([one(s.m).state, one(s.m).metrics[0].value, one(s.m).pollS], ['ok', 1, 10]);
  f.clock.add(9_000); await hub.tick(); assert.equal(f.runs(), 1);
  f.clock.add(1_000); await hub.tick(); assert.equal(f.runs(), 2);
  assert.equal((await readSamples(s.file)).length, 2);
});

// The dialog's Sync now (Q32 B): one out-of-schedule poll of one collector, under the same busy-guard
// as the scheduled polls; a poll already in flight is awaited, never started twice.
test('pollNow forces one out-of-schedule poll; a busy collector is awaited, never polled twice', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1);
  f.clock.add(1_000); // long before the next due poll (pollS is 10 s)
  await hub.pollNow('m1');
  assert.equal(f.runs(), 2, 'forced at once, not at the next tick');
  f.clock.add(1_000); await hub.tick();
  assert.equal(f.runs(), 2, 'the forced poll re-armed the schedule');
  f.ctl({ sleepMs: 120 }); // a scheduled poll starts and holds the collector busy
  f.clock.add(10_000);
  const scheduled = hub.tick();
  await hub.pollNow('m1'); // Sync now while busy: waits for the in-flight poll
  await scheduled;
  assert.equal(f.runs(), 3, 'one program run, not two');
});

// A stop() (an archive) that lands while start() is suspended at the async log read cancels that start: the
// sink never subscribes after it was stopped, and it starts cleanly again afterwards.
test('a stop during the async log read cancels the start, and a later start works', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  const starting = s.m.start();
  s.m.stop(); // runs before the suspended start resumes
  await starting;
  await hub.tick();
  assert.equal(f.runs(), 0, 'the cancelled start never subscribed, so nothing was polled');
  await s.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1, 'the sink starts cleanly after the cancelled start');
});

// A poll already in flight is awaited; a fresh one starts at once, ahead of the due queue. Either way the
// answer waits for the named collector only: another collector's slow due poll never holds it.
test('pollNow waits for its own collector only, never for the other due polls', async () => {
  const f = fixture(['m1', 'm2']);
  const pending: Record<string, (() => void)[]> = {}, ran: Record<string, number> = { m1: 0, m2: 0 };
  const run: typeof runMetricCollector = async (folder) => {
    const name = folder.endsWith('m1') ? 'm1' : 'm2';
    await new Promise<void>((r) => (pending[name] ??= []).push(r)); // every poll blocks until its test release
    ran[name]++;
    return { ok: true, metrics: [{ id: 'up', label: 'Up', value: ran[name] }], warnings: [] };
  };
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: false, run });
  const s = f.sink(hub, 'a', ['m1', 'm2']);
  await s.m.start();
  await settle();
  assert.deepEqual(Object.keys(pending).sort(), ['m1', 'm2'], 'the subscribe tick started both polls');
  const busy = hub.pollNow('m1'); // m1 is in flight: the busy-guard awaits it, never starts a second
  pending.m1.shift()!();
  await busy; // resolves while m2's poll is still held
  assert.deepEqual(ran, { m1: 1, m2: 0 }, 'the forced poll answered, the other is still running');
  assert.equal(hub.last('m2'), undefined, 'no result of m2 reached the sink yet');
  pending.m2.shift()!(); // let the first round finish
  await settle();
  assert.deepEqual(ran, { m1: 1, m2: 1 });

  f.clock.add(10_000); // both due again
  const fresh = hub.pollNow('m2'); // starts m2's poll at once, ahead of the due queue, and does not await m1's
  pending.m2.shift()!();
  await fresh;
  assert.deepEqual(ran, { m1: 1, m2: 2 }, 'the fresh poll answered without waiting for m1');
  assert.equal(one(s.m, 'm2').metrics[0].value, 2);
  assert.equal(one(s.m, 'm1').metrics[0].value, 1, 'm1 is still on its first result');
  pending.m1.shift()!();
  await settle();
  assert.deepEqual(ran, { m1: 2, m2: 2 }, 'm1 was polled too, after the answer was already out');
  assert.equal(one(s.m, 'm1').metrics[0].value, 2);
});

// The dialog's Poll every edit (PATCH /api/metric-collectors/config rewrites the manifest, then rescans): the next
// poll must follow the new interval, not wait out the slot the old one scheduled.
test('a pollS edit retimes the next poll: a shorter interval fires within it, a longer one keeps the pending slot', async () => {
  const f = fixture(['m1'], { pollS: 300 }), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.equal(f.runs(), 1);
  editMetricCollectorConfig(f.registry, 'm1', { pollS: 1 }); // what the PATCH writes, approval kept
  await hub.rescan();
  f.clock.add(999); await hub.tick(); assert.equal(f.runs(), 1, 'inside the new 1 s interval: not due yet');
  f.clock.add(1); await hub.tick(); assert.equal(f.runs(), 2, 'the 1 s interval fired, not the old 300 s slot');
  f.clock.add(999); await hub.tick(); assert.equal(f.runs(), 2, 'no extra poll inside the new interval');
  f.clock.add(1); await hub.tick(); assert.equal(f.runs(), 3, 'the new cadence holds');
  editMetricCollectorConfig(f.registry, 'm1', { pollS: 300 }); // longer: the pending 1 s slot stays
  await hub.rescan();
  assert.equal(f.runs(), 3, 'the pending slot is kept, no poll added or skipped');
  f.clock.add(1_000); await hub.tick(); assert.equal(f.runs(), 4, 'the pending slot fired');
  f.clock.add(299_000); await hub.tick(); assert.equal(f.runs(), 4, 'the new 300 s cadence holds');
  f.clock.add(1_000); await hub.tick(); assert.equal(f.runs(), 5);
  assert.deepEqual([one(s.m).state, one(s.m).pollS], ['ok', 300]);
});

test('a pollS edit that lands mid-poll retimes the poll that just finished, not its old slot', async () => {
  const f = fixture(['m1'], { pollS: 300 });
  let ran = 0, release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const run: typeof runMetricCollector = async () => { ran++; await gate; return { ok: true, metrics: [{ id: 'up', label: 'Up', value: ran }], warnings: [] }; };
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: false, run });
  const s = f.sink(hub, 'a');
  await s.m.start();
  await settle(); // the subscribe tick is mid-poll: the first poll is held
  editMetricCollectorConfig(f.registry, 'm1', { pollS: 1 });
  const rescanned = hub.rescan(); // the rescan tick awaits the mid-flight poll, then retimes it
  await settle();
  release();
  await rescanned;
  f.clock.add(999); await hub.tick(); assert.equal(ran, 1, 'inside the new 1 s interval: not due yet');
  f.clock.add(1); await hub.tick();
  assert.equal(ran, 2, 'the poll after the edit fired on the new 1 s interval, not the old 300 s slot');
});

test('a files-changed flip notices once per flip, and a good poll re-arms it', async () => {
  const f = fixture(), notices: { kind: string; source: string; text: string }[] = [];
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: false, onNotice: (n) => notices.push(n) });
  const s = f.sink(hub, 'a');
  await s.m.start();
  await hub.tick();
  assert.equal(notices.length, 0, 'a good poll notices nothing');
  const file = join(f.r, 'src', 'm1', 'm.mjs'), good = readFileSync(file, 'utf8');
  writeFileSync(file, `${good}\n`); // an out-of-band edit: the pin check flips the collector to 'changed'
  f.clock.add(10_000); await hub.tick();
  f.clock.add(10_000); await hub.tick();
  assert.equal(notices.length, 1, 'one notice per flip, not per poll');
  assert.equal(notices[0].source, 'm1');
  assert.match(notices[0].text, /files changed since approval/);
  writeFileSync(file, good); // the approved bytes back: the next good poll clears the flip
  f.clock.add(40_000); await hub.tick(); // the two failed polls backed off 4x the tick
  assert.equal(f.runs(), 2, 'polling works again');
  writeFileSync(file, `${good}\n`); // a second flip notices again
  f.clock.add(10_000); await hub.tick();
  assert.equal(notices.length, 2, 'the notice re-armed after the collector came back');
});

test('two workspaces share one process per interval and one history; a source nobody allows is not run', async () => {
  const f = fixture(['m1', 'm2']), hub = f.hub();
  const a = f.sink(hub, 'a', ['m1']), b = f.sink(hub, 'b', ['m1']);
  await a.m.start(); await b.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1, 'm2 is allowed nowhere, m1 ran once for two sinks');
  assert.deepEqual(hub.polling(), ['m1']);
  assert.equal((await readSamples(a.file)).length, 1, 'one sample per poll, not one per workspace');
  assert.equal(a.m.views().length, 1);
  f.clock.add(10_000); await hub.tick();
  assert.equal(f.runs(), 2);
  assert.equal((await readSamples(a.file)).length, 2);
  a.m.stop(); b.m.stop();
});

test('a workspace created later has the full history of the source at once', async () => {
  const f = fixture(['m1']), hub = f.hub();
  const a = f.sink(hub, 'a');
  await a.m.start();
  for (let i = 0; i < 3; i++) { await hub.tick(); f.clock.add(10_000); }
  const b = f.sink(hub, 'b');
  await b.m.start();
  assert.deepEqual(b.m.hist('m1', 'up'), a.m.hist('m1', 'up'));
  assert.equal(b.m.hist('m1', 'up').length, 3);
  assert.equal((await readSamples(a.file)).length, 3);
  a.m.stop(); b.m.stop();
});

test('a poll replayed to a sink that joins after all others stopped is not stored twice', async () => {
  const f = fixture(), hub = f.hub(), a = f.sink(hub, 'a');
  await a.m.start(); await hub.tick();
  a.m.stop(); // the shared history is dropped with the last sink, the hub keeps the last result
  const b = f.sink(hub, 'b');
  await b.m.start(); await settle();
  assert.equal(f.runs(), 1);
  assert.equal((await readSamples(b.file)).length, 1, 'the replay adds no line to the log');
  b.m.stop();
});

test('a late sink gets the last good result without a new run', async () => {
  const f = fixture(), hub = f.hub(), a = f.sink(hub, 'a');
  await a.m.start(); await hub.tick();
  const b = f.sink(hub, 'b');
  await b.m.start(); await settle();
  assert.equal(f.runs(), 1);
  assert.equal(one(b.m).state, 'ok');
});

test('a sink that joins during the backoff gets the last failure at once, without a new run', async () => {
  const f = fixture(), hub = f.hub(), a = f.sink(hub, 'a');
  f.ctl({ mode: 'exit' });
  await a.m.start(); await hub.tick();
  const failAt = f.clock.now();
  f.clock.add(5_000);
  const b = f.sink(hub, 'b');
  await b.m.start(); await settle();
  assert.equal(f.runs(), 1);
  assert.deepEqual([one(b.m).state, one(b.m).err, one(b.m).failAt, one(b.m).metrics], ['failed', 'boom last line', failAt, []]);
  // a failure after a good poll: the late sink has the last good values and the failure, like the others
  f.ctl({}); f.clock.add(60_000); await hub.tick();
  f.ctl({ mode: 'exit' }); f.clock.add(60_000); await hub.tick();
  const c = f.sink(hub, 'c');
  await c.m.start(); await settle();
  assert.deepEqual([one(c.m).state, one(c.m).metrics[0].value], ['failed', 1]);
  // healed: a later sink sees no old failure
  f.ctl({}); f.clock.add(60_000); await hub.tick();
  const d = f.sink(hub, 'd');
  await d.m.start(); await settle();
  assert.deepEqual([one(d.m).state, one(d.m).err], ['ok', undefined]);
});

test('a workspace that enables a collector during its backoff gets the last failure at once', async () => {
  const f = fixture(), hub = f.hub(), a = f.sink(hub, 'a');
  f.ctl({ mode: 'exit' });
  await a.m.start(); await hub.tick();
  const allowed: string[] = ['other'];
  const b = f.sink(hub, 'b', allowed);
  await b.m.start(); await settle();
  assert.deepEqual(b.m.views(), []);
  allowed.push('m1');
  await b.m.resync();
  assert.equal(f.runs(), 1);
  assert.equal(one(b.m).state, 'failed');
});

test('failed polls keep the last good values and back off; the next good poll returns to ok', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  for (const [mode, re] of [['exit', /^boom last line$/], ['badjson', /not valid JSON/], ['nometrics', /no "metrics" array/]] as const) {
    f.ctl({ mode }); f.clock.add(60_000); await hub.tick();
    const v = one(s.m);
    assert.deepEqual([v.state, v.metrics[0].value], ['failed', 1], mode);
    assert.match(v.err!, re);
    f.ctl({}); f.clock.add(60_000); await hub.tick();
    assert.equal(one(s.m).state, 'ok', mode);
  }
  // 1x, 2x, 4x of pollS after 1, 2, 3 failures in a row
  const before = f.runs();
  f.ctl({ mode: 'exit' });
  f.clock.add(10_000); await hub.tick(); assert.equal(f.runs(), before + 1);
  f.clock.add(9_999); await hub.tick(); assert.equal(f.runs(), before + 1);
  f.clock.add(1); await hub.tick(); assert.equal(f.runs(), before + 2);
  f.clock.add(19_999); await hub.tick(); assert.equal(f.runs(), before + 2);
  f.clock.add(1); await hub.tick(); assert.equal(f.runs(), before + 3);
  assert.equal((await readSamples(s.file)).length, 4, 'only good polls are sampled');
});

test('a timeout is a failure', async () => {
  const f = fixture(['m1'], { timeoutS: 5 });
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: false, run: async () => ({ ok: false, error: 'timed out after 5s' }) });
  const s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.deepEqual([one(s.m).state, one(s.m).err], ['failed', 'timed out after 5s']);
});

test('no good poll for 3 intervals is stale; files changed after approval is stale with the reason', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  f.clock.add(30_000);
  assert.equal(one(s.m).state, 'ok');
  f.clock.add(1);
  assert.equal(one(s.m).state, 'stale');
  assert.equal(await s.m.tick(), true);
  assert.equal(await s.m.tick(), false);
  await hub.tick();
  assert.equal(one(s.m).state, 'ok');
  appendFileSync(join(f.r, 'src', 'm1', 'm.mjs'), '\n// edit');
  f.clock.add(10_000); await hub.tick();
  const v = one(s.m);
  assert.deepEqual([v.state, v.err, v.metrics[0].value], ['stale', 'metric collector files changed, approve again', 1]);
  const runs = f.runs();
  f.approve('m1');
  f.clock.add(60_000); await hub.tick();
  assert.equal(f.runs(), runs + 1);
  assert.equal(one(s.m).state, 'ok');
});

test('a __pycache__ left in the folder never voids the approval', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.equal(one(s.m).state, 'ok');
  const d = join(f.r, 'src', 'm1');
  mkdirSync(join(d, '__pycache__'));
  writeFileSync(join(d, '__pycache__', 'm.cpython-312.pyc'), 'bytecode');
  writeFileSync(join(d, 'stray.pyc'), 'bytecode');
  assert.equal(f.registry.info('m1').state, 'approved');
  f.clock.add(10_000); await hub.tick();
  const v = one(s.m);
  assert.equal(v.state, 'ok', String(v.err));
  assert.equal(f.registry.info('m1').state, 'approved');
  assert.ok(!f.registry.use('m1').files.some((x) => x.path.endsWith('.pyc')), 'no bytecode file in the approval file list');
});

test('a poll spawns Python with PYTHONDONTWRITEBYTECODE so it cannot cache into its own folder', async () => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metrics-pyc-')));
  const d = join(r, 'c1');
  mkdirSync(d);
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'c1', description: 'd', command: [process.execPath, 'm.mjs'], pollS: 10, timeoutS: 5 }));
  writeFileSync(join(d, 'm.mjs'), "console.log(JSON.stringify({ schema: 1, metrics: [{ id: 'flag', label: 'Flag', value: process.env.PYTHONDONTWRITEBYTECODE === '1' ? 1 : 0 }] }));");
  const res = await runMetricCollector(d, loadMetricCollector(d).manifest);
  assert.ok(res.ok, res.ok ? '' : res.error);
  assert.equal(res.ok && res.metrics[0].value, 1);
});

test('a command that points at a .pyc file is refused with a plain error, never run', () => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metrics-pycmd-')));
  const d = join(r, 'c2');
  mkdirSync(d);
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'c2', description: 'd', command: ['python', 'm.pyc'] }));
  writeFileSync(join(d, 'm.pyc'), 'bytecode');
  assert.throws(() => loadMetricCollector(d), /never covers/);
  assert.throws(() => hashCollectorFolder(d), /not covered by the folder hash/);
  const d2 = join(r, 'c3');
  mkdirSync(d2);
  writeFileSync(join(d2, 'manifest.json'), JSON.stringify({ schema: 1, name: 'c3', description: 'd', command: ['python'], args: ['m.pyc'] }));
  writeFileSync(join(d2, 'm.pyc'), 'bytecode');
  assert.throws(() => loadMetricCollector(d2), /never covers/);
  assert.throws(() => hashCollectorFolder(d2), /not covered by the folder hash/);
});

test('restart restores the latest values and history as stale until the first poll; old samples are pruned', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start();
  for (const v of [1, 2, 3]) { f.ctl({ metrics: [{ id: 'up', label: 'Up', value: v, default: false }, { id: 'verdict', label: 'V', value: 'ok', always: true }] }); await hub.tick(); f.clock.add(10_000); }
  s.m.stop(); hub.stop();
  // a sample older than 24 h and a torn line
  const old = await readSamples(s.file);
  writeFileSync(s.file, JSON.stringify({ ...old[0], at: f.clock.now() - RETENTION_MS - 1 }) + '\n' + old.map((x) => JSON.stringify(x)).join('\n') + '\n{"type":"metrics_sa');
  const hub2 = f.hub(), s2 = f.sink(hub2, 'a');
  await s2.m.start();
  const v = one(s2.m);
  assert.deepEqual([v.state, v.restored, v.metrics.map((m) => [m.id, m.value])], ['stale', true, [['up', 3], ['verdict', 'ok']]]);
  assert.deepEqual(v.metrics.map((x) => [x.id, x.label, x.default, x.always]), [['up', 'Up', false, undefined], ['verdict', 'V', undefined, true]]);
  assert.deepEqual(s2.m.hist('m1', 'up').map((p) => p[1]), [1, 2, 3]);
  assert.equal((await readSamples(s.file)).length, 3, 'the old sample and the torn line are gone');
  await hub2.tick();
  assert.deepEqual([one(s2.m).state, one(s2.m).restored], ['ok', undefined]);
  assert.equal(s2.m.hist('m1', 'up').length, 4);
});

test('the sink prunes by itself once an hour', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.equal(s.m.samples().length, 1);
  f.clock.add(RETENTION_MS + 1_000); // more than 24 h later and an hour since the last prune
  await s.m.tick();
  assert.equal(s.m.samples().length, 0);
  assert.equal((await readSamples(s.file)).length, 0);
});

test('collectors off runs nothing', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  const restore = collectorsOff();
  try { await s.m.start(); await hub.tick(); } finally { restore(); }
  assert.equal(f.runs(), 0);
});

function panelFixture(f: ReturnType<typeof fixture>, hub: ReturnType<typeof createMetricCollectorsHub>, allowed?: string[]) {
  const calls: { p: any; logData: unknown }[] = [], removed: string[] = [], statuses: any[] = [];
  const panels = { setPanel: (p: any, logData: unknown) => calls.push({ p, logData }), removePanel: (id: string) => removed.push(id), setPanelStatus: (s: any) => statuses.push(s) };
  const file = join(f.r, 'ws', 'p', 'metrics-samples.jsonl');
  const m = createMetricCollectors({ hub, file, allowed: allowed ? () => allowed : undefined, now: f.clock.now, panels });
  return { m, calls, removed, statuses, file, last: () => calls[calls.length - 1]?.p };
}

test('the panel has the decided shape, is never logged, and carries hist only for numbers', async () => {
  const f = fixture(), hub = f.hub(), p = panelFixture(f, hub);
  f.ctl({ metrics: [{ id: 'q', label: 'Queue', group: 'Load', value: 3, unit: 'req', range: [0, 10], default: false }, { id: 'v', label: 'Verdict', value: 'ok', state: 'ok', always: true }, { id: 'n', label: 'N', value: null }, { id: 'bogus', label: 'B', value: [1] }] });
  await p.m.start(); await hub.tick();
  assert.ok(p.calls.length > 0 && p.calls.every((c) => c.logData === null), 'never written to the event log');
  const d = p.last();
  assert.deepEqual([d.panelId, d.kind, d.title, d.badge], ['metrics', 'metrics', 'Metrics', undefined]);
  const [src] = d.data.sources;
  assert.deepEqual([src.name, src.script, src.state, typeof src.at, src.err], ['m1', 'm.mjs', 'ok', 'number', undefined]);
  const [q, v, n] = src.metrics;
  assert.deepEqual(q, { id: 'q', label: 'Queue', group: 'Load', value: 3, unit: 'req', range: [0, 10], default: false, hist: [[src.at, 3]] });
  assert.equal('hist' in v, false);
  assert.equal('hist' in n, false);
  assert.equal(p.statuses.at(-1).detail[0].source, 'm1');
  assert.match(p.statuses.at(-1).detail[0].warnings[0], /value must be/);
});

test('hist is at most 60 points; the badge is a red cross for failed and a warning for stale; the panel goes away with the last source', async () => {
  const f = fixture(), hub = f.hub(), p = panelFixture(f, hub, ['m1']);
  await p.m.start();
  for (let i = 0; i < 100; i++) { f.ctl({ metrics: [{ id: 'a', label: 'A', value: i }] }); await hub.tick(); f.clock.add(10_000); }
  const hist = p.last().data.sources[0].metrics[0].hist;
  assert.ok(hist.length <= 60 && hist.length > 30);
  assert.equal(hist.at(-1)[1], 99);
  f.ctl({ mode: 'exit' }); await hub.tick();
  assert.deepEqual(p.last().badge, { text: '✕1', level: 'error' });
  assert.equal(p.statuses.at(-1).ok, false);
  f.ctl({}); f.clock.add(60_000); await hub.tick();
  assert.equal(p.last().badge, undefined);
  f.clock.add(31_000); await p.m.tick();
  assert.deepEqual(p.last().badge, { text: '⚠', level: 'warn' });
  // the source is rejected away: the panel is removed at the next tick
  const restore = collectorsOff();
  try { await p.m.tick(); f.clock.add(1_000); await hub.tick(); } finally { restore(); }
  assert.ok(p.removed.includes('metrics'));
});

test('restart restores the panel from the sample file before the first poll, stale', async () => {
  const f = fixture(), hub = f.hub(), a = panelFixture(f, hub);
  await a.m.start(); await hub.tick(); a.m.stop(); hub.stop();
  const hub2 = f.hub(), b = panelFixture(f, hub2);
  f.clock.add(5_000);
  await b.m.start();
  const [src] = b.last().data.sources;
  assert.deepEqual([src.state, src.metrics[0].value, src.metrics[0].hist.length, b.last().badge?.text], ['stale', 1, 1, '⚠']);
});

test('changing the allow list resyncs: a newly allowed source is polled, a disallowed one leaves the panel', async () => {
  const f = fixture(['m1', 'm2']), hub = f.hub();
  let allowed = ['m1'];
  const calls: any[] = [], removed: string[] = [];
  const panels = { setPanel: (p: any) => calls.push(p), removePanel: (id: string) => removed.push(id), setPanelStatus() {} };
  const m = createMetricCollectors({ hub, file: join(f.r, 'ws', 'x', 's.jsonl'), allowed: () => allowed, now: f.clock.now, panels });
  await m.start(); await hub.tick();
  assert.deepEqual(calls.at(-1).data.sources.map((s: any) => s.name), ['m1']);
  allowed = ['m1', 'm2']; await m.resync();
  assert.deepEqual(calls.at(-1).data.sources.map((s: any) => s.name), ['m1', 'm2']);
  allowed = ['m2']; await m.resync();
  assert.deepEqual(calls.at(-1).data.sources.map((s: any) => s.name), ['m2']);
  allowed = ['nope']; await m.resync();
  // nothing is shown here: the panel is still published, with empty sources (the stub basis)
  assert.deepEqual(calls.at(-1).data.sources, []);
});

test('collectors off is a kill switch too: nothing runs and the panel goes away', async () => {
  const f = fixture(), hub = f.hub(), p = panelFixture(f, hub);
  const restore = collectorsOff();
  try { await p.m.start(); await hub.tick(); } finally { restore(); }
  assert.equal(f.runs(), 0);
  assert.ok(p.removed.includes('metrics'));
  assert.equal(p.calls.length, 0);
});

test('a source disabled and enabled again while its poll runs is not started a second time', async () => {
  const f = fixture();
  let started = 0, release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: false, run: async () => { started++; await gate; return { ok: true, metrics: [{ id: 'up', label: 'Up', value: 1 }], warnings: [] }; } });
  let allowed: string[] = ['m1'];
  const m = createMetricCollectors({ hub, file: join(f.r, 'ws', 'b', 's.jsonl'), allowed: () => allowed, now: f.clock.now });
  await m.start(); await settle();
  assert.equal(started, 1);
  allowed = []; await hub.tick();
  allowed = ['m1']; const again = hub.tick(); await settle();
  assert.equal(started, 1, 'the running poll is awaited, not repeated');
  release(); await again;
  assert.equal(started, 1);
  assert.equal(one(m).state, 'ok');
});

test('a wall clock that steps back does not freeze the values or the schedule', async () => {
  const f = fixture();
  let mono = 5_000;
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, mono: () => mono, timers: false });
  const s = f.sink(hub, 'a');
  await s.m.start();
  f.ctl({ metrics: [{ id: 'up', label: 'Up', value: 1 }] }); await hub.tick();
  f.clock.add(-3600_000); mono += 10_000; // the wall clock jumps back an hour, ten real seconds pass
  f.ctl({ metrics: [{ id: 'up', label: 'Up', value: 2 }] }); await hub.tick();
  assert.equal(f.runs(), 2, 'due by the monotonic clock');
  assert.equal(one(s.m).metrics[0].value, 2);
  assert.equal(one(s.m).state, 'ok');
  mono += 10_000; f.clock.add(10_000); f.ctl({ metrics: [{ id: 'up', label: 'Up', value: 3 }] }); await hub.tick();
  assert.equal(one(s.m).metrics[0].value, 3);
  // a replay of the same result (a second sink joining) is still ignored
  const b = f.sink(hub, 'b'); await b.m.start(); await settle();
  assert.equal(f.runs(), 3);
  assert.equal((await readSamples(b.file)).length, 3, 'the replay adds no sample to the shared history');
});

test('a manifest that breaks after approval shows as stale with the error, not gone', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.equal(one(s.m).state, 'ok');
  writeFileSync(join(f.r, 'src', 'm1', 'manifest.json'), '{ not json');
  f.clock.add(10_000); await hub.tick();
  const v = one(s.m);
  assert.equal(v.state, 'stale');
  assert.match(v.err!, /metric collector m1 is invalid/);
  assert.equal(v.metrics[0].value, 1, 'the last good values stay');
  assert.equal(f.runs(), 1);
});

test('idle cost: no timer and no folder hashing without a collector; the folder list is cached and a rescan sees a new approval', async () => {
  const f = fixture([]);
  let lists = 0;
  const reg = { ...f.registry, list: () => (lists++, f.registry.list()) } as typeof f.registry;
  const hub = createMetricCollectorsHub({ registry: reg, now: f.clock.now, timers: true });
  const s = f.sink(hub, 'a');
  await s.m.start(); await settle();
  assert.equal(hub.armed(), false, 'no collector folder: no timer');
  const base = lists;
  for (let i = 0; i < 5; i++) { f.clock.add(5_000); await hub.tick(); }
  assert.equal(lists, base, 'the list is cached for a minute');
  // a source appears and is approved: the rescan polls it at once and starts the timer
  const d = join(f.r, 'src', 'late');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'late', description: 'late', command: [process.execPath, 'm.mjs'], pollS: 10, timeoutS: 5, env: { set: { CTL: join(f.r, 'ctl.json'), LOG: join(f.r, 'log.txt') } } }));
  writeFileSync(join(d, 'm.mjs'), SCRIPT);
  f.approve('late');
  await hub.rescan();
  assert.equal(f.runs(), 1);
  assert.equal(hub.armed(), true);
  hub.stop();
  assert.equal(hub.armed(), false);
  f.clock.add(61_000); // an expired cache lists again
  const hub2 = createMetricCollectorsHub({ registry: reg, now: f.clock.now, timers: false });
  const before = lists;
  await hub2.tick(); await hub2.tick();
  assert.equal(lists, before, 'no subscriber, no list');
});

test('a sample log whose last line has no newline does not swallow the next sample', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  mkdirSync(join(f.r, 'ws', 'a'), { recursive: true });
  writeFileSync(s.file, JSON.stringify({ type: 'metrics_sample', at: f.clock.now() - 1000, source: 'm1', v: { up: 5 } })); // complete line, newline lost in a crash: nothing to prune, so only start() can fix it
  await s.m.start(); await hub.tick();
  assert.deepEqual((await readSamples(s.file)).map((x) => x.v.up), [5, 1]);
});

test('the metrics panel never reaches the event log, not even its removal', async () => {
  const { createPanels } = await import('../../src/panels/panels.ts');
  const f = fixture(), hub = f.hub();
  const logged: [string, object | null | undefined][] = [];
  const panels = createPanels((type, _d, persist) => logged.push([type, persist]), new Map());
  let allowed = ['m1'];
  const m = createMetricCollectors({ hub, file: join(f.r, 'ws', 'l', 's.jsonl'), allowed: () => allowed, now: f.clock.now, panels });
  await m.start(); await hub.tick();
  allowed = []; await m.resync();
  // nothing is shown here: the panel is re-published with empty sources, never logged (the stub basis)
  assert.ok(logged.some(([t]) => t === 'panel'), 'the UI is told');
  assert.ok(!logged.some(([t]) => t === 'panel_removed'), 'an empty view is not a removal');
  assert.ok(logged.filter(([t]) => t !== 'panel_status').every(([, persist]) => persist === null), 'but nothing is persisted');
});

test('history of a source with 200 metrics: one pass over the samples, bounded memory, restart still gives hist', async () => {
  // one pass: the samples are read once each, however many metrics they hold
  const metrics = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, label: `M${i}`, value: i }));
  let reads = 0;
  const samples = Array.from({ length: 50 }, (_, i) => { const s = toSample('x', i, metrics); const v = s.v; Object.defineProperty(s, 'v', { get: () => (reads++, v) }); return s; });
  assert.equal(seriesAll(samples).size, 200);
  assert.equal(reads, 50);

  const f = fixture(), clock = f.clock;
  let n = 0;
  const hub = createMetricCollectorsHub({ registry: f.registry, now: clock.now, timers: false, run: async () => ({ ok: true, metrics: metrics.map((m) => ({ ...m, value: n })), warnings: [] }) });
  const p = panelFixture(f, hub, ['m1']);
  await p.m.start();
  for (n = 1; n <= MEM_CAP + 50; n++) { await hub.tick(); clock.add(10_000); }
  assert.ok(p.m.samples().length <= MEM_CAP, `${p.m.samples().length} samples in memory`);
  const mt = p.last().data.sources[0].metrics;
  assert.equal(mt.length, 200);
  assert.equal(mt[7].hist.at(-1)[1], MEM_CAP + 50);
  assert.ok(mt[7].hist.length <= 60);
  const file = await readSamples(p.file);
  assert.equal(file.length, MEM_CAP + 50, 'the file keeps every sample');
  p.m.stop(); hub.stop();
  const p2 = panelFixture(f, f.hub());
  await p2.m.start();
  assert.ok(p2.m.samples().length <= MEM_CAP);
  assert.equal(p2.last().data.sources[0].metrics[7].hist.at(-1)[1], MEM_CAP + 50);
});

test('a timer set for the next relist is moved up when a source becomes wanted, so its first interval is not missed', async () => {
  const f = fixture();
  let allowed: string[] = [];
  const hub = createMetricCollectorsHub({ registry: f.registry, now: f.clock.now, timers: true });
  const m = createMetricCollectors({ hub, file: join(f.r, 'ws', 't', 's.jsonl'), allowed: () => allowed, now: f.clock.now });
  await m.start(); await settle();
  assert.ok(hub.dueIn()! > 50_000, 'nothing is wanted: the timer waits for the relist');
  allowed = ['m1']; await m.resync();
  assert.equal(f.runs(), 1);
  assert.ok(hub.dueIn()! <= 10_000, `the timer follows the poll interval, not the relist (${hub.dueIn()})`);
  hub.stop(); m.stop();
});

test('a source whose folder is removed drops out at the next poll, not after the minute the folder list is trusted', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  await s.m.start(); await hub.tick();
  assert.equal(s.m.views().length, 1);
  rmSync(join(f.r, 'src', 'm1'), { recursive: true });
  f.clock.add(10_000); await hub.tick();
  assert.deepEqual(s.m.views(), []);
  assert.deepEqual(hub.polling(), []);
});

test('a rescan with no subscriber or with the collectors off ends (the stale list mark is looked at once)', async () => {
  const f = fixture(), hub = f.hub();
  await hub.rescan();
  const restore = collectorsOff();
  try { const s = f.sink(hub, 'a'); await s.m.start(); await hub.rescan(); } finally { restore(); }
  assert.deepEqual(hub.polling(), []);
});

test('at most limits.maxConcurrent collector programs run at the same time', async () => {
  const f = fixture(['a', 'b', 'c']);
  f.ctl({ sleepMs: 120 });
  const on = getCollectorConfig();
  setCollectorConfig({ ...on, limits: { ...on.limits, maxConcurrent: 1 } });
  try {
    const hub = f.hub(), s = f.sink(hub, 'w', ['a', 'b', 'c']);
    await s.m.start();
    const linesOf = () => (existsSync(join(f.r, 'log.txt')) ? readFileSync(join(f.r, 'log.txt'), 'utf8').split('\n').filter(Boolean) : []);
    for (let i = 0; i < 100 && linesOf().length < 6; i++) await new Promise((r) => setTimeout(r, 20));
    const lines = linesOf();
    // with a cap of 1 the log strictly alternates: each program ends before the next starts
    assert.deepEqual([f.runs(), lines.length], [3, 6]);
    assert.ok(lines.every((l, i) => l === (i % 2 === 0 ? 'run' : 'done')), lines.join(','));
  } finally { setCollectorConfig(on); }
});

test('the show mode override and the fail time are published; a collector turned off everywhere leaves the views (C10)', async () => {
  const { setShowMode, setGlobalEnabled } = await import('../../src/metric-collectors/metric-collector-settings.ts');
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a', ['m1']);
  await s.m.start(); await hub.tick();
  f.ctl({ metrics: [{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hid', value: 2, always: true }] });
  f.clock.add(60_000); await hub.tick();
  let v = one(s.m);
  assert.deepEqual(v.metrics.map((m) => [m.id, m.always, m.default]), [['up', undefined, undefined], ['hid', true, undefined]]);
  setShowMode('m1', { up: 'always', hid: 'off' }); // the user's override beats the collector's own words
  v = one(s.m);
  assert.deepEqual(v.metrics.map((m) => [m.id, m.always, m.default]), [['up', true, undefined], ['hid', false, false]]);
  setShowMode('m1', { up: 'default', hid: 'default' });
  v = one(s.m);
  assert.deepEqual(v.metrics.map((m) => [m.id, m.always, m.default]), [['up', undefined, undefined], ['hid', true, undefined]]);
  f.ctl({ mode: 'exit' }); f.clock.add(60_000); await hub.tick();
  v = one(s.m);
  assert.equal(v.state, 'failed');
  assert.equal(typeof v.failAt, 'number'); // M6: the time of the failing poll is published next to the error
  setGlobalEnabled('m1', false); // disabled everywhere: the workspace list is unchanged, the views drop the collector (C10)
  assert.deepEqual(s.m.views(), []);
  setGlobalEnabled('m1', true); // checked live: nothing was lost, the state is back at once
  assert.equal(one(s.m).state, 'failed');
});
test('the Runs choice: Everywhere overrides the workspace list, Per workspace follows it again (tri-state)', async () => {
  const { setGlobalEnabled } = await import('../../src/metric-collectors/metric-collector-settings.ts');
  setGlobalEnabled('m1', 'per-workspace'); // the settings file is shared by the tests of this file: start clean
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a', []); // this workspace allows nothing
  await s.m.start(); await hub.tick();
  assert.deepEqual(s.m.views(), []); // Per workspace (no override): the list decides
  setGlobalEnabled('m1', true); // Everywhere: the list loses
  await hub.tick();
  assert.equal(one(s.m).name, 'm1');
  setGlobalEnabled('m1', 'per-workspace'); // back to the normal state, live
  assert.deepEqual(s.m.views(), []);
});
test('with the feature on and nothing shown, the panel is published with empty sources, not removed (the stub basis)', async () => {
  const { setGlobalEnabled } = await import('../../src/metric-collectors/metric-collector-settings.ts');
  setGlobalEnabled('m1', 'per-workspace'); // the settings file is shared by the tests of this file: start clean
  const f = fixture(), hub = f.hub(), p = panelFixture(f, hub, []);
  await p.m.start(); await hub.tick();
  assert.equal(p.removed.length, 0);
  assert.deepEqual(p.last().data.sources, []);
  assert.equal(p.last().badge, undefined);
  assert.equal(p.statuses.at(-1).ok, true);
});
