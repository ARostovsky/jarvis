// The per-workspace autoscale override layer (pipeline-overrides.json in the workspace data folder, keyed by spec name): the read/norm/write cycle, the precedence rule (spec value, overridden key by key by the workspace entry), revert, junk tolerance, the manage validation and the wiring seam (effective values in the overview and the timer, independence of two workspaces, a restart with a new pid keeps the entry).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-pipe-overrides-')));
process.env.XDG_DATA_HOME = join(tmp, 'data');
const { resolvePipelinesConfig, setPipelinesConfig } = await import('../../src/pipeline/pipelines-config.ts');
const { testPipelinesConfig } = await import('../../e2e/runners-config-file.ts');
setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), []));
const { effectiveAutoscale, normOverride, overridesFile, parseOverridePatch, poolToolArgs, readOverrides, revertOverride, writeOverride } = await import('../../src/pipeline/pipeline-overrides.ts');
const { createPipelines } = await import('../../src/pipeline/pipeline-wiring.ts');

// A fresh path per test: the module caches reads per path, so junk written by hand must go where nothing was read yet.
const fresh = (name: string) => { const dir = join(tmp, name); mkdirSync(dir, { recursive: true }); return join(dir, 'pipeline-overrides.json'); };

test('write stores one entry per spec name, merges a patch, and reads back', () => {
  const file = fresh('cycle');
  assert.deepEqual(readOverrides(file), {});
  assert.equal(existsSync(file), false); // nothing was written, no file exists
  assert.deepEqual(writeOverride(file, 'demo', { every: 120, min: 2 }), { every: 120, min: 2 });
  assert.equal(existsSync(file), true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { demo: { every: 120, min: 2 } }); // the file on disk, keyed by spec name
  assert.deepEqual(readOverrides(file), { demo: { every: 120, min: 2 } });
  writeOverride(file, 'demo', { min: 3 }); // a patch merges into the entry
  assert.deepEqual(readOverrides(file).demo, { every: 120, min: 3 });
  writeOverride(file, 'other', { onGrow: 2 }); // a second spec name is its own entry
  assert.deepEqual(Object.keys(readOverrides(file)), ['demo', 'other']);
});

test('effective values: the spec value first, overridden key by key by the workspace entry; onShrink and onGrow default to 1', () => {
  const spec = { metrics: [{ name: 'load', actionRow: 'action' }], every: 3600, min: 1, max: 3 };
  assert.deepEqual(effectiveAutoscale(spec), { every: 3600, min: 1, max: 3, onShrink: 1, onGrow: 1, metrics: spec.metrics }); // no entry: the spec values
  assert.deepEqual(effectiveAutoscale(spec, { every: 60, max: 8, onShrink: 0, metrics: [{ name: 'cpu', actionRow: 'row' }] }),
    { every: 60, min: 1, max: 8, onShrink: 0, onGrow: 1, metrics: [{ name: 'cpu', actionRow: 'row' }] }); // only the keys the entry has
  const none = effectiveAutoscale(undefined, { min: 4 }); // a spec without a section: only defaults, an entry still applies
  assert.deepEqual({ ...none, metrics: none.metrics ?? [] }, { every: 300, min: 4, max: 50, onShrink: 1, onGrow: 1, metrics: [] });
  // tick-every precedence: the entry every beats the spec every, and so do the deltas over the spec's on_shrink/on_grow
  const deltas = { ...spec, on_shrink: 2, on_grow: 3 };
  assert.deepEqual(effectiveAutoscale(deltas, { every: 120, onShrink: 0 }), { every: 120, min: 1, max: 3, onShrink: 0, onGrow: 3, metrics: spec.metrics });
});

test('tickEvery is the alias of every: the route field and the stored file both read as every', () => {
  assert.deepEqual(parseOverridePatch({ tickEvery: 120 }), { every: 120 });
  assert.deepEqual(normOverride({ tickEvery: 600 }), { every: 600 });
  assert.deepEqual(writeOverride(fresh('tick'), 'demo', parseOverridePatch({ tickEvery: 120 })), { every: 120 });
});

test('a single-sided min or max is refused against the other side\'s effective value, and nothing is stored', () => {
  const file = fresh('cross');
  const spec = { metrics: [{ name: 'load', actionRow: 'action' }], every: 3600, min: 2, max: 3 };
  assert.throws(() => writeOverride(file, 'demo', { min: 5 }, spec), /min 5 is above max 3/); // the spec's max bounds a lone min
  assert.throws(() => writeOverride(file, 'demo', { max: 1 }, spec), /max 1 is below min 2/); // the spec's min bounds a lone max
  assert.deepEqual(readOverrides(file), {}); // a refusal stores nothing
  writeOverride(file, 'demo', { min: 2, max: 3 }, spec); // equal sides are fine
  assert.throws(() => writeOverride(file, 'demo', { min: 4 }), /min 4 is above max 3/); // the entry's own max bounds a later min
  assert.throws(() => writeOverride(file, 'demo', { max: 1 }), /min 2 is above max 1/); // the entry's own min bounds a later max (the min check fires first: the entry carries both sides)
  assert.deepEqual(readOverrides(file), { demo: { min: 2, max: 3 } }); // untouched by the refusals
});

