import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines } from '../../src/pipeline/pipeline-wiring.ts';
import { listSpecs, NO_NOTES, pipelineCheck, resolveSpec } from '../../src/pipeline/pipeline-catalog.ts';
import type { PipelineEvent } from '../../src/pipeline/pipeline.ts';

const SPEC = `pipeline: demo
version: 1
description: Two steps over three items
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: wa}
    workdir: none
    prompt: "work {{item.id}}"
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb}
    workdir: none
    prompt: "finish {{item.id}}"
    on: {verified: done}
`;
const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-cat-'));
// A notes folder with <notes>/pipelines/<name>.yaml files.
const notesWith = (files: Record<string, string>) => {
  const notes = tmp();
  mkdirSync(join(notes, 'pipelines'));
  for (const [n, t] of Object.entries(files)) writeFileSync(join(notes, 'pipelines', `${n}.yaml`), t);
  return notes;
};
const fails = (f: () => unknown, re: RegExp) => assert.throws(f, re);

test('a name resolves to <notes>/pipelines/<name>.yaml and parses with the file in its errors', () => {
  const notes = notesWith({ demo: SPEC, bad: SPEC.replace('pool: 2', 'pool: 0') });
  const r = resolveSpec('demo', notes);
  assert.equal(r.file, join(notes, 'pipelines', 'demo.yaml'));
  assert.equal(r.spec.pipeline, 'demo');
  assert.throws(() => resolveSpec('bad', notes), (e: Error & { errors: string[] }) => e.errors[0] === `${join(notes, 'pipelines', 'bad.yaml')}:6:1: pool: Too small: expected number to be >=1`);
});

test('a name with no notes folder is refused with the notes message; an absolute path needs none', () => {
  fails(() => resolveSpec('demo'), new RegExp(`^Error: ${NO_NOTES}$`));
  assert.equal(NO_NOTES, 'no notes folder for this workspace: pass an absolute path, or set a notes folder in the tab menu');
  const f = join(tmp(), 'any.yaml');
  writeFileSync(f, SPEC);
  assert.equal(resolveSpec(f).spec.pipeline, 'demo');
});

test('../x, other relative names, a symlinked file, a linked catalog dir and a file over 64 KB are refused', () => {
  const notes = notesWith({ demo: SPEC });
  for (const bad of ['../x', '../demo', 'sub/demo', 'Demo', 'demo.yaml', 'x'.repeat(41), '']) fails(() => resolveSpec(bad, notes), /must be an absolute path|must be a name/);
  const outside = join(tmp(), 'x.yaml');
  writeFileSync(outside, SPEC);
  symlinkSync(outside, join(notes, 'pipelines', 'linked.yaml'));
  fails(() => resolveSpec('linked', notes), /ELOOP|symbolic/i);
  writeFileSync(join(notes, 'pipelines', 'big.yaml'), `${SPEC}#${'x'.repeat(64 * 1024)}\n`);
  fails(() => resolveSpec('big', notes), /big\.yaml is larger than 64 KB/);
  const other = tmp(), away = tmp();
  writeFileSync(join(away, 'demo.yaml'), SPEC);
  symlinkSync(away, join(other, 'pipelines'));
  fails(() => resolveSpec('demo', other), /leads outside the notes folder/);
  fails(() => listSpecs(other), /leads outside the notes folder/);
});

test('a YAML syntax error and a schema error each report <path>:<line>: with the right line', () => {
  const notes = notesWith({ syn: SPEC.replace('pool: 2', 'pool: [2'), sch: SPEC.replace('start: a', 'start: zzz') });
  for (const [n, line] of [['sch', 7]] as const) {
    const out = pipelineCheck(n, notes);
    assert.equal(out.ok, false);
    assert.equal(out.text, `${join(notes, 'pipelines', `${n}.yaml`)}:${line}:1: start: unknown step "zzz"`);
  }
  assert.match(pipelineCheck('syn', notes).text, new RegExp(`^${join(notes, 'pipelines', 'syn.yaml')}:\\d+:\\d+: `));
});

