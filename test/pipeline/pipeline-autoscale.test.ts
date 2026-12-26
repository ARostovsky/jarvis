// Pool autoscale (spec section pool_autoscale): the pure decision, the parser, the state flag the events carry, and the wiring (one timer per running pipeline, the grow/hold/shrink value of each named actionRow decides, worst wins, a shrink tick lowers the pool by onShrink and a grow tick raises it by onGrow, a manual set suspends, the endpoint hands control back, and every tick that does not grow leaves a trace: one server.log line, every scale event posts one chat line, and a hold or shrink episode adds one event and one chat line on its first tick and on each change of the action inside it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, autoscaleStep, metricEntryName, panelViews, parse, reduce, renderStatus, PipelineSpecError, type MetricVerdict, type PipelineEvent, type Spec } from '../../src/pipeline/pipeline.ts';
import { effectiveAutoscale, type EffectiveAutoscale } from '../../src/pipeline/pipeline-overrides.ts';
import { createPipelines, type PipelineDeps } from '../../src/pipeline/pipeline-wiring.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); // maxPool 50, like every other test here

const spec = (head = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2') =>
  `pipeline: t\nversion: 2\n${head}\nstart: a\nsteps:\n  a:\n    prompt: do a\n    on: {verified: done}\n`;
const errs = (text: string) => { try { parse(text); } catch (e) { assert.ok(e instanceof PipelineSpecError); return e.errors.join('\n'); } assert.fail('parse accepted the spec'); return ''; };

test('parse: pool_autoscale defaults, bounds, actionRow entries and refusals', async () => {
  const s = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: load, actionRow: load verdict}, {name: queue, actionRow: queue verdict}]}')) as Spec & { pool_autoscale: NonNullable<Spec['pool_autoscale']> };
  assert.deepEqual(s.pool_autoscale, { metrics: [{ name: 'load', actionRow: 'load verdict' }, { name: 'queue', actionRow: 'queue verdict' }], every: 300, min: 1, max: 50 }, 'defaults: every 300, min 1, max limits.maxPool; every entry names its actionRow');
  const withRow = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: glm, actionRow: action}], every: 3600, min: 2, max: 3}')) as Spec & { pool_autoscale: NonNullable<Spec['pool_autoscale']> };
  assert.deepEqual(withRow.pool_autoscale, { metrics: [{ name: 'glm', actionRow: 'action' }], every: 3600, min: 2, max: 3 }, 'a metrics entry names the collector and the row by the row id or label');
  const withDeltas = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: glm, actionRow: action}], on_shrink: 2, on_grow: 3}')) as Spec & { pool_autoscale: NonNullable<Spec['pool_autoscale']> };
  assert.deepEqual(withDeltas.pool_autoscale, { metrics: [{ name: 'glm', actionRow: 'action' }], every: 300, min: 1, max: 50, on_shrink: 2, on_grow: 3 }, 'on_shrink and on_grow are optional spec fields, the defaults the workspace override layer beats');
  const sec = (body: string) => spec(`source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: ${body}`);
  assert.match(errs(sec('{}')), /pool_autoscale\.metrics: Invalid input: expected array, received undefined/);
  assert.match(errs(sec('{metrics: []}')), /pool_autoscale\.metrics: Too small/);
  assert.match(errs(sec(`{metrics: [${Array.from({ length: 11 }, (_, i) => `{name: m${i}, actionRow: a}`).join(', ')}]}`)), /pool_autoscale\.metrics: Too big/);
  assert.match(errs(sec('{metrics: [load]}')), /pool_autoscale\.metrics\.0/, 'a plain collector name is no longer an entry: the spec must name the row that decides');
  assert.match(errs(sec('{metrics: [{name: m, name2: 1}]}')), /pool_autoscale\.metrics\.0/);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], every: 59}')), /pool_autoscale\.every: /);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], every: 86401}')), /pool_autoscale\.every: /);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], max: 51}')), /pool_autoscale\.max: max must be at most 50/);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], min: 0}')), /pool_autoscale\.min: /);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], min: 5, max: 3}')), /pool_autoscale\.min: min 5 is above max 3/);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], bogus: 1}')), /pool_autoscale: Unrecognized key: "bogus"/);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], on_shrink: -1}')), /pool_autoscale\.on_shrink: /);
  assert.match(errs(sec('{metrics: [{name: m, actionRow: a}], on_grow: 1.5}')), /pool_autoscale\.on_grow: /);
  assert.match(errs(sec('{metrics: [{name: glm}]}')), /pool_autoscale\.metrics/);
  assert.match(errs(sec('{metrics: [{name: glm, actionRow: ""}]}')), /pool_autoscale\.metrics/);
  assert.match(errs(sec('{metrics: [{name: glm, actionRow: action, bogus: 1}]}')), /pool_autoscale\.metrics/);
  assert.equal(parse(spec()).pool_autoscale, undefined, 'the section is optional: a spec without it is manual, the plain stepper');
});

