// Pool autoscale (spec section pool_autoscale): the pure decision, the parser, the state flag the events carry, and the wiring (one timer per running pipeline, worst-wins over the collectors of the workspace, a manual set suspends, the endpoint hands control back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, autoscaleStep, panelViews, parse, reduce, renderStatus, PipelineSpecError, type MetricVerdict, type PipelineEvent, type Spec } from '../../src/pipeline/pipeline.ts';
import { createPipelines } from '../../src/pipeline/pipeline-wiring.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); // maxPool 50, like every other test here

const spec = (head = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2') =>
  `pipeline: t\nversion: 2\n${head}\nstart: a\nsteps:\n  a:\n    prompt: do a\n    on: {verified: done}\n`;
const errs = (text: string) => { try { parse(text); } catch (e) { assert.ok(e instanceof PipelineSpecError); return e.errors.join('\n'); } assert.fail('parse accepted the spec'); return ''; };

test('parse: pool_autoscale defaults, bounds and refusals', async () => {
  const s = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [load, queue]}')) as Spec & { pool_autoscale: NonNullable<Spec['pool_autoscale']> };
  assert.deepEqual(s.pool_autoscale, { metrics: ['load', 'queue'], every: 300, min: 1, max: 50 }, 'defaults: every 300, min 1, max limits.maxPool');
  const full = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [load], every: 3600, min: 2, max: 3}'));
  assert.deepEqual(full.pool_autoscale, { metrics: ['load'], every: 3600, min: 2, max: 3 });
  const sec = (body: string) => spec(`source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: ${body}`);
  assert.match(errs(sec('{}')), /pool_autoscale\.metrics: Invalid input: expected array, received undefined/);
  assert.match(errs(sec('{metrics: []}')), /pool_autoscale\.metrics: Too small/);
  assert.match(errs(sec(`{metrics: [${Array.from({ length: 11 }, (_, i) => `m${i}`).join(', ')}]}`)), /pool_autoscale\.metrics: Too big/);
  assert.match(errs(sec('{metrics: [m], every: 59}')), /pool_autoscale\.every: /);
  assert.match(errs(sec('{metrics: [m], every: 86401}')), /pool_autoscale\.every: /);
  assert.match(errs(sec('{metrics: [m], max: 51}')), /pool_autoscale\.max: max must be at most 50/);
  assert.match(errs(sec('{metrics: [m], min: 0}')), /pool_autoscale\.min: /);
  assert.match(errs(sec('{metrics: [m], min: 5, max: 3}')), /pool_autoscale\.min: min 5 is above max 3/);
  assert.match(errs(sec('{metrics: [m], bogus: 1}')), /pool_autoscale: Unrecognized key: "bogus"/);
  assert.equal(parse(spec()).pool_autoscale, undefined, 'the section is optional: a spec without it is manual, the plain stepper');
});

test('autoscaleStep: worst wins, ok grows by 1 up to max, bad drops to min at once, warn and missing hold', async () => {
  const a: NonNullable<Spec['pool_autoscale']> = { metrics: ['m', 'n'], every: 300, min: 2, max: 4 };
  const v = (name: string, verdict?: MetricVerdict) => ({ name, verdict });
  assert.deepEqual(autoscaleStep(2, a, [v('m', 'ok'), v('n', 'ok')]), { missing: [], pool: 3 }, 'ok grows by 1');
  assert.deepEqual(autoscaleStep(3, a, [v('m', 'ok')]), { missing: [], pool: 4 }, 'ok grows to max');
  assert.deepEqual(autoscaleStep(4, a, [v('m', 'ok')]), { missing: [] }, 'at max: hold');
  assert.deepEqual(autoscaleStep(4, a, [v('m', 'bad')]), { missing: [], pool: 2 }, 'bad drops to min at once');
  assert.deepEqual(autoscaleStep(2, a, [v('m', 'bad')]), { missing: [], pool: 2 }, 'bad at min changes nothing');
  assert.deepEqual(autoscaleStep(3, a, [v('m', 'warn'), v('n', 'ok')]), { missing: [] }, 'warn holds');
  assert.deepEqual(autoscaleStep(3, a, [v('m', 'ok'), v('n', 'bad')]), { missing: [], pool: 2 }, 'worst wins over ok');
  assert.deepEqual(autoscaleStep(3, a, [v('m')]), { missing: ['m'] }, 'a missing collector holds and is named');
  assert.deepEqual(autoscaleStep(3, a, [v('m'), v('n')]), { missing: ['m', 'n'] }, 'all missing: hold like warn');
  assert.deepEqual(autoscaleStep(3, a, [v('m'), v('n', 'bad')]), { missing: ['m'], pool: 2 }, 'a real bad wins over a missing one');
});

