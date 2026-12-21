import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines, type PipelineDeps, type StepSpawn } from '../../src/pipeline/pipeline-wiring.ts';
import type { PipelineEvent } from '../../src/pipeline/pipeline.ts';

const spec = (opts = 'arbiter: false\n', mid = 'agent: {name: wb, role: coder}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c, failed: escalate}') => `pipeline: demo
version: 2
${opts}source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: first {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    ${mid}
  c:
    agent: {name: wc, role: coder}
    workdir: none
    prompt: last {{item.id}}
    on: {verified: done}
`;
const file = (text: string) => { const f = join(mkdtempSync(join(tmpdir(), 'jarvis-aa-')), 'demo.yaml'); writeFileSync(f, text); return f; };
async function setup(text = spec(), extra: Partial<PipelineDeps> = {}) {
  const log: PipelineEvent[] = [], spawned: (StepSpawn & { id: string })[] = [], notices: string[] = [];
  let n = 0;
  const p = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async (s) => { const id = `ag-${++n}`; spawned.push({ ...s, id }); return id; }, stop: async () => {}, costOf: () => 0, reportsDir: () => '/r', data: () => '/r', notice: (t) => { notices.push(t); }, checkSource: () => {}, watch: () => {}, ...extra });
  await p.start({ spec: file(text) });
  return { p, log, spawned, notices, auto: () => log.filter((e) => e.type === 'pipeline_advanced') as Extract<PipelineEvent, { type: 'pipeline_advanced' }>[], step: (item = 'i1') => p.status('demo').split('\n').find((l) => l.includes(`| ${item} |`)) ?? '' };
}
const clean = (text: string) => ({ text });

test('arbiter: false: a clean verified report moves the item, starts the next agent and logs pipeline_advanced', async () => {
  const { p, spawned, auto, log, step } = await setup();
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified\nREPORT: `/r/i1.md`\nSIGNATURE: none')), true);
  assert.equal(spawned.at(-1)?.task, 'mid "i1"');
  assert.match(step(), /\| b \|/);
  assert.deepEqual(auto().map((e) => [e.item, e.step, e.to, e.agent, e.source]), [['i1', 'a', 'b', 'ag-1', 'auto']]);
  const moved = log.find((e) => e.type === 'pipeline_moved') as { report?: string };
  assert.equal(moved.report, '/r/i1.md');
});

test('arbiter: false: a following manual pipeline_advance for the same agent is answered and changes nothing', async () => {
  const { p, log, step } = await setup();
  await p.autoAdvance('ag-1', clean('VERDICT: verified'));
  const n = log.length;
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/);
  assert.equal(log.length, n);
  assert.match(step(), /\| b \|/);
});

test('arbiter: false: a failure signature (also in markdown) and an unknown agent wake the arbiter (nothing changes)', async () => {
  const { p, log, step } = await setup();
  const n = log.length;
  for (const r of ['VERDICT: verified\nSIGNATURE: ts-error:TS2345', 'VERDICT: verified\n- **SIGNATURE:** ts-error:TS2345', 'VERDICT: verified\nSIGNATURE: none\n`SIGNATURE:` x\nSIGNATURE: tests-red']) assert.equal(await p.autoAdvance('ag-1', clean(r)), false);
  assert.equal(await p.autoAdvance('nobody', clean('x')), false);
  assert.equal(log.length, n);
  assert.match(step(), /\| a \|/);
});

test('arbiter: false: a step that ends the item (target done) does so with no arbiter turn', async () => {
  const { p, spawned, auto } = await setup();
  assert.equal(await p.autoAdvance('ag-1', clean('x')), true); // a -> b
  assert.equal(await p.autoAdvance(spawned.at(-1)!.id, clean('x')), true); // b -> c
  assert.equal(await p.autoAdvance(spawned.at(-1)!.id, clean('x')), true); // c -> done
  assert.deepEqual(auto().map((e) => [e.step, e.to]), [['a', 'b'], ['b', 'c'], ['c', 'done']]);
  assert.equal(spawned.at(-1)!.name, 'wa'); // the freed slot refills: i2 starts at step a
  assert.match(p.status('demo'), /done 1 of all/);
});