// ---- the dependents join (usingCollector / usingCollectors): which pipelines tick on which collector ----
const DEP_SPEC = (name: string, extra = '') => `pipeline: ${name}
version: 2
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1${extra}
start: a
steps:
  a:
    prompt: do a
    on: {verified: done}
`;
test('the dependents join: catalog specs and running pipelines, object entries and one legacy restored state', async () => {
  assert.equal(metricEntryName('load'), 'load', 'a plain string entry, as a legacy persisted state still carries it');
  assert.equal(metricEntryName({ name: 'load', actionRow: true }), 'load', 'a { name, actionRow } object entry');
  assert.equal(metricEntryName(undefined), undefined, 'no entry, no name');
  assert.equal(metricEntryName(['load']), undefined, 'an array is not a name');
  const data = mkdtempSync(join(tmpdir(), 'jarvis-deps-'));
  const cat = (name: string, extra = '') => { mkdirSync(join(data, 'pipelines'), { recursive: true }); writeFileSync(join(data, 'pipelines', `${name}.yaml`), DEP_SPEC(name, extra)); };
  cat('eval', '\npool_autoscale: {metrics: [{name: host-metrics, actionRow: action}]}');
  cat('eval-2', '\npool_autoscale: {metrics: [{name: load, actionRow: action}, {name: host-metrics, actionRow: action}]}');
  cat('plain', ''); // no section: it depends on nothing
  let n = 0;
  const p = createPipelines({ emit: () => {}, spawn: async () => `ag-${++n}`, stop: async () => {}, costOf: () => 0, reportsDir: (pid) => `/reports/${pid}`, data: () => data, notice: () => {} });
  assert.deepEqual([...p.usingCollector('host-metrics')].sort(), ['eval', 'eval-2'], 'the same collector in two pipelines');
  assert.deepEqual(p.usingCollector('load'), ['eval-2'], 'one pipeline names it');
  assert.deepEqual(p.usingCollector('nothing'), [], 'zero dependents');
  assert.deepEqual([...p.usingCollectors().keys()].sort(), ['host-metrics', 'load']);
  // a running pipeline started from an outside file is not in the catalog, its section still counts
  const outside = join(data, 'outside.yaml');
  writeFileSync(outside, DEP_SPEC('runner', '\npool_autoscale: {metrics: [{name: host-metrics, actionRow: action}]}'));
  await p.start({ spec: outside });
  assert.deepEqual([...p.usingCollector('host-metrics')].sort(), ['eval', 'eval-2', 'runner'], 'the running pipeline joins the catalog specs');
  await p.stop('runner');
  // a legacy persisted state: a spec parsed before the schema required actionRow, replayed from the log with plain string entries, still counts
  const legacy = structuredClone(parse(DEP_SPEC('legacy', '\npool_autoscale: {metrics: [{name: host-metrics, actionRow: action}]}')));
  legacy.pool_autoscale!.metrics = ['host-metrics'] as never;
  p.restore({ type: 'pipeline_started', pid: 'legacy', name: 'legacy', spec: legacy, at: 1 } as PipelineEvent);
  assert.deepEqual([...p.usingCollector('host-metrics')].sort(), ['eval', 'eval-2', 'legacy'], 'the restored legacy state joins with its plain string entries');
  await p.stop('legacy');
});

const A: EffectiveAutoscale = { metrics: [{ name: 'm', actionRow: 'action' }, { name: 'n', actionRow: 'action' }], every: 300, min: 2, max: 4, onShrink: 1, onGrow: 1 };
const says = (value: unknown, name = 'm', verdict: MetricVerdict = 'ok') => ({ name, verdict, rows: [{ id: 'action', label: 'Script action', value }] });

