import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines, type PipelineDeps, type StepSpawn } from '../../src/pipeline/pipeline-wiring.ts';
import type { PipelineEvent } from '../../src/pipeline/pipeline.ts';

const spec = (opts = 'auto_advance: true\n', mid = 'agent: {name: wb}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c, failed: escalate}') => `pipeline: demo
version: 1
${opts}source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: wa}
    workdir: none
    prompt: first {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    ${mid}
  c:
    agent: {name: wc}
    workdir: none
    prompt: last {{item.id}}
    on: {verified: done}
`;
const file = (text: string) => { const f = join(mkdtempSync(join(tmpdir(), 'jarvis-aa-')), 'demo.yaml'); writeFileSync(f, text); return f; };
function setup(text = spec(), extra: Partial<PipelineDeps> = {}) {
  const log: PipelineEvent[] = [], spawned: (StepSpawn & { id: string })[] = [];
  let n = 0;
  const p = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: (s) => { const id = `ag-${++n}`; spawned.push({ ...s, id }); return id; }, stop: () => {}, costOf: () => 0, reportsDir: () => '/r', notice: () => {}, checkSource: () => {}, watch: () => {}, ...extra });
  p.start({ spec: file(text) });
  return { p, log, spawned, auto: () => log.filter((e) => e.type === 'pipeline_auto_advanced') as Extract<PipelineEvent, { type: 'pipeline_auto_advanced' }>[] };
}
const clean = (text: string) => ({ text });
const step = (p: ReturnType<typeof setup>['p'], item = 'i1') => p.status('demo').split('\n').find((l) => l.includes(`| ${item} |`)) ?? '';

test('auto_advance: a clean verified report moves the item, starts the next agent and logs the event', () => {
  const { p, spawned, auto, log } = setup();
  assert.equal(p.autoAdvance('ag-1', clean('VERDICT: verified\nREPORT: `/r/i1.md`\nSIGNATURE: none')), true);
  assert.equal(spawned.at(-1)?.task, 'mid "i1"');
  assert.match(step(p), /\| b \|/);
  assert.deepEqual(auto().map((e) => [e.item, e.step, e.to, e.agent]), [['i1', 'a', 'b', 'ag-1']]);
  const moved = log.find((e) => e.type === 'pipeline_moved') as { report?: string };
  assert.equal(moved.report, '/r/i1.md');
});

test('auto_advance: a following manual pipeline_advance for the same agent is answered and changes nothing', () => {
  const { p, log } = setup();
  p.autoAdvance('ag-1', clean('VERDICT: verified'));
  const n = log.length;
  assert.match(p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/);
  assert.equal(log.length, n);
  assert.match(step(p), /\| b \|/);
});

test('auto_advance: a failure signature (also in markdown) and an unknown agent wake the arbiter (nothing changes)', () => {
  const { p, log } = setup();
  const n = log.length;
  for (const r of ['VERDICT: verified\nSIGNATURE: ts-error:TS2345', 'VERDICT: verified\n- **SIGNATURE:** ts-error:TS2345', 'VERDICT: verified\nSIGNATURE: none\n`SIGNATURE:` x\nSIGNATURE: tests-red']) assert.equal(p.autoAdvance('ag-1', clean(r)), false);
  assert.equal(p.autoAdvance('nobody', clean('x')), false);
  assert.equal(log.length, n);
  assert.match(step(p), /\| a \|/);
});

test('auto_advance: the step that ends the item (target done) keeps the arbiter in the loop', () => {
  const { p, spawned } = setup();
  p.autoAdvance('ag-1', clean('x'));
  p.autoAdvance(spawned.at(-1)!.id, clean('x'));
  const last = spawned.at(-1)!;
  assert.equal(last.name, 'wc');
  assert.equal(p.autoAdvance(last.id, clean('x')), false);
  assert.match(step(p), /\| c \|/);
});

test('auto_advance: a watch step as target is not auto-advanced (needs the ref the arbiter names)', () => {
  const { p, log } = setup(spec('auto_advance: true\n', 'kind: watch\n    status_source: ci\n    on: {verified: c}'));
  const n = log.length;
  assert.equal(p.autoAdvance('ag-1', clean('x')), false);
  assert.equal(log.length, n);
});

test('auto_advance: off by default, the report is left to the arbiter', () => {
  const { p, log } = setup(spec(''));
  const n = log.length;
  assert.equal(p.autoAdvance('ag-1', clean('VERDICT: verified')), false);
  assert.equal(log.length, n);
});

test('auto_advance: a paused pipeline is not advanced', () => {
  const { p } = setup();
  p.stop('demo', true);
  assert.equal(p.autoAdvance('ag-1', clean('x')), false);
});