test('autoscaleStep: every decision clamps into [min, max]: below min rises at once, above max falls at once', async () => {
  const a: NonNullable<Spec['pool_autoscale']> = { metrics: ['m'], every: 300, min: 3, max: 5 };
  const calls = (verdict?: MetricVerdict) => [{ name: 'm', verdict }];
  assert.deepEqual(autoscaleStep(1, a, calls('ok')), { missing: [], pool: 3 }, 'below min: the first ok decision rises to min at once, not by 1');
  assert.deepEqual(autoscaleStep(10, a, calls('ok')), { missing: [], pool: 5 }, 'above max: the first ok decision falls to max at once');
  assert.deepEqual(autoscaleStep(1, a, calls('warn')), { missing: [], pool: 3 }, 'warn holds the verdict, the bound still lifts');
  assert.deepEqual(autoscaleStep(10, a, calls('warn')), { missing: [], pool: 5 }, 'warn holds the verdict, the bound still drops');
  assert.deepEqual(autoscaleStep(1, a, calls()), { missing: ['m'], pool: 3 }, 'a missing collector holds like warn, the bound still applies');
  assert.deepEqual(autoscaleStep(10, a, calls('bad')), { missing: [], pool: 3 }, 'bad above max drops to min');
  assert.deepEqual(autoscaleStep(2, a, calls('bad')), { missing: [], pool: 3 }, 'bad below min rises to min');
});

test('the autoscale flag: active from start, a manual set suspends, an auto event keeps it active, pipeline_autoscale resumes, a reload keeps or drops it', async () => {
  const started = (text: string) => [{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(text), at: 1 } as PipelineEvent];
  const withSection = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [load]}';
  const st = reduce(started(spec(withSection)));
  assert.equal(st.autoscale, 'active');
  apply(st, { type: 'pipeline_pool', pid: 't', pool: 3, source: 'auto', at: 2 });
  assert.equal(st.autoscale, 'active', 'an autoscale write keeps autoscale active');
  apply(st, { type: 'pipeline_pool', pid: 't', pool: 1, at: 3 });
  assert.equal(st.autoscale, 'suspended', 'a manual set takes the pool away from autoscale');
  apply(st, { type: 'pipeline_pool', pid: 't', pool: 2, at: 4 });
  assert.equal(st.autoscale, 'suspended', 'another manual set keeps it suspended');
  apply(st, { type: 'pipeline_autoscale', pid: 't', on: true, at: 5 });
  assert.equal(st.autoscale, 'active', 'the hand-back resumes it');
  // replayed, the same events give the same flag
  const events = started(spec(withSection));
  let st2 = reduce(events);
  for (const ev of [{ type: 'pipeline_pool', pid: 't', pool: 1, at: 3 }, { type: 'pipeline_autoscale', pid: 't', on: true, at: 5 }] as PipelineEvent[]) { events.push(ev); st2 = apply(st2, ev); }
  assert.equal(st2.autoscale, 'active');
  // a spec without the section never gets a flag, whatever the events
  const plain = reduce(started(spec()));
  apply(plain, { type: 'pipeline_pool', pid: 't', pool: 3, at: 2 });
  assert.equal(plain.autoscale, undefined);
  apply(plain, { type: 'pipeline_autoscale', pid: 't', on: true, at: 3 });
  assert.equal(plain.autoscale, undefined);
  // a reload keeps the flag while the section stays, starts it fresh when the section arrives, drops it when the section goes
  const suspended = reduce(started(spec(withSection)));
  apply(suspended, { type: 'pipeline_pool', pid: 't', pool: 1, at: 2 });
  apply(suspended, { type: 'pipeline_reloaded', pid: 't', spec: parse(spec(withSection)), specHash: 'h', at: 3 });
  assert.equal(suspended.autoscale, 'suspended', 'the flag survives a reload that keeps the section');
  apply(suspended, { type: 'pipeline_reloaded', pid: 't', spec: parse(spec()), specHash: 'h2', at: 4 });
  assert.equal(suspended.autoscale, undefined, 'a reload that drops the section clears it');
  const gained = reduce(started(spec()));
  apply(gained, { type: 'pipeline_reloaded', pid: 't', spec: parse(spec(withSection)), specHash: 'h3', at: 5 });
  assert.equal(gained.autoscale, 'active', 'a section that arrives by reload starts active');
});