test('autoscaleStep: the actionRow value decides: grow raises, hold keeps with the reason, shrink lowers by onShrink, worst wins', async () => {
  assert.deepEqual(autoscaleStep(2, A, [says('grow'), says('grow', 'n')]), { missing: [], rowMiss: [], rowBad: [], pool: 3 }, 'grow raises by onGrow');
  assert.deepEqual(autoscaleStep(4, A, [says('grow')]), { missing: [], rowMiss: [], rowBad: [] }, 'at max: keep, and no reason: not an episode');
  assert.deepEqual(autoscaleStep(3, A, [says('hold')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says hold' }, 'hold keeps the pool and names the row');
  assert.deepEqual(autoscaleStep(4, A, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], pool: 3, reason: 'collector m row "action" says shrink' }, 'shrink lowers the pool by onShrink');
  assert.deepEqual(autoscaleStep(2, A, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says shrink' }, 'shrink at min keeps it, with the reason');
  assert.deepEqual(autoscaleStep(3, A, [says('hold'), says('grow', 'n')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says hold' }, 'a hold holds over a grow elsewhere');
  assert.deepEqual(autoscaleStep(3, A, [says('grow'), says('shrink', 'n')]), { missing: [], rowMiss: [], rowBad: [], pool: 2, reason: 'collector n row "action" says shrink' }, 'a shrink wins over a grow elsewhere');
  assert.deepEqual(autoscaleStep(3, A, [says('maybe')]), { missing: [], rowMiss: [], rowBad: ['collector m row "action" holds "maybe", not grow, hold or shrink'], reason: 'collector m row "action" holds "maybe", not grow, hold or shrink' }, 'a foreign value holds with the reason');
});

test('autoscaleStep: a missing or unanswered collector holds with the reason; a real shrink still wins over it', async () => {
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm' }]), { missing: ['m'], rowMiss: [], rowBad: [], reason: 'collector m is missing or stale' }, 'a missing collector holds and is named');
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm' }, { name: 'n' }]), { missing: ['m', 'n'], rowMiss: [], rowBad: [], reason: 'collector m is missing or stale; collector n is missing or stale' }, 'all missing: hold like warn');
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm', poll: 'stale' }]), { missing: ['m'], rowMiss: [], rowBad: [], reason: 'collector m is stale' }, 'a stale poll is its own reason');
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm', poll: 'failed' }]), { missing: ['m'], rowMiss: [], rowBad: [], reason: 'collector m is failing to poll' }, 'a failed poll is its own reason');
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm' }, says('shrink', 'n')]), { missing: ['m'], rowMiss: [], rowBad: [], pool: 2, reason: 'collector m is missing or stale; collector n row "action" says shrink' }, 'a real shrink wins over a missing one');
  assert.deepEqual(autoscaleStep(3, A, [{ name: 'm' }, says('grow', 'n')]), { missing: ['m'], rowMiss: [], rowBad: [], pool: 4 }, 'a grow elsewhere grows the pool even with a missing entry, and no reason: the tick grows');
});

test('autoscaleStep: a missing actionRow row fails the tick, a value outside grow, hold or shrink holds it', async () => {
  const miss = autoscaleStep(2, A, [{ name: 'm', verdict: 'ok', rows: [{ id: 'other', label: 'Other', value: 3 }] }]);
  assert.deepEqual(miss, { missing: [], rowMiss: ['m has no row "action"'], rowBad: [], reason: 'm has no row "action"' }, 'no row with the id or label: no pool event, the wiring pauses');
  const both = autoscaleStep(2, { ...A, metrics: [{ name: 'm', actionRow: 'a' }, { name: 'n', actionRow: 'b' }] }, [says('grow'), says('hold', 'n')]);
  assert.deepEqual(both, { missing: [], rowMiss: ['m has no row "a"', 'n has no row "b"'], rowBad: [], reason: 'm has no row "a"; n has no row "b"' }, 'every entry is matched by its own actionRow key');
  assert.deepEqual(autoscaleStep(2, A, [{ name: 'm', verdict: undefined, rows: [{ id: 'action', label: 'Script action', value: 'grow' }] }]), { missing: ['m'], rowMiss: [], rowBad: [], reason: 'collector m is missing or stale' }, 'a stale collector keeps the missing hold, rows or not');
});

test('autoscaleStep: every decision clamps into [min, max]: below min rises at once, above max falls at once', async () => {
  const a: EffectiveAutoscale = { metrics: [{ name: 'm', actionRow: 'action' }], every: 300, min: 3, max: 5, onShrink: 1, onGrow: 1 };
  assert.deepEqual(autoscaleStep(1, a, [says('grow')]), { missing: [], rowMiss: [], rowBad: [], pool: 3 }, 'below min: the first grow rises to min at once, not by onGrow');
  assert.deepEqual(autoscaleStep(10, a, [says('grow')]), { missing: [], rowMiss: [], rowBad: [], pool: 5 }, 'above max: the first grow falls to max at once');
  assert.deepEqual(autoscaleStep(1, a, [says('hold')]), { missing: [], rowMiss: [], rowBad: [], pool: 3, reason: 'collector m row "action" says hold' }, 'hold keeps the verdict, the bound still lifts, and the reason survives the rise');
  assert.deepEqual(autoscaleStep(10, a, [says('hold')]), { missing: [], rowMiss: [], rowBad: [], pool: 5, reason: 'collector m row "action" says hold' }, 'hold keeps the verdict, the bound still drops');
  assert.deepEqual(autoscaleStep(1, a, [{ name: 'm' }]), { missing: ['m'], rowMiss: [], rowBad: [], pool: 3, reason: 'collector m is missing or stale' }, 'a missing collector holds like warn, the bound still applies');
  assert.deepEqual(autoscaleStep(10, a, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], pool: 5, reason: 'collector m row "action" says shrink' }, 'shrink above max: the step clamps at max, it never falls past it to min');
  assert.deepEqual(autoscaleStep(2, a, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], pool: 3, reason: 'collector m row "action" says shrink' }, 'shrink below min rises to min');
});

test('autoscaleStep: -N on shrink, +P on grow: the deltas decide, N=0 is a hold with the shrink reason, P=0 keeps the pool', async () => {
  const a: EffectiveAutoscale = { ...A, min: 1, max: 8, onShrink: 2, onGrow: 3 };
  assert.deepEqual(autoscaleStep(5, a, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], pool: 3, reason: 'collector m row "action" says shrink' }, 'shrink with N=2 on pool 5 yields 3, not min');
  assert.deepEqual(autoscaleStep(1, a, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says shrink' }, 'shrink at the min keeps it, a hold with the shrink reason');
  assert.deepEqual(autoscaleStep(6, a, [says('grow')]), { missing: [], rowMiss: [], rowBad: [], pool: 8 }, 'grow with P=3 caps at max');
  assert.deepEqual(autoscaleStep(2, a, [says('hold')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says hold' }, 'hold never moves the pool');
  assert.deepEqual(autoscaleStep(5, { ...a, onShrink: 0 }, [says('shrink')]), { missing: [], rowMiss: [], rowBad: [], reason: 'collector m row "action" says shrink' }, 'N=0: a hold with the shrink reason, the same event shape as a hold');
  assert.deepEqual(autoscaleStep(5, { ...a, onGrow: 0 }, [says('grow')]), { missing: [], rowMiss: [], rowBad: [] }, 'P=0 with every row grow: the pool stays, and no reason');
  assert.deepEqual(effectiveAutoscale({ metrics: [{ name: 'm', actionRow: 'action' }], every: 300, min: 1, max: 8 }), { metrics: [{ name: 'm', actionRow: 'action' }], every: 300, min: 1, max: 8, onShrink: 1, onGrow: 1 }, 'the spec fields are the defaults: onShrink and onGrow are 1 without them');
});

test('the autoscale flag: active from start, a manual set suspends, an auto event keeps it active, pipeline_autoscale resumes, a reload keeps or drops it', async () => {
  const started = (text: string) => [{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(text), at: 1 } as PipelineEvent];
  const withSection = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: load, actionRow: action}]}';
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
  const withSection = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\npool_autoscale: {metrics: [{name: load, actionRow: action}]}';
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
pool_autoscale: {metrics: [{name: load, actionRow: action}, {name: queue, actionRow: action}], every: 60, min: 1, max: 3}
start: a
steps:
  a:
    prompt: work {{item.id}}
    on: {verified: done}
`;
const SECTION = '\npool_autoscale: {metrics: [{name: load, actionRow: action}, {name: queue, actionRow: action}], every: 60, min: 1, max: 3}\n';
const plain = (text: string) => text.replace(SECTION, '\n');

type Reading = { verdict?: MetricVerdict; poll?: 'stale' | 'failed'; rows?: { id: string; label: string; value: unknown }[] };
const actionRow = (value: unknown, verdict: MetricVerdict = 'ok') => ({ verdict, rows: [{ id: 'action', label: 'Script action', value }, { id: 'running_p95_max_10m', label: 'Running p95', value: 7, state: 'warn' }] });

function setup(text = AUTO_SPEC, readings: Record<string, Reading | undefined> = { load: actionRow('grow'), queue: actionRow('grow') }, extra: Partial<PipelineDeps> = {}) {
  const log: PipelineEvent[] = [], spawned: string[] = [], notices: string[] = [], marked: boolean[] = [], clock = fakeClock();
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-auto-'));
  const file = join(dir, 'demo.yaml');
  writeFileSync(file, text);
  let n = 0;
  const p = createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async (s) => { void s; const id = `ag-${++n}`; spawned.push(id); return id; },
    stop: async () => {},
    costOf: () => 0,
    reportsDir: (pid) => `/reports/${pid}`,
    data: () => dir,
    notice: (t, pn) => { notices.push(t); marked.push(!!pn); },
    collectorReading: (name) => readings[name],
    ...clock,
    ...extra,
  });
  return { p, log, spawned, notices, marked, clock, file, dir, setReadings: (v: Record<string, Reading | undefined>) => Object.assign(readings, v) };
}
const poolEvents = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_pool');
const autos = (log: PipelineEvent[]) => poolEvents(log).filter((e) => (e as { source?: string }).source === 'auto');
const pools = (log: PipelineEvent[]) => autos(log).map((e) => (e as { pool: number }).pool);
// The per-tick trace goes to server.log through console.warn; a test that pins a line swaps it in for the run.
function captureWarn() {
  const lines: string[] = [], orig = console.warn;
  console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  return { lines, done: () => { console.warn = orig; } };
}

test('wiring: grow raises the pool by 1 per interval up to max, the grown pool starts items at once, every grow posts one chat line, the event is source: auto', async () => {
  const { p, log, spawned, notices, marked, clock, file } = setup();
  await p.start({ spec: file });
  assert.equal(spawned.length, 1, 'pool 1 starts one item');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2]);
  assert.equal(spawned.length, 2, 'the grown pool starts the next item at once');
  assert.match(p.status('demo'), /, pool 2 \(auto\) ·/);
  assert.equal(p.views()[0].data.pool, 2, 'the panel shows the same single number');
  assert.ok(notices.some((t) => t === 'autoscale grows the pool of demo: 1 -> 2'), 'each grow posts one chat line with the move');
  assert.ok(marked.length === notices.length && marked.length > 0 && marked.every(Boolean), 'every autoscale pool line carries the pn flag the Pipeline notices view filter hides');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 3]);
  assert.equal(spawned.length, 3);
  assert.ok(notices.some((t) => t === 'autoscale grows the pool of demo: 2 -> 3'), 'the second grow posts its own line');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 3], 'at max: no further event');
  assert.equal(notices.filter((t) => t.startsWith('autoscale grows the pool of demo')).length, 2, 'no line while the pool sits at the max');
  assert.equal(p.views()[0].data.autoscale, 'active');
});

test('wiring: a tick-every edit in the manage route reschedules the next tick of a running pipeline', async () => {
  const { p, log, clock, file } = setup();
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2], 'the first tick fires on the spec every of 60');
  await p.manage('demo', { every: 120 }); // the UI edit: the timer reads the effective tick-every at every scheduling
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2], 'the old 60s schedule is gone');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 3], 'the tick fires on the new 120s interval, no restart');
});

test('wiring: shrink lowers the pool by onShrink with a reason event and one chat line per episode, a hold after the shrink posts its own transition line, a missing collector holds', async () => {
  const { p, log, notices, clock, file, setReadings } = setup();
  await p.start({ spec: file });
  await clock.advance(60_000);
  setReadings({ load: actionRow('shrink', 'bad'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2, 1], 'the worst row lowers the pool by the default onShrink of 1');
  assert.equal((autos(log).at(-1) as { reason?: string }).reason, 'collector load row "action" says shrink', 'the drop event carries the reason');
  assert.ok(notices.some((t) => t === 'autoscale shrinks the pool of demo: collector load row "action" says shrink, 2 -> 1'), 'the shrink posts one chat line with the reason and the move');
  setReadings({ load: actionRow('hold', 'warn'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 3, 'a hold after the shrink is a change of the action: its own reason event');
  assert.ok(notices.some((t) => t === 'autoscale holds the pool of demo: collector load row "action" says hold'), 'the hold after the shrink posts its own chat line with the new wording');
  assert.match(p.status('demo'), /autoscale holds the pool: collector load row "action" says hold/, 'the hold reason sits under the status');
  setReadings({ load: undefined, queue: undefined });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 3, 'all missing: a repeated hold inside the episode, no further event');
  assert.match(p.status('demo'), /autoscale holds the pool: collector load is missing or stale; collector queue is missing or stale/);
  setReadings({ load: actionRow('grow'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.doesNotMatch(p.status('demo'), /autoscale holds/, 'the note goes when the collectors answer again');
});

test('wiring: a pool above the max comes down to it on the next tick even with every row saying grow, with one event and one chat line', async () => {
  const { p, log, notices, clock, file } = setup(AUTO_SPEC.replace('pool: 1', 'pool: 4'));
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [3], 'the clamp writes its pipeline_pool event, so the pool comes down to the max');
  assert.match(p.status('demo'), /, pool 3 \(auto\) ·/);
  assert.equal((autos(log).at(-1) as { reason?: string }).reason, 'every row says grow but the pool is at its max', 'the event carries the clamp reason');
  assert.ok(notices.some((t) => t === 'autoscale shrinks the pool of demo: every row says grow but the pool is at its max, 4 -> 3'), 'the clamp-down posts its shrink line with the move');
  await clock.advance(60_000);
  assert.equal(pools(log).length, 1, 'steady at the max afterwards: no further event');
});

test('wiring: every tick that does not grow logs one compact server.log line with the pipeline, the decision, the pool and the reason', async () => {
  const cap = captureWarn();
  try {
    const { p, log, clock, file, setReadings } = setup();
    await p.start({ spec: file });
    await clock.advance(60_000);
    assert.equal(cap.lines.filter((l) => l.includes('autoscale demo')).length, 0, 'a plain grow before any episode logs nothing');
    setReadings({ load: actionRow('shrink', 'bad'), queue: actionRow('grow') });
    await clock.advance(60_000);
    assert.ok(cap.lines.some((l) => /autoscale demo shrink pool 2 -> 1: collector load row "action" says shrink$/.test(l)), 'a shrink names the drop and the row that caused it');
    setReadings({ load: actionRow('hold', 'warn'), queue: actionRow('grow') });
    await clock.advance(60_000);
    assert.ok(cap.lines.some((l) => /autoscale demo hold pool 1: collector load row "action" says hold$/.test(l)), 'a hold names the entry, the row and the verdict');
    await clock.advance(60_000);
    assert.equal(cap.lines.filter((l) => /autoscale demo hold pool 1: collector load row "action" says hold$/.test(l)).length, 2, 'one line per tick: the second hold logs its own line');
    setReadings({ load: undefined, queue: undefined });
    await clock.advance(60_000);
    assert.ok(cap.lines.some((l) => /autoscale demo hold pool 1: collector load is missing or stale; collector queue is missing or stale$/.test(l)), 'a missing collector is the reason of its own line');
    setReadings({ load: actionRow('grow'), queue: actionRow('grow') });
    await clock.advance(60_000);
    assert.ok(cap.lines.some((l) => /autoscale demo grow pool 1 -> 2: the holds are over$/.test(l)), 'growth resumes: one line, the episode is over');
    assert.deepEqual(pools(log), [2, 1, 1, 2]); // the grow, the shrink, the hold transition event, the resumed growth
  } finally { cap.done(); }
});

test('wiring: the first hold tick of an episode posts one chat line and one reason event, later hold ticks stay quiet, growth resumes with no note', async () => {
  const { p, log, notices, clock, file, setReadings } = setup(AUTO_SPEC, { load: actionRow('maybe'), queue: actionRow('grow') });
  const said = () => notices.filter((t) => t.startsWith('autoscale holds the pool of demo'));
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [1], 'the episode writes its pipeline_pool event with the pool it holds');
  assert.equal(said().length, 1, 'the first hold tick of the episode posts exactly one chat line');
  assert.match(said()[0], /collector load row "action" holds "maybe", not grow, hold or shrink/);
  assert.equal((autos(log).at(-1) as { reason?: string }).reason, 'collector load row "action" holds "maybe", not grow, hold or shrink', 'the event carries the reason');
  assert.match(p.status('demo'), /autoscale holds the pool: collector load row "action" holds "maybe", not grow, hold or shrink/);
  await clock.advance(60_000);
  assert.equal(said().length, 1, 'two consecutive hold ticks: still one note');
  assert.equal(autos(log).length, 1, 'and one reason event');
  setReadings({ load: actionRow('hold', 'warn'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.equal(said().length, 1, 'a different hold reason inside the same episode posts no second note');
  setReadings({ load: actionRow('grow'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [1, 2], 'growth resumes and scales again');
  assert.equal(said().length, 1, 'no hold note when growth resumes');
  assert.ok(notices.some((t) => t === 'autoscale grows the pool of demo: 1 -> 2'), 'the resumed growth posts its own grow line');
  assert.doesNotMatch(p.status('demo'), /autoscale holds/);
  setReadings({ load: actionRow('hold', 'warn'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.equal(said().length, 2, 'a new episode speaks once again');
});

// The regression guard of the transition announce: an episode that only spoke once went silent on later action changes (hold announced, then two shrinks with no chat line), so every transition inside one episode must speak, in both directions, while repeats of the announced action stay quiet.
test('wiring: a change of the action inside an episode posts its own line and reason event, repeats of the announced action stay quiet', async () => {
  const { p, log, notices, clock, file, setReadings } = setup(AUTO_SPEC.replace('pool: 1', 'pool: 3'), { load: actionRow('hold', 'warn'), queue: actionRow('grow') });
  const holds = () => notices.filter((t) => t === 'autoscale holds the pool of demo: collector load row "action" says hold');
  const shrinks = () => notices.filter((t) => t === 'autoscale shrinks the pool of demo: collector load row "action" says shrink, 3 -> 2');
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.equal(holds().length, 1, 'the first hold tick of the episode posts exactly one line');
  assert.deepEqual(pools(log), [3], 'the hold event carries the pool it holds');
  await clock.advance(60_000);
  assert.equal(holds().length, 1, 'a repeated hold stays quiet');
  assert.equal(pools(log).length, 1, 'and writes no further event');
  setReadings({ load: actionRow('shrink', 'bad') });
  await clock.advance(60_000);
  assert.equal(shrinks().length, 1, 'hold to shrink inside the episode posts the shrink line');
  assert.deepEqual(pools(log), [3, 2], 'the transition shrink lowers the pool');
  await clock.advance(60_000);
  assert.equal(shrinks().length, 1, 'a repeated shrink stays quiet');
  assert.deepEqual(pools(log), [3, 2, 1], 'but every repeated shrink still writes its pool event');
  setReadings({ load: actionRow('hold', 'warn') });
  await clock.advance(60_000);
  assert.equal(holds().length, 2, 'shrink to hold inside the episode posts the hold line');
  assert.deepEqual(pools(log), [3, 2, 1, 1], 'the transition hold writes its reason event with the pool it holds');
  await clock.advance(60_000);
  assert.equal(holds().length, 2, 'a repeated hold after the transition stays quiet');
  setReadings({ load: actionRow('grow') });
  await clock.advance(60_000);
  assert.ok(notices.some((t) => t === 'autoscale grows the pool of demo: 1 -> 2'), 'growth resumes with its own line');
  assert.equal(holds().length, 2, 'and the grow ends the episode with no extra note');
});

test('wiring: a shrink-first episode announces once, its repeats stay quiet', async () => {
  const { p, log, notices, clock, file, setReadings } = setup(AUTO_SPEC.replace('pool: 1', 'pool: 3'), { load: actionRow('shrink', 'bad'), queue: actionRow('grow') });
  const shrinks = () => notices.filter((t) => t === 'autoscale shrinks the pool of demo: collector load row "action" says shrink, 3 -> 2');
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.equal(shrinks().length, 1, 'the first shrink tick of the episode posts exactly one line');
  assert.deepEqual(pools(log), [2], 'and it lowers the pool');
  await clock.advance(60_000);
  assert.equal(shrinks().length, 1, 'the repeated shrink stays quiet');
  assert.deepEqual(pools(log), [2, 1], 'but it still lowers the pool');
});

test('wiring: a growth the checks refuse holds the pool with the refusal as the reason', async () => {
  let checked = 0; // the start's own check passes, the grow's second one is refused
  const { p, log, notices, clock, file } = setup(AUTO_SPEC.replace('start: a', 'checks:\n  pods:\n    source: pods\n    id: "{{item.id}}"\n    steps: [a]\n    columns: [{key: ready, label: Ready, field: fields.ready}]\nstart: a'), undefined, {
    checkSource: () => {},
    checks: { check: () => { if (checked++ > 0) throw new Error('no ids left in the status source'); }, enlist: () => {}, drop: () => {}, poll: () => {} },
  });
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [1], 'the episode event keeps the pool, the grow is refused');
  assert.equal((autos(log).at(-1) as { reason?: string }).reason, 'grow to 2 refused: no ids left in the status source');
  assert.ok(notices.some((t) => t.startsWith('autoscale holds the pool of demo: grow to 2 refused: no ids left in the status source')), 'the refusal posts the one note of the episode');
  assert.match(p.status('demo'), /autoscale holds the pool: grow to 2 refused: no ids left in the status source/);
});

test('wiring: a stale or failed poll of an existing collector holds with its own reason', async () => {
  const { p, log, clock, file, setReadings } = setup(AUTO_SPEC, { load: { poll: 'stale' }, queue: actionRow('hold', 'warn') });
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 1, 'the stale poll holds: the episode event, no pool change');
  assert.match((autos(log).at(-1) as { reason?: string }).reason ?? '', /collector load is stale/);
  setReadings({ load: { poll: 'failed' } });
  await clock.advance(60_000);
  assert.match(p.status('demo'), /autoscale holds the pool: collector load is failing to poll/, 'the failed poll is its own reason under the status');
});

test('wiring: healthy rows at the max end a hold episode, so a later episode notes again', async () => {
  const { p, log, notices, clock, file, setReadings } = setup(AUTO_SPEC, { load: actionRow('grow'), queue: actionRow('grow') });
  const saidNotes = () => notices.filter((t) => t.startsWith('autoscale holds the pool of demo')).length;
  await p.start({ spec: file });
  await clock.advance(60_000);
  await clock.advance(60_000);
  assert.equal(pools(log).length, 2, 'the pool reached the max of 3');
  // episode 1: the collector goes stale at the max, one note
  setReadings({ load: undefined, queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.match(p.status('demo'), /autoscale holds the pool: collector load is missing or stale/, 'the episode puts its reason under the status');
  assert.equal(saidNotes(), 1, 'episode 1 posts one note');
  // recovery at the max: no room to grow, the healthy tick ends the episode
  setReadings({ load: actionRow('grow'), queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.doesNotMatch(p.status('demo'), /autoscale holds/, 'the healthy tick at the max clears the status note');
  assert.equal(saidNotes(), 1, 'no note for the recovery itself');
  // episode 2: stale again, it must speak again
  setReadings({ load: undefined, queue: actionRow('grow') });
  await clock.advance(60_000);
  assert.equal(saidNotes(), 2, 'a new episode after a recovery at the max posts its own note');
  assert.match(p.status('demo'), /autoscale holds the pool: collector load is missing or stale/);
});

test('wiring: an actionRow that names a row the collector does not print pauses the pipeline with the reason', async () => {
  const { p, log, notices, marked, clock, file, setReadings } = setup(AUTO_SPEC, { load: { verdict: 'ok', rows: [{ id: 'other', label: 'Other', value: 3 }] }, queue: actionRow('grow') });
  await p.start({ spec: file });
  await clock.advance(60_000);
  assert.equal(pools(log).length, 0, 'no pool event: the tick fails, it never falls back to anything');
  assert.match(p.status('demo'), /paused/i);
  assert.match(p.status('demo'), /Paused at autoscale: collector load has no row "action"/);
  const stopped = log.find((e) => e.type === 'pipeline_stopped') as { reason?: string; note?: string } | undefined;
  assert.equal(stopped?.reason, 'paused');
  assert.match(stopped?.note ?? '', /has no row "action"; fix the spec's actionRow or the collector script/);
  assert.ok(notices.some((t) => t.includes('ESCALATE: Paused at autoscale')), 'the pause escalates to the arbiter as a chat line');
  assert.equal(marked.every((m) => !m), true, 'the pause ESCALATE line carries no pn flag: the filter hides only the autoscale pool lines');
  await clock.advance(180_000);
  assert.equal(pools(log).length, 0, 'paused: no further tick');
  setReadings({ load: actionRow('grow') });
  await p.resume('demo');
  await clock.advance(60_000);
  assert.deepEqual(pools(log), [2], 'resumed after the fix: the tick scales again');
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