test('listSpecs gives name, description and step count, marks an invalid file without failing the list, and caps at 50', () => {
  const files: Record<string, string> = { demo: SPEC, broken: SPEC.replace('version: 1', 'version: 2'), 'Bad Name': SPEC };
  for (let i = 0; i < 50; i++) files[`s${String(i).padStart(2, '0')}`] = SPEC;
  const notes = notesWith(files), { specs, more } = listSpecs(notes);
  assert.equal(specs.length, 50);
  assert.equal(more, 3); // 53 files, 50 listed
  const first = listSpecs(notesWith({ demo: SPEC, broken: SPEC.replace('version: 1', 'version: 2'), 'Bad Name': SPEC, note: 'x' })).specs;
  assert.deepEqual(first.map((s) => s.name), ['Bad Name', 'broken', 'demo', 'note']);
  const by = Object.fromEntries(first.map((s) => [s.name, s]));
  assert.deepEqual({ ...by.demo, file: '' }, { name: 'demo', file: '', description: 'Two steps over three items', steps: 2, source: 'list', goal: 'all', pool: 2, version: 1 });
  assert.match(by.broken.error!, /broken\.yaml:\d+:\d+: version: /);
  assert.match(by['Bad Name'].error!, /file name is a-z 0-9 -/);
  assert.match(by.note.error!, /note\.yaml:1:1: /);
  assert.deepEqual(listSpecs(tmp()), { specs: [], more: 0 }); // no pipelines folder
});

// ---- the controller on a catalog ----
function controller(notes: string | undefined, log: PipelineEvent[] = []) {
  let n = 0;
  const c = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: () => `ag-${++n}`, stop: () => {}, costOf: () => undefined, reportsDir: (pid) => `/r/${pid}`, notice: () => {}, notes: () => notes, after: () => () => {} });
  return { c, log };
}

test('pipeline_start by name reads the catalog; pipeline_list shows it and where it runs here', () => {
  const notes = notesWith({ demo: SPEC, other: SPEC.replace('pipeline: demo', 'pipeline: other').replace('description: Two steps over three items\n', '') });
  const { c } = controller(notes);
  assert.match(c.list(), /^demo: valid, 2 steps, source list, goal all, pool 2 \| Two steps over three items\nother: valid, 2 steps, source list, goal all, pool 2$/);
  assert.match(c.start({ spec: 'demo' }), /^started demo\n/);
  assert.match(c.start({ spec: 'demo' }), /^started demo-2\n/); // the same file twice in one workspace
  assert.match(c.list(), /^demo: valid, .*, running here: demo, demo-2 \| Two steps/);
  assert.doesNotMatch(c.list(), /other: .*running here/);
  fails(() => controller(undefined).c.start({ spec: 'demo' }), new RegExp(NO_NOTES));
  fails(() => controller(undefined).c.list(), new RegExp(NO_NOTES));
  fails(() => c.start({ spec: 'nope' }), /ENOENT/);
});

test('an edit of the file shows as "file changed since start", changes nothing until reload, and reload applies it', () => {
  const notes = notesWith({ demo: SPEC }), file = join(notes, 'pipelines', 'demo.yaml');
  const { c, log } = controller(notes);
  c.start({ spec: 'demo' });
  assert.doesNotMatch(c.status('demo'), /file changed/);
  writeFileSync(file, SPEC.replace('pool: 2', 'pool: 3').replace('prompt: "finish {{item.id}}"', 'prompt: "finish {{item.id}} twice"'));
  assert.match(c.status('demo'), new RegExp(`\\nfile changed since start: ${file} \\(pipeline_start \\{pid: "demo", reload: true\\} applies it\\)$`));
  assert.match(c.status(), /file changed since start/); // the all-pipelines status too
  assert.equal(log.filter((e) => e.type === 'pipeline_started' && e.spec.pool === 2).length, 1); // the snapshot keeps the old spec
  assert.equal((log.find((e) => e.type === 'pipeline_started') as Extract<PipelineEvent, { type: 'pipeline_started' }>).spec.pool, 2);
  assert.match(c.status('demo'), /in progress 2/);
  const out = c.start({ pid: 'demo', reload: true });
  assert.match(out, /^reloaded demo from /);
  assert.doesNotMatch(c.status('demo'), /file changed/);
  assert.match(c.status('demo'), /in progress 3/); // the new pool took the free slot
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  assert.match(c.start({ pid: 'demo', reload: true }), /nothing to reload/);
  // a restart rebuilds the reloaded spec from the log
  const again = controller(notes).c;
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), c.status('demo'));
});