test('status and panel show the one effective pool and who owns it', async () => {
  const withSection = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [load]}';
  const st = reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(spec(withSection)), at: 1 }]);
  assert.match(renderStatus(st), /, pool 2 \(auto\) ·/);
  apply(st, { type: 'pipeline_pool', pid: 't', pool: 3, at: 2 });
  assert.match(renderStatus(st), /, pool 3 \(auto suspended\) ·/);
  assert.equal(panelViews([st])[0].data.pool, 3, 'the panel shows the same single number');
  assert.equal(panelViews([st])[0].data.autoscale, 'suspended');
  apply(st, { type: 'pipeline_autoscale', pid: 't', on: true, at: 5 });
  assert.equal(panelViews([st])[0].data.autoscale, 'active');
  const plain = reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(spec()), at: 1 }]);
  assert.match(renderStatus(plain), /, pool 2 ·/);
  assert.equal(panelViews([plain])[0].data.autoscale, undefined, 'no section: no auto affordances in the data');
});

// ---- wiring ----

// A clock the test moves by hand: timers fire in order when it advances.
function fakeClock() {
  let t = 1_000_000, timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    after: (ms: number, fn: () => void) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; },
    async advance(ms: number) { t += ms; for (const x of timers.filter((y) => y.at <= t).sort((a, b) => a.at - b.at)) { timers = timers.filter((y) => y !== x); x.fn(); } await new Promise((r) => setImmediate(r)); },
  };
}

const AUTO_SPEC = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}, {id: i4, title: Four}, {id: i5, title: Five}]}
goal: {done: all}
pool: 1
pool_autoscale: {metrics: [load, queue], every: 60, min: 1, max: 3}
start: a
steps:
  a:
    prompt: work {{item.id}}
    on: {verified: done}
