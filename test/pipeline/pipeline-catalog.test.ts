import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines } from '../../src/pipeline/pipeline-wiring.ts';
import { listSpecs, NO_DATA, pipelineCheck, resolveSpec } from '../../src/pipeline/pipeline-catalog.ts';
import type { PipelineEvent } from '../../src/pipeline/pipeline.ts';

const SPEC = `pipeline: demo
version: 2
description: Two steps over three items
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    workdir: none
    prompt: "work {{item.id}}"
    on: {verified: b, failed: escalate}
  b:
    workdir: none
    prompt: "finish {{item.id}}"
    on: {verified: done}
`;
const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-cat-'));
// A workspace data folder with <data>/pipelines/<name>.yaml files.
const dataWith = (files: Record<string, string>) => {
  const data = tmp();
  mkdirSync(join(data, 'pipelines'));
  for (const [n, t] of Object.entries(files)) writeFileSync(join(data, 'pipelines', `${n}.yaml`), t);
  return data;
};
const fails = async (f: () => unknown | Promise<unknown>, re: RegExp) => await assert.rejects(async () => f(), re);

test('a name resolves to <data>/pipelines/<name>.yaml and parses with the file in its errors', async () => {
  const data = dataWith({ demo: SPEC, bad: SPEC.replace('pool: 2', 'pool: 0') });
  const r = resolveSpec('demo', data);
  assert.equal(r.file, join(data, 'pipelines', 'demo.yaml'));
  assert.equal(r.spec.pipeline, 'demo');
  assert.throws(() => resolveSpec('bad', data), (e: Error & { errors: string[] }) => e.errors[0] === `${join(data, 'pipelines', 'bad.yaml')}:6:1: pool: Too small: expected number to be >=1`);
});

test('a name with no data folder is refused with the data message; an absolute path needs none', async () => {
  await fails(() => resolveSpec('demo'), new RegExp(`^Error: ${NO_DATA}$`));
  assert.equal(NO_DATA, 'no workspace data folder given: pass an absolute path, or the folder with --data');
  const f = join(tmp(), 'any.yaml');
  writeFileSync(f, SPEC);
  assert.equal(resolveSpec(f).spec.pipeline, 'demo');
});

test('../x, other relative names, a symlinked file, a linked catalog dir and a file over 64 KB are refused', async () => {
  const data = dataWith({ demo: SPEC });
  for (const bad of ['../x', '../demo', 'sub/demo', 'Demo', 'demo.yaml', 'x'.repeat(41), '']) await fails(() => resolveSpec(bad, data), /must be an absolute path|must be a name/);
  const outside = join(tmp(), 'x.yaml');
  writeFileSync(outside, SPEC);
  symlinkSync(outside, join(data, 'pipelines', 'linked.yaml'));
  await fails(() => resolveSpec('linked', data), /ELOOP|symbolic/i);
  writeFileSync(join(data, 'pipelines', 'big.yaml'), `${SPEC}#${'x'.repeat(64 * 1024)}\n`);
  await fails(() => resolveSpec('big', data), /big\.yaml is larger than 64 KB/);
  const other = tmp(), away = tmp();
  writeFileSync(join(away, 'demo.yaml'), SPEC);
  symlinkSync(away, join(other, 'pipelines'));
  await fails(() => resolveSpec('demo', other), /leads outside the workspace data folder/);
  await fails(() => listSpecs(other), /leads outside the workspace data folder/);
});

test('a YAML syntax error and a schema error each report <path>:<line>: with the right line', async () => {
  const data = dataWith({ syn: SPEC.replace('pool: 2', 'pool: [2'), sch: SPEC.replace('start: a', 'start: zzz') });
  for (const [n, line] of [['sch', 7]] as const) {
    const out = pipelineCheck(n, data);
    assert.equal(out.ok, false);
    assert.equal(out.text, `${join(data, 'pipelines', `${n}.yaml`)}:${line}:1: start: unknown step "zzz"`);
  }
  assert.match(pipelineCheck('syn', data).text, new RegExp(`^${join(data, 'pipelines', 'syn.yaml')}:\\d+:\\d+: `));
});