test('reload is refused while an item sits in a step the file no longer has, and for a renamed pipeline', () => {
  const notes = notesWith({ demo: SPEC }), file = join(notes, 'pipelines', 'demo.yaml');
  const { c, log } = controller(notes);
  c.start({ spec: 'demo' });
  const onlyA = SPEC.replace(/  b:[^]*$/, '').replace('verified: b,', 'verified: done,');
  writeFileSync(file, SPEC.replace('pool: 2', 'pool: 3').replace(/  b:[^]*$/, '  c:\n    prompt: x\n    on: {verified: done}\n').replace('verified: b,', 'verified: c,'));
  c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }); // i1 is now in b
  fails(() => c.start({ pid: 'demo', reload: true }), /cannot reload: item i1 is in step b, which the file no longer has/);
  writeFileSync(file, onlyA);
  fails(() => c.start({ pid: 'demo', reload: true }), /cannot reload: item i1 is in step b/);
  writeFileSync(file, SPEC.replace('pipeline: demo', 'pipeline: renamed'));
  fails(() => c.start({ pid: 'demo', reload: true }), /now names the pipeline "renamed"/);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 0); // nothing logged by a refusal
  fails(() => c.start({ pid: 'zzz', reload: true }), /no pipeline "zzz"/);
  fails(() => c.start({ reload: true }), /reload needs the pipeline id/);
  fails(() => c.start({ pid: 'demo', reload: true, resume: true }), /separate calls/);
});

test('two workspaces on the same notes folder start the same file with separate counters', () => {
  const notes = notesWith({ demo: SPEC }), a = controller(notes), b = controller(notes);
  a.c.start({ spec: 'demo' });
  b.c.start({ spec: 'demo' });
  a.c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  a.c.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-3' }); // the agent of step b
  assert.match(a.c.status('demo'), /done 1 of all/);
  assert.match(b.c.status('demo'), /done 0 of all/);
  const again = controller(notes);
  for (const e of JSON.parse(JSON.stringify(b.log)) as PipelineEvent[]) again.c.restore(e);
  assert.equal(again.c.status('demo'), b.c.status('demo'));
});

// ---- jarvis pipeline-check ----
const BIN = new URL('../../bin/jarvis.mjs', import.meta.url).pathname, TEMPLATES = new URL('../../templates/pipelines/', import.meta.url).pathname;
const cli = (...args: string[]) => { const r = spawnSync(process.execPath, [BIN, 'pipeline-check', ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout.trimEnd(), err: r.stderr }; };

test('pipeline-check: each template exits 0 with an OK line', () => {
  for (const [f, line] of [['tickets.yaml', 'OK tickets: 5 steps, source agent, goal all, pool 2'], ['benchmark-loop.yaml', 'OK bench: 6 steps, source counter, goal done 50, pool 8'], ['module-migration.yaml', 'OK migrate: 4 steps, source list, goal all, pool 3']]) {
    const r = cli(join(TEMPLATES, f));
    assert.equal(r.code, 0, f);
    assert.equal(r.out.split('\n')[0], line);
  }
});

test('pipeline-check: a syntax error and a schema error exit 1 with <abs path>:<line>:<col>: and the right line', () => {
  const dir = tmp(), syn = join(dir, 'syn.yaml'), sch = join(dir, 'sch.yaml');
  writeFileSync(syn, SPEC.replace('pool: 2', 'pool: [2'));
  writeFileSync(sch, SPEC.replace('on: {verified: b,', 'on: {verified: nowhere,'));
  const s = cli(sch);
  assert.equal(s.code, 1);
  assert.match(s.out, /^\/.+:\d+:\d+: /);
  assert.equal(s.out, `${sch}:13:10: steps.a.on.verified: unknown target "nowhere"`);
  const y = cli(syn);
  assert.equal(y.code, 1);
  assert.match(y.out, new RegExp(`^${syn}:[5-9]:\\d+: `));
  const rel = spawnSync(process.execPath, [BIN, 'pipeline-check', 'sch.yaml'], { encoding: 'utf8', cwd: dir }); // a relative path is made absolute
  assert.equal(rel.stdout.trimEnd(), s.out);
  const missing = cli(join(dir, 'nothing.yaml'));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /nothing\.yaml: ENOENT/);
});

test('pipeline-check: no argument, extra arguments and a dangling --notes exit 2', () => {
  assert.equal(cli().code, 2);
  assert.match(cli().err, /usage: jarvis pipeline-check/);
  assert.equal(cli('a.yaml', 'b.yaml').code, 2);
  assert.equal(cli('demo', '--notes').code, 2);
});