test('arbiter: false: a watch step as target moves on the report ref, and declines without one', async () => {
  const { p, log, auto, step } = await setup(spec('arbiter: false\n', 'kind: watch\n    status_source: ci\n    on: {verified: c}'));
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified')), false); // no REF: the watch step has nothing to wait on
  assert.equal(log.filter((e) => e.type === 'pipeline_moved').length, 0);
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified\nREF: run-9')), true);
  assert.deepEqual(auto().map((e) => [e.step, e.to]), [['a', 'b']]);
  assert.match(step(), /\| b \|/); // i1 waits at the watch step (the panel shows "Waiting on ci")
});

test('arbiter: false on the step alone: a clean verified report moves the item, the pipeline default stays arbiter', async () => {
  const text = spec('').replace('  a:\n', '  a:\n    arbiter: false\n');
  const { p, auto, log } = await setup(text);
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified')), true); // a says arbiter: false
  assert.equal(auto().length, 1);
  const n = log.length;
  assert.equal(await p.autoAdvance('ag-2', clean('VERDICT: verified')), false); // b has no flag: the pipeline default (arbiter: true) routes it
  assert.equal(log.length, n);
});

test('arbiter: true by default, the report is left to the arbiter', async () => {
  const { p, log } = await setup(spec(''));
  const n = log.length;
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified')), false);
  assert.equal(log.length, n);
});

test('arbiter: false on the pipeline with one arbiter step: that step\'s report is arbiter work', async () => {
  const text = spec().replace('  b:\n', '  b:\n    arbiter: true\n');
  const { p, log } = await setup(text);
  assert.equal(await p.autoAdvance('ag-1', clean('VERDICT: verified')), true); // a has arbiter: false (pipeline default)
  const n = log.length;
  assert.equal(await p.autoAdvance('ag-2', clean('VERDICT: verified')), false); // b is routed by the arbiter
  assert.equal(log.length, n);
});

test('arbiter: false: a paused pipeline is not advanced', async () => {
  const { p } = await setup();
  await p.stop('demo', true);
  assert.equal(await p.autoAdvance('ag-1', clean('x')), false);
});

test('arbiter: false: a budget the move would cross is left to the arbiter, the dry run counts the cost', async () => {
  const { p, log, auto, step } = await setup(spec('arbiter: false\nbudget_usd: 1\n'), { costOf: () => 2 });
  const n = log.length;
  assert.equal(await p.autoAdvance('ag-1', clean('x')), false);
  assert.equal(log.length, n);
  assert.deepEqual(auto(), []);
  assert.match(p.status('demo'), /^demo: done 0/);
  assert.match(p.annotation('ag-1'), /\[pipeline demo\] "i1" step a/); // the agent is still bound: the report carries the call to make
});

test('arbiter: false: a spawn that fails on the target pauses, declines, and the report keeps its [pipeline] line', async () => {
  let n = 0;
  const { p, auto, step } = await setup(spec(), { spawn: async () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; } });
  assert.equal(await p.autoAdvance('ag-1', clean('x')), false);
  assert.deepEqual(auto(), []);
  assert.match(p.status('demo'), /^demo \[Paused after a failed start: could not start step b/);
  assert.match(p.annotation('ag-1'), /\[pipeline demo\] "i1" step a/);
});

test('arbiter: false: a serial target step queues the item and dispatch gives it its agent', async () => {
  const { p, spawned, auto } = await setup(spec('arbiter: false\n', 'agent: {name: wb, role: coder, serial: true}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c}'));
  assert.equal(await p.autoAdvance('ag-1', clean('x')), true);
  assert.equal(spawned.at(-1)?.task, 'mid "i1"');
  assert.equal(auto().length, 1);
});

test('arbiter: false: a failure after the move (dispatch of a serial target cannot spawn) hands the arbiter a note and the item is not lost', async () => {
  let n = 0;
  const { p, auto } = await setup(spec('arbiter: false\n', 'agent: {name: wb, role: coder, serial: true}\n    workdir: none\n    prompt: mid {{item.id}}\n    on: {verified: c}'), { spawn: async () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; } });
  const r = await p.autoAdvance('ag-1', clean('x'));
  assert.equal(auto().length, 1, 'the move happened and is logged');
  assert.ok(typeof r === 'object' && /ESCALATE:/.test(r.note), JSON.stringify(r));
});