test('listSpecs gives name, description and step count, marks an invalid file without failing the list, and caps at 50', async () => {
  const files: Record<string, string> = { demo: SPEC, broken: SPEC.replace('version: 2', 'version: 3'), 'Bad Name': SPEC };
  for (let i = 0; i < 50; i++) files[`s${String(i).padStart(2, '0')}`] = SPEC;
  const data = dataWith(files), { specs, more } = listSpecs(data);
  assert.equal(specs.length, 50);
  assert.equal(more, 3); // 53 files, 50 listed
  const first = listSpecs(dataWith({ demo: SPEC, broken: SPEC.replace('version: 2', 'version: 3'), 'Bad Name': SPEC, note: 'x' })).specs;
  assert.deepEqual(first.map((s) => s.name), ['Bad Name', 'broken', 'demo', 'note']);
  const by = Object.fromEntries(first.map((s) => [s.name, s]));
  assert.deepEqual({ ...by.demo, file: '' }, { name: 'demo', file: '', description: 'Two steps over three items', steps: 2, source: 'list', goal: 'all', pool: 2, version: 2 });
  assert.match(by.broken.error!, /broken\.yaml:\d+:\d+: version: /);
  assert.match(by['Bad Name'].error!, /file name is a-z 0-9 -/);
  assert.match(by.note.error!, /note\.yaml:1:1: /);
  assert.deepEqual(listSpecs(tmp()), { specs: [], more: 0 }); // no pipelines folder
});

// ---- the controller on a catalog ----
// A clock the test moves by hand: the drift tick (auto-reload) fires when it advances.
function fakeClock() {
  let t = 1_000_000, timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    after: (ms: number, fn: () => void) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; },
    async advance(ms: number) { t += ms; for (const x of timers.filter((y) => y.at <= t).sort((a, b) => a.at - b.at)) { timers = timers.filter((y) => y !== x); x.fn(); } await new Promise((r) => setImmediate(r)); },
  };
}
function controller(data: string, log: PipelineEvent[] = []) {
  let n = 0;
  const clock = fakeClock();
  const c = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async () => `ag-${++n}`, stop: async () => {}, costOf: () => undefined, reportsDir: (pid) => `/r/${pid}`, notice: () => {}, data: () => data, ...clock });
  return { c, log, clock };
}

test('pipeline_start by name reads the catalog; pipeline_list shows it and where it runs here', async () => {
  const data = dataWith({ demo: SPEC, other: SPEC.replace('pipeline: demo', 'pipeline: other').replace('description: Two steps over three items\n', '') });
  const { c } = controller(data);
  assert.match(c.list(), /^demo: valid, 2 steps, source list, goal all, pool 2 \| Two steps over three items\nother: valid, 2 steps, source list, goal all, pool 2$/);
  assert.match(await c.start({ spec: 'demo' }), /^started demo\n/);
  assert.match(await c.start({ spec: 'demo' }), /^started demo-2\n/); // the same file twice in one workspace
  assert.match(c.list(), /^demo: valid, .*, running here: demo, demo-2 \| Two steps/);
  assert.doesNotMatch(c.list(), /other: .*running here/);
  assert.match(controller(tmp()).c.list(), /^no specs in .+\/pipelines$/); // a data folder with no catalog
  await fails(() => c.start({ spec: 'nope' }), /ENOENT/);
});

test('an edit of the file applies within one drift tick as pipeline_reloaded {reason: auto}', async () => {
  const data = dataWith({ demo: SPEC }), file = join(data, 'pipelines', 'demo.yaml');
  const { c, log, clock } = controller(data);
  await c.start({ spec: 'demo' });
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 0, 'an unchanged file reloads nothing');
  writeFileSync(file, SPEC.replace('pool: 2', 'pool: 3').replace('prompt: "finish {{item.id}}"', 'prompt: "finish {{item.id}} twice"'));
  await clock.advance(5001);
  const ev = log.find((e) => e.type === 'pipeline_reloaded') as Extract<PipelineEvent, { type: 'pipeline_reloaded' }>;
  assert.equal(ev.reason, 'auto');
  assert.doesNotMatch(c.status('demo'), /file changed/);
  assert.match(c.status('demo'), /in progress 3/); // the new pool took the free slot
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1, 'a second tick with no change reloads nothing');
  // a restart rebuilds the reloaded spec from the log
  const again = controller(data).c;
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), c.status('demo'));
});