test('revert clears the whole entry at once and says whether one was stored', () => {
  const file = fresh('revert');
  writeOverride(file, 'demo', { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 3, metrics: [{ name: 'load', actionRow: 'action' }] });
  assert.equal(revertOverride(file, 'other'), false); // no such entry, nothing is written for it
  assert.equal(existsSync(file), true);
  assert.equal(revertOverride(file, 'demo'), true);
  assert.deepEqual(readOverrides(file), {});
});

test('junk reads as defaults: a missing or invalid file, junk fields, out-of-bounds numbers and junk metrics entries fall back', () => {
  const file = fresh('junk');
  writeFileSync(file, 'not json');
  assert.deepEqual(readOverrides(file), {});
  const other = fresh('junk2');
  writeFileSync(other, JSON.stringify({ demo: { every: 'soon', min: true, max: 0, onShrink: -1, onGrow: 1.5, metrics: 'many', junk: 1 }, bad: 3 }));
  assert.deepEqual(readOverrides(other), {}); // every field of the entry is junk, a scalar entry is no entry
  const third = fresh('junk3');
  writeFileSync(third, JSON.stringify({ demo: { every: 99999, metrics: [{ name: '', actionRow: 'x' }, { name: 'ok', actionRow: 'row', extra: 1 }, 5] } }));
  assert.deepEqual(readOverrides(third), { demo: { metrics: [{ name: 'ok', actionRow: 'row' }] } }); // out-of-bounds numbers and junk entries drop
});

test('the manage validation names the bound and stores nothing on a refusal', () => {
  const file = fresh('bounds');
  writeOverride(file, 'demo', { every: 120 });
  const refusals: [Record<string, unknown>, RegExp][] = [
    [{ every: 30 }, /every must be a whole number of seconds from 60 to 86400/],
    [{ every: 86401 }, /every must be a whole number of seconds from 60 to 86400/],
    [{ every: 90.5 }, /every must be a whole number of seconds from 60 to 86400/],
    [{ min: 0 }, /min must be a whole number from 1 to 50/],
    [{ max: 51 }, /max must be a whole number from 1 to 50/],
    [{ onShrink: -1 }, /onShrink must be a whole number of 0 or more/],
    [{ onGrow: 1.5 }, /onGrow must be a whole number of 0 or more/],
    [{ metrics: [] }, /metrics must be a list of 1 to 10 entries/],
    [{ metrics: [{ name: 'a', actionRow: 'r' }, { name: 'a', actionRow: 'r' }] }, /metrics names "a" with actionRow "r" twice/],
    [{}, /nothing to manage/],
    [{ pool: 3 }, /pool and auto keep the \/api\/pipelines\/<pid>\/pool route/],
  ];
  for (const [b, re] of refusals) assert.throws(() => parseOverridePatch(b), re, JSON.stringify(b));
  assert.deepEqual(readOverrides(file), { demo: { every: 120 } }); // the stored entry is untouched
  assert.throws(() => writeOverride(file, 'demo', { min: 5, max: 3 }), /min 5 is above max 3/);
  assert.deepEqual(readOverrides(file), { demo: { every: 120 } }); // a min above max stores nothing either
  assert.deepEqual(parseOverridePatch({ every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2, metrics: [{ name: 'load', actionRow: 'action' }] }),
    { every: 120, min: 2, max: 4, onShrink: 0, onGrow: 2, metrics: [{ name: 'load', actionRow: 'action' }] });
});

// A wiring with no git and no watches: enough to start, manage and read the overview. Each workspace gets its own data folder.
const SPEC = (autoscale: string) => `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1${autoscale}
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: work {{item.id}}
    on: {verified: done, failed: escalate}
`;
const AUTO = '\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}';
const make = (name: string) => {
  const dir = join(tmp, name), log: any[] = [];
  mkdirSync(dir, { recursive: true });
  return {
    dir, log,
    p: createPipelines({
      emit: (_t: string, e: object) => log.push(e),
      spawn: async () => 'ag-1',
      stop: async () => {},
      costOf: () => undefined,
      reportsDir: (pid: string) => `/reports/${pid}`,
      data: () => dir,
      notice: () => {},
    }),
    spec: () => { const f = join(dir, 'demo.yaml'); writeFileSync(f, SPEC(AUTO)); return f; },
  };
};