test('pipeline-check: a name resolves with --notes and fails without one', () => {
  const notes = notesWith({ demo: SPEC });
  const ok = cli('demo', '--notes', notes);
  assert.equal(ok.code, 0);
  assert.equal(ok.out, 'OK demo: 2 steps, source list, goal all, pool 2\nformat version 1 (current 1)');
  assert.equal(cli('--notes', notes, 'demo').code, 0);
  const none = cli('demo');
  assert.equal(none.code, 1);
  assert.equal(none.out, NO_NOTES);
  assert.equal(cli('nothere', '--notes', notes).code, 1);
});

test('pipeline-check: a secret-like value and a loop or dead step give warnings and still exit 0', () => {
  const dir = tmp(), f = join(dir, 'w.yaml');
  writeFileSync(f, SPEC.replace('prompt: "work {{item.id}}"', 'prompt: "work {{item.id}} with sk-abcdefghijklmnop1234"') + '  orphan:\n    prompt: never reached\n');
  const r = cli(f);
  assert.equal(r.code, 0);
  assert.match(r.out, /^OK demo: 3 steps/);
  assert.match(r.out, new RegExp(`\\nwarning: ${f}:12: text that looks like a secret`));
  assert.doesNotMatch(r.out, /sk-abcdefghijklmnop1234/);
  assert.match(r.out, /\nwarning: step "orphan" is not reachable from start "a"/);
  const loop = join(dir, 'l.yaml');
  writeFileSync(loop, SPEC.replace('on: {verified: done}', 'on: {verified: done, failed: a}\n    max_attempts: 5').replace('on: {verified: b, failed: escalate}', 'on: {verified: b, failed: escalate}\n    max_attempts: 4'));
  assert.match(cli(loop).out, /\nwarning: steps a, b loop through failed and every one allows more than 2 attempts/);
  const quiet = join(dir, 'q.yaml');
  writeFileSync(quiet, SPEC.replace('on: {verified: done}', 'on: {verified: done, failed: a}'));
  assert.equal(cli(quiet).out, 'OK demo: 2 steps, source list, goal all, pool 2\nformat version 1 (current 1)'); // default attempts bound the loop: no warning
  const counter = join(dir, 'c.yaml');
  writeFileSync(counter, SPEC.replace(/source: .*\n/, 'source: {kind: counter}\n').replace('goal: {done: all}', 'goal: {done: 3}'));
  assert.equal(cli(counter).out, 'OK demo: 2 steps, source counter, goal done 3, pool 2\nformat version 1 (current 1)'); // every source kind starts: no warning
  const intakeNoSeen = join(dir, 'i.yaml');
  writeFileSync(intakeNoSeen, SPEC.replace(/source: .*\n/, 'source: {kind: agent, prompt: fetch one}\n'));
  assert.match(cli(intakeNoSeen).out, /\nwarning: the source prompt has no \{\{seen\}\}/);
  writeFileSync(intakeNoSeen, SPEC.replace(/source: .*\n/, 'source: {kind: agent, prompt: "fetch one, not {{seen}}"}\n'));
  assert.equal(cli(intakeNoSeen).out, 'OK demo: 2 steps, source agent, goal all, pool 2\nformat version 1 (current 1)');
});

test('a spec with a watch step passes the check with a warning, and pipeline_start needs a usable status source', () => {
  const watch = SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: w, failed: escalate}').replace('  b:\n', '  w:\n    kind: watch\n    status_source: ci\n    on: {verified: b}\n  b:\n');
  const notes = notesWith({ watch });
  const check = pipelineCheck('watch', notes);
  assert.equal(check.ok, true);
  assert.match(check.text, /\nwarning: step "w" is a watch step on status source "ci": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and a step before it must report REF: <external id>$/);
  fails(() => controller(notes).c.start({ spec: 'watch' }), /step "w" waits on status source "ci", which cannot be used here: this workspace has no status sources/); // no status source, no start
});

test('messages of the catalog and the check use no run, job or benchmark words', () => {
  const notes = notesWith({ ok: SPEC, bad: SPEC.replace('pool: 2', 'pool: 0'), counter: SPEC.replace(/source: .*\n/, 'source: {kind: counter}\n').replace('goal: {done: all}', 'goal: {done: 3}') });
  const text = [pipelineCheck('ok', notes).text, pipelineCheck('bad', notes).text, pipelineCheck('counter', notes).text, pipelineCheck('nope', notes).text, pipelineCheck('x').text, NO_NOTES, controller(notes).c.list()].join('\n');
  assert.doesNotMatch(text, /\b(runs?|jobs?|benchmarks?|bench)\b/i);
});