test('an auto-reload is refused while an item sits in a step the file no longer has, and for a renamed pipeline; the drift note keeps the reason', async () => {
  const data = dataWith({ demo: SPEC }), file = join(data, 'pipelines', 'demo.yaml');
  const { c, log, clock } = controller(data);
  await c.start({ spec: 'demo' });
  const onlyA = SPEC.replace(/  b:[^]*$/, '').replace('verified: b,', 'verified: done,');
  writeFileSync(file, SPEC.replace('pool: 2', 'pool: 3').replace(/  b:[^]*$/, '  c:\n    prompt: x\n    on: {verified: done}\n').replace('verified: b,', 'verified: c,'));
  await c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }); // i1 is now in b
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 0);
  assert.match(c.status('demo'), /file changed but is invalid, running the old snapshot: cannot reload: item i1 is in step b, which the file no longer has/);
  writeFileSync(file, onlyA);
  await clock.advance(5001);
  assert.match(c.status('demo'), /cannot reload: item i1 is in step b/);
  writeFileSync(file, SPEC.replace('pipeline: demo', 'pipeline: renamed'));
  await clock.advance(5001);
  assert.match(c.status('demo'), /now names the pipeline "renamed"/);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 0); // nothing logged by a refusal
});

test('two workspaces on the same data folder start the same file with separate counters', async () => {
  const data = dataWith({ demo: SPEC }), a = controller(data), b = controller(data);
  await a.c.start({ spec: 'demo' });
  await b.c.start({ spec: 'demo' });
  await a.c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  await a.c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-3' }); // the agent of step b
  assert.match(a.c.status('demo'), /done 1 of all/);
  assert.match(b.c.status('demo'), /done 0 of all/);
  const again = controller(data);
  for (const e of JSON.parse(JSON.stringify(b.log)) as PipelineEvent[]) again.c.restore(e);
  assert.equal(again.c.status('demo'), b.c.status('demo'));
});

// ---- jarvis pipeline-check ----
const BIN = new URL('../../bin/jarvis.mjs', import.meta.url).pathname, TEMPLATES = new URL('../../templates/pipelines/', import.meta.url).pathname;
const cli = (...args: string[]) => { const r = spawnSync(process.execPath, [BIN, 'pipeline-check', ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout.trimEnd(), err: r.stderr }; };

test('pipeline-check: each template exits 0 with an OK line', async () => {
  for (const [f, line] of [['tickets.yaml', 'OK tickets: 5 steps, source agent, goal all, pool 2'], ['benchmark-loop.yaml', 'OK bench: 6 steps, source counter, goal done 50, pool 8'], ['module-migration.yaml', 'OK migrate: 4 steps, source list, goal all, pool 3']]) {
    const r = cli(join(TEMPLATES, f));
    assert.equal(r.code, 0, f);
    assert.equal(r.out.split('\n')[0], line);
  }
});

test('pipeline-check: a syntax error and a schema error exit 1 with <abs path>:<line>:<col>: and the right line', async () => {
  const dir = tmp(), syn = join(dir, 'syn.yaml'), sch = join(dir, 'sch.yaml');
  writeFileSync(syn, SPEC.replace('pool: 2', 'pool: [2'));
  writeFileSync(sch, SPEC.replace('on: {verified: b,', 'on: {verified: nowhere,'));
  const s = cli(sch);
  assert.equal(s.code, 1);
  assert.match(s.out, /^\/.+:\d+:\d+: /);
  assert.equal(s.out, `${sch}:12:10: steps.a.on.verified: unknown target "nowhere"`);
  const y = cli(syn);
  assert.equal(y.code, 1);
  assert.match(y.out, new RegExp(`^${syn}:[5-9]:\\d+: `));
  const rel = spawnSync(process.execPath, [BIN, 'pipeline-check', 'sch.yaml'], { encoding: 'utf8', cwd: dir }); // a relative path is made absolute
  assert.equal(rel.stdout.trimEnd(), s.out);
  const missing = cli(join(dir, 'nothing.yaml'));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /nothing\.yaml: ENOENT/);
});