test('arbiter: false: a cap hit in the dry run (spawn cap of goal x 8) declines instead of escalating', async () => {
  const loop = spec('arbiter: false\n').replace('on: {verified: done}', 'on: {verified: a}').replace('goal: {done: all}', 'goal: {done: 1}');
  const { p, auto, step } = await setup(loop);
  let id = 'ag-1', moves = 0;
  for (let i = 0; i < 20; i++) {
    const r = p.annotation(id) && await p.autoAdvance(id, clean('x'));
    if (r !== true) break;
    moves++;
    id = `ag-${moves + 1}`;
  }
  assert.ok(moves >= 3 && moves < 20, `moves ${moves}`);
  assert.equal(auto().length, moves);
  assert.match(p.status('demo'), /\| i1 \| [abc] \|/); // still in flight at a step, not escalated
});

test('restore() replays pipeline_advanced without changing the state', async () => {
  const { p, log } = await setup();
  await p.autoAdvance('ag-1', clean('x'));
  const again = createPipelines({ emit: () => {}, spawn: async () => 'x', stop: async () => {}, costOf: () => 0, reportsDir: () => '/r', data: () => '/r', notice: () => {}, checkSource: () => {}, watch: () => {} });
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), p.status('demo'));
  const before = again.status('demo');
  assert.match(await again.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/); // the guard is rebuilt from the log
  again.restore({ type: 'pipeline_advanced', pid: 'demo', item: 'i1', step: 'a', to: 'b', agent: 'ag-1', source: 'auto', at: 1 });
  assert.equal(again.status('demo'), before);
});

test('arbiter: false: a throw after the move was logged still counts as moved: a note for the arbiter, and a later call is answered', async () => {
  let boom = false;
  const { p, auto } = await setup(spec(), { changed: () => { if (boom) { boom = false; throw new Error('panel failed'); } } });
  boom = true;
  const r = await p.autoAdvance('ag-1', clean('x'));
  assert.ok(typeof r === 'object' && /failed after the move: panel failed/.test(r.note), JSON.stringify(r));
  assert.equal(auto().length, 1);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /already advanced by the server/);
});

test('arbiter: false: a throw before anything moved declines', async () => {
  const { p, auto } = await setup(spec(), { spawn: (() => { let n = 0; return async () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; }; })() });
  assert.equal(await p.autoAdvance('ag-1', clean('x')), false);
  assert.deepEqual(auto(), []);
});

test('arbiter: false: a reused agent that took the next queued item is bound to it, so the report of the moved item must carry no [pipeline] line', async () => {
  const text = spec('arbiter: false\n').replace('agent: {name: wa, role: coder}', 'agent: {name: wa, role: coder, serial: true, reuse: true}').replace('pool: 1', 'pool: 2');
  const { p } = await setup(text, { agentInfo: () => ({ idle: true, tokens: 0, costUsd: 0, cwd: '/e' }), send: async () => {} });
  assert.equal(await p.autoAdvance('ag-1', clean('x')), true);
  assert.match(p.annotation('ag-1'), /"i2" step a/); // ag-1 now works i2: agents.ts sends the report of i1 without this line
});

// ---- watch steps with arbiter: false ----

test('arbiter: false watch step: a final external status moves the item with no arbiter line, a non-final one says nothing', async () => {
  const { p, log, auto, step } = await setup(spec('arbiter: false\n', 'kind: watch\n    status_source: ci\n    on: {verified: c}'));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'run-9', agent: 'ag-1' }); // the arbiter (or an auto step) moved it into the watch step
  const n = log.length;
  assert.equal(await p.externalLine({ source: 'ci', id: 'run-9', to: 'running' }), true); // not final: no news, the arbiter sleeps
  assert.equal(log.length, n);
  assert.equal(await p.externalLine({ source: 'ci', id: 'run-9', to: 'done' }), true); // final and clean: moved quietly
  assert.deepEqual(auto().map((e) => [e.item, e.step, e.to, e.agent, e.source]), [['i1', 'b', 'c', undefined, 'auto']]);
  assert.match(step(), /\| c \|/);
});

test('arbiter: false watch step: a dirty move (the target escalates) keeps the arbiter line with the suggested call', async () => {
  const { p, log, auto } = await setup(spec('arbiter: false\n', 'kind: watch\n    status_source: ci\n    on: {}')); // every verdict escalates
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'run-9', agent: 'ag-1' });
  const n = log.length;
  const r = await p.externalLine({ source: 'ci', id: 'run-9', to: 'done' });
  assert.ok(typeof r === 'object' && /Suggested verdict verified/.test(r.line)); // the arbiter judges the dirty case
  assert.equal(log.length, n);
  assert.deepEqual(auto(), []);
});

