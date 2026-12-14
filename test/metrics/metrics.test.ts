import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMetrics, createMetricsHub, type SourceView } from '../../src/metrics/metrics.ts';
import { createRegistry, hashFolder } from '../../src/jobs/job-sources.ts';
import { readSamples, RETENTION_MS } from '../../src/metrics/metrics-store.ts';

process.env.JARVIS_JOBS_MIN_POLL_S = '1';

// A metric source whose answer comes from a control file outside its folder (the hash stays put) and that logs every run.
const SCRIPT = `
import { readFileSync, appendFileSync } from 'node:fs';
const ctl = JSON.parse(readFileSync(process.env.CTL, 'utf8'));
appendFileSync(process.env.LOG, 'run\\n');
if (ctl.sleepMs) await new Promise((r) => setTimeout(r, ctl.sleepMs));
if (ctl.mode === 'badjson') { console.log('nope'); process.exit(0); }
if (ctl.mode === 'exit') { console.error('first\\nboom last line'); process.exit(3); }
if (ctl.mode === 'nometrics') { console.log('{"schema":1}'); process.exit(0); }
console.log(JSON.stringify({ schema: 1, metrics: ctl.metrics ?? [{ id: 'up', label: 'Up', value: 1 }] }));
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
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: n, kind: 'metrics', description: n, command: [process.execPath, 'm.mjs'], pollS: 10, timeoutS: 5, env: { set: { CTL: ctlFile, LOG: logFile } }, ...manifest }));
    writeFileSync(join(d, 'm.mjs'), SCRIPT);
  }
  const registry = createRegistry({ data: join(r, 'data'), dir: join(r, 'src'), locations: () => ({ data: join(r, 'data'), notes: [], projects: [] }) });
  const approve = (n: string) => registry.approve(n, hashFolder(join(r, 'src', n)).sha256);
  for (const n of names) approve(n);
  let t = 1_000_000;
  const clock = { now: () => t, set: (x: number) => { t = x; }, add: (ms: number) => { t += ms; } };
  const runs = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0);
  const sink = (hub: ReturnType<typeof createMetricsHub>, ws: string, allowed?: string[]) => {
    const seen: SourceView[][] = [];
    const file = join(r, 'ws', ws, 'metrics-samples.jsonl');
    const m = createMetrics({ hub, file, allowed: allowed ? () => allowed : undefined, now: clock.now, onChange: (v) => seen.push(v) });
    return { m, file, seen };
  };
  return { r, ctl, registry, approve, clock, runs, sink, hub: () => createMetricsHub({ registry, now: clock.now, timers: false }) };
}
const one = (m: { views: () => SourceView[] }, name = 'm1') => m.views().find((v) => v.name === name)!;
const settle = () => new Promise((r) => setTimeout(r, 20));

test('the hub polls an approved source at start, then each pollS', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  s.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1);
  assert.deepEqual([one(s.m).state, one(s.m).metrics[0].value, one(s.m).pollS], ['ok', 1, 10]);
  f.clock.add(9_000); await hub.tick(); assert.equal(f.runs(), 1);
  f.clock.add(1_000); await hub.tick(); assert.equal(f.runs(), 2);
  assert.equal(readSamples(s.file).length, 2);
});

test('two workspaces share one process per interval and keep separate sample files; a source nobody allows is not run', async () => {
  const f = fixture(['m1', 'm2']), hub = f.hub();
  const a = f.sink(hub, 'a', ['m1']), b = f.sink(hub, 'b', ['m1']);
  a.m.start(); b.m.start();
  await hub.tick();
  assert.equal(f.runs(), 1, 'm2 is allowed nowhere, m1 ran once for two sinks');
  assert.deepEqual(hub.polling(), ['m1']);
  assert.equal(readSamples(a.file).length, 1);
  assert.equal(readSamples(b.file).length, 1);
  assert.equal(a.m.views().length, 1);
  f.clock.add(10_000); await hub.tick();
  assert.equal(f.runs(), 2);
  assert.notEqual(a.file, b.file);
});

test('a late sink gets the last good result without a new run', async () => {
  const f = fixture(), hub = f.hub(), a = f.sink(hub, 'a');
  a.m.start(); await hub.tick();
  const b = f.sink(hub, 'b');
  b.m.start(); await settle();
  assert.equal(f.runs(), 1);
  assert.equal(one(b.m).state, 'ok');
});

test('failed polls keep the last good values and back off; the next good poll returns to ok', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  s.m.start(); await hub.tick();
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
  assert.equal(readSamples(s.file).length, 4, 'only good polls are sampled');
});

test('a timeout is a failure', async () => {
  const f = fixture(['m1'], { timeoutS: 5 });
  const hub = createMetricsHub({ registry: f.registry, now: f.clock.now, timers: false, run: async () => ({ ok: false, error: 'timed out after 5s' }) });
  const s = f.sink(hub, 'a');
  s.m.start(); await hub.tick();
  assert.deepEqual([one(s.m).state, one(s.m).err], ['failed', 'timed out after 5s']);
});

test('no good poll for 3 intervals is stale; files changed after approval is stale with the reason', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  s.m.start(); await hub.tick();
  f.clock.add(30_000);
  assert.equal(one(s.m).state, 'ok');
  f.clock.add(1);
  assert.equal(one(s.m).state, 'stale');
  assert.equal(s.m.tick(), true);
  assert.equal(s.m.tick(), false);
  await hub.tick();
  assert.equal(one(s.m).state, 'ok');
  appendFileSync(join(f.r, 'src', 'm1', 'm.mjs'), '\n// edit');
  f.clock.add(10_000); await hub.tick();
  const v = one(s.m);
  assert.deepEqual([v.state, v.err, v.metrics[0].value], ['stale', 'job source files changed, approve again', 1]);
  const runs = f.runs();
  f.approve('m1');
  f.clock.add(60_000); await hub.tick();
  assert.equal(f.runs(), runs + 1);
  assert.equal(one(s.m).state, 'ok');
});

test('restart restores the latest values and history as stale until the first poll; old samples are pruned', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  s.m.start();
  for (const v of [1, 2, 3]) { f.ctl({ metrics: [{ id: 'up', label: 'Up', value: v }, { id: 'verdict', label: 'V', value: 'ok' }] }); await hub.tick(); f.clock.add(10_000); }
  s.m.stop(); hub.stop();
  // a sample older than 24 h and a torn line
  const old = readSamples(s.file);
  writeFileSync(s.file, JSON.stringify({ ...old[0], at: f.clock.now() - RETENTION_MS - 1 }) + '\n' + old.map((x) => JSON.stringify(x)).join('\n') + '\n{"type":"metrics_sa');
  const hub2 = f.hub(), s2 = f.sink(hub2, 'a');
  s2.m.start();
  const v = one(s2.m);
  assert.deepEqual([v.state, v.restored, v.metrics.map((m) => [m.id, m.value])], ['stale', true, [['up', 3], ['verdict', 'ok']]]);
  assert.deepEqual(s2.m.hist('m1', 'up').map((p) => p[1]), [1, 2, 3]);
  assert.equal(readSamples(s.file).length, 3, 'the old sample and the torn line are gone');
  await hub2.tick();
  assert.deepEqual([one(s2.m).state, one(s2.m).restored], ['ok', undefined]);
  assert.equal(s2.m.hist('m1', 'up').length, 4);
});

test('the sink prunes by itself once an hour', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  s.m.start(); await hub.tick();
  assert.equal(s.m.samples().length, 1);
  f.clock.add(RETENTION_MS + 1_000); // more than 24 h later and an hour since the last prune
  s.m.tick();
  assert.equal(s.m.samples().length, 0);
  assert.equal(readSamples(s.file).length, 0);
});

test('JARVIS_METRICS=0 runs nothing', async () => {
  const f = fixture(), hub = f.hub(), s = f.sink(hub, 'a');
  process.env.JARVIS_METRICS = '0';
  try { s.m.start(); await hub.tick(); } finally { delete process.env.JARVIS_METRICS; }
  assert.equal(f.runs(), 0);
});