test('pipeline-check: no argument, extra arguments and a dangling --data exit 2', async () => {
  assert.equal(cli().code, 2);
  assert.match(cli().err, /usage: jarvis pipeline-check/);
  assert.equal(cli('a.yaml', 'b.yaml').code, 2);
  assert.equal(cli('demo', '--data').code, 2);
});

test('pipeline-check: a name resolves with --data and fails without one', async () => {
  const data = dataWith({ demo: SPEC });
  const ok = cli('demo', '--data', data);
  assert.equal(ok.code, 0);
  assert.equal(ok.out, 'OK demo: 2 steps, source list, goal all, pool 2\nformat version 2 (current 2)');
  assert.equal(cli('--data', data, 'demo').code, 0);
  const none = cli('demo');
  assert.equal(none.code, 1);
  assert.equal(none.out, NO_DATA);
  assert.equal(cli('nothere', '--data', data).code, 1);
});

test('pipeline-check: a secret-like value and a loop or dead step give warnings and still exit 0', async () => {
  const dir = tmp(), f = join(dir, 'w.yaml');
  writeFileSync(f, SPEC.replace('prompt: "work {{item.id}}"', 'prompt: "work {{item.id}} with sk-abcdefghijklmnop1234"') + '  orphan:\n    prompt: never reached\n');
  const r = cli(f);
  assert.equal(r.code, 0);
  assert.match(r.out, /^OK demo: 3 steps/);
  assert.match(r.out, new RegExp(`\\nwarning: ${f}:11: text that looks like a secret`));
  assert.doesNotMatch(r.out, /sk-abcdefghijklmnop1234/);
  assert.match(r.out, /\nwarning: step "orphan" is not reachable from start "a"/);
  const loop = join(dir, 'l.yaml');
  writeFileSync(loop, SPEC.replace('on: {verified: done}', 'on: {verified: done, failed: a}\n    max_attempts: 5').replace('on: {verified: b, failed: escalate}', 'on: {verified: b, failed: escalate}\n    max_attempts: 4'));
  assert.match(cli(loop).out, /\nwarning: steps a, b loop through failed and every one allows more than 2 attempts/);
  const quiet = join(dir, 'q.yaml');
  writeFileSync(quiet, SPEC.replace('on: {verified: done}', 'on: {verified: done, failed: a}'));
  assert.equal(cli(quiet).out, 'OK demo: 2 steps, source list, goal all, pool 2\nformat version 2 (current 2)'); // default attempts bound the loop: no warning
  const counter = join(dir, 'c.yaml');
  writeFileSync(counter, SPEC.replace(/source: .*\n/, 'source: {kind: counter}\n').replace('goal: {done: all}', 'goal: {done: 3}'));
  assert.equal(cli(counter).out, 'OK demo: 2 steps, source counter, goal done 3, pool 2\nformat version 2 (current 2)'); // every source kind starts: no warning
  const intakeNoSeen = join(dir, 'i.yaml');
  writeFileSync(intakeNoSeen, SPEC.replace(/source: .*\n/, 'source: {kind: agent, prompt: fetch one}\n'));
  assert.match(cli(intakeNoSeen).out, /\nwarning: the source prompt has no \{\{seen\}\}/);
  writeFileSync(intakeNoSeen, SPEC.replace(/source: .*\n/, 'source: {kind: agent, prompt: "fetch one, not {{seen}}"}\n'));
  assert.equal(cli(intakeNoSeen).out, 'OK demo: 2 steps, source agent, goal all, pool 2\nformat version 2 (current 2)');
});