`;
const plain = (text: string) => text.replace('\npool_autoscale: {metrics: [load, queue], every: 60, min: 1, max: 3}\n', '\n');

function setup(text = AUTO_SPEC, verdicts: Record<string, MetricVerdict | undefined> = { load: 'ok', queue: 'ok' }) {
  const log: PipelineEvent[] = [], spawned: string[] = [], notices: string[] = [], clock = fakeClock();
  const file = join(mkdtempSync(join(tmpdir(), 'jarvis-auto-')), 'demo.yaml');
  writeFileSync(file, text);
  let n = 0;
  const p = createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async (s) => { void s; const id = `ag-${++n}`; spawned.push(id); return id; },
    stop: async () => {},
    costOf: () => 0,
    reportsDir: (pid) => `/reports/${pid}`,
    data: () => '/r',
    notice: (t) => notices.push(t),
    collectorVerdict: (name) => verdicts[name],
    ...clock,
  });
  return { p, log, spawned, notices, clock, file, setVerdicts: (v: Record<string, MetricVerdict | undefined>) => Object.assign(verdicts, v) };
}
const poolEvents = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_pool');
const autos = (log: PipelineEvent[]) => poolEvents(log).filter((e) => (e as { source?: string }).source === 'auto');
const pools = (log: PipelineEvent[]) => autos(log).map((e) => (e as { pool: number }).pool);

test('wiring: ok grows the pool by 1 per interval up to max, the grown pool starts items at once, the event is source: auto', async () => {
  const { p, log, spawned, clock, file } = setup();
  await p.start({ spec: file });
  assert.equal(spawned.length, 1, 'pool 1 starts one item');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2]);
  assert.equal(spawned.length, 2, 'the grown pool starts the next item at once');
  assert.match(p.status('demo'), /, pool 2 \(auto\) ·/);
  assert.equal(p.views()[0].data.pool, 2, 'the panel shows the same single number');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 3]);
  assert.equal(spawned.length, 3);
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 3], 'at max: no further event');
  assert.equal(p.views()[0].data.autoscale, 'active');
});

test('wiring: bad drops the pool to min at once, warn holds, a missing collector holds with one note under the status', async () => {
  const { p, log, clock, file, setVerdicts } = setup();
  await p.start({ spec: file });
  await clock.advance(60_000);
  setVerdicts({ load: 'bad', queue: 'ok' });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 1], 'the worst verdict drops the pool to min');
  setVerdicts({ load: 'warn', queue: 'ok' });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 2, 'warn holds: no event');
  setVerdicts({ load: 'bad', queue: undefined }); // a missing one counts as warn, but bad still wins
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 1], 'bad at min already: nothing left to drop');
  setVerdicts({ load: undefined, queue: undefined });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 2, 'all missing: hold');
  assert.match(p.status('demo'), /autoscale holds the pool: collector load, queue is missing or stale/);
  setVerdicts({ load: 'ok', queue: 'ok' });
  await clock.advance(60_000);
  assert.doesNotMatch(p.status('demo'), /autoscale holds/, 'the note goes when the collectors answer again');
});

test('wiring: a manual set suspends autoscale, the suspension is visible in status and panel, and setPoolAuto resumes it mid-run', async () => {
  const { p, log, clock, file } = setup();
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.deepEqual(await p.setPool('demo', 1), { pool: 1 });
  assert.match(p.status('demo'), /, pool 1 \(auto suspended\) ·/);
  assert.equal(p.views()[0].data.autoscale, 'suspended');
  assert.equal(p.views()[0].data.pool, 1, 'the panel shows the one effective number the manual set wrote');
  await clock.advance(180_000);
  assert.equal(pools(log).length, 1, 'suspended: no tick changes the pool');
  assert.equal((poolEvents(log).at(-1) as { source?: string }).source, undefined, 'the manual event has no source');
  assert.deepEqual(await p.setPoolAuto('demo'), { autoscale: 'active' });
  assert.deepEqual(await p.setPoolAuto('demo'), { autoscale: 'active' }, 'a second hand-back logs nothing and stays ok');
  assert.equal(log.filter((e) => e.type === 'pipeline_autoscale').length, 1);
  assert.match(p.status('demo'), /, pool 1 \(auto\) ·/);
  assert.equal(p.views()[0].data.autoscale, 'active');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 2], 'resumed mid-run: the next tick scales again');
});

test('wiring: a spec without the section never autoscales and setPoolAuto is refused; a paused pipeline stops ticking', async () => {
  const { p, log, clock, file } = setup(plain(AUTO_SPEC));
  await p.start({ spec: file });
  await clock.advance(300_000);
  assert.equal(poolEvents(log).length, 0, 'no section: no autoscale at all');
  assert.doesNotMatch(p.status('demo'), /\(auto\)/);
  await assert.rejects(p.setPoolAuto('demo'), (e: unknown) => /no pool_autoscale section/.test((e as Error).message) && (e as { status?: number }).status === 409);
  const a = setup();
  await a.p.start({ spec: a.file });
  await a.p.pause('demo');
  await a.clock.advance(300_000);
  assert.equal(poolEvents(a.log).length, 0, 'paused: no tick');
  await a.p.resume('demo');
  await a.clock.advance(60_000);
  assert.deepEqual(pools(a.log), [2], 'resumed: the timer runs again');
});