test('auto_advance: a budget the move would cross is left to the arbiter, the dry run counts the cost', () => {
  const { p, log, auto } = setup(spec('auto_advance: true\nbudget_usd: 1\n'), { costOf: () => 2 });
  const n = log.length;
  assert.equal(p.autoAdvance('ag-1', clean('x')), false);
  assert.equal(log.length, n);
  assert.deepEqual(auto(), []);
  assert.match(p.status('demo'), /^demo: done 0/);
  assert.match(p.annotation('ag-1'), /\[pipeline demo\] "i1" step a/); // the agent is still bound: the report carries the call to make
});

test('auto_advance: a spawn that fails on the target pauses, declines, and the report keeps its [pipeline] line', () => {
  let n = 0;
  const { p, auto } = setup(spec(), { spawn: () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; } });
  assert.equal(p.autoAdvance('ag-1', clean('x')), false);
  assert.deepEqual(auto(), []);
  assert.match(p.status('demo'), /^demo \[paused: could not start step b/);
  assert.match(p.annotation('ag-1'), /\[pipeline demo\] "i1" step a/);
});

test('auto_advance: a serial target step queues the item and dispatch gives it its agent', () => {
  const { p, spawned, auto } = setup(spec('auto_advance: true\n', 'agent: {name: wb, serial: true}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c}'));
  assert.equal(p.autoAdvance('ag-1', clean('x')), true);
  assert.equal(spawned.at(-1)?.task, 'mid "i1"');
  assert.equal(auto().length, 1);
});

test('auto_advance: a failure after the move (dispatch of a serial target cannot spawn) hands the arbiter a note and the item is not lost', () => {
  let n = 0;
  const { p, auto } = setup(spec('auto_advance: true\n', 'agent: {name: wb, serial: true}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c}'), { spawn: () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; } });
  const r = p.autoAdvance('ag-1', clean('x'));
  assert.equal(auto().length, 1, 'the move happened and is logged');
  assert.ok(typeof r === 'object' && /ESCALATE:/.test(r.note), JSON.stringify(r));
});

test('auto_advance: a cap hit in the dry run (spawn cap of goal x 8) declines instead of escalating', () => {
  const loop = spec('auto_advance: true\n').replace('on: {verified: done}', 'on: {verified: a}').replace('goal: {done: all}', 'goal: {done: 1}');
  const { p, auto } = setup(loop);
  let id = 'ag-1', moves = 0;
  for (let i = 0; i < 20; i++) {
    const r = p.annotation(id) && p.autoAdvance(id, clean('x'));
    if (r !== true) break;
    moves++;
    id = `ag-${moves + 1}`;
  }
  assert.ok(moves >= 3 && moves < 20, `moves ${moves}`);
  assert.equal(auto().length, moves);
  assert.match(p.status('demo'), /\| i1 \| [abc] \|/); // still in flight at a step, not escalated
});

test('auto_advance: restore() replays pipeline_auto_advanced without changing the state', () => {
  const { p, log } = setup();
  p.autoAdvance('ag-1', clean('x'));
  const again = createPipelines({ emit: () => {}, spawn: () => 'x', stop: () => {}, costOf: () => 0, reportsDir: () => '/r', notice: () => {}, checkSource: () => {}, watch: () => {} });
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), p.status('demo'));
  const before = again.status('demo');
  assert.match(again.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/); // the guard is rebuilt from the log
  again.restore({ type: 'pipeline_auto_advanced', pid: 'demo', item: 'i1', step: 'a', to: 'b', agent: 'ag-1', at: 1 });
  assert.equal(again.status('demo'), before);
});

test('auto_advance: a throw after the move was logged still counts as moved: a note for the arbiter, and a later call is answered', () => {
  let boom = false;
  const { p, auto } = setup(spec(), { changed: () => { if (boom) { boom = false; throw new Error('panel failed'); } } });
  boom = true;
  const r = p.autoAdvance('ag-1', clean('x'));
  assert.ok(typeof r === 'object' && /failed after the move: panel failed/.test(r.note), JSON.stringify(r));
  assert.equal(auto().length, 1);
  assert.match(p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/);
});

test('auto_advance: a throw before anything moved declines', () => {
  const { p, auto } = setup(spec(), { spawn: (() => { let n = 0; return () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; }; })() });
  assert.equal(p.autoAdvance('ag-1', clean('x')), false);
  assert.deepEqual(auto(), []);
});

test('auto_advance: a reused agent that took the next queued item is bound to it, so the report of the moved item must carry no [pipeline] line', () => {
  const text = spec('auto_advance: true\n').replace('workdir: none\n    prompt: first {{item.id}}', 'workdir: none\n    prompt: first {{item.id}}').replace('agent: {name: wa}', 'agent: {name: wa, serial: true, reuse: true}').replace('pool: 1', 'pool: 2');
  const { p } = setup(text, { agentInfo: () => ({ idle: true, tokens: 0, costUsd: 0, cwd: '/e' }), send: () => {} });
  assert.equal(p.autoAdvance('ag-1', clean('x')), true);
  assert.match(p.annotation('ag-1'), /"i2" step a/); // ag-1 now works i2: agents.ts sends the report of i1 without this line
});