test('arbiter: false watch step: a spawn failure on the target agent step pauses and tells the arbiter', async () => {
  let n = 0;
  const { p } = await setup(spec('arbiter: false\n', 'kind: watch\n    status_source: ci\n    on: {verified: c}'), { spawn: async () => { if (++n > 1) throw new Error('boom'); return 'ag-1'; } });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'run-9', agent: 'ag-1' });
  const r = await p.externalLine({ source: 'ci', id: 'run-9', to: 'done' });
  assert.ok(typeof r === 'object' && /external status of "run-9" is "done"/.test(r.line));
  assert.match(p.status('demo'), /^demo \[Paused after a failed start: could not start step c/);
});

// ---- escalation routing (escalate.to) ----

test('escalate.to user: the item escalation reaches the chat and the panel, but the arbiter result carries no ESCALATE line', async () => {
  const { p, notices } = await setup(spec('arbiter: false\nescalate: {to: user}\n'));
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1' });
  assert.doesNotMatch(out, /ESCALATE:/);
  assert.match(out, /escalated; this escalation is routed to the user/);
  assert.match(out, new RegExp('No reply to the user')); // the arbiter ends its turn
  assert.ok(notices.some((t) => t.includes('ESCALATE: i1 a')), notices.join('\n')); // the user still hears it in the chat
  const panel = p.views()[0].data;
  assert.equal(panel.escalated, 1);
  assert.equal(panel.escalateTo, 'user');
  assert.equal(p.overview().pipelines[0].escalateTo, 'user');
  assert.deepEqual(p.overview().pipelines[0].escalated, [{ item: 'i1', step: 'a', question: 'step a verdict failed: no transition' }]); // no rules: the payload is exactly as before
});

test('escalate.to user: caps and pauses still reach the arbiter', async () => {
  const { p } = await setup(spec('arbiter: false\nescalate: {to: user}\nbudget_usd: 1\n'), { costOf: () => 2 });
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  assert.match(out, /ESCALATE: budget/); // the pipeline-level lines are the arbiter's
  assert.match(p.status('demo'), /Paused at budget/);
});

// ---- escalation routing (escalate.rules) ----

const RULES = 'escalate: {to: arbiter, rules: [{signature: rate-limit, to: user}, {signature: "img-*", to: both}]}\n';

test('escalate.rules: a matching signature routes the one escalation to the user while the pipeline default stays arbiter', async () => {
  const { p, notices } = await setup(spec(`arbiter: false\n${RULES}`));
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1', signature: 'rate-limit' });
  assert.doesNotMatch(out, /ESCALATE:/); // the arbiter never sees the item line
  assert.match(out, /escalated; this escalation is routed to the user/);
  assert.ok(notices.some((t) => t.includes('ESCALATE: i1 a')), notices.join('\n')); // the chat still carries it
  const panel = p.views()[0].data;
  assert.equal(panel.escalateTo, 'arbiter'); // the pipeline default is unchanged
  assert.equal(panel.items.find((i) => i.id === 'i1')?.escTo, 'user'); // the item carries its own route
  assert.equal(p.overview().pipelines[0].escalated[0].to, 'user');
});

test('escalate.rules: a signature that matches no rule keeps the pipeline route; to: both reaches the arbiter and the panel', async () => {
  const { p } = await setup(spec(`arbiter: false\n${RULES}`));
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1', signature: 'dns-error' });
  assert.match(out, /ESCALATE: i1 a /); // no match: the arbiter answers this one
  assert.equal(p.views()[0].data.items.find((i) => i.id === 'i1')?.escTo, undefined); // same route as the pipeline: the payload keeps no escTo
  const { p: pb } = await setup(spec(`arbiter: false\n${RULES}`));
  const both = await pb.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1', signature: 'img-missing' });
  assert.match(both, /ESCALATE: i1 a /); // both: the arbiter still sees the line
  assert.equal(pb.views()[0].data.items.find((i) => i.id === 'i1')?.escTo, 'both');
});

test('first answer wins: after one resolve the second (arbiter or user) is refused with a plain message', async () => {
  const { p } = await setup(spec('arbiter: false\nescalate: {to: both}\n').replace('pool: 1', 'pool: 2'));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1' }); // escalated (i2 keeps the other slot busy)
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /ok: i1 a -> a, agent ag-3/); // the user answers first (the resolve endpoint maps to this call)
  await assert.rejects(p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /is in_flight, not escalated or skipped/); // the arbiter's answer is late
});