test('manage: the route writes the workspace file (never the spec), the overview carries the entry and the spec defaults, and revert returns them', async () => {
  const w = make('wiring');
  const spec = w.spec(), text = readFileSync(spec, 'utf8');
  await w.p.start({ spec });
  const ov = () => w.p.overview().pipelines[0];
  assert.deepEqual(ov().defaults, { every: 3600, min: 1, max: 3, onShrink: 1, onGrow: 1, metrics: [{ name: 'load', actionRow: 'action' }] });
  assert.equal(ov().overrides, undefined); // no entry yet: nothing overrides the spec
  assert.deepEqual(ov().autoscale, { min: 1, max: 3 });
  assert.deepEqual(await w.p.manage('demo', { every: 120, min: 2, onGrow: 4 }), { overrides: { every: 120, min: 2, onGrow: 4 } });
  assert.deepEqual(JSON.parse(readFileSync(overridesFile(w.dir), 'utf8')), { demo: { every: 120, min: 2, onGrow: 4 } }); // the workspace file, keyed by spec name
  assert.equal(readFileSync(spec, 'utf8'), text); // the spec file is untouched
  assert.deepEqual(ov().overrides, { every: 120, min: 2, onGrow: 4 });
  assert.deepEqual(ov().autoscale, { min: 2, max: 3 }); // the dialog reads effective values
  assert.deepEqual(await w.p.manage('demo', { revert: true }), { overrides: undefined });
  assert.deepEqual(readOverrides(overridesFile(w.dir)), {});
  assert.equal(ov().overrides, undefined); // back to the spec defaults
  assert.deepEqual(ov().autoscale, { min: 1, max: 3 });
  await assert.rejects(w.p.manage('demo', { min: 0 }), (e: any) => /min must be a whole number from 1 to 50/.test(e.message));
  await assert.rejects(w.p.manage('demo', { revert: true, every: 120 }), (e: any) => /revert goes alone/.test(e.message));
  await w.p.stop('demo');
  await assert.rejects(w.p.manage('demo', { every: 120 }), (e: any) => e.status === 409 && /pipeline demo is stopped/.test(e.message));
});

test('a restart with a new pid keeps the entry, and two workspaces sharing one spec stay independent', async () => {
  const w = make('restart'), other = make('other-ws'), spec = w.spec();
  other.spec(); // the same spec name in another workspace's data folder
  await w.p.start({ spec });
  assert.deepEqual(await w.p.manage('demo', { every: 120, max: 4 }), { overrides: { every: 120, max: 4 } });
  await w.p.stop('demo');
  await w.p.start({ spec }); // a new pid (demo-2), the same spec name
  assert.deepEqual(w.p.overview().pipelines[0].overrides, { every: 120, max: 4 }); // the entry survived
  assert.deepEqual(w.p.overview().pipelines[0].autoscale, { min: 1, max: 4 }); // and still applies
  await other.p.start({ spec: join(other.dir, 'demo.yaml') });
  assert.equal(other.p.overview().pipelines[0].overrides, undefined); // the other workspace has its own file
  assert.deepEqual(await other.p.manage('demo', { every: 240 }), { overrides: { every: 240 } });
  assert.deepEqual(w.p.overview().pipelines[0].overrides, { every: 120, max: 4 }); // untouched by the other workspace
});

// The arbiter tool `pipeline_pool` routes its args (poolToolArgs) into the same manage write the HTTP route takes: both paths store the same entry.
test('the arbiter tool path and the HTTP manage route produce the same entry', async () => {
  const arb = make('arbiter-tool'), http = make('http-route');
  await arb.p.start({ spec: arb.spec() });
  await http.p.start({ spec: http.spec() });
  // the tool routes its args: the autoscale fields build the manage body, pool and auto go their own way
  assert.deepEqual(poolToolArgs({ every: 120, min: 2, onGrow: 3 }), { manage: { every: 120, min: 2, onGrow: 3 } });
  assert.deepEqual(await arb.p.manage('demo', poolToolArgs({ every: 120, min: 2, onGrow: 3 }).manage!), await http.p.manage('demo', { every: 120, min: 2, onGrow: 3 }));
  assert.deepEqual(JSON.parse(readFileSync(overridesFile(arb.dir), 'utf8')), JSON.parse(readFileSync(overridesFile(http.dir), 'utf8'))); // one entry, key by key
  assert.deepEqual(poolToolArgs({ tickEvery: 240 }), { manage: { tickEvery: 240 } }); // the alias rides in the body, parseOverridePatch stores it as every
  assert.deepEqual(poolToolArgs({ pool: 3, auto: true }), { pool: 3, auto: true }); // the pool move and the hand-back ride apart from the manage body
  assert.deepEqual(poolToolArgs({ revert: true }), { manage: { revert: true } });
  for (const [a, re] of [
    [{ revert: true, every: 120 }, /revert goes alone/],
    [{ revert: false }, /revert goes alone/],
    [{ pool: 3, revert: true }, /revert goes alone/],
    [{ auto: false }, /auto must be true/],
    [{}, /nothing to change/],
    [{ pool: 2.5 }, /pool must be a whole number from 1 to 50/],
    [{ pool: 0 }, /pool must be a whole number from 1 to 50/],
    [{ pool: 51 }, /pool must be a whole number from 1 to 50/],
    [{ pool: 2.5, every: 120 }, /pool must be a whole number from 1 to 50/], // the pool check runs before any write: the manage half of the call is never stored
  ] as [Record<string, unknown>, RegExp][]) assert.throws(() => poolToolArgs(a), re, JSON.stringify(a));
  // a tool revert clears the entry the same way the route's {revert: true} does
  assert.deepEqual(await arb.p.manage('demo', poolToolArgs({ revert: true }).manage!), { overrides: undefined });
  assert.deepEqual(readOverrides(overridesFile(arb.dir)), {});
});