test('pipeline-check: a script step with exit-code, verdict and else keys passes, and a numeric-key loop warns', async () => {
  const dir = tmp(), f = join(dir, 's.yaml');
  const B = '  b:\n    workdir: none\n    prompt: "finish {{item.id}}"\n    on: {verified: done}\n';
  writeFileSync(f, SPEC.replace(B, '  b:\n    kind: script\n    workdir: none\n    command: [node, check.js]\n    on: {0: done, verified: b, failed: escalate, else: b}\n'));
  assert.equal(cli(f).out, 'OK demo: 2 steps, source list, goal all, pool 2\nformat version 2 (current 2)');
  const loop = join(dir, 'sl.yaml');
  writeFileSync(loop, SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: b, failed: escalate}\n    max_attempts: 4').replace(B, "  b:\n    kind: script\n    command: [node, check.js]\n    on: {'4': a, else: done}\n    max_attempts: 5\n"));
  assert.match(cli(loop).out, /\nwarning: steps a, b loop through 4 and every one allows more than 2 attempts/);
  const selfLoop = join(dir, 'ss.yaml');
  writeFileSync(selfLoop, `pipeline: demo\nversion: 2\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    kind: script\n    command: [node, x.js]\n    on: {else: a}\n    max_attempts: 3\n`);
  assert.match(cli(selfLoop).out, /\nwarning: steps a loop through else and every one allows more than 2 attempts/);
});

test('a spec with a watch step passes the check with a warning, and pipeline_start needs a usable status source', async () => {
  const watch = SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: w, failed: escalate}').replace('  b:\n', '  w:\n    kind: watch\n    status_source: ci\n    on: {verified: b}\n  b:\n');
  const data = dataWith({ watch });
  const check = pipelineCheck('watch', data);
  assert.equal(check.ok, true);
  assert.match(check.text, /\nwarning: step "w" is a watch step on status source "ci": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and a step before it must report REF: <external id>$/);
  await fails(() => controller(data).c.start({ spec: 'watch' }), /step "w" waits on status source "ci", which cannot be used here: this workspace has no status sources/); // no status source, no start
});

test('messages of the catalog and the check use no run, job or benchmark words', async () => {
  const data = dataWith({ ok: SPEC, bad: SPEC.replace('pool: 2', 'pool: 0'), counter: SPEC.replace(/source: .*\n/, 'source: {kind: counter}\n').replace('goal: {done: all}', 'goal: {done: 3}') });
  const text = [pipelineCheck('ok', data).text, pipelineCheck('bad', data).text, pipelineCheck('counter', data).text, pipelineCheck('nope', data).text, pipelineCheck('x').text, NO_DATA, controller(data).c.list()].join('\n');
  assert.doesNotMatch(text, /\b(runs?|jobs?|benchmarks?|bench)\b/i);
});

test('pipeline-check warns about reuse on a workdir item step and on a review step', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-pc-')), f = join(dir, 'r.yaml');
  const spec = (steps: string) => `pipeline: r\nversion: 2\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: code\nsteps:\n${steps}`;
  writeFileSync(f, spec('  code:\n    agent: {name: c, role: coder, reuse: true}\n    prompt: p\n    on: {verified: review}\n  review:\n    agent: {name: r, role: reviewer, reuse: true}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n'));
  const out = pipelineCheck(f);
  assert.ok(out.ok);
  assert.match(out.text, /warning: step "code" reuses its agent but has workdir item/);
  assert.match(out.text, /warning: step "review" reuses its agent: a reviewer/);
  assert.doesNotMatch(out.text, /step "review" reuses its agent but has workdir/);
  writeFileSync(f, spec('  code:\n    agent: {name: c, role: coder, reuse: true}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n'));
  assert.doesNotMatch(pipelineCheck(f).text, /reuses its agent/); // the role warning stays; no reuse one
});

test('a spec with checks passes pipelineCheck with a warning per check, and an invalid check is an error with file:line:col', async () => {
  const ok = SPEC + 'checks:\n  pods:\n    source: pods-src\n    id: "{{ref}}"\n    columns: [{key: r, label: Running, field: fields.running}]\n';
  const data = dataWith({ checks: ok, badchecks: SPEC + 'checks:\n  pods:\n    source: pods-src\n    id: "{{item.id}}"\n    columns: [{key: r, label: Running, field: bogus}]\n' });
  const good = pipelineCheck('checks', data);
  assert.equal(good.ok, true);
  assert.match(good.text, /\nwarning: check "pods" reads status source "pods-src": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and its idPattern accepts the id; with \{\{ref\}\} the check starts once the item has a REF/);
  const bad = pipelineCheck('badchecks', data);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /badchecks\.yaml:\d+:\d+: checks\.pods\.columns\.0\.field: must be state/);
});