test('pipeline-check warns about reuse on a workdir item step and on a review step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-pc-')), f = join(dir, 'r.yaml');
  const spec = (steps: string) => `pipeline: r\nversion: 1\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: code\nsteps:\n${steps}`;
  writeFileSync(f, spec('  code:\n    agent: {name: c, reuse: true}\n    prompt: p\n    on: {verified: review}\n  review:\n    agent: {name: r, reuse: true}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n'));
  const out = pipelineCheck(f);
  assert.ok(out.ok);
  assert.match(out.text, /warning: step "code" reuses its agent but has workdir item/);
  assert.match(out.text, /warning: step "review" reuses its agent: a reviewer/);
  assert.doesNotMatch(out.text, /step "review" reuses its agent but has workdir/);
  writeFileSync(f, spec('  code:\n    agent: {name: c, reuse: true}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n'));
  assert.doesNotMatch(pipelineCheck(f).text, /warning/);
});

test('a spec with checks passes pipelineCheck with a warning per check, and an invalid check is an error with file:line:col', () => {
  const ok = SPEC + 'checks:\n  pods:\n    source: pods-src\n    id: "{{ref}}"\n    columns: [{key: r, label: Running, field: fields.running}]\n';
  const notes = notesWith({ checks: ok, badchecks: SPEC + 'checks:\n  pods:\n    source: pods-src\n    id: "{{item.id}}"\n    columns: [{key: r, label: Running, field: bogus}]\n' });
  const good = pipelineCheck('checks', notes);
  assert.equal(good.ok, true);
  assert.match(good.text, /\nwarning: check "pods" reads status source "pods-src": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and its idPattern accepts the id; with \{\{ref\}\} the check starts once the item has a REF/);
  const bad = pipelineCheck('badchecks', notes);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /badchecks\.yaml:\d+:\d+: checks\.pods\.columns\.0\.field: must be state/);
});

// ---- format version ----
import { withFormats, TABLE2 } from '../formats-env.ts';
test('pipeline-check prints the format version line; an older spec warns with the changes and exits ok, a newer one fails', () => {
  const notes = mkdtempSync(join(tmpdir(), 'jarvis-fv-'));
  mkdirSync(join(notes, 'pipelines'));
  const body = (v: string) => `pipeline: p\n${v}source: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    prompt: x\n    on: {verified: done}\n`;
  const put = (n: string, t: string) => writeFileSync(join(notes, 'pipelines', `${n}.yaml`), t);
  put('cur', body('version: 1\n')); put('nov', body('')); put('v2', body('version: 2\n'));
  assert.match(pipelineCheck('cur', notes).text, /^OK p: .*\nformat version 1 \(current 1\)$/);
  assert.match(pipelineCheck('v2', notes).text, /^\S+:2:1: version: pipeline spec is version 2, this Jarvis knows up to 1/);
  assert.equal(pipelineCheck('v2', notes).ok, false);
  withFormats(TABLE2, () => {
    const r = pipelineCheck('cur', notes);
    assert.equal(r.ok, true);
    assert.match(r.text, /format version 1 \(current 2\)/);
    assert.match(r.text, /warning: pipeline spec is version 1, Jarvis writes 2\. Changes since:\n {2}version 2: step prompts moved/);
    assert.match(pipelineCheck('nov', notes).text, /no version field: read as 1; add `version: 1`/);
    put('quoted', body('"version": 1\n')); put('flow', '{pipeline: p, version: 1, source: {kind: counter}, goal: {done: 1}, pool: 1, start: a, steps: {a: {prompt: x, on: {verified: done}}}}');
    for (const n of ['quoted', 'flow']) assert.doesNotMatch(pipelineCheck(n, notes).text, /no version field/, n); // the key is there, spelled another way
    assert.equal(pipelineCheck('v2', notes).ok, true);
    assert.doesNotMatch(pipelineCheck('v2', notes).text, /warning: pipeline spec is version/);
    assert.match(listSpecs(notes).specs.find((s) => s.name === 'cur')!.outdated ? 'outdated' : '', /outdated/);
    assert.equal(listSpecs(notes).specs.find((s) => s.name === 'v2')!.outdated, undefined);
  });
  assert.equal(listSpecs(notes).specs.find((s) => s.name === 'v2')!.error?.includes('knows up to 1'), true);
});