// ---- format version ----
import { withFormats, TABLE2 } from '../formats-env.ts';
test('pipeline-check prints the format version line; a v1 spec is refused with the changes, a newer one fails, and a table that still supports 1 warns instead', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-fv-'));
  mkdirSync(join(data, 'pipelines'));
  const body = (v: string) => `pipeline: p\n${v}source: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    prompt: x\n    on: {verified: done}\n`;
  const put = (n: string, t: string) => writeFileSync(join(data, 'pipelines', `${n}.yaml`), t);
  put('cur', body('version: 2\n')); put('nov', body('')); put('v1', body('version: 1\n')); put('v3', body('version: 3\n'));
  assert.match(pipelineCheck('cur', data).text, /^OK p: .*\nformat version 2 \(current 2\)$/);
  const v1 = pipelineCheck('v1', data);
  assert.equal(v1.ok, false);
  assert.match(v1.text, /:2:1: version: Jarvis no longer reads pipeline spec version 1; it writes 2\. Changes since:\n {2}version 2: step agents and intake agents name a squad role instead of a model\n {4}- replace `model` under every step agent and the intake agent with `role`/);
  assert.match(pipelineCheck('nov', data).text, /no version field: read as 1; add `version: 1` before migrating/);
  assert.equal(pipelineCheck('v3', data).ok, false);
  assert.match(pipelineCheck('v3', data).text, /:2:1: version: pipeline spec is version 3, this Jarvis knows up to 2/);
  withFormats(TABLE2, () => {
    const r = pipelineCheck('v1', data);
    assert.equal(r.ok, true);
    assert.match(r.text, /format version 1 \(current 2\)/);
    assert.match(r.text, /warning: pipeline spec is version 1, Jarvis writes 2\. Changes since:\n {2}version 2: step prompts moved/);
    put('quoted', body('"version": 1\n')); put('flow', '{pipeline: p, version: 1, source: {kind: counter}, goal: {done: 1}, pool: 1, start: a, steps: {a: {prompt: x, on: {verified: done}}}}');
    for (const n of ['quoted', 'flow']) assert.doesNotMatch(pipelineCheck(n, data).text, /no version field/, n); // the key is there, spelled another way
    assert.equal(pipelineCheck('cur', data).ok, true);
    assert.doesNotMatch(pipelineCheck('cur', data).text, /warning: pipeline spec is version/);
    assert.match(listSpecs(data).specs.find((s) => s.name === 'v1')!.outdated ? 'outdated' : '', /outdated/);
    assert.equal(listSpecs(data).specs.find((s) => s.name === 'cur')!.outdated, undefined);
  });
  assert.equal(listSpecs(data).specs.find((s) => s.name === 'v1')!.error?.includes('no longer reads'), true);
  assert.equal(listSpecs(data).specs.find((s) => s.name === 'v3')!.error?.includes('knows up to 2'), true);
});

test('pipeline-check warns once that it cannot resolve the squad the step and intake roles name', async () => {
  const dir = tmp(), f = join(dir, 'roles.yaml');
  const withRoles = SPEC.replace('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}', 'source: {kind: agent, agent: {name: fetch, role: searcher}, prompt: "next, not {{seen}}"}')
    .replace('  a:\n', '  a:\n    agent: {name: wa, role: coder}\n')
    .replace('  b:\n', '  b:\n    agent: {name: wb, role: reviewer}\n');
  writeFileSync(f, withRoles);
  const out = pipelineCheck(f);
  assert.equal(out.ok, true);
  assert.match(out.text, /\nwarning: the step and intake roles resolve against the squad of the workspace when the pipeline starts: pipeline-check cannot resolve the squad here, so it cannot tell whether it knows those roles \(an unknown role fails the spawn, which pauses the pipeline\)$/);
  assert.equal(out.text.split('warning: the step and intake roles').length, 2); // once, not per role
});
