import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelines, pipelineToolNames, PIPELINE_TOOLS, QUIET, type PipelineDeps, type StepSpawn } from '../../src/pipeline/pipeline-wiring.ts';
import type { ScriptRun } from '../../src/pipeline/pipeline-script.ts';
import { hashOf } from '../../src/pipeline/pipeline-catalog.ts';
import { parse, refClash, type PipelineEvent } from '../../src/pipeline/pipeline.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

const SPEC = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: wa, role: searcher, effort: low}
    prompt: "work {{item.id}} {{item.title}} on {{branch}} attempt {{attempt}}/{{max}} reports {{reports_dir}} last [{{last_report}}] history {{history}}"
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: finish {{item.id}} after {{last_report}}
    on: {verified: done}
`;
const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-pw-'));
const write = (text = SPEC) => { const f = join(tmp(), 'demo.yaml'); writeFileSync(f, text); return f; };

// A clock the test moves by hand: timers fire in order when it advances.
function fakeClock() {
  let t = 1_000_000, timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    after: (ms: number, fn: () => void) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; },
    async advance(ms: number) { t += ms; for (const x of timers.filter((y) => y.at <= t).sort((a, b) => a.at - b.at)) { timers = timers.filter((y) => y !== x); x.fn(); } await new Promise((r) => setImmediate(r)); }, // the async api settles on microtasks; one macrotask flushes them
  };
}

function setup(extra: Partial<PipelineDeps> = {}) {
  const log: PipelineEvent[] = [], spawned: (StepSpawn & { id: string })[] = [], stopped: string[] = [], notices: string[] = [], arbiterNotes: string[] = [], clock = fakeClock(), costs: Record<string, number> = { 'ag-1': 3 };
  let n = 0;
  const make = () => createPipelines({
    emit: (_t, e) => log.push(e as PipelineEvent),
    spawn: async (s) => { const id = `ag-${++n}`; spawned.push({ ...s, id }); return id; },
    stop: async (id) => { stopped.push(id); },
    costOf: (id) => costs[id],
    reportsDir: (pid) => `/reports/${pid}`,
    data: () => '/r', // the catalog: these tests start by absolute path only
    notice: (t) => { notices.push(t); },
    arbiterNote: (t) => { arbiterNotes.push(t); },
    ...clock,
    ...extra,
  });
  // Like the arbiter, a call passes the agent bound to the item (the [pipeline] line says so) unless the test gives one itself.
  const named = (c: ReturnType<typeof createPipelines>) => ({ ...c, advance: async (a: Parameters<typeof c.advance>[0]) => await c.advance('agent' in a ? a : { agent: boundAgent(a.item), ...a }) });
  const boundAgent = (item: string) => ([...log].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item) || (e.type === 'pipeline_dispatched' && e.item === item) || (e.type === 'pipeline_item_added' && e.item.id === item)) as { agent?: string } | undefined)?.agent;
  return { p: named(make()), make: () => named(make()), log, spawned, stopped, notices, arbiterNotes, clock, costs };
}
const fails = (f: () => unknown | Promise<unknown>, re: RegExp) => assert.rejects(async () => f(), re);

test('start spawns exactly pool step agents from the spec, with the prompt filled and item text quoted', async () => {
  const { p, spawned, log } = setup();
  const out = await p.start({ spec: write() });
  assert.match(out, /^started demo/);
  assert.equal(spawned.length, 2);
  assert.deepEqual([spawned[0].name, spawned[0].role, spawned[0].effort, spawned[0].workdir], ['wa', 'searcher', 'low', 'item']);
  assert.equal(spawned[0].task, 'work "i1" "One" on hatari/one attempt 1/2 reports /reports/demo last [] history none');
  assert.deepEqual(log.filter((e) => e.type === 'pipeline_item_added').map((e) => (e as { agent?: string }).agent), ['ag-1', 'ag-2']);
  assert.match(p.status('demo'), /in progress 2/);
  assert.doesNotMatch(p.status('demo'), /\| i3 \|/); // waits as a source item, no table row
});

test('advance: next step agent starts, the old one stops, the freed slot refills, the goal ends it', async () => {
  const { p, spawned, stopped, log } = setup();
  await p.start({ spec: write() });
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', report: '/r/i1.md' }), /ok: i1 a -> b, agent ag-3/);
  assert.equal(spawned[2].task, 'finish "i1" after /r/i1.md');
  assert.equal(spawned[2].workdir, 'none');
  assert.deepEqual(stopped, ['ag-1']);
  const m = log.find((e) => e.type === 'pipeline_moved') as { costUsd?: number; agent?: string };
  assert.deepEqual([m.costUsd, m.agent], [3, 'ag-3']); // cost of the step agent that reported
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-3' });
  assert.equal(spawned.at(-1)?.task, 'work "i3" "Three" on hatari/three attempt 1/2 reports /reports/demo last [] history none');
  for (const [item, ag] of [['i2', 'ag-2'], ['i3', 'ag-4']]) {
    const next = ((await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: ag })).match(/agent (\S+)/) as RegExpMatchArray)[1];
    await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: next });
  }
  assert.match(p.status('demo'), /^demo \[done\]: done 3 of all/);
  assert.equal((log.at(-1) as { reason?: string }).reason, 'goal');
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /is done/);
});

test('an illegal move is an error that lists the allowed moves and changes nothing', async () => {
  const { p, log, spawned } = setup();
  await p.start({ spec: write() });
  const before = [log.length, spawned.length];
  await fails(() => p.advance({ pipeline: 'demo', item: 'zzz', verdict: 'verified' }), /unknown item "zzz"/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', agent: 'ag-1' }), /ESCALATE: i1 a /); // partial has no transition: escalates, not an error
  assert.equal(p.status('demo').includes('escalated 1'), true);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-9' }), /not bound to item i2.*Allowed at step a: verified -> b, failed -> escalate/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i2', resolve: 'retry' }), /not escalated/);
  await fails(() => p.advance({ pipeline: 'nope', item: 'i2', verdict: 'verified' }), /no pipeline "nope"/);
  assert.equal(before[0] < log.length, true); // only the escalation was logged
});

test('a refused spawn on advance pauses with an ESCALATE, keeps the item at its step, and the repeated call works after resume', async () => {
  const { log, notices } = setup();
  let fail = false, n = 0;
  const p = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async () => { if (fail) throw new Error('workspace cost ceiling reached: $50.00 spent, ceiling $50'); return `x${++n}`; }, async stop() {}, costOf: () => undefined, reportsDir: () => '/r', data: () => '/r', notice: (t) => { notices.push(t); } });
  await p.start({ spec: write() });
  const before = log.filter((e) => e.type !== 'pipeline_stopped').length;
  fail = true;
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'x1' });
  assert.match(out, /^ESCALATE: Paused after a failed start: could not start step b for item i1: workspace cost ceiling reached.*item i1 stays at step a; resume the pipeline, then repeat: pipeline_advance\(\{"pipeline":"demo","item":"i1","verdict":"verified","agent":"x1"\}\)$/);
  assert.match(notices.at(-1) ?? '', /^ESCALATE: Paused after a failed start: could not start step b for item i1/);
  assert.equal(log.filter((e) => e.type !== 'pipeline_stopped').length, before); // the move itself was not logged
  assert.equal(log.at(-1)?.type, 'pipeline_stopped');
  assert.match(p.status('demo'), /\| i1 \| a \| 1\/2 \| running/);
  assert.match(p.status('demo'), /\[Paused after a failed start: could not start step b/);
  fail = false;
  assert.match(await p.start({ pid: 'demo', resume: true }), /^resumed demo/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'x1' }), /^ok: i1 a -> b, agent x/); // not lost, not frozen
  assert.match(p.status('demo'), /\| i1 \| b \|/);
});

test('the spec must be a .yaml file of at most 64 KB', async () => {
  const { p } = setup();
  const dir = tmp();
  const at = (name: string, text: string) => { const f = join(dir, name); writeFileSync(f, text); return f; };
  await fails(() => p.start({ spec: at('demo.yml', SPEC) }), /must be a \.yaml file/);
  await fails(() => p.start({ spec: at('demo.txt', SPEC) }), /must be a \.yaml file/);
  await fails(() => p.start({ spec: at('big.yaml', `${SPEC}#${'x'.repeat(64 * 1024)}\n`) }), /big\.yaml is larger than 64 KB/);
  const exact = `${SPEC}#${'x'.repeat(64 * 1024 - SPEC.length - 2)}\n`;
  assert.equal(Buffer.byteLength(exact), 64 * 1024);
  assert.match(await p.start({ spec: at('exact.yaml', exact) }), /^started demo/);
});

test('a spawn that fails while the pool fills pauses the pipeline with the error, and resume tries again', async () => {
  const { log, notices } = setup();
  let fail = true, n = 0;
  const p = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async () => { if (fail) throw new Error('no worktree'); return `y${++n}`; }, async stop() {}, costOf: () => undefined, reportsDir: () => '/r', data: () => '/r', notice: (t) => { notices.push(t); } });
  const out = await p.start({ spec: write() });
  assert.match(out, /^started demo\nESCALATE: Paused after a failed start: could not start item i1: no worktree\n/);
  assert.match(p.status('demo'), /\[Paused after a failed start: could not start item i1: no worktree\]/);
  assert.match(notices.at(-1) ?? '', /^ESCALATE: Paused after a failed start: could not start item i1: no worktree$/); // one line in the chat
  assert.equal(log.filter((e) => e.type === 'pipeline_item_added').length, 0);
  assert.match(await p.start({ pid: 'demo', resume: true }), /^resumed demo\nESCALATE: Paused after a failed start: could not start item i1/); // still failing: paused again
  fail = false;
  assert.match(await p.start({ pid: 'demo', resume: true }), /^resumed demo/);
  assert.match(p.status('demo'), /^demo: done 0 of all, in progress 2/);
  assert.equal(n, 2);
});

test('restart: one note per interrupted item; retry starts the step again with a new agent and keeps the attempt', async () => {
  const { p, spawned, stopped, costs, log } = setup();
  await p.start({ spec: write() });
  assert.deepEqual(await p.restartNotes((id) => id === 'ag-1'), ['[pipeline demo] "i1" step a: agent ag-1 interrupted by a restart; call pipeline_advance("demo","i1", retry: true, agent: "ag-1").']);
  assert.equal((await p.restartNotes((id) => id === 'ag-1' || id === 'ag-2')).length, 2);
  assert.deepEqual(await p.restartNotes(() => false), []);
  costs['ag-2'] = 1;
  assert.match(await p.advance({ pipeline: 'demo', item: 'i2', retry: true, agent: 'ag-2' }), /^ok: i2 step a runs again, agent ag-3/);
  assert.equal(spawned[2].task, 'work "i2" "Two" on hatari/two attempt 1/2 reports /reports/demo last [] history none'); // the same prompt, the same attempt
  assert.deepEqual(stopped, ['ag-2']);
  assert.match(p.status('demo'), /\| i2 \| a \| 1\/2 \| running/);
  assert.equal((log.at(-1) as { costUsd?: number }).costUsd, 1);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i2', retry: true, agent: 'ag-2' }), /not bound to item i2 \(bound: ag-3\)/); // the old agent is gone
  assert.deepEqual(await p.restartNotes((id) => id === 'ag-3'), ['[pipeline demo] "i2" step a: agent ag-3 interrupted by a restart; call pipeline_advance("demo","i2", retry: true, agent: "ag-3").']);
  await p.stop('demo');
  assert.deepEqual(await p.restartNotes(() => true), [], 'no note for a stopped pipeline');
});

test('a call without the agent of a bound item is refused, and it stays refused when repeated', async () => {
  const { p, log } = setup();
  const raw = p.advance;
  await p.start({ spec: write() });
  const n = log.length;
  for (let i = 0; i < 2; i++) await fails(() => raw({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: undefined }), /agent is required: item i1 is bound to agent ag-1/);
  assert.equal(log.length, n);
  assert.match(await raw({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' }), /i1 a -> b/);
});

test('stop stops the step agents; pause only holds new items; resume continues', async () => {
  const { p, stopped } = setup();
  await p.start({ spec: write() });
  await p.stop('demo', true);
  assert.deepEqual(stopped, []);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates; paused: no refill, its slot stays held
  assert.doesNotMatch(p.status('demo'), /\| i3 \|/);
  await fails(() => p.start({ pid: 'nope', resume: true }), /no pipeline/);
  assert.match(await p.start({ pid: 'demo', resume: true }), /^resumed demo/);
  assert.doesNotMatch(p.status('demo'), /\| i3 \|/, 'the escalated item still holds its slot after the resume');
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // releases the held slot: the queue goes on
  assert.match(p.status('demo'), /i3/);
  assert.match(await p.stop('demo'), /stopped demo/);
  assert.deepEqual(stopped, ['ag-1', 'ag-2', 'ag-3']); // i1 stopped when it escalated, then i2 and i3 by the stop
  await fails(() => p.stop('demo'), /already stopped/);
});

test('stop counts the known cost of the agents it stops', async () => {
  const { p, costs, log } = setup();
  await p.start({ spec: write() });
  costs['ag-2'] = 2;
  await p.stop('demo');
  assert.match(p.status('demo'), /\[stopped\]: .* · \$5\.00$/m);
  assert.equal((log.at(-1) as { costUsd?: number }).costUsd, 5);
});

test('the same spec started twice in one workspace gets demo and demo-2', async () => {
  const { p } = setup();
  const f = write();
  assert.match(await p.start({ spec: f }), /^started demo\n/);
  assert.match(await p.start({ spec: f }), /^started demo-2\n/);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-1' });
  assert.match(p.status('demo-2'), /i1 \| a \| 1\/2 \| running/);
});

test('restore() rebuilds the same state and status from the logged events', async () => {
  const { p, make, log } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', report: '/r/x.md' });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' });
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e); // as read back from events.jsonl
  assert.equal(again.status(), p.status());
  assert.equal(again.status('demo'), p.status('demo'));
  // and it goes on: the restored controller applies the next move
  assert.match(await again.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /ok: i1 b -> done/);
});

test('a list file is read once at start; bad lines, relative paths and symlinks are refused', async () => {
  const dir = tmp(), list = join(dir, 'items.jsonl');
  writeFileSync(list, '{"id":"f1","title":"First"}\n\n{"id":"f2","title":"Second"}\n');
  const spec = SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`);
  const { p, spawned } = setup();
  await p.start({ spec: write(spec) });
  assert.equal(spawned.length, 2);
  assert.match(p.status('demo'), /f1[^]*f2/);
  writeFileSync(list, '{"id":"f1"}\n');
  await fails(() => setup().p.start({ spec: write(spec) }), /items\.jsonl line 1: title/);
  writeFileSync(list, '{"id":"f1","title":"A"}\n{"id":"f2","title":"B"}\n{"id":"f1","title":"C"}\n');
  await fails(() => setup().p.start({ spec: write(spec) }), /items\.jsonl: duplicate id "f1"/);
  await fails(() => p.start({ spec: 'demo.yaml' }), /"demo\.yaml" must be an absolute path/);
  const link = join(dir, 'link.yaml');
  symlinkSync(write(), link);
  await fails(() => p.start({ spec: link }), /ELOOP|symbolic/i);
  mkdirSync(join(dir, 'd.yaml'));
  await fails(() => p.start({ spec: join(dir, 'd.yaml') }), /not a plain file|EISDIR/);
});

test('tool names: six pipeline tools, none when the config has enabled: false', async () => {
  assert.equal(PIPELINE_TOOLS.length, 6);
  assert.deepEqual(pipelineToolNames(), PIPELINE_TOOLS);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ enabled: false }), []));
  try { assert.deepEqual(pipelineToolNames(), []); } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
});

test('annotation: the exact advance call for a bound agent, nothing for others, follows the binding', async () => {
  const { p } = setup();
  await p.start({ spec: write() });
  assert.equal(p.annotation('ag-1'), '\n[pipeline demo] "i1" step a attempt 1/2: route with pipeline_advance("demo","i1",verdict, report?, ref?, signature?, agent: "ag-1").');
  assert.equal(p.annotation('someone-else'), '');
  assert.match(p.annotation('ag-2', 'error'), /status error: use verdict failed\.$/);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(p.annotation('ag-1'), '', 'the old step agent is no longer bound');
  assert.match(p.annotation('ag-3'), /"i1" step b attempt 1\/2/);
  await p.stop('demo');
  assert.equal(p.annotation('ag-3'), '', 'a stopped pipeline routes nothing');
});

test('annotation: an item the user must answer has no bound agent to report', async () => {
  const { p } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  assert.equal(p.annotation('ag-1'), '');
});

// The pipeline text is domain-free: no run, job or benchmark words. "running" stays: it is the state word of an item in flight.
const DOMAIN = /\b(runs?|jobs?|benchmarks?|bench)\b/i;

test('the arbiter prompt for pipelines is short, names the skill and has no run, job or benchmark words', async () => {
  const { pipelinePrompt, PIPELINE_RULES, writeRules } = await import('../../src/pipeline/pipeline-wiring.ts');
  assert.equal(pipelinePrompt('/n'), `\n${PIPELINE_RULES} ${writeRules()}`);
  assert.equal(pipelinePrompt(), `\n${PIPELINE_RULES} `); // no notes folder: no spec-writing instructions
  assert.ok((PIPELINE_RULES.match(/[.;:] |\.$/g) ?? []).length <= 12);
  assert.ok(PIPELINE_RULES.split(/(?<=\.) /).length <= 6, 'at most 6 sentences');
  for (const s of ['pipeline_advance', 'same turn', 'never ask or wait for the user', 'ESCALATE', 'git merge', 'merge commit', 'jarvis-skills:pipeline']) assert.ok(PIPELINE_RULES.includes(s), s);
  assert.doesNotMatch(PIPELINE_RULES, DOMAIN);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ enabled: false }), []));
  try { assert.equal(pipelinePrompt(), ''); } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
});

test('the pipeline skill and the status text are generic too', async () => {
  const { readFileSync } = await import('node:fs');
  const skill = readFileSync(new URL('../../plugins/jarvis-skills/skills/pipeline/SKILL.md', import.meta.url), 'utf8');
  assert.doesNotMatch(skill, DOMAIN);
  assert.match(skill, /^---\nname: pipeline\n/);
  const { p } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  assert.doesNotMatch(p.status('demo'), DOMAIN);
});

test('seed lines: counts and tool names for a working pipeline, none for a finished one', async () => {
  const { p } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  assert.deepEqual(p.seedLines(), ['Pipeline demo (running): 0 of all done, 1 in progress, 0 retrying, 1 escalated. Call pipeline_status("demo") before acting; report lines marked [pipeline] need pipeline_advance.']);
  await p.stop('demo');
  assert.deepEqual(p.seedLines(), []);
});

const lineCount = (t: string) => t.split('\n').length;
const one = 'pipeline: one\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 2\nstart: a\nsteps: {a: {prompt: x, on: {verified: done, failed: escalate}}}\n';

test('chat: a start, plain moves, and a user pause, resume and stop say nothing', async () => {
  const { p, notices } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  await p.stop('demo', true); await p.start({ pid: 'demo', resume: true }); await p.stop('demo');
  assert.deepEqual(notices, []);
});

test('chat: an escalation is one line about that item, no table', async () => {
  const { p, notices } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^ESCALATE: i1 a step a verdict failed: no transition$/);
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' });
  assert.equal(notices.length, 2);
  assert.match(notices[1], /^ESCALATE: i2 a /);
  assert.equal(lineCount(notices[1]), 1);
});

// An escalate.rules entry with to: step:<name>: the server reruns a matching failed item itself (a resolve in disguise), and the same_failure number caps heals of one item.
test('auto-heal: a matched signature reruns the step with a fresh agent and says nothing to anyone; the cap and the heal limit behave', async () => {
  const healed = SPEC.replace('goal: {done: all}', 'goal: {done: all}\nescalate:\n  to: arbiter\n  open_escalations: 1\n  rules:\n    - {signature: "oom-*", to: step:a}');
  const { p, stopped, notices, arbiterNotes, log } = setup();
  await p.start({ spec: write(healed) });
  // a matched signature heals: the item reruns its step with a fresh agent, no ESCALATE, no chat line, no arbiter wake
  const out1 = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.match(out1, /^ok: i1 a -> a, agent ag-3\nauto-healed: signature "oom-eviction" matched an escalate.rules step target, the item reruns a \(auto-heal 1\)/);
  assert.doesNotMatch(out1, /ESCALATE/);
  assert.ok(out1.trim().endsWith(QUIET)); // the arbiter's turn ends silently: no second turn to answer anything
  assert.deepEqual(notices, []);
  assert.deepEqual(arbiterNotes, []);
  assert.equal(stopped.at(-1), 'ag-1'); // the agent that failed was stopped
  const ev = log.find((e) => e.type === 'pipeline_moved' && (e as { heal?: boolean }).heal) as { item: string; to: string; resolve: boolean; agent?: string };
  assert.deepEqual({ item: ev.item, to: ev.to, resolve: ev.resolve, agent: ev.agent }, { item: 'i1', to: 'a', resolve: true, agent: 'ag-3' });
  assert.match(p.status('demo'), /1\/2 \| running, healed 1 \|/);
  // an unmatched signature escalates exactly as today, and its open escalation sits at the open_escalations cap
  const out2 = await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed', signature: 'netrc-missing' });
  assert.match(out2, /^ok: i2 a -> escalate\nESCALATE: i2 a step a verdict failed: no transition/);
  assert.equal(notices.length, 1); // the one chat line of the escalation, nothing for the heal
  assert.equal(p.views().find((v) => v.data.pid === 'demo')!.data.escalated, 1); // i2 alone: no heal ever counted as an open escalation
  // the cap does not block the next heals of i1
  const out3 = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.match(out3, /\(auto-heal 2\)/);
  const out4 = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.match(out4, /\(auto-heal 3\)/);
  // the fourth failure of the same class is not healed: the item escalates and the pipeline pauses for a human
  const out5 = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.match(out5, /ESCALATE: i1 a step a verdict failed: no transition\nESCALATE: Paused after 3 auto-heals of item i1 failed the same way: oom-eviction; no new items until you resume/);
  assert.match(p.status('demo'), /\[Paused after 3 auto-heals of item i1 failed the same way: oom-eviction\]/);
  const data = p.views().find((v) => v.data.pid === 'demo')!.data;
  assert.equal(data.escalated, 2); // the unmatched escalation of i2 and the tripped i1: no heal ever counted here
  const i1 = data.items.find((i) => i.id === 'i1')!;
  assert.equal(i1.state, 'escalated'); // it stays for a human
  assert.equal(i1.healed, 3); // the panel shows how many times it was healed
});

test('chat: the end of a pipeline is one line with counts and the escalated items with their reasons', async () => {
  const { p, notices } = setup();
  await p.start({ spec: write(one) });
  await p.advance({ pipeline: 'one', item: 'i1', verdict: 'verified' });
  assert.deepEqual(notices, []);
  await p.advance({ pipeline: 'one', item: 'i2', verdict: 'failed' });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^ESCALATE: i2 a /);
  await p.advance({ pipeline: 'one', item: 'i2', resolve: 'skip' });
  assert.equal(notices.length, 2);
  assert.match(notices[1], /^pipeline one finished: 1 done, 1 skipped, 0 escalated$/);
});

test('chat: the end line names the escalated items left', async () => {
  const { p, notices, clock } = setup();
  const items = one.replace('{id: i2, title: Two}', '{id: i2, title: Two}, {id: i3, title: Three}');
  const f = write(items.replace('goal: {done: all}', 'goal: {done: 2}'));
  await p.start({ spec: f });
  await p.advance({ pipeline: 'one', item: 'i2', verdict: 'failed' }); // i2 escalates and holds its slot: the goal counts it, so i3 stays out
  await p.advance({ pipeline: 'one', item: 'i1', verdict: 'verified' }); // done 1: the escalated slot covers the rest of the goal
  writeFileSync(f, items.replace('goal: {done: all}', 'goal: {done: 1}'));
  await clock.advance(5001); // the reload shrinks the goal to the done count: the pipeline ends with the escalation open
  assert.match(notices.at(-1) ?? '', /^pipeline one finished: 1 done, 0 skipped, 1 escalated; i2 \(a\): step a verdict failed: no transition$/);
});

test('chat: the 80% budget notice comes once, the budget pause is one ESCALATE line', async () => {
  const { p, notices, costs } = setup();
  await p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 2\nbudget_usd: 10')) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // ag-1 cost 3 of 10
  assert.deepEqual(notices, []);
  costs['ag-3'] = 5.5; // i1's second step agent
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // 8.50 of 10
  assert.deepEqual(notices, ['budget: $8.50 of $10 spent (80%)']);
  costs['ag-2'] = 2;
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // 10.50: paused
  assert.equal(notices.length, 2);
  assert.match(notices[1], /^ESCALATE: budget \$10 reached \(spent \$11\); pipeline paused$/);
});

test('chat: a notice is a chat line, not a message to the arbiter', async () => {
  const { p, log } = setup();
  await p.start({ spec: write() });
  assert.ok(!log.some((e) => (e as { to?: string }).to === 'arbiter'));
});

test('same spec elsewhere: a warning in the start result, and the pipeline starts anyway', async () => {
  const { log } = setup();
  const make = (others: string[]) => createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async () => 'x', async stop() {}, costOf: () => undefined, reportsDir: () => '/r', data: () => '/r', notice() {}, elsewhere: (n) => (n === 'demo' ? others : []) });
  const out = await make(['Other tab']).start({ spec: write() });
  assert.match(out, /^started demo\nwarning: workspace "Other tab" already works on a pipeline named "demo" with the same notes folder/);
  assert.match(out, /in progress 2/);
  assert.doesNotMatch(await make([]).start({ spec: write() }), /warning/);
  const { p } = setup();
  assert.deepEqual(p.activeNames(), []);
  await p.start({ spec: write() });
  assert.deepEqual(p.activeNames(), ['demo']);
  await p.stop('demo');
  assert.deepEqual(p.activeNames(), [], 'a stopped pipeline does not count');
});

test('a runaway loop through the controller: the cap posts ESCALATE at once and pauses without stopping other agents', async () => {
  const { p, notices, spawned } = setup();
  const ping = 'pipeline: ping\nversion: 2\nsource: {kind: list, items: [{id: ping-1, title: One}, {id: ping-2, title: Two}]}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a: {prompt: x, on: {verified: b}, max_attempts: 20}\n  b: {prompt: y, on: {verified: a}, max_attempts: 20}\n';
  await p.start({ spec: write(ping) });
  let out = '';
  for (let i = 0; i < 12 && !out.includes('ESCALATE'); i++) out = await p.advance({ pipeline: 'ping', item: 'ping-1', verdict: 'verified' });
  assert.match(out, /ESCALATE: ping-1 \w spawn cap reached: 8 step agents started, limit 8/);
  assert.match(notices.at(-1) ?? '', /^ESCALATE: ping-1 \w spawn cap reached[^\n]*$/);
  assert.equal(spawned.length, 8);
});

const HOUR = 3600_000, TEN_MIN = 600_000;
const hours = async (clock: { advance(ms: number): Promise<void> }, h: number) => { for (let i = 0; i < h * 6; i++) await clock.advance(TEN_MIN); };

test('no progress for 6 hours with items in flight: one notice, no pause; a done item starts the count again', async () => {
  const { p, notices, clock } = setup();
  await p.start({ spec: write() });
  const n = notices.length;
  await hours(clock, 5);
  assert.equal(notices.length, n, 'nothing before 6 hours');
  await hours(clock, 2);
  const stall = notices.slice(n);
  assert.equal(stall.length, 1, 'one notice per stall, not one per check');
  assert.match(stall[0], /^no progress: pipeline demo has had no item done for 6 hours, with 2 in progress\. Nothing was paused/);
  assert.match(p.status('demo'), /^demo: /, 'still running');
  await hours(clock, 3);
  assert.equal(notices.length, n + 1);
  // an item reaches done: the clock for progress restarts, so the next notice comes 6 hours after it
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  const m = notices.length;
  await hours(clock, 5);
  assert.equal(notices.filter((t) => t.startsWith('no progress')).length, 1);
  await hours(clock, 2);
  assert.equal(notices.filter((t) => t.startsWith('no progress')).length, 2);
  assert.ok(notices.length > m);
});

test('no progress: nothing in flight, or an ended pipeline, gives no notice', async () => {
  const { p, notices, clock } = setup();
  await p.start({ spec: write() });
  await p.stop('demo');
  const n = notices.length;
  await hours(clock, 8);
  assert.equal(notices.length, n);
});

// ---- item branches and the collect step ----
test('a second pipeline of the same spec (demo-2) does not reuse the branch names of the first', async () => {
  const { p, spawned } = setup();
  const f = write();
  await p.start({ spec: f });
  await p.start({ spec: f });
  assert.deepEqual(spawned.map((s) => [s.pid, s.branch]), [['demo', 'hatari/one'], ['demo', 'hatari/two'], ['demo-2', 'hatari/one-2'], ['demo-2', 'hatari/two-2']]);
});

test('an item branch never takes the name of an integration branch or of a branch git already has', async () => {
  const { p, spawned } = setup({ branchTaken: (b) => b === 'hatari/two' });
  const f = write(SPEC.replace('title: One', 'title: demo fixes'));
  await p.start({ spec: f });
  assert.deepEqual(spawned.map((s) => s.branch), ['hatari/demo-fixes-2', 'hatari/two-2']);
});

test('prepare runs before the start is logged with the pid and base, and a failure starts nothing', async () => {
  const calls: string[] = [];
  const { p, log } = setup({ prepare: (pid, base) => { calls.push(`${pid}:${base}:${log.length}`); } });
  await p.start({ spec: write(SPEC.replace('start: a', 'base: dev\nstart: a')) });
  assert.deepEqual(calls, ['demo:dev:0']); // nothing logged yet
  const bad = setup({ prepare: () => { throw new Error('base branch "dev" does not exist'); } });
  await fails(() => bad.p.start({ spec: write() }), /base branch "dev" does not exist/);
  assert.equal(bad.log.length, 0);
  assert.equal(bad.spawned.length, 0);
});

test('an item reaching done is collected first; a conflict escalates it instead, nothing counts as done, and its worktree is not freed', async () => {
  const asked: string[] = [], freed: string[] = [];
  let conflict = true;
  const { p, log, spawned } = setup({
    collect: async (pid, branch, base) => { asked.push(`${pid}:${branch}:${base}`); return conflict ? { ok: false, error: 'cherry-pick of hatari/one onto hatari/demo-fixes stopped: CONFLICT in f' } : { ok: true, picked: 1 }; },
    finish: async (pid, branch) => { freed.push(`${pid}:${branch}`); return undefined; },
  });
  await p.start({ spec: write(SPEC.replace(', {id: i2, title: Two}, {id: i3, title: Three}', '')) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // a -> b: no collect yet
  assert.deepEqual(asked, []);
  const out = await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // b -> done
  assert.deepEqual(asked, ['demo:hatari/one:main']);
  assert.match(out, /ESCALATE: i1 b cherry-pick of hatari\/one onto hatari\/demo-fixes stopped/);
  assert.deepEqual(freed, []);
  assert.match(p.status('demo'), /done 0 of all, in progress 0, retrying 0, escalated 1/);
  const moved = log.filter((e) => e.type === 'pipeline_moved').at(-1) as Extract<PipelineEvent, { type: 'pipeline_moved' }>;
  assert.equal(moved.to, 'escalate');
  // the user fixes the branch by hand; resolve retry runs step b again and the next done is collected
  conflict = false;
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' });
  const agent = spawned.at(-1)!;
  assert.equal(agent.branch, 'hatari/one');
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(asked, ['demo:hatari/one:main', 'demo:hatari/one:main']);
  assert.deepEqual(freed, ['demo:hatari/one']);
  assert.match(p.status('demo'), /done 1 of all/);
});

test('a skipped item frees its worktree; a note from finish reaches the arbiter', async () => {
  const { p } = setup({ finish: async () => 'item worktree /x kept: it has uncommitted or ignored files; branch hatari/one stays' });
  await p.start({ spec: write(SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: b, failed: skip}')) });
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }), /branch hatari\/one stays/);
});

test('a template with a path after the slug leaves a parent branch behind and a title like the integration branch picks another name; with every name taken the pipeline pauses', async () => {
  const git = new Set(['hatari/alpha']);
  const taken = (b: string) => [...git].some((g) => refClash(g, b)); // git: a branch and its parent or child cannot both exist
  const tpl = (t: string) => write(SPEC.replace('start: a', `branch: ${t}\nstart: a`).replace('title: One', 'title: Alpha'));
  const a = setup({ branchTaken: taken });
  await a.p.start({ spec: tpl('hatari/{{item.slug}}/work') });
  assert.deepEqual(a.spawned.map((s) => s.branch), ['hatari/alpha-2/work', 'hatari/two/work']);
  const b = setup({ branchTaken: taken });
  await b.p.start({ spec: write(SPEC.replace('title: One', 'title: demo fixes').replace('start: a', 'branch: hatari/{{item.slug}}/x\nstart: a')) });
  assert.equal(b.spawned[0].branch, 'hatari/demo-fixes-2/x'); // hatari/demo-fixes is the integration branch
  const c = setup({ branchTaken: () => true });
  assert.match(await c.p.start({ spec: write() }), /ESCALATE: Paused after a failed start: no free branch name for item "i1" after 1000 tries/);
  assert.equal(c.spawned.length, 0);
  assert.match(c.p.status('demo'), /\[Paused after a failed start: no free branch name/);
});

test('the note of a collect reaches the arbiter in the advance result', async () => {
  const { p } = setup({ collect: async () => ({ ok: true, picked: 0, note: 'item done with uncommitted files in its worktree: nothing collected for them, worktree kept' }) });
  await p.start({ spec: write(SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: done, failed: escalate}')) });
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /\nitem done with uncommitted files in its worktree: nothing collected for them, worktree kept/);
});

test('a warning from prepare is in the start result and in the chat', async () => {
  const { p, notices } = setup({ prepare: () => 'warning: branch hatari/demo-fixes already existed with 2 commits not in main; it is used as it is' });
  const out = await p.start({ spec: write() });
  assert.match(out, /^started demo\nwarning: branch hatari\/demo-fixes already existed with 2 commits/);
  assert.match(notices[0], /^warning: branch hatari\/demo-fixes already existed with 2 commits[^\n]*$/);
});

// ---- agent and counter sources ----
const INTAKE = `pipeline: tk
version: 2
source:
  kind: agent
  agent: {name: fetcher, role: searcher, effort: low}
  prompt: "fetch for goal {{goal}}; taken: {{seen}}"
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: "work {{item.id}}"
    on: {verified: done, failed: escalate}
`;
const fetched = (s: (StepSpawn & { id: string })[]) => s.filter((x) => x.name === 'fetcher');

test('agent source: start spawns one intake agent with {{seen}} and {{goal}} filled; its item starts a step agent and the next fetch follows', async () => {
  const { p, spawned, log } = setup();
  await p.start({ spec: write(INTAKE) });
  assert.equal(fetched(spawned).length, 1);
  assert.deepEqual([spawned[0].task, spawned[0].role, spawned[0].effort, spawned[0].workdir], ['fetch for goal all; taken: none', 'searcher', 'low', 'none']);
  assert.match(p.status('tk'), /fetching the next item/);
  const out = await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one', link: 'http://x/1' } });
  assert.match(out, /^ok: @source item T-1 added/);
  assert.equal(spawned.filter((s) => s.name === 'wa').length, 1);
  assert.equal(spawned.find((s) => s.name === 'wa')?.task, 'work "T-1"');
  assert.equal(fetched(spawned).length, 2, 'a slot is free: the next intake agent starts');
  assert.equal(fetched(spawned)[1].task, 'fetch for goal all; taken: "T-1"');
  assert.ok(spawned[0] && log.some((e) => e.type === 'pipeline_source' && e.agent === spawned[0].id) && log.some((e) => e.type === 'pipeline_source' && !e.agent));
  assert.ok(p.annotation(fetched(spawned)[1].id).includes('"@source"'));
  assert.equal(p.annotation('nobody'), '');
});

test('agent source: a repeated id and a wrong or missing agent are refused, and the intake agent stays bound', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write(INTAKE) });
  const ok = async (id: string, agent: string) => await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent, new_item: { id, title: id } });
  await ok('T-1', spawned[0].id);
  const second = fetched(spawned)[1].id;
  await fails(() => ok('T-1', second), /item "T-1" already exists in pipeline tk.*still waiting/);
  await fails(() => p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: 'ag-99', new_item: { id: 'T-2', title: 'x' } }), /not the intake agent/);
  await fails(() => p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', new_item: { id: 'T-2', title: 'x' } }), /agent is required/);
  assert.match(await ok('T-2', second), /item T-2 added/, 'still bound: another item is taken');
});

test('agent source: exhausted with items in flight ends the pipeline only after they finish; the intake agent is not started again', async () => {
  const { p, spawned, log, stopped } = setup();
  await p.start({ spec: write(INTAKE) });
  await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one' } });
  const out = await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: fetched(spawned)[1].id, exhausted: true });
  assert.match(out, /source is exhausted/);
  assert.equal(fetched(spawned).length, 2, 'no further intake agent');
  assert.ok(stopped.includes(fetched(spawned)[1].id), 'the finished intake agent is stopped');
  assert.match(p.status('tk'), /no more items/);
  assert.ok(!log.some((e) => e.type === 'pipeline_stopped'), 'T-1 is still in flight');
  const done = await p.advance({ pipeline: 'tk', item: 'T-1', verdict: 'verified' });
  assert.match(done, /pipeline tk finished: 1 done/);
  assert.deepEqual(log.filter((e) => e.type === 'pipeline_stopped').map((e) => (e as { reason: string }).reason), ['goal']);
});

test('agent source: restore keeps the intake binding, the taken ids and the exhausted flag; restart notes tell the arbiter to fetch again', async () => {
  const { p, make, log, spawned } = setup();
  await p.start({ spec: write(INTAKE) });
  await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one' } });
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('tk'), p.status('tk'));
  assert.deepEqual(await again.restartNotes((id) => id === fetched(spawned)[1].id), ['[pipeline tk] source: intake agent ag-3 interrupted by a restart; call pipeline_advance("tk","@source", verdict: "partial", agent: "ag-3") to fetch again.']);
  assert.match(await again.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: 'ag-3', exhausted: true }), /exhausted/);
  const third = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) third.restore(e); // log now holds the exhausted event
  assert.match(third.status('tk'), /no more items/);
  await fails(() => third.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: 'ag-3', exhausted: true }), /no intake agent at work: the source is exhausted/);
});

test('agent source: a failing intake agent pauses with ESCALATE, a start failure pauses, and resume fetches again', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write(INTAKE) });
  const out = await p.advance({ pipeline: 'tk', item: '@source', verdict: 'failed', agent: spawned[0].id });
  assert.match(out, /ESCALATE: the intake agent failed/);
  assert.match(p.status('tk'), /\[Paused after the intake agent failed/);
  assert.match(await p.start({ pid: 'tk', resume: true }), /resumed tk/);
  assert.equal(fetched(spawned).length, 2);
});

test('counter source: done 3 with pool 2 starts 2 step agents, then 1 more when one is done, and ends at 3', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write('pipeline: ct\nversion: 2\nsource: {kind: counter, title: "n {{n}}"}\ngoal: {done: 3}\npool: 2\nstart: a\nsteps: {a: {agent: {name: wa, role: coder}, workdir: none, prompt: "work {{item.id}} {{item.title}}", on: {verified: done}}}\n') });
  assert.deepEqual(spawned.map((s) => s.task), ['work "ct-1" "n 1"', 'work "ct-2" "n 2"']);
  await p.advance({ pipeline: 'ct', item: 'ct-1', verdict: 'verified' });
  assert.equal(spawned.length, 3);
  await p.advance({ pipeline: 'ct', item: 'ct-2', verdict: 'verified' });
  assert.equal(spawned.length, 3, 'never past the goal');
  assert.match(await p.advance({ pipeline: 'ct', item: 'ct-3', verdict: 'verified' }), /pipeline ct finished: 3 done/);
  await fails(() => p.advance({ pipeline: 'ct', item: '@source', verdict: 'partial', agent: 'x' }), /is done|no intake agent/);
});

test('an agent source stops its intake agent when the pipeline is stopped', async () => {
  const { p, spawned, stopped } = setup();
  await p.start({ spec: write(INTAKE) });
  await p.stop('tk');
  assert.ok(stopped.includes(spawned[0].id));
});

// ---- watch steps ----
// Step a, then a watch step w on the status source ci (done: b, failed: a), then b, which sees the ref.
const WATCH = SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: w, failed: escalate}').replace('  b:\n', '  w:\n    kind: watch\n    status_source: ci\n    on: {verified: b, failed: a}\n  b:\n').replace('finish {{item.id}} after {{last_report}}', 'finish {{item.id}} ref {{ref}}');
function watching(extra: Partial<PipelineDeps> = {}) {
  const watched: string[][] = [], checked: string[] = [];
  const s = setup({ checkSource: (src) => { checked.push(src); }, watch: (src, ref, label) => { watched.push([src, ref, label]); }, ...extra });
  return { ...s, watched, checked };
}
const toWatch = async (p: ReturnType<typeof setup>['p'], item = 'i1', ref = 'CI-1') => await p.advance({ pipeline: 'demo', item, verdict: 'verified', ref });

test('watch: start refuses a status source that cannot be used here, with the step and the reason, and starts nothing', async () => {
  const { p, log, spawned } = watching({ checkSource: () => { throw new Error('runner source ci is not approved'); } });
  await fails(() => p.start({ spec: write(WATCH) }), /step "w" waits on status source "ci", which cannot be used here: runner source ci is not approved/);
  const off = watching({ checkSource: () => { throw new Error('runner source ci is not enabled for this workspace'); } });
  await fails(() => off.p.start({ spec: write(WATCH) }), /which cannot be used here: runner source ci is not enabled for this workspace/);
  const none = setup(); // a workspace without status sources
  await fails(() => none.p.start({ spec: write(WATCH) }), /which cannot be used here: this workspace has no status sources/);
  assert.deepEqual([log, spawned, off.log, off.spawned, none.log, none.spawned].map((x) => x.length), [0, 0, 0, 0, 0, 0]);
});

test('watch: an auto-reload that adds a watch step is refused when its status source cannot be used, and applies once it can', async () => {
  let ok = true;
  const { p, log, clock } = watching({ checkSource: () => { if (!ok) throw new Error('runner source ci is not approved'); } });
  const file = write();
  await p.start({ spec: file });
  writeFileSync(file, WATCH);
  ok = false;
  const before = log.length;
  await clock.advance(5001);
  assert.equal(log.length, before, 'the refusal logs nothing');
  assert.match(p.status('demo'), /file changed but is invalid, running the old snapshot: step "w" waits on status source "ci", which cannot be used here/);
  ok = true;
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  assert.equal((log.find((e) => e.type === 'pipeline_reloaded') as { reason?: string }).reason, 'auto');
  assert.doesNotMatch(p.status('demo'), /file changed/, 'applied: the drift note goes');
});

test('watch: entering a watch step starts no agent, watches the ref and binds it to the item', async () => {
  const { p, log, spawned, watched, checked } = watching();
  await p.start({ spec: write(WATCH) });
  assert.deepEqual(checked, ['ci']);
  const n = spawned.length;
  assert.match(await toWatch(p), /^ok: i1 a -> w\nNo reply/); // no agent in the result
  assert.equal(spawned.length, n, 'a watch step spawns nothing');
  assert.deepEqual(watched, [['ci', 'CI-1', 'One']]);
  const ev = log.at(-1) as { type: string; to: string; ref?: string; agent?: string };
  assert.deepEqual([ev.type, ev.to, ev.ref, ev.agent], ['pipeline_moved', 'w', 'CI-1', undefined]);
  assert.match(p.status('demo'), /\| i1 \| w \| 1\/2 \| running/);
});

test('watch: the external id is watched as a row under its item, and the panel is told after every logged move', async () => {
  const parents: string[] = []; let changed = 0;
  const { p } = watching({ watch: (_s, _r, _l, parent) => { parents.push(parent); }, changed: () => { changed++; } });
  await p.start({ spec: write(WATCH) });
  const n = changed;
  assert.ok(n > 0, 'start logs events');
  await toWatch(p);
  assert.deepEqual(parents, ['@pipelines:demo/i1']);
  assert.equal(changed, n + 1);
  assert.deepEqual(p.views().flatMap((v) => v.data.items).filter((i) => i.id === 'i1').map((i) => [i.step, i.state, i.run]), [['Waiting on ci', 'running', { source: 'ci', ref: 'CI-1' }]]);
});

test('watch: no ref, or a status source that refuses it, changes nothing', async () => {
  const refuse = { on: false };
  const { p, log, spawned, watched } = watching({ watch: () => { if (refuse.on) throw new Error('runner source ci is not enabled for this workspace'); } });
  await p.start({ spec: write(WATCH) });
  const [l, n] = [log.length, spawned.length];
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /step w waits on an external status: pass ref/);
  refuse.on = true;
  await fails(() => toWatch(p), /step w: status source ci refused "CI-1": runner source ci is not enabled for this workspace/);
  assert.deepEqual([log.length, spawned.length, watched.length], [l, n, 0]);
  assert.match(p.status('demo'), /\| i1 \| a \| 1\/2 \| running/); // still at step a
});

test('watch: one external id is waited on by one item only', async () => {
  const { p, watched } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p, 'i1', 'CI-1');
  await fails(() => toWatch(p, 'i2', 'CI-1'), /ref "CI-1" belongs to item i1 of pipeline demo; pass ref_reuse: true/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', ref: 'CI-1', ref_reuse: true }), /ref "CI-1" is already waited on by item "i1" of pipeline demo \(status source ci\)/);
  assert.match(await toWatch(p, 'i2', 'CI-2'), /^ok: i2 a -> w/);
  assert.deepEqual(watched.map((w) => w[1]), ['CI-1', 'CI-2']);
});

test('watch: leaving a watch step by resolve adds the cancel_runner hint when its status source can cancel, and cancels nothing', async () => {
  // skip, then finish the skipped item: the run is still named
  const sk = watching({ canCancel: () => true });
  await sk.p.start({ spec: write(WATCH) });
  await toWatch(sk.p);
  await sk.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', ref: 'CI-1' });
  await sk.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip', note: 'x' });
  assert.match(await sk.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'done elsewhere', collect: false }), /cancel_runner/, 'the skipped item is finished by hand');
  const hint = 'external run CI-1 may still run: cancel_runner with source "ci" and the runnerId of item "CI-1" from runners_status';
  for (const resolve of ['skip', 'done'] as const) {
    const { p } = watching({ canCancel: (s) => s === 'ci' });
    await p.start({ spec: write(WATCH) });
    await toWatch(p);
    await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', ref: 'CI-1' }); // no transition: the item escalates at the watch step
    assert.ok((await p.advance({ pipeline: 'demo', item: 'i1', resolve, note: 'no longer needed', collect: resolve === 'done' ? false : undefined })).includes(hint), resolve);
  }
  const no = watching({ canCancel: () => false });
  await no.p.start({ spec: write(WATCH) });
  await toWatch(no.p);
  await no.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', ref: 'CI-1' });
  assert.doesNotMatch(await no.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip', note: 'x' }), /cancel_runner/, 'a source without cancel: no hint');
  const normal = watching({ canCancel: () => true });
  await normal.p.start({ spec: write(WATCH) });
  await toWatch(normal.p);
  assert.doesNotMatch(await normal.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-1' }), /cancel_runner/, 'a verdict means the run ended: no hint');
});

test('watch: a retry of an escalated item at a watch step watches the same run again: no cancel hint', async () => {
  const { p } = watching({ canCancel: () => true });
  await p.start({ spec: write(WATCH.replace(', {id: i2, title: Two}, {id: i3, title: Three}', '')) });
  await toWatch(p);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', ref: 'CI-1' }); // escalates at the watch step
  assert.doesNotMatch(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /cancel_runner/);
});

test('watch: a rerun queued while the pool is full keeps its ref and watches it when the slot frees', async () => {
  const { p, watched } = watching();
  await p.start({ spec: write(WATCH.replace('pool: 2', 'pool: 1')) });
  await toWatch(p); // i1 waits on CI-1
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', ref: 'CI-1' }); // escalated at the watch step
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip', note: 'x' }); // i2 takes the slot
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry', ref: 'CI-1' }), /previous run of item i1/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry', ref: 'CI-2' }), /pool is full/);
  const n = watched.length;
  await toWatch(p, 'i2', 'CI-9');
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', ref: 'CI-9' });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // done: the slot frees and the rerun starts
  assert.ok(watched.some((w) => w[1] === 'CI-2'), 'the new ref is watched');
  assert.doesNotMatch(p.status('demo'), /pass ref/);
});

test('watch: a status change gives the exact call with the suggested verdict, and the server advances nothing itself', async () => {
  const { p, log, spawned } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  const [l, n, status] = [log.length, spawned.length, p.status('demo')];
  const verdict = async (to: string, id = 'CI-1', source = 'ci') => await p.externalLine({ source, id, to });
  const line = async (to: string, id = 'CI-1', source = 'ci') => { const r = await verdict(to, id, source); assert.ok(typeof r === 'object', `${to} wakes the arbiter`); return r.line; };
  assert.equal(await line('done'), '[pipeline demo] "i1" step w: external status of "CI-1" is "done". Suggested verdict verified (done is verified, failed or stopped is failed): check the details above, then confirm with pipeline_advance(pipeline: "demo", item: "i1", verdict: "verified", ref: "CI-1").');
  assert.match(await line('failed'), /Suggested verdict failed .*verdict: "failed", ref: "CI-1"\)\.$/);
  assert.match(await line('stopped'), /Suggested verdict failed/);
  assert.match(await line('running'), /is "running", not final: make no call yet\.$/);
  assert.match(await line('waiting'), /not final/);
  assert.equal(await verdict('done', 'CI-9'), false, 'an id nobody waits on: not pipeline work, the change still reaches the arbiter');
  assert.equal(await verdict('done', 'CI-1', 'other'), false, 'the same id of another status source');
  assert.deepEqual([log.length, spawned.length, p.status('demo')], [l, n, status], 'nothing moved by itself');
  assert.equal(p.watching('ci', 'CI-1'), true);
  assert.equal(p.watching('ci', 'CI-2'), false);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-1' });
  assert.equal(await verdict('done'), false, 'after the arbiter moved the item the id is pipeline work no more');
  assert.equal(p.watching('ci', 'CI-1'), false);
});

// Step w with arbiter: false: the pipeline owns the id while the item waits.
const WATCH_FALSE = WATCH.replace('  w:\n', '  w:\n    arbiter: false\n');

test('watch (arbiter: false): a non-final status and a clean final are quiet verdicts, and the clean final moves the item itself', async () => {
  const { p, log } = watching();
  await p.start({ spec: write(WATCH_FALSE) });
  await toWatch(p);
  assert.equal(await p.externalLine({ source: 'ci', id: 'CI-1', to: 'running' }), true, 'not final: no news, no wake');
  assert.equal(await p.externalLine({ source: 'ci', id: 'CI-9', to: 'done' }), false, 'an id nobody waits on still says not-mine');
  const n = log.length;
  assert.equal(await p.externalLine({ source: 'ci', id: 'CI-1', to: 'done' }), true, 'final and clean: the server applied the move, no wake');
  const adv = log.find((e) => e.type === 'pipeline_advanced') as Extract<PipelineEvent, { type: 'pipeline_advanced' }>;
  assert.deepEqual([adv.item, adv.step, adv.to, adv.source, adv.agent], ['i1', 'w', 'b', 'auto', undefined]); // a watch step has no agent
  assert.match(p.status('demo'), /\| i1 \| b \|/);
  assert.ok(log.length > n, 'the auto-move logged its events');
  // a clean move to done that ends the pipeline is quiet too: the finish is a chat line, no arbiter turn
  const fin = watching();
  await fin.p.start({ spec: write(WATCH_FALSE.replace(', {id: i2, title: Two}, {id: i3, title: Three}', '').replace('on: {verified: b, failed: a}', 'on: {verified: done, failed: a}')) });
  await toWatch(fin.p);
  assert.equal(await fin.p.externalLine({ source: 'ci', id: 'CI-1', to: 'done' }), true, 'the move that ends the pipeline wakes nobody');
  assert.match(fin.p.status('demo'), /^demo \[done\]/);
  assert.ok(fin.log.some((e) => e.type === 'pipeline_advanced' && (e as Extract<PipelineEvent, { type: 'pipeline_advanced' }>).source === 'auto'));
});

test('watch (arbiter: false): a dirty move wakes the arbiter instead: a dry run that escalates, a throw after the move, a paused pipeline', async () => {
  // every verdict of the watch step escalates: the dry run is dirty, nothing moves
  const esc = watching();
  await esc.p.start({ spec: write(WATCH_FALSE.replace('on: {verified: b, failed: a}', 'on: {}')) });
  await toWatch(esc.p);
  const r1 = await esc.p.externalLine({ source: 'ci', id: 'CI-1', to: 'done' });
  assert.ok(typeof r1 === 'object' && /Suggested verdict verified/.test(r1.line), 'the arbiter judges the dirty case');
  assert.equal(esc.log.some((e) => e.type === 'pipeline_advanced'), false);
  assert.match(esc.p.status('demo'), /\| i1 \| w \|/);
  // the move itself throws after it was logged: the item is safe, the arbiter hears what happened
  const boom = watching({ finish: async () => { throw new Error('kaboom'); } });
  await boom.p.start({ spec: write(WATCH_FALSE.replace('on: {verified: b, failed: a}', 'on: {verified: done, failed: a}')) });
  await toWatch(boom.p);
  const r2 = await boom.p.externalLine({ source: 'ci', id: 'CI-1', to: 'done' });
  assert.ok(typeof r2 === 'object' && /The server moved the item and then: kaboom/.test(r2.line));
  assert.equal(boom.log.some((e) => e.type === 'pipeline_advanced' && (e as Extract<PipelineEvent, { type: 'pipeline_advanced' }>).item === 'i1'), true, 'the move counts even after the throw');
  assert.match(boom.p.status('demo'), /\| i1 \| done \|/);
  // the pipeline is paused when the final status comes: the arbiter judges
  const paused = watching();
  await paused.p.start({ spec: write(WATCH_FALSE) });
  await toWatch(paused.p);
  await paused.p.pause('demo');
  const r3 = await paused.p.externalLine({ source: 'ci', id: 'CI-1', to: 'done' });
  assert.ok(typeof r3 === 'object' && r3.line.includes('external status of "CI-1" is "done"'), 'a move while paused is the arbiter\'s');
  assert.match(paused.p.status('demo'), /\| i1 \| b \|/);
});

test('watch (arbiter: false) after a restart: a final status moves the item itself and leaves no note', async () => {
  const { p, make, log } = watching();
  await p.start({ spec: write(WATCH_FALSE) });
  await toWatch(p);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.deepEqual(await again.restartNotes(() => false, () => 'done'), []); // quiet: no empty note either
  assert.match(again.status('demo'), /\| i1 \| b \|/);
  assert.equal(log.some((e) => e.type === 'pipeline_advanced' && (e as Extract<PipelineEvent, { type: 'pipeline_advanced' }>).source === 'auto'), true);
});

test('watch: the move out needs the ref of the item; the verdict maps through on, and the next agent sees the ref', async () => {
  const { p, spawned } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /ref is required: item i1 waits on external id "CI-1" \(step w\)/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-2' }), /ref "CI-2" is not bound to item i1 \(bound: "CI-1"\)/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-1' }), /^ok: i1 w -> b, agent ag-/);
  assert.equal(spawned.at(-1)!.task, 'finish "i1" ref CI-1');
  await toWatch(p, 'i2', 'CI-2');
  assert.match(await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed', ref: 'CI-2' }), /^ok: i2 w -> a, agent ag-/); // failed goes back to step a
  assert.match(p.status('demo'), /\| i2 \| a \| 2\/2 \| retrying/);
});

test('watch: retry is refused at a watch step (no agent to run again)', async () => {
  const { p } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', retry: true }), /step w is not an agent step/);
});

test('watch: after a restart an item whose external status became final gets the suggested-verdict line; an unfinished one gets none', async () => {
  const { p, make, log } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  const ext = (state?: string) => (_s: string, _r: string) => state;
  const want = await again.externalLine({ source: 'ci', id: 'CI-1', to: 'done' }); // the arbiter-routed step still gets its suggested-verdict note
  assert.ok(typeof want === 'object');
  assert.deepEqual(await again.restartNotes(() => false, ext('done')), [want.line]);
  assert.match((await again.restartNotes(() => false, ext('failed')))[0], /Suggested verdict failed/);
  assert.deepEqual(await again.restartNotes(() => false, ext('running')), []);
  assert.deepEqual(await again.restartNotes(() => false, ext(undefined)), []);
  assert.deepEqual(await again.restartNotes(() => false), []);
  // the agent of i2 (step a) is still reported as interrupted; the watching item is not
  assert.equal((await again.restartNotes((id) => id === 'ag-2', ext('running'))).length, 1);
});

test('watch: a pipeline without watch steps never touches a status source', async () => {
  const { p, watched, checked } = watching();
  await p.start({ spec: write() });
  for (const item of ['i1', 'i2', 'i1', 'i2', 'i3', 'i3']) await p.advance({ pipeline: 'demo', item, verdict: 'verified' });
  assert.match(p.status('demo'), /\[done\]/);
  assert.deepEqual([watched, checked], [[], []]);
  assert.equal(p.watching('ci', 'CI-1'), false);
});

test('a repeated item id from the intake agent is refused again after a restore', async () => {
  const { p, make, log, spawned } = setup();
  await p.start({ spec: write(INTAKE) });
  await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one' } });
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  const intakeId = fetched(spawned)[1].id, n = log.length;
  await fails(() => again.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: intakeId, new_item: { id: 'T-1', title: 'again' } }), /item "T-1" already exists in pipeline tk/);
  assert.equal(log.length, n);
  assert.match(await again.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: intakeId, new_item: { id: 'T-2', title: 'two' } }), /item T-2 added/);
});

test('watch: a stopped pipeline no longer holds its ref or counts as watching', async () => {
  const { p } = watching();
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  await p.stop('demo');
  assert.equal(p.watching('ci', 'CI-1'), false);
  assert.match(await p.start({ spec: write(WATCH) }), /^started demo-2/);
  assert.match(await p.advance({ pipeline: 'demo-2', item: 'i1', verdict: 'verified', ref: 'CI-1' }), /^ok: i1 a -> w/);
});

test('auto-reload is refused when a step that holds an item changes between agent and watch', async () => {
  const { p, log, clock } = watching();
  const file = write(WATCH);
  await p.start({ spec: file });
  await toWatch(p); // i1 sits in the watch step w
  writeFileSync(file, WATCH.replace('  w:\n    kind: watch\n    status_source: ci\n', '  w:\n    agent: {name: ww, role: coder}\n    prompt: again\n'));
  const n = log.length;
  await clock.advance(5001);
  assert.equal(log.length, n, 'the refusal logs nothing');
  assert.match(p.status('demo'), /file changed but is invalid, running the old snapshot: cannot reload: step w holds item i1 and the file changes it from watch to agent/);
});

test('a placeholder named like an Object property stays as written in step and intake prompts', async () => {
  const a = setup();
  await a.p.start({ spec: write(SPEC.replace('reports {{reports_dir}}', 'x {{constructor}} y')) });
  assert.match(a.spawned[0].task, / x \{\{constructor\}\} y /);
  const b = setup();
  await b.p.start({ spec: write(INTAKE.replace('fetch for goal {{goal}}', '{{constructor}}')) });
  assert.match(b.spawned[0].task, /^\{\{constructor\}\};/);
});

test('agent source: the spend of the running intake agent is logged with the stop, and its report can end the pipeline on the budget', async () => {
  const s = setup();
  await s.p.start({ spec: write(INTAKE) });
  await s.p.stop('tk');
  assert.equal((s.log.find((e) => e.type === 'pipeline_stopped') as { costUsd?: number }).costUsd, 3);
  const b = setup();
  await b.p.start({ spec: write(INTAKE.replace('pool: 2', 'pool: 2\nbudget_usd: 2')) });
  const out = await b.p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: 'ag-1', new_item: { id: 'T-1', title: 'one' } });
  assert.match(out, /ESCALATE: budget \$2.00 reached/);
  assert.match(b.p.status('tk'), /\[Paused at budget/);
});

test('a list file with text that is no JSON names the line, blank lines counted', async () => {
  const list = join(tmp(), 'items.jsonl');
  writeFileSync(list, '{"id":"f1","title":"First"}\n\n{"id":"f2",\n');
  await fails(() => setup().p.start({ spec: write(SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`)) }), /items\.jsonl line 3: not valid JSON/);
  writeFileSync(list, '{"id":"f1","title":"First"}\n\n{"id":"f2"}\n');
  await fails(() => setup().p.start({ spec: write(SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`)) }), /items\.jsonl line 3: title/);
});

test('chat: an auto-reload that pauses the pipeline on a failed spawn, or ends it because the goal was lowered, says so in one line', async () => {
  let fail = false, n = 0;
  const { p, notices, clock } = setup({ spawn: async () => { if (fail) throw new Error('no worktree'); return `y${++n}`; } });
  const file = write(SPEC.replace('pool: 2', 'pool: 1'));
  await p.start({ spec: file });
  writeFileSync(file, SPEC.replace('pool: 2', 'pool: 3'));
  fail = true;
  await clock.advance(5001);
  assert.deepEqual(notices, ['ESCALATE: Paused after a failed start: could not start item i2: no worktree']);
  fail = false;
  await p.start({ pid: 'demo', resume: true });
  writeFileSync(file, SPEC.replace('goal: {done: all}', 'goal: {done: 1}'));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(notices.length, 1, 'plain moves and a resume say nothing');
  await clock.advance(5001);
  assert.match(notices.at(-1) ?? '', /^pipeline demo finished: 1 done, 0 skipped, \d escalated$/);
});

test('the arbiter rule forbids text after pipeline_advance and a plain result ends with the quiet line', async () => {
  const { PIPELINE_RULES, QUIET } = await import('../../src/pipeline/pipeline-wiring.ts');
  assert.match(PIPELINE_RULES, /After a pipeline_advance call write NO text to the user/);
  const { p } = setup();
  await p.start({ spec: write() });
  assert.ok((await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' })).endsWith(QUIET));
});

test('agent source: a plain intake result ends with the quiet line', async () => {
  const { QUIET } = await import('../../src/pipeline/pipeline-wiring.ts');
  const { p, spawned } = setup();
  await p.start({ spec: write(INTAKE) });
  const out = await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one' } });
  assert.ok(out.endsWith(QUIET));
});

// ---- Agent reuse ----
const REUSE = (reuse = 'true', goal = 'all') => `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}, {id: i4, title: Four}]}
goal: {done: ${goal}}
pool: 2
start: a
steps:
  a:
    agent: {name: wa, role: coder, reuse: ${reuse}}
    workdir: none
    prompt: "work {{item.id}} {{last_report}}"
    on: {verified: b, failed: a}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: finish {{item.id}}
    on: {verified: done}
`;
async function reuseSetup(spec = REUSE(), over: Partial<PipelineDeps> = {}) {
  const sent: { id: string; text: string }[] = [], info: Record<string, { idle: boolean; tokens: number; costUsd: number; model?: string; effort?: string; cwd: string }> = {};
  const s = setup({
    agentInfo: (id) => (info[id] ??= { idle: true, tokens: 1000, costUsd: 0, model: 'haiku', cwd: '/empty' }),
    send: async (id, text) => { sent.push({ id, text }); },
    ...over,
  });
  await s.p.start({ spec: write(spec) });
  const moves = () => s.log.filter((e) => e.type === 'pipeline_moved') as Extract<PipelineEvent, { type: 'pipeline_moved' }>[];
  const released = () => s.log.filter((e) => e.type === 'pipeline_agent_released') as Extract<PipelineEvent, { type: 'pipeline_agent_released' }>[];
  const bound = (item: string) => (s.log.find((e) => e.type === 'pipeline_item_added' && e.item.id === item) as { agent?: string }).agent;
  return { ...s, sent, info, moves, released, bound };
}

// An item goes through a and b (the pool slot frees at the end of b, so the next item starts then).
const through = async (p: { advance(a: { pipeline: string; item: string; verdict: 'verified' }): Promise<string> }, item: string) => { await p.advance({ pipeline: 'demo', item, verdict: 'verified' }); await p.advance({ pipeline: 'demo', item, verdict: 'verified' }); };

test('reuse: the agent that ended its step is parked, the next item takes it with a header and no new spawn', async () => {
  const { p, spawned, stopped, sent, moves, bound } = await reuseSetup();
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', report: '/r' });
  assert.equal(moves()[0].parked, true);
  assert.deepEqual([stopped, spawned.map((s) => s.id)], [[], ['ag-1', 'ag-2', 'ag-3']], 'parked, not stopped; only the step b agent started');
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(bound('i3'), 'ag-1', 'i3 took the parked agent');
  assert.deepEqual(spawned.map((s) => s.id), ['ag-1', 'ag-2', 'ag-3'], 'no spawn for the reused agent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'ag-1');
  assert.doesNotMatch(sent[0].text, /Work only in/);
  assert.match(sent[0].text, /do not read or change its files/);
  assert.match(sent[0].text, /^New item\. The previous item is closed.*Use \/empty as the working directory for repository changes; paths and scripts named in the task or system prompt stay allowed, including the places they write their output\.\n\nwork "i3" $/s);
});

test('reuse: cost of a reused agent is booked as the part not booked before', async () => {
  const { p, costs, moves } = await reuseSetup();
  costs['ag-1'] = 3; costs['ag-3'] = 0;
  await through(p, 'i1'); // ag-1 parked at 3, then serves i3
  costs['ag-1'] = 5;
  await p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified' });
  assert.deepEqual(moves().filter((m) => m.from === 'a' && m.agent !== undefined).map((m) => [m.item, m.costUsd]), [['i1', 3], ['i3', 2]]);
  assert.match(p.status('demo'), /· \$5\.00/);
});

test('reuse: the items limit rotates the agent out (stopped, released as rotated)', async () => {
  const { p, stopped, released, bound } = await reuseSetup(REUSE('{items: 2}'));
  await through(p, 'i1'); // ag-1 served i1, parked, serves i3
  assert.equal(bound('i3'), 'ag-1');
  await p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified' }); // served 2: rotated
  assert.ok(stopped.includes('ag-1'));
  assert.deepEqual(released().map((r) => [r.agent, r.reason]), [['ag-1', 'rotated']]);
  await p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified' });
  assert.notEqual(bound('i4'), 'ag-1');
});

test('reuse: a parked agent with another effort, or a failed send, gives a new agent', async () => {
  const m = await reuseSetup(REUSE().replace('agent: {name: wa, role: coder, reuse: true}', 'agent: {name: wa, role: coder, effort: low, reuse: true}'));
  await through(m.p, 'i1');
  assert.notEqual(m.bound('i3'), 'ag-1', 'another effort: not reused');
  assert.equal(m.sent.length, 0);
  const t = await reuseSetup(REUSE(), { send: async () => { throw new Error('gone'); } });
  await through(t.p, 'i1');
  assert.notEqual(t.bound('i3'), 'ag-1');
  assert.deepEqual(t.released().map((r) => [r.agent, r.reason]), [['ag-1', 'rotated']]);
  assert.ok(t.stopped.includes('ag-1'));
});

test('reuse: parked agents are released when the user stops the pipeline (a pause keeps them) and when the goal ends it', async () => {
  const s = await reuseSetup();
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await s.p.stop('demo', true);
  assert.equal(s.stopped.length, 0, 'pause keeps them');
  await s.p.stop('demo');
  assert.deepEqual(s.released().map((r) => [r.agent, r.reason]), [['ag-1', 'ended']]);
  assert.ok(s.stopped.includes('ag-1'));
  const g = await reuseSetup(REUSE('true', '2'));
  await through(g.p, 'i1');
  await through(g.p, 'i2');
  assert.match(g.p.status('demo'), /\[done\]/);
  assert.deepEqual(g.released().map((r) => r.reason), ['ended', 'ended']);
  assert.ok(g.stopped.includes('ag-1') && g.stopped.includes('ag-2'));
});

test('reuse: with workdir item a parked agent only returns to the same item, and its item ending releases it', async () => {
  const spec = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
start: code
steps:
  code:
    agent: {name: code, role: coder, reuse: true}
    prompt: "code {{item.id}}"
    on: {verified: review}
  review:
    agent: {name: review, role: reviewer}
    prompt: "review {{item.id}}"
    on: {verified: done, failed: code}
`;
  const t = await reuseSetup(spec);
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // code agent ag-1 parks for i1
  await t.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // ag-2 parks for i2
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // back to code: i1 gets ag-1 again, not ag-2
  assert.equal(t.moves().at(-1)?.agent, 'ag-1');
  assert.deepEqual(t.sent.map((x) => x.id), ['ag-1']);
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // code ends again: ag-1 parked
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // review done: i1's worktree goes, so ag-1 goes
  assert.deepEqual(t.released().map((r) => [r.agent, r.reason]), [['ag-1', 'item']]);
  assert.ok(t.stopped.includes('ag-1'));
  assert.ok(!t.stopped.includes('ag-2'), 'the agent parked for i2 stays');
});

test('reuse: the arbiter rule says parked agents belong to the server', async () => {
  const { PIPELINE_RULES } = await import('../../src/pipeline/pipeline-wiring.ts');
  assert.match(PIPELINE_RULES, /never send_to_agent to an agent that waits in a pipeline pool/);
});

test('reuse: a step that runs again after it failed gets a fresh agent, not a parked one', async () => {
  const { p, spawned, sent, moves } = await reuseSetup();
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // ag-1 parks
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' }); // failed -> a again
  const m = moves().at(-1)!;
  assert.deepEqual([m.item, m.to, m.agent, sent.length], ['i2', 'a', 'ag-4', 0]);
  assert.equal(spawned.at(-1)?.id, 'ag-4');
  assert.equal(p.parked('ag-1'), true, 'ag-1 stays in the pool');
});

test('reuse: a move to escalate does not park the agent', async () => {
  const { p, stopped, moves, released } = await reuseSetup();
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // no transition: escalate
  assert.deepEqual([moves()[0].to, moves()[0].parked, stopped, released().length], ['escalate', undefined, ['ag-1'], 0]);
  assert.equal(p.parked('ag-1'), false);
});

test('reuse: an agent the user stopped or deleted leaves the pool at once', async () => {
  const gone = new Set<string>();
  const { p, released, stopped, bound, spawned } = await reuseSetup(REUSE(), { agentInfo: (id) => (gone.has(id) ? undefined : { idle: true, tokens: 1, costUsd: 0, model: 'haiku', cwd: '/empty' }) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(p.parked('ag-1'), true);
  gone.add('ag-1');
  await p.sweep();
  assert.equal(p.parked('ag-1'), false);
  assert.deepEqual(released().map((r) => [r.agent, r.reason]), [['ag-1', 'rotated']]);
  assert.ok(!stopped.includes('ag-1'), 'already stopped: not stopped again');
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.notEqual(bound('i3'), 'ag-1');
  assert.equal(spawned.filter((s) => s.name === 'wa').length, 3);
});

test('reuse: managed() is false on the first item, true once parked and on a later item', async () => {
  const { p } = await reuseSetup();
  assert.equal(p.managed('ag-1'), false, 'working its first item');
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(p.managed('ag-1'), true, 'parked');
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i3 takes ag-1
  assert.equal(p.parked('ag-1'), false);
  assert.equal(p.managed('ag-1'), true, 'a later item');
  assert.equal(p.managed('ag-2'), false);
});

test('reuse: tokens limit uses the agent info the server gives', async () => {
  const { p, released } = await reuseSetup(REUSE('{tokens: 2000}'), { agentInfo: () => ({ idle: true, tokens: 2500, costUsd: 0, model: 'haiku', cwd: '/e' }) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(released().map((r) => r.reason), ['rotated']);
});

// A log in which every start is used (goal 3 allows 24) and one agent waits in the pool of step a: i1 is at b, two pool slots are free.
const CAPPED = REUSE().replace('pool: 2', 'pool: 3').replace('goal: {done: all}', 'goal: {done: 3}').replace('{id: i4, title: Four}', '{id: i4, title: Four}, {id: i5, title: Five}');
function capped(over: Partial<PipelineDeps> = {}) {
  const t = setup({ agentInfo: () => ({ idle: true, tokens: 1, costUsd: 0, model: 'haiku', cwd: '/empty' }), send: async () => {}, ...over });
  const p = t.p, at = 1;
  const released = () => t.log.filter((e) => e.type === 'pipeline_agent_released') as Extract<PipelineEvent, { type: 'pipeline_agent_released' }>[];
  const moved = (agent: string, extra: object): PipelineEvent => ({ type: 'pipeline_moved', pid: 'demo', item: 'i1', from: 'a', to: 'a', verdict: 'retry', attempt: 1, agent, at, ...extra } as PipelineEvent);
  const evs: PipelineEvent[] = [{ type: 'pipeline_started', pid: 'demo', name: 'demo', spec: parse(CAPPED), at }, { type: 'pipeline_item_added', pid: 'demo', item: { id: 'i1', title: 'One' }, branch: 'hatari/one', agent: 'r0', at }];
  for (let n = 1; n <= 22; n++) evs.push(moved(`r${n}`, { retry: true }));
  evs.push(moved('ab', { to: 'b', verdict: 'verified', parked: true }), { type: 'pipeline_stopped', pid: 'demo', reason: 'paused', at });
  for (const e of evs) p.restore(e);
  return { ...t, p, released };
}

test('reuse: one parked agent serves one item of a refill; the second item meets the spawn cap', async () => {
  const t = capped();
  const out = await t.p.start({ pid: 'demo', resume: true });
  const items = t.log.filter((e) => e.type === 'pipeline_item_added') as { item: { id: string }; agent?: string }[];
  assert.deepEqual(items.map((e) => [e.item.id, e.agent]), [['i2', 'r22']], 'only the first new item took the parked agent');
  assert.match(out, /ESCALATE: Paused at spawn cap reached: 24 step agents started, limit 24/);
  assert.equal(t.spawned.length, 0);
});

test('reuse: when the message to the parked agent fails, the fallback start meets the caps again', async () => {
  const t = capped({ send: async () => { throw new Error('gone'); } });
  const out = await t.p.start({ pid: 'demo', resume: true });
  assert.match(out, /ESCALATE: Paused after a failed start: could not start item i2: spawn cap reached/);
  assert.equal(t.spawned.length, 0);
  assert.ok(t.released().some((r) => r.agent === 'r22' && r.reason === 'rotated'));
});

test('reuse: sweep only logs the release of stopped parked agents: no stop call, no duplicate event, also after a restore', async () => {
  const gone = new Set<string>();
  const t = setup({ agentInfo: (id) => (gone.has(id) ? undefined : { idle: true, tokens: 1, costUsd: 0, model: 'haiku', cwd: '/e' }), send: async () => {} });
  const p = t.p, at = 1;
  const evs: PipelineEvent[] = [{ type: 'pipeline_started', pid: 'w', name: 'w', spec: parse(REUSE().replace('pipeline: demo', 'pipeline: w')), at },
    { type: 'pipeline_item_added', pid: 'w', item: { id: 'i1', title: 'One' }, branch: 'hatari/one', agent: 'x1', at }, { type: 'pipeline_item_added', pid: 'w', item: { id: 'i2', title: 'Two' }, branch: 'hatari/two', agent: 'x2', at },
    { type: 'pipeline_moved', pid: 'w', item: 'i1', from: 'a', to: 'b', verdict: 'verified', attempt: 1, agent: 'x3', parked: true, at }, { type: 'pipeline_moved', pid: 'w', item: 'i2', from: 'a', to: 'b', verdict: 'verified', attempt: 1, agent: 'x4', parked: true, at }];
  for (const e of evs) p.restore(e);
  const before = t.log.length, stoppedBefore = t.stopped.length;
  gone.add('x1'); gone.add('x2');
  await p.sweep(); await p.sweep();
  const rel = t.log.slice(before).filter((e) => e.type === 'pipeline_agent_released') as { agent: string; reason: string }[];
  assert.deepEqual(rel.map((r) => [r.agent, r.reason]), [['x1', 'rotated'], ['x2', 'rotated']]);
  assert.equal(t.stopped.length, stoppedBefore, 'the agents are already stopped: nothing is stopped again');
  assert.equal(p.parked('x1') || p.parked('x2'), false);
});

// ---- Items by id ----
const FILE_SPEC = (list: string) => SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`).replace('pool: 2', 'pool: 3').replace('failed: escalate', 'failed: skip');
const itemsFile = (ids: string[]) => { const f = join(tmp(), 'items.jsonl'); writeFileSync(f, ids.map((id) => JSON.stringify({ id, title: id.toUpperCase() })).join('\n') + '\n'); return f; };
const added = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_item_added').map((e) => (e as { item: { id: string } }).item.id);

test('items by id: a line re-added before the old cursor is launched once on the auto-reload; started, done and skipped ids never again', async () => {
  const t = setup(), list = itemsFile(['i1', 'i2', 'i3']);
  await t.p.start({ spec: write(FILE_SPEC(list)) });
  assert.deepEqual(added(t.log), ['i1', 'i2', 'i3']);
  await t.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' }); // skipped: its slot frees, the list has nothing left
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // done
  writeFileSync(list, ['i1', 'i2-r2', 'i2', 'i3', 'i4'].map((id) => JSON.stringify({ id, title: id.toUpperCase() })).join('\n') + '\n'); // only the items file changed
  await t.clock.advance(5001);
  assert.deepEqual(added(t.log), ['i1', 'i2', 'i3', 'i2-r2', 'i4'], 'both new ids, once, in file order');
  assert.equal(t.log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  await t.clock.advance(5001);
  assert.deepEqual(added(t.log), ['i1', 'i2', 'i3', 'i2-r2', 'i4'], 'an unchanged file adds nothing');
});

test('items by id: a persisted state with the old position cursor resumes from the per-item state', async () => {
  // The log of the position-cursor version: three of three lines started (cursor 3), i2 skipped, paused; the file then gained a line in the middle.
  const t = setup(), at = 1, old = parse(FILE_SPEC('/x').replace(/source: .*\n/, `source: {kind: list, items: [{id: i1, title: I1}, {id: i2, title: I2}, {id: i3, title: I3}]}\n`)), spec = parse(FILE_SPEC('/x').replace(/source: .*\n/, `source: {kind: list, items: [{id: i1, title: I1}, {id: i2-r2, title: R2}, {id: i2, title: I2}, {id: i3, title: I3}]}\n`));
  const evs: PipelineEvent[] = [{ type: 'pipeline_started', pid: 'demo', name: 'demo', spec: old, at },
    ...['i1', 'i2', 'i3'].map((id, k) => ({ type: 'pipeline_item_added', pid: 'demo', item: { id, title: id.toUpperCase() }, branch: `hatari/${id}`, agent: `o${k + 1}`, at }) as PipelineEvent),
    { type: 'pipeline_moved', pid: 'demo', item: 'i2', from: 'a', to: 'skip', verdict: 'failed', attempt: 1, at },
    { type: 'pipeline_reloaded', pid: 'demo', spec, at }, { type: 'pipeline_stopped', pid: 'demo', reason: 'paused', at }];
  for (const e of evs) t.p.restore(e);
  await t.p.start({ pid: 'demo', resume: true });
  assert.deepEqual(added(t.log), ['i2-r2'], 'only the not-yet-started id launches; i1, i2 (skipped) and i3 stay');
});

test('items by id: a run restored with the old spec hash (YAML only) is not reloaded while the file matches; a changed YAML applies; an ended run is not checked', async () => {
  const t = setup(), list = itemsFile(['i1', 'i2']), f = write(FILE_SPEC(list)), text = FILE_SPEC(list);
  await t.p.start({ spec: f });
  t.p.restore({ type: 'pipeline_reloaded', pid: 'demo', spec: parse(text), specHash: hashOf(text), at: 1 }); // the old format: the hash of the YAML alone
  await t.clock.advance(5001);
  assert.equal(t.log.filter((e) => e.type === 'pipeline_reloaded').length, 0, 'old-format hash of an unchanged YAML is no drift');
  writeFileSync(f, text + '# edited\n');
  await t.clock.advance(5001);
  assert.equal(t.log.filter((e) => e.type === 'pipeline_reloaded').length, 1, 'a changed YAML is applied');
  await t.p.stop('demo');
  await t.clock.advance(5001);
  assert.doesNotMatch(t.p.status('demo'), /file changed/, 'a stopped pipeline skips the drift check');
});

// ---- Agent reuse at a later step ----
test('reuse: the agent of the last step (verify/report) serves the next item with no new spawn', async () => {
  const spec = REUSE().replace('agent: {name: wa, role: coder, reuse: true}', 'agent: {name: wa, role: coder}').replace('agent: {name: wb, role: coder}', 'agent: {name: wb, role: coder, reuse: true}');
  const { p, spawned, sent, moves, bound } = await reuseSetup(spec);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 enters b: ag-3
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // b ends i1: ag-3 parks, i3 starts at a
  assert.equal(moves().at(-1)?.parked, true);
  const before = spawned.length;
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // i2 enters b
  assert.equal(spawned.length, before, 'no new spawn for the step b agent');
  assert.deepEqual(sent.map((s) => [s.id, /finish "i2"/.test(s.text)]), [['ag-3', true]]);
  assert.equal(bound('i1'), 'ag-1');
});

test('a refused spawn of the first step of an intake item pauses with the exact call, the intake agent keeps its report, and the repeated call works after resume', async () => {
  const { log, notices } = setup();
  let fail = false, n = 0;
  const p = createPipelines({ emit: (_t, e) => log.push(e as PipelineEvent), spawn: async () => { if (fail) throw new Error('workspace cost ceiling reached'); return `s${++n}`; }, async stop() {}, costOf: () => undefined, reportsDir: () => '/r', data: () => '/r', notice: (t) => { notices.push(t); } });
  await p.start({ spec: write('pipeline: src\nversion: 2\nsource: {kind: agent, prompt: fetch}\ngoal: {done: all}\npool: 1\nstart: a\nsteps: {a: {prompt: x}}\n') });
  const call = { pipeline: 'src', item: '@source', verdict: 'verified' as const, new_item: { id: 'n1', title: 'One' }, agent: 's1' };
  fail = true;
  const out = await p.advance(call);
  assert.match(out, /^ESCALATE: Paused after a failed start: could not start the first step of the new item: workspace cost ceiling reached; resume the pipeline, then repeat: pipeline_advance\(\{"pipeline":"src","item":"@source","verdict":"verified","new_item":\{"id":"n1","title":"One"\},"agent":"s1"\}\)$/);
  assert.equal(log.some((e) => e.type === 'pipeline_item_added'), false); // no item, no half state
  assert.equal(log.filter((e) => e.type === 'pipeline_source').length, 1); // the intake agent is still the one that started
  assert.match(notices.at(-1) ?? '', /^ESCALATE: Paused after a failed start: could not start the first step/);
  fail = false;
  assert.match(await p.start({ pid: 'src', resume: true }), /^resumed src/);
  assert.match(await p.advance(call), /^ok: @source/);
  assert.equal(log.filter((e) => e.type === 'pipeline_item_added').length, 1);
});

// ---- Serial step ----
const SERIAL = (n = 4, a = 'max_attempts: 1\n    on: {verified: b}', reuse = 'true', tail = '', head = '') => `pipeline: demo
version: 2
source: {kind: list, items: [${Array.from({ length: n }, (_, i) => `{id: i${i + 1}, title: T${i + 1}}`).join(', ')}]}
goal: {done: ${head || 'all'}}
pool: ${n}
start: a
steps:
  a:
    agent: {name: wa, role: coder, ${reuse === 'none' ? '' : `reuse: ${reuse}, `}serial: true}
    workdir: none
    prompt: "work {{item.id}} attempt {{attempt}}/{{max}} {{last_report}}"
    ${a}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: finish {{item.id}}
    on: {verified: done}
${tail}`;
const stops = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_stopped');
const dispatches = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_dispatched') as Extract<PipelineEvent, { type: 'pipeline_dispatched' }>[];
const lines = (p: { status(pid?: string): string }) => (p.status('demo').match(/\| in line/g) ?? []).length;

test('serial: pool 4 with reuse starts one agent and queues three items', async () => {
  const s = await reuseSetup(SERIAL());
  assert.equal(s.spawned.length, 1);
  assert.equal(s.spawned[0].task, 'work "i1" attempt 1/1 ');
  assert.equal(lines(s.p), 3);
  assert.deepEqual(dispatches(s.log).map((e) => [e.item, e.agent]), [['i1', 'ag-1']]);
});

test('serial: verified parks the agent and the next item goes to it by send, in order, with no spawn', async () => {
  const s = await reuseSetup(SERIAL());
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(s.spawned.map((x) => x.id), ['ag-1', 'ag-2'], 'only the step b agent started');
  assert.deepEqual(s.sent.map((m) => m.id), ['ag-1']);
  assert.match(s.sent[0].text, /work "i2" attempt 1\/1 $/);
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  assert.match(s.sent[1].text, /work "i3"/);
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2', 'i3']);
});

test('serial: the reuse items limit releases the agent and the next item gets one replacement spawn', async () => {
  const s = await reuseSetup(SERIAL(4, 'max_attempts: 1\n    on: {verified: b}', '{items: 2}'));
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  assert.deepEqual(s.released().map((e) => [e.agent, e.reason]), [['ag-1', 'rotated']]);
  assert.ok(s.stopped.includes('ag-1'));
  const next = s.spawned.filter((x) => x.task.startsWith('work "i3"'));
  assert.equal(next.length, 1);
  assert.equal(dispatches(s.log).at(-1)?.agent, next[0].id);
});

const RETRY = SERIAL(4, 'max_attempts: 2\n    on: {verified: b, partial: a}');

test('serial: partial back to the same step starts one fresh agent, the old one stops, the queue waits; verified dispatches the next', async () => {
  const s = await reuseSetup(RETRY);
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', report: '/r' });
  assert.equal(s.spawned.length, 2);
  assert.equal(s.spawned[1].task, 'work "i1" attempt 2/2 /r');
  assert.ok(s.stopped.includes('ag-1'));
  assert.equal(s.moves()[0].parked, undefined, 'the failed agent is not parked');
  assert.deepEqual(s.sent, []);
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1'], 'items 2 to 4 got nothing');
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2']);
  assert.equal(s.sent.length, 1, 'i2 goes to the parked agent');
});

test('serial: a same-step retry whose spawn fails pauses with the call, keeps item 1 on the old agent and dispatches nothing', async () => {
  let fail = false, n = 0;
  const s = await reuseSetup(RETRY, { spawn: async () => { if (fail) throw new Error('boom'); return `ag-${++n}`; } });
  fail = true;
  const out = await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', agent: 'ag-1' });
  assert.match(out, /^ESCALATE: Paused after a failed start: could not start step a for item i1: boom; item i1 stays at step a; resume the pipeline, then repeat: pipeline_advance\(/);
  assert.equal(s.moves().length, 0, 'the move is not logged');
  assert.equal(dispatches(s.log).length, 1);
  fail = false;
  await s.p.start({ pid: 'demo', resume: true });
  assert.equal(dispatches(s.log).length, 1, 'i1 is still bound: nothing dispatched on resume');
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', agent: 'ag-1' }), /^ok: i1 a -> a, agent ag-2/);
});

test('serial: an escalation stops the agent and the step goes on; a pause and resume cycle starts nothing new', async () => {
  const s = await reuseSetup(SERIAL());
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' });
  assert.ok(s.stopped.includes('ag-1'));
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2'], 'the escalated head keeps its slot; the step works item 2');
  const n = s.spawned.length;
  for (let i = 0; i < 3; i++) { await s.p.stop('demo', true); await s.p.start({ pid: 'demo', resume: true }); }
  assert.equal(s.spawned.length, n, 'item 2 holds the step: no settle starts anything');
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-2' }), /^ok: i2 a -> b, agent ag-3/);
});

test('serial: resolve skip dispatches the next in line in the same call; resolve retry puts item 1 back at the head, behind the item at work', async () => {
  const s = await reuseSetup(SERIAL());
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // the escalation dispatched i2
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2']);
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }), /^ok: i1 a -> skip\n/);
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-2' }); // i2 moves on: i3 is dispatched
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2', 'i3']);
  const r = await reuseSetup(SERIAL());
  await r.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' });
  assert.match(await r.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /^i1 is queued at a \(head of the queue\)/); // i2's agent holds the step
  await r.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: 'ag-2' }); // i2 moves on: i1 is dispatched first, not i3
  assert.equal(dispatches(r.log).at(-1)?.item, 'i1');
  assert.equal(lines(r.p), 2);
});

test('serial: retry on a queued item is refused with an agent; without one it answers; a repeat changes nothing', async () => {
  const s = await reuseSetup(SERIAL());
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i2', retry: true, agent: 'ag-1' }), /item i2 is queued at step a and has no agent: call retry without agent/);
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i2', retry: true, verdict: 'verified', agent: undefined }), /^Error: retry runs the step again: pass no verdict$/);
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i2', retry: true, resolve: 'skip', agent: undefined }), /retry runs the step again: pass no verdict/);
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: undefined }), /^Error: item i2 is queued at step a: no agent has worked on it yet$/); // no Allowed suffix for a queued item
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // i2 is dispatched behind the escalated head
  const before = s.log.length, a = await s.p.advance({ pipeline: 'demo', item: 'i3', retry: true, agent: undefined });
  assert.match(a, /^i3 is queued at a/); // i2's agent holds the step
  assert.equal(await s.p.advance({ pipeline: 'demo', item: 'i3', retry: true, agent: undefined }), a);
  assert.equal(s.log.length, before);
});

test('serial: a failed dispatch pauses with the note, one ESCALATE; resume dispatches', async () => {
  let fail = true, n = 0;
  const s = await reuseSetup(SERIAL(2), { spawn: async () => { if (fail) throw new Error('boom'); return `ag-${++n}`; } });
  assert.match(s.p.status('demo'), /\[Paused after a failed start: could not start step a for item i1: boom\]/);
  assert.equal(stops(s.log).length, 1);
  assert.match(s.notices.at(-1) ?? '', /^ESCALATE: Paused after a failed start: could not start step a for item i1: boom$/);
  fail = false;
  assert.match(await s.p.start({ pid: 'demo', resume: true }), /^resumed demo\n?$/);
  assert.deepEqual(dispatches(s.log).map((e) => [e.item, e.agent]), [['i1', 'ag-1']]);
});

test('serial: a spawn cap at dispatch pauses with the cap note and one ESCALATE line', async () => {
  const s = await reuseSetup(SERIAL(10, 'max_attempts: 1\n    on: {partial: a}\n    on_exhausted: skip', 'none', '', '1').replace('pool: 10', 'pool: 1'));
  let out = '';
  for (let i = 1; i <= 8; i++) out = await s.p.advance({ pipeline: 'demo', item: `i${i}`, verdict: 'partial' });
  assert.equal(out.split('\n').filter((l) => l.startsWith('ESCALATE:')).length, 1);
  assert.match(out, /ESCALATE: Paused at spawn cap reached: 8 step agents started, limit 8/);
  assert.equal(stops(s.log).length, 1);
  assert.equal(s.spawned.length, 8);
});

test('serial: a paused pipeline holds its queue: no second pause, the first note stays, nothing is dispatched; resume dispatches', async () => {
  let fail = false, n = 0;
  const s = await reuseSetup(SERIAL(), { spawn: async () => { if (fail) throw new Error('boom'); return `ag-${++n}`; } });
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 at b, i2 dispatched
  await s.p.stop('demo', true); // user pause
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  assert.equal(stops(s.log).length, 1, 'no second pause');
  assert.equal(dispatches(s.log).length, 2, 'no dispatch while paused');
  await s.p.start({ pid: 'demo', resume: true });
  assert.equal(dispatches(s.log).length, 3);
  fail = true; // a failed spawn pauses with its note; the queue then waits
  await s.p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified' });
  const note = s.p.status('demo').match(/\[Paused after a failed start: (.*?)\]/)?.[1], count = stops(s.log).length;
  assert.match(note ?? '', /could not start step b for item i3/);
  fail = false;
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  assert.equal(stops(s.log).length, count);
  assert.equal(s.p.status('demo').match(/\[Paused after a failed start: (.*?)\]/)?.[1], note);
  assert.equal(dispatches(s.log).length, 3);
  await s.p.start({ pid: 'demo', resume: true });
  assert.equal(dispatches(s.log).length, 3, 'i3 is still at its step with its agent: nothing to dispatch');
  await s.p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified' });
  assert.equal(dispatches(s.log).length, 4);
});

test('serial: resolve retry while paused says the item is queued at the head and gets an agent on resume', async () => {
  const s = await reuseSetup(SERIAL());
  await s.p.stop('demo', true);
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // escalates while paused: nothing is dispatched
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /^i1 is queued at a \(head of the queue\); it gets an agent on resume/);
  await s.p.start({ pid: 'demo', resume: true });
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i1']);
});

const WATCH_OPTS = { checkSource: () => {}, watch: () => {} };
test('serial: a watch step before the serial step queues and a confirmation dispatches; an item waiting at a watch step after it holds nothing', async () => {
  const head = 'pipeline: demo\nversion: 2\nsource: {kind: list, items: [{id: i1, title: A}, {id: i2, title: B}]}\ngoal: {done: all}\npool: 2\n';
  const s = setup(WATCH_OPTS);
  await s.p.start({ spec: write(`${head}start: x\nsteps:\n  x: {agent: {name: wx, role: coder}, workdir: none, prompt: p, on: {verified: w}}\n  w: {kind: watch, status_source: ci, on: {verified: a}}\n  a: {agent: {name: wa, role: coder, serial: true}, workdir: none, prompt: "work {{item.id}}", on: {verified: done}}\n`) });
  for (const [item, ref] of [['i1', 'r1'], ['i2', 'r2']]) { await s.p.advance({ pipeline: 'demo', item, verdict: 'verified', ref }); await s.p.advance({ pipeline: 'demo', item, verdict: 'verified', ref }); }
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1'], 'i1 confirmed first and works; i2 is in line');
  assert.match(s.p.status('demo'), /\| i2 \| a \| 1\/2 \| in line \|/);
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2']);
  const t = setup(WATCH_OPTS);
  await t.p.start({ spec: write(`${head}start: a\nsteps:\n  a: {agent: {name: wa, role: coder, serial: true}, workdir: none, prompt: "work {{item.id}}", on: {verified: w}}\n  w: {kind: watch, status_source: ci, on: {verified: done}}\n`) });
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'r1' });
  assert.deepEqual(dispatches(t.log).map((e) => e.item), ['i1', 'i2'], 'i1 waits at the watch step; i2 got its agent at once');
});

test('serial: an auto-reload that removes serial is refused while items are queued and accepted without queued items; adding it keeps running items', async () => {
  const s = await reuseSetup(SERIAL());
  const f = s.p.status('demo') && (s.log.find((e) => e.type === 'pipeline_started') as { file?: string }).file!;
  writeFileSync(f, SERIAL().replace('serial: true', 'reload: x').replace(', reload: x', ''));
  await s.clock.advance(5001);
  assert.equal(s.log.filter((e) => e.type === 'pipeline_reloaded').length, 0, 'refused: queued items');
  assert.match(s.p.status('demo'), /file changed but is invalid, running the old snapshot: cannot reload: step a has 3 queued items and the file removes serial/);
  const one = await reuseSetup(SERIAL(1));
  const g = (one.log.find((e) => e.type === 'pipeline_started') as { file?: string }).file!;
  writeFileSync(g, SERIAL(1).replace(', serial: true', ''));
  await one.clock.advance(5001);
  assert.equal(one.log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  const plain = await reuseSetup(SERIAL(3).replace(', serial: true', ''));
  const h = (plain.log.find((e) => e.type === 'pipeline_started') as { file?: string }).file!;
  writeFileSync(h, SERIAL(3));
  await plain.clock.advance(5001);
  assert.equal(plain.log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  assert.deepEqual([plain.spawned.length, dispatches(plain.log).length], [3, 0], 'running items stay; nothing is queued or dispatched for them');
});

const replay = (s: Awaited<ReturnType<typeof reuseSetup>>, keep: (e: PipelineEvent) => boolean = () => true) => {
  const p = s.make();
  for (const e of (JSON.parse(JSON.stringify(s.log)) as PipelineEvent[]).filter(keep)) p.restore(e);
  return p;
};

test('serial: after a restart the escalated head and the dispatched queue are rebuilt from the log; a resume starts nothing new', async () => {
  const s = await reuseSetup(SERIAL());
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // the escalation dispatched i2
  const p = replay(s), n = s.log.length;
  assert.deepEqual(await p.restartNotes(() => false), []);
  await p.stop('demo', true); await p.start({ pid: 'demo', resume: true });
  assert.deepEqual([s.spawned.length, dispatches(s.log).length], [2, 2], 'i2 holds the step: nothing is dispatched');
  assert.match(p.status('demo'), /\| i2 \| a \| 1\/1 \| running \|/);
  assert.ok(s.log.slice(n).every((e) => e.type === 'pipeline_stopped'));
});

test('serial: after a restart an interrupted agent keeps its note and its retry lets the queue go on after the item', async () => {
  const s = await reuseSetup(SERIAL());
  const p = replay(s);
  assert.deepEqual(await p.restartNotes((id) => id === 'ag-1'), ['[pipeline demo] "i1" step a: agent ag-1 interrupted by a restart; call pipeline_advance("demo","i1", retry: true, agent: "ag-1").']);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', retry: true, agent: 'ag-1' }), /^ok: i1 step a runs again, agent ag-2/);
  assert.equal(dispatches(s.log).length, 1);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'ag-2' });
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i2']);
});

test('serial: after a restart a running queue with no agent gets one retry line; the call dispatches; blocked or paused gets none', async () => {
  const s = await reuseSetup(SERIAL());
  const p = replay(s, (e) => e.type !== 'pipeline_dispatched');
  const line = '[pipeline demo] step a: 4 items queued and no agent working; call pipeline_advance(pipeline: "demo", item: "i1", retry: true).';
  assert.deepEqual(await p.restartNotes(() => false), [line]);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', retry: true, agent: undefined }), /^ok: i1 got agent ag-\d+/);
  assert.deepEqual(await p.restartNotes(() => false), []);
  const n = s.log.length;
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', retry: true, agent: undefined }), /agent is required/);
  assert.equal(s.log.length, n, 'a repeat changes nothing');
  const paused = replay(s, (e) => e.type !== 'pipeline_dispatched');
  await paused.stop('demo', true);
  assert.deepEqual(await paused.restartNotes(() => false), []);
  const b = await reuseSetup(SERIAL());
  await b.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial' }); // the escalation dispatched i2: an agent works, no note
  assert.deepEqual(await replay(b).restartNotes(() => false), [], 'an agent works');
});

// ---- Step system prompt ----
const SP_TEXT = 'You review one item.\nBe terse.';
const SP = (head = REUSE()) => head.replace('    prompt: "work {{item.id}} {{last_report}}"', `    prompt: "work {{item.id}} {{last_report}}"\n    system_prompt: ${JSON.stringify(SP_TEXT)}`);
// Like reuseSetup, but the agent info carries the stepPrompt the spawn had (as the server does).
async function spSetup(spec: string, over: Partial<PipelineDeps> = {}) {
  const mine: (StepSpawn & { id: string })[] = [], forced: Record<string, string | undefined> = {};
  let n = 0;
  const s = await reuseSetup(spec, {
    spawn: async (x) => { const id = `ag-${++n}`; mine.push({ ...x, id }); return id; },
    agentInfo: (id) => { const m = mine.find((y) => y.id === id); return m && { idle: true, tokens: 1000, costUsd: 0, cwd: '/empty', stepPrompt: id in forced ? forced[id] : m.stepPrompt }; },
    ...over,
  });
  const reload = async (text: string) => { writeFileSync((s.log.find((e) => e.type === 'pipeline_started') as { file?: string }).file!, text); await s.clock.advance(5001); }; // the drift tick applies it
  return { ...s, mine, forced, reload };
}

test('system_prompt: a spawn carries the text as written and the task is the rendered prompt only', async () => {
  const s = await spSetup(SP());
  assert.deepEqual(s.mine.filter((x) => x.name === 'wa').map((x) => [x.stepPrompt, x.task]), [[SP_TEXT, 'work "i1" '], [SP_TEXT, 'work "i2" ']]);
  assert.ok(s.mine.every((x) => !x.task.includes('terse')));
});

test('system_prompt: a parked agent gets the lead line and the rendered prompt, no system prompt text', async () => {
  const s = await spSetup(SP());
  await through(s.p, 'i1');
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].text, /^New item\. The previous item is closed.*Use \/empty as the working directory for repository changes; paths and scripts named in the task or system prompt stay allowed, including the places they write their output\.\n\nwork "i3" $/s);
  assert.doesNotMatch(s.sent[0].text, /terse|review one item/);
  assert.equal(s.mine.filter((x) => x.name === 'wa').length, 2, 'no new step a agent');
});

test('system_prompt: without reuse every spawn carries it; a rotation replacement carries it', async () => {
  const plain = await spSetup(SP(REUSE().replace(', reuse: true', '')));
  await through(plain.p, 'i1');
  assert.ok(plain.mine.filter((x) => x.name === 'wa').length >= 3 && plain.mine.filter((x) => x.name === 'wa').every((x) => x.stepPrompt === SP_TEXT));
  const rot = await spSetup(SP(REUSE('{items: 1}')));
  await through(rot.p, 'i1');
  const as = rot.mine.filter((x) => x.name === 'wa');
  assert.ok(as.length === 3 && as.every((x) => x.stepPrompt === SP_TEXT), 'replacement agents carry the text');
  assert.ok(rot.released().some((e) => e.reason === 'rotated'));
});

test('system_prompt: a step without it has no stepPrompt and messages are as before', async () => {
  const s = await spSetup(REUSE());
  assert.ok(s.mine.every((x) => !('stepPrompt' in x)));
  await through(s.p, 'i1');
  assert.match(s.sent[0].text, /^New item\. The previous item is closed.*Use \/empty as the working directory for repository changes; paths and scripts named in the task or system prompt stay allowed, including the places they write their output\.\n\nwork "i3" $/s);
});

test('system_prompt: fit is strict both ways, in reusable() and begin()', async () => {
  const withText = await spSetup(REUSE()); // spec without the text, agent set up with some
  withText.forced['ag-1'] = 'other text';
  await through(withText.p, 'i1');
  assert.notEqual(withText.bound('i3'), 'ag-1', 'agent with text, step without: not reused');
  assert.equal(withText.sent.length, 0);
  const without = await spSetup(SP()); // spec with the text, agent without
  without.forced['ag-1'] = undefined;
  await through(without.p, 'i1');
  assert.notEqual(without.bound('i3'), 'ag-1', 'agent without text, step with: not reused');
  assert.equal(without.sent.length, 0);
  assert.equal(without.mine.find((x) => x.task.startsWith('work "i3"'))?.stepPrompt, SP_TEXT);
});

test('system_prompt: a reload that changes it releases parked agents and the next item spawns with the new text; a prompt-only reload keeps them', async () => {
  const s = await spSetup(SP());
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // ag-1 parks
  s.reload(SP().replace('work {{item.id}}', 'job {{item.id}}'));
  assert.deepEqual(s.released(), [], 'prompt only: parked agent stays');
  s.reload(SP().replace('Be terse.', 'Be loud.'));
  assert.deepEqual(s.released().map((e) => [e.agent, e.reason]), [['ag-1', 'reload']]);
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.equal(s.sent.length, 0);
  assert.equal(s.mine.find((x) => x.task.startsWith('work "i3"'))?.stepPrompt, 'You review one item.\nBe loud.');
});

test('system_prompt: a working agent that ends after a reload changed the step is released (reload) instead of parked; same for role; rotation keeps its reason', async () => {
  const s = await spSetup(SP());
  s.reload(SP().replace('Be terse.', 'Be loud.'));
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(s.released().map((e) => [e.agent, e.reason]), [['ag-1', 'reload']]);
  assert.ok(s.stopped.includes('ag-1'));
  assert.notEqual(s.moves()[0].parked, true);
  const m = await spSetup(SP());
  m.reload(SP().replace('agent: {name: wa, role: coder, reuse: true}', 'agent: {name: wa, role: reviewer, reuse: true}'));
  await m.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(m.released().map((e) => [e.agent, e.reason]), [['ag-1', 'reload']]);
  const r = await spSetup(SP(REUSE('{items: 1}')));
  await r.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(r.released().map((e) => [e.agent, e.reason]), [['ag-1', 'rotated']], 'a limit still says rotated');
  const e = await spSetup(SP());
  e.reload(SP().replace('agent: {name: wa, role: coder, reuse: true}', 'agent: {name: wa, role: coder, effort: low, reuse: true}'));
  await e.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual(e.released().map((x) => [x.agent, x.reason]), [['ag-1', 'reload']], 'effort change');
  const ok = await spSetup(SP());
  await ok.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  assert.deepEqual([ok.released().length, ok.moves()[0].parked], [0, true], 'unchanged step: parks');
});

test('panel controls: pause and resume are refused in the wrong state with 409, say nothing in chat and survive restore()', async () => {
  const { p, make, log, notices } = setup();
  await p.start({ spec: write() });
  await assert.rejects(p.resume('demo'), { status: 409, message: /not paused/ });
  await p.pause('demo');
  await assert.rejects(p.pause('demo'), { status: 409, message: /paused, not running/ });
  assert.equal((await p.resume('demo')).status, 'running');
  await p.pause('demo');
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal((await again.resume('demo')).status, 'running');
  await p.stop('demo');
  await assert.rejects(p.pause('demo'), { status: 409 });
  assert.deepEqual(notices, []);
});

test('@add on a paused pipeline queues the item and it starts on resume', async () => {
  const { p, log } = setup();
  await p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 1')) });
  await p.pause('demo');
  assert.match(await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'Extra' } }), /^ok: item x1 queued: starts on resume$/);
  assert.ok(log.some((e) => e.type === 'pipeline_item_queued' && e.item.id === 'x1'));
  assert.equal(log.filter((e) => e.type === 'pipeline_item_added').length, 1, 'only i1: nothing starts while paused');
  assert.match(p.status('demo'), /, queued 1/);
  await assert.rejects(p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'Again' }, position: 'front' }), /already exists/); // the id check still runs while paused
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // a -> b
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // done while paused
  assert.equal(log.some((e) => e.type === 'pipeline_item_added' && (e as { item: { id: string } }).item.id === 'x1'), false, 'still nothing while paused');
  await p.resume('demo');
  assert.ok(log.some((e) => e.type === 'pipeline_item_added' && (e as { item: { id: string } }).item.id === 'x1'), 'the queue starts on resume, before the source');
  assert.ok(log.some((e) => e.type === 'pipeline_item_queued' && e.item.id === 'x1'));
});

test('next: force-starts the head of the queue, while running (past the escalation cap) and while paused; an empty queue is a 409', async () => {
  const cap = write(SPEC.replace('pool: 2', 'pool: 2\nescalate: {open_escalations: 1}'));
  const t = setup();
  await t.p.start({ spec: cap });
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates: it holds its slot, and the open-escalations cap holds every new item
  await t.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // i2 moves to step b
  await t.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // i2 done: a slot frees, the cap still holds i3
  assert.match(await t.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'X' } }), /^ok: item x1 queued: it starts when the pool has room/);
  assert.match(await t.p.next('demo'), /^ok: item x1 of pipeline demo started, agent ag-\d+$/);
  assert.match(t.p.status('demo'), /\| x1 \| a \| 1\/2 \| running/);
  await assert.rejects(t.p.next('demo'), { status: 409, message: /the queue of pipeline demo is empty/ });
  const q = setup();
  await q.p.start({ spec: write() });
  await q.p.pause('demo');
  await q.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates while paused: no refill, its slot stays held
  await q.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // releases the held slot
  assert.match(await q.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'X' } }), /^ok: item x1 queued: starts on resume/);
  assert.match(await q.p.next('demo'), /^ok: item x1 of pipeline demo started, agent ag-\d+$/);
  assert.equal(q.p.status('demo').includes('[Paused by you]'), true, 'the pipeline stays paused');
  assert.match(q.p.status('demo'), /\| x1 \| a \| 1\/2 \| running/);
  const full = setup();
  await full.p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 1')) });
  await full.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'X' } }); // queued behind the full pool
  await assert.rejects(full.p.next('demo'), { status: 409, message: /pool is full \(1 of 1 slots taken\)/ });
  await assert.rejects(full.p.next('nope'), /no pipeline "nope"/);
});

test('next on a budget pause: 409 with the same message the arbiter-driven paths give, no spawn, the queue keeps its head', async () => {
  const b = setup();
  await b.p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 1')) });
  await b.p.pause('demo', 'Paused at budget $10 (spent $10)');
  await b.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates while paused: its slot stays held
  await b.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // releases the held slot
  await b.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'X' } }); // queued: starts on resume
  const before = b.spawned.length;
  await assert.rejects(b.p.next('demo'), { status: 409, message: /^budget reached: the pipeline is paused, resume it to start more step agents$/ });
  assert.equal(b.spawned.length, before, 'no agent starts');
  assert.equal(b.log.some((e) => e.type === 'pipeline_item_added' && (e as { item: { id: string } }).item.id === 'x1'), false, 'nothing was logged: the item stays queued');
  assert.match(b.p.status('demo'), /, queued 1/);
  await b.p.resume('demo');
  assert.ok(b.log.some((e) => e.type === 'pipeline_item_added' && (e as { item: { id: string } }).item.id === 'x1'), 'after the resume the queue head starts by itself');
});

test('next on a paused pipeline with a serial start step: the item enters the line, no agent starts, resume dispatches', async () => {
  const s = await reuseSetup(SERIAL(3));
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 moves to b, i2 gets the step a agent
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 done
  await s.p.pause('demo');
  await s.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'X' } });
  const before = s.spawned.length;
  assert.match(await s.p.next('demo'), /^ok: item x1 of pipeline demo started \(in line; it gets an agent on resume\)$/);
  assert.equal(s.spawned.length, before, 'paused: no agent starts');
  assert.equal(s.p.status('demo').includes('in line for step a: x1'), true);
  const dispatched = () => s.log.filter((e) => e.type === 'pipeline_dispatched').map((e) => (e as { item: string }).item);
  const i2 = (s.log.filter((e) => e.type === 'pipeline_dispatched').at(-1) as { item: string; agent: string }).agent;
  await s.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: i2 }); // i2 leaves step a while paused: the line stays held
  assert.deepEqual(dispatched(), ['i1', 'i2'], 'no dispatch while paused');
  await s.p.resume('demo');
  assert.deepEqual(dispatched(), ['i1', 'i2', 'i3'], 'resume dispatches the line');
  assert.equal(s.p.status('demo').includes('in line for step a: x1'), true, 'x1 is last in line');
});

test('auto-reload: a changed spec file applies within one tick, an unchanged or invalid file does nothing, and a refused change keeps the old snapshot with the drift note', async () => {
  const { p, notices, log, clock } = setup();
  const f = write();
  await p.start({ spec: f });
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 0, 'an unchanged file reloads nothing');
  writeFileSync(f, SPEC.replace('pool: 2', 'pool: 3'));
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  assert.equal((log.find((e) => e.type === 'pipeline_reloaded') as { reason?: string }).reason, 'auto');
  assert.match(p.status('demo'), /, pool 3 ·/);
  writeFileSync(f, SPEC.replace('pipeline: demo', 'pipeline: other'));
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1, 'a renamed pipeline is refused');
  assert.match(p.status('demo'), /file changed but is invalid, running the old snapshot: the file now names the pipeline "other", not "demo"/);
  writeFileSync(f, 'pipeline: [');
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1, 'an invalid file reloads nothing');
  assert.match(p.status('demo'), /file changed but is invalid, running the old snapshot: /);
  writeFileSync(f, SPEC.replace('pool: 2', 'pool: 3\n# fixed'));
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 2, 'a fixed file applies');
  assert.doesNotMatch(p.status('demo'), /file changed/);
  await p.stop('demo');
  writeFileSync(f, SPEC.replace('pool: 2', 'pool: 4'));
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 2, 'a stopped pipeline is not checked');
  assert.deepEqual(notices, [], 'a plain reload says nothing in chat');
});

test('auto-reload on a paused pipeline applies the file and keeps it paused', async () => {
  const { p, log, clock } = setup();
  const f = write();
  await p.start({ spec: f });
  await p.pause('demo');
  writeFileSync(f, SPEC.replace('pool: 2', 'pool: 3'));
  await clock.advance(5001);
  assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1);
  assert.equal(p.status('demo').includes('Paused'), true);
  assert.match(p.status('demo'), /, pool 3 ·/);
});

test('panel controls: resume that cannot start an item pauses again at once and returns the note', async () => {
  let fail = false, n = 0;
  const { p } = setup({ spawn: async () => { if (fail) throw new Error('no worktree'); return `z${++n}`; } });
  await p.start({ spec: write() });
  await p.pause('demo');
  await p.setPool('demo', 3);
  fail = true;
  const r = await p.resume('demo');
  assert.equal(r.status, 'paused');
  assert.match(r.note ?? '', /could not start item i3: no worktree/);
  fail = false;
  assert.equal((await p.resume('demo')).status, 'running');
});

test('panel controls: setPool validates, grows at once while running, waits while paused, shrinks without stopping an agent and survives restore()', async () => {
  const { p, make, log, spawned, stopped } = setup();
  await p.start({ spec: write() });
  assert.equal(spawned.length, 2);
  for (const bad of [0, 51, 2.5, NaN, '3', null, undefined]) await assert.rejects(p.setPool('demo', bad), { status: 400 }, String(bad));
  await assert.rejects(p.setPool('nope', 3), /no pipeline/);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { maxPool: 3 } }), []));
  try {
    await assert.rejects(p.setPool('demo', 4), { status: 400 });
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
  assert.deepEqual(await p.setPool('demo', 2), { pool: 2 });
  assert.equal(log.filter((e) => e.type === 'pipeline_pool').length, 0, 'the same value logs nothing');
  await p.setPool('demo', 3);
  assert.equal(spawned.length, 3, 'a bigger pool starts the missing item now');
  await p.setPool('demo', 1);
  assert.equal(spawned.length, 3);
  assert.deepEqual(stopped, [], 'a smaller pool stops no agent');
  await p.pause('demo');
  await p.setPool('demo', 3);
  assert.equal(spawned.length, 3, 'a paused pipeline starts nothing');
  await p.resume('demo');
  await p.pause('demo');
  await p.setPool('demo', 2);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.match(again.status('demo'), /\[Paused by you\]/);
  assert.equal(again.views()[0].data.pool, 2);
  await p.stop('demo');
  await assert.rejects(p.setPool('demo', 4), { status: 409 });
});

test('panel controls: an auto-reload keeps the pool set in the panel and status shows the one effective value', async () => {
  const { p, clock } = setup();
  const f = write();
  await p.start({ spec: f });
  await p.setPool('demo', 1);
  writeFileSync(f, SPEC.replace('pool: 2', 'pool: 3\n# changed'));
  await clock.advance(5001);
  assert.equal(p.views()[0].data.pool, 1);
  assert.match(p.status('demo'), /, pool 1 ·/);
  assert.doesNotMatch(p.status('demo'), /file says/);
});

// ---- checks ----
const CHECK_BLOCK = (id = '{{item.id}}', steps = 'steps: [b]\n    ') => `checks:\n  pods:\n    source: pods\n    id: "${id}"\n    ${steps}columns: [{key: ready, label: Ready, field: fields.ready}]\n`;
function checking(extra: Partial<PipelineDeps> = {}, checks?: Partial<NonNullable<PipelineDeps['checks']>>) {
  const live = new Map<string, string>(), calls: string[] = [], polled: string[] = [];
  const checksDep: NonNullable<PipelineDeps['checks']> = {
    check: (source, o) => { calls.push(`check ${source} ${o.id ?? '-'} ${o.everyS ?? '-'} ${o.ids}`); },
    enlist: (source, id, parent, name) => { live.set(`${parent}|${name}`, `${source}:${id}`); calls.push(`enlist ${id}`); },
    drop: (parent, name) => { for (const k of [...live.keys()]) if (k.startsWith(`${parent}|`) && (!name || k.endsWith(`|${name}`))) live.delete(k); calls.push(`drop ${parent}`); },
    poll: (source) => { polled.push(source); },
    ...checks,
  };
  const s = setup({ checks: checksDep, checkSource: () => {}, watch: () => {}, ...extra });
  return { ...s, live, calls, polled, rows: () => [...live].map(([k, v]) => `${k.split('/').slice(1).join('/')}=${v}`).sort() };
}
const to = async (p: ReturnType<typeof setup>['p'], item: string, verdict: 'verified' | 'failed' = 'verified', ref?: string) => await p.advance({ pipeline: 'demo', item, verdict, ref });

test('checks: a row appears when an item enters a covered step and goes when it is done; the source is polled once per sync', async () => {
  const { p, rows, calls, polled } = checking();
  await p.start({ spec: write(SPEC + CHECK_BLOCK()) });
  assert.deepEqual(rows(), [], 'items start in a, which the check does not cover');
  assert.match(calls[0], /^check pods i1 - 2$/, 'pool 2 x one check, sample id from the first list item');
  await to(p, 'i1');
  assert.deepEqual(rows(), ['i1|pods=pods:i1']);
  assert.ok(polled.includes('pods'));
  await to(p, 'i2');
  assert.equal(rows().length, 2);
  await to(p, 'i1'); // b -> done
  assert.deepEqual(rows(), ['i2|pods=pods:i2']);
});

test('checks: no steps means every step; an escalated item keeps its check; skip, stop and the end of the pipeline drop it', async () => {
  const { p, rows } = checking();
  await p.start({ spec: write(SPEC + CHECK_BLOCK('{{item.id}}', '')) });
  assert.equal(rows().length, 2, 'both items from the start');
  await to(p, 'i1', 'failed'); // a -> escalate
  assert.ok(rows().some((r) => r.startsWith('i1|')), 'an escalated item keeps polling');
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  assert.ok(!rows().some((r) => r.startsWith('i1|')) && rows().some((r) => r.startsWith('i2|')), 'skipped: gone');
  await p.stop('demo');
  assert.deepEqual(rows(), [], 'stopped pipeline');
});

test('checks: a {{ref}} check starts when the item gets its external ref and follows the ref', async () => {
  const { p, rows, spawned } = checking();
  await p.start({ spec: write(WATCH + CHECK_BLOCK('run-{{ref}}', 'steps: [w]\n    ')) });
  assert.deepEqual(rows(), []);
  assert.ok(spawned.length >= 1);
  await toWatch(p, 'i1', 'R1');
  assert.deepEqual(rows(), ['i1|pods=pods:run-R1']);
});

test('checks: restore() then syncChecks() re-adds the rows of live items only', async () => {
  const a = checking();
  await a.p.start({ spec: write(SPEC + CHECK_BLOCK('{{item.id}}', '')) });
  await to(a.p, 'i1', 'verified'); await to(a.p, 'i1', 'verified'); // i1 done
  assert.deepEqual(a.rows().map((r) => r.slice(0, 2)), ['i2', 'i3']);
  const b = checking();
  const again = b.make();
  for (const e of JSON.parse(JSON.stringify(a.log)) as PipelineEvent[]) again.restore(e);
  assert.deepEqual(b.rows(), [], 'restore() alone adds nothing');
  again.syncChecks();
  assert.deepEqual(b.rows().map((r) => r.slice(0, 2)), ['i2', 'i3']);
});

test('checks: start and reload refuse a check that cannot be used, naming the check; nothing starts', async () => {
  const bad = checking({}, { check: () => { throw new Error('runner source pods is not approved'); } });
  await fails(() => bad.p.start({ spec: write(SPEC + CHECK_BLOCK()) }), /check "pods" reads status source "pods", which cannot be used here: runner source pods is not approved/);
  assert.equal(bad.spawned.length, 0);
  assert.equal(bad.log.length, 0);
  const none = setup();
  await fails(() => none.p.start({ spec: write(SPEC + CHECK_BLOCK()) }), /check "pods" .* this workspace has no status sources/);
  let ok = true;
  const f = write(SPEC);
  const r = checking({}, { check: () => { if (!ok) throw new Error('runner source pods is not enabled for this workspace'); } });
  await r.p.start({ spec: f });
  writeFileSync(f, SPEC + CHECK_BLOCK());
  ok = false;
  await r.clock.advance(5001);
  assert.equal(r.log.filter((e) => e.type === 'pipeline_reloaded').length, 0);
  assert.match(r.p.status('demo'), /file changed but is invalid, running the old snapshot: check "pods" .* not enabled for this workspace/);
});

test('checks: the sample id and interval go to the status source; a {{ref}} id is not checked at start', async () => {
  const { p, calls } = checking();
  await p.start({ spec: write(SPEC + CHECK_BLOCK('x-{{item.id}}-{{pid}}').replace('columns', 'every: 5m\n    columns')) });
  assert.equal(calls[0], 'check pods x-i1-demo 300 2');
  const r = checking();
  await r.p.start({ spec: write(SPEC + CHECK_BLOCK('{{ref}}')) });
  assert.equal(r.calls[0], 'check pods - - 2');
});

test('checks: an auto-reload that changes or removes a check drops its rows; a refused row is told once', async () => {
  const f = write(SPEC + CHECK_BLOCK('{{item.id}}', ''));
  const { p, rows, notices, clock } = checking();
  await p.start({ spec: f });
  assert.equal(rows().length, 2);
  writeFileSync(f, SPEC + CHECK_BLOCK('{{item.id}}-x', ''));
  await clock.advance(5001);
  assert.deepEqual(rows().map((r) => r.split('=')[1]), ['pods:i1-x', 'pods:i2-x'], 'the id changed: rows replaced');
  writeFileSync(f, SPEC);
  await clock.advance(5001);
  assert.deepEqual(rows(), []);
  const g = write(SPEC + CHECK_BLOCK('{{item.id}}', ''));
  const t = checking({}, { enlist: () => { throw new Error('maxIds reached'); } });
  await t.p.start({ spec: g });
  await to(t.p, 'i1');
  assert.equal(t.notices.filter((n) => /check "pods" of "i1" is not shown: maxIds reached/.test(n)).length, 1, 'told once, not at every event');
  assert.equal(notices.length, 0);
});

test('checks: a spec without checks never touches the checks dep', async () => {
  const { p, calls } = checking();
  await p.start({ spec: write(SPEC) });
  await to(p, 'i1'); await to(p, 'i1');
  assert.deepEqual(calls, []);
});

test('checks: an agent source has no sample id, so a strict idPattern does not refuse the start; the per-item id is still checked', async () => {
  const strict: PipelineDeps['checks'] = { check: (_s, o) => { if (o.id !== undefined && !/^\d+$/.test(o.id)) throw new Error('id not accepted'); }, enlist: () => {}, drop: () => {}, poll: () => {} };
  const agent = checking({}, strict);
  await agent.p.start({ spec: write(INTAKE + CHECK_BLOCK('{{item.id}}', '')) });
  assert.ok(agent.spawned.length >= 1);
  const list = checking({}, strict);
  await fails(() => list.p.start({ spec: write(SPEC + CHECK_BLOCK()) }), /check "pods" .*id not accepted/); // a real list item is still validated
});

test('checks: a bigger pool is refused with 409 when pool x checks exceeds maxIds; a smaller one and a bigger one that fits go through', async () => {
  const { p } = checking({}, { check: (_s, o) => { if (o.ids > 3) throw new Error('maxIds 3 exceeded'); } });
  await p.start({ spec: write(SPEC + CHECK_BLOCK()) });
  await assert.rejects(p.setPool('demo', 4), (e: any) => e.status === 409 && /check "pods" .*pool of 4.*maxIds 3 exceeded/.test(e.message));
  assert.deepEqual(await p.setPool('demo', 3), { pool: 3 });
  assert.deepEqual(await p.setPool('demo', 1), { pool: 1 });
});

test('checks: a check with every reaches enlist as seconds, and a changed every replaces the row', async () => {
  const seen: (number | undefined)[] = [];
  const f = write(SPEC + CHECK_BLOCK('{{item.id}}', '').replace('columns', 'every: 5m\n    columns'));
  const { p, clock } = checking({}, { enlist: (_s, _i, _p, _n, e) => { seen.push(e); } });
  await p.start({ spec: f });
  assert.deepEqual(seen, [300, 300]);
  writeFileSync(f, SPEC + CHECK_BLOCK('{{item.id}}', '').replace('columns', 'every: 1h\n    columns'));
  await clock.advance(5001);
  assert.deepEqual(seen.slice(2), [3600, 3600]);
});

// ---- format version ----
import { withFormatsAsync, TABLE2 } from '../formats-env.ts';
test('start and auto-reload: an older spec starts with the changes as a warning, a newer one is refused, the started-with version survives reload and restore', async () => {
  await withFormatsAsync(TABLE2, async () => {
    const { p, log, make, clock } = setup();
    const f = write(SPEC.replace('version: 2', 'version: 1')); // version: 1 under a current of 2
    const out = await p.start({ spec: f });
    assert.match(out, /^started demo\nwarning: pipeline spec is version 1, Jarvis writes 2\. Changes since:\n {2}version 2: step prompts moved/);
    assert.equal((log.find((e) => e.type === 'pipeline_started') as { specVersion?: number }).specVersion, 1);
    assert.match(p.status('demo'), /\[spec v1, outdated\]/);
    writeFileSync(f, SPEC.replace('pool: 2', 'pool: 3'));
    await clock.advance(5001);
    assert.equal((log.filter((e) => e.type === 'pipeline_reloaded').at(-1) as { specVersion?: number }).specVersion, 2);
    assert.match(p.status('demo'), /\[spec v1, outdated\]/); // started with 1, still shown after the reload
    const again = make(); // a restart: fold the log
    for (const e of log) again.restore(e);
    assert.match(again.status('demo'), /\[spec v1, outdated\]/);
    writeFileSync(f, SPEC.replace('version: 2', 'version: 3').replace('pool: 2', 'pool: 4'));
    await clock.advance(5001);
    assert.equal(log.filter((e) => e.type === 'pipeline_reloaded').length, 1); // the refused reload logged nothing
    assert.match(p.status('demo'), /file changed but is invalid, running the old snapshot: [^\n]*version: pipeline spec is version 3, this Jarvis knows up to 2/);
  });
  const { p } = setup();
  await fails(() => p.start({ spec: write(SPEC.replace('version: 2', 'version: 3')) }), /this Jarvis knows up to 2/);
});

test('rerun of a skipped item with the pool full waits at the head of the pending items, never exceeds the pool, and starts when a slot frees', async () => {
  const { p, spawned, log } = setup();
  await p.start({ spec: write() }); // pool 2: i1, i2 run
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1' }), /ESCALATE: i1 a /);
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // i3 took the free slot: i2 and i3 fill the pool
  await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'q1', title: 'Q' } }); // pending behind the pool
  const n = spawned.length;
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /pool is full \(2 of 2\).*before the queued items/);
  assert.equal(spawned.length, n); // no agent beyond the pool
  assert.match(p.status('demo'), /in progress 2.*queued 1, rerun waiting 1/);
  const next = async (item: string, ag: string) => ((await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: ag })).match(/agent (\S+)/) as RegExpMatchArray)[1];
  const b = await next('i2', 'ag-2');
  assert.equal(spawned.length, n + 1); // the move itself only swaps the agent of i2
  const out = await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: b }); // i2 done: the slot goes to the rerun, not to q1
  assert.match(out, /i2 b -> done/);
  assert.match(out, /ok: i1 a -> a, agent /);
  assert.equal(out.split('\n').filter((l) => l === 'No reply to the user: end your turn now.').length, 1); // one closing line, from the outer call only
  assert.equal(out.split('\n').at(-1), 'No reply to the user: end your turn now.');
  assert.doesNotMatch(out, /ESCALATE/);
  const st = log.filter((e) => e.type === 'pipeline_moved' && e.item === 'i1').at(-1) as { agent?: string; verdict: string };
  assert.equal(st.verdict, 'resolve');
  assert.match(p.status('demo'), /in progress 2, .*queued 1\b/);
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  assert.equal(log.some((e) => e.type === 'pipeline_item_added' && e.item.id === 'q1'), false); // q1 still waits
  assert.equal(spawned.at(-1)?.task.includes('"i1"'), true);
});

// The pool is a hard cap on running items: a resolve of an escalated item at or above the lowered pool does not
// start its step (the rate-limit burn: each resolve relaunched a paid run at the old concurrency). The escalation
// is answered as a skip, releasing the held slot, and the resolve waits in `reruns` like a skipped one, before
// the queue and the source; settle() starts it as soon as the running items fall below the pool.
test('resolve of an escalated item at the lowered cap waits as a rerun, never above the cap, and starts when a slot frees', async () => {
  const { p, spawned, log } = setup();
  await p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 3')) }); // i1, i2, i3 run
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1' }); // escalated
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed', agent: 'ag-2' }); // escalated
  await p.setPool('demo', 1); // lowered below the running items: one may run
  const n = spawned.length;
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /^ok: i1 is skipped and the pool is full \(1 of 1\): it is rerun \(retry\) before the queued items as soon as a slot is free$/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i2', resolve: 'step:b' }), /^ok: i2 is skipped and the pool is full \(1 of 1\): it is rerun \(step:b\) before the queued items as soon as a slot is free$/);
  assert.equal(spawned.length, n, 'no agent starts above the cap');
  const moved = log.filter((e) => e.type === 'pipeline_moved' && (e.item === 'i1' || e.item === 'i2')).filter((e) => (e as { to?: string }).to === 'skip');
  assert.equal(moved.length, 2, 'both escalations are answered by the skip that queues the rerun');
  assert.deepEqual(log.filter((e) => e.type === 'pipeline_rerun_queued').map((e) => (e as { item: string; resolve: string }).item + ':' + (e as { resolve: string }).resolve), ['i1:retry', 'i2:step:b']);
  assert.match(p.status('demo'), /in progress 1.*rerun waiting 2/);
  const next = async (item: string, ag: string) => ((await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: ag })).match(/agent (\S+)/) as RegExpMatchArray)[1];
  const b = await next('i3', 'ag-3'); // i3 moves to b: still one in flight, nothing above the cap
  const out = await p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified', agent: b }); // i3 done: the slot frees
  assert.match(out, /i3 b -> done/);
  assert.match(out, /ok: i1 a -> a, agent /, 'the waiting rerun starts, ahead of any queued item');
  assert.equal(spawned.length, n + 2, 'one agent for i3 at b, one for the rerun of i1');
  assert.match(p.status('demo'), /in progress 1.*rerun waiting 1/);
  await p.setPool('demo', 2); // a raised pool settles at once: the second rerun starts
  assert.match(p.status('demo'), /in progress 2/);
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  assert.equal(spawned.at(-1)?.task.includes('"i2"'), true, 'the rerun of i2 enters step b');
});

// A pool lowered mid-run starts nothing new: freed slots are not refilled over the new cap (refill rechecks the
// live pool on every add), and the recovery path (retry of a cut-off agent) needs no pool room: the item never
// left the pool, so its step runs again under the cap it already held.
test('a lowered pool refills no freed slot over the new cap, and a restart retry of a cut-off agent keeps its slot', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write() }); // pool 2: i1, i2 run
  await p.setPool('demo', 1);
  const next = async (item: string, ag: string) => ((await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: ag })).match(/agent (\S+)/) as RegExpMatchArray)[1];
  const b = await next('i1', 'ag-1'); // i1 moves to b: two items still in flight, i3 stays out
  let n = spawned.length;
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', agent: b }); // i1 done: one slot frees
  assert.equal(spawned.length, n, 'a freed slot is not refilled over the lowered pool');
  assert.match(p.status('demo'), /in progress 1/);
  assert.doesNotMatch(p.status('demo'), /\| i3 \|/, 'i3 waits below the cap');
  const rerun = await p.advance({ pipeline: 'demo', item: 'i2', retry: true, agent: 'ag-2' }); // a restart cut ag-2 off: the step runs again
  assert.match(rerun, /^ok: i2 step a runs again, agent /);
  assert.equal(spawned.length, n + 1, 'the retry replaces the agent of the item that never left the pool');
  assert.match(p.status('demo'), /in progress 1/);
});

test('resolve skip on a skipped item is refused', async () => {
  const { p } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', agent: 'ag-1' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }), /already skipped/);
});

// ---- Rerun of a skipped item that waits for a slot ----
const XSPEC = SPEC.replace('on: {verified: b, failed: escalate}', 'on: {verified: b, failed: escalate, partial: x}') + '  x:\n    agent: {name: wx, role: coder}\n    prompt: fix {{item.id}}\n    on: {verified: done, failed: escalate}\n';
// i1 went to step x, failed there and was skipped; i2 and i3 fill the pool of 2.
async function skippedAtX(over: Partial<PipelineDeps> = {}) {
  const s = setup(over), file = write(XSPEC);
  await s.p.start({ spec: file });
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'partial', agent: 'ag-1' });
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  await s.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  return { ...s, file };
}
const finish = async (p: ReturnType<typeof setup>['p'], item: string) => { const a = ((await p.advance({ pipeline: 'demo', item, verdict: 'verified' })).match(/agent (\S+)/) as RegExpMatchArray)[1]; return await p.advance({ pipeline: 'demo', item, verdict: 'verified', agent: a }); };

test('rerun waiting: restore by event replay keeps it, and the restored controller starts it when a slot frees', async () => {
  const { p, make, log, spawned } = await skippedAtX();
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /pool is full/);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), p.status('demo'));
  assert.match(again.status('demo'), /rerun waiting 1/);
  const n = spawned.length;
  assert.match(await finish(again, 'i2'), /ok: i1 x -> x, agent /);
  assert.equal(spawned.length, n + 2); // i2's step b, then i1
  assert.doesNotMatch(again.status('demo'), /rerun waiting/);
});

test('rerun waiting: a paused pipeline starts nothing and a rerun is refused until resume; stop leaves it skipped', async () => {
  const { p, spawned } = await skippedAtX();
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }); // waits: pool full
  await p.stop('demo', true);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:a' }), /is paused: resume it first, then rerun the skipped item i1/);
  const n = spawned.length;
  await finish(p, 'i2'); // a slot frees while paused
  assert.equal(spawned.length, n + 1); // only i2's step b: the rerun waits
  assert.match(await p.start({ pid: 'demo', resume: true }), /resumed|demo/);
  assert.equal(spawned.length, n + 2);
  assert.match(p.status('demo'), /in progress 2/);
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  const q = await skippedAtX();
  await q.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' });
  await q.p.stop('demo');
  const m = q.spawned.length;
  assert.match(q.p.status('demo'), /stopped/);
  assert.equal(q.spawned.length, m);
  await fails(() => q.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /is stopped/);
});

test('rerun waiting: a failed spawn in the rerun loop pauses once, keeps the rerun, and resume starts it', async () => {
  let fail = false, n = 0;
  const { p, notices } = await skippedAtX({ spawn: async () => { if (fail) throw new Error('no memory'); return `ag-${++n}`; } });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }); // waits: pool full
  const a = ((await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' })).match(/agent (\S+)/) as RegExpMatchArray)[1];
  fail = true;
  const out = await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', agent: a });
  assert.match(out, /ESCALATE: Paused after a failed start: could not start the rerun of item i1 at step x: no memory; resume the pipeline/);
  assert.equal(out.split('\n').filter((l) => l.includes('could not start the rerun')).length, 1);
  assert.equal(notices.filter((t) => t.includes('could not start the rerun')).length, 1); // announced once
  assert.match(p.status('demo'), /\[Paused[^\]]*\][^\n]*rerun waiting 1/);
  fail = false;
  await p.start({ pid: 'demo', resume: true });
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  assert.match(p.status('demo'), /\| i1 \| x \|/);
});

test('rerun waiting: a step the auto-reload removed drops the waiting rerun with one ESCALATE line, and the pipeline goes on', async () => {
  const { p, notices, file, clock } = await skippedAtX();
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }); // waits for step x
  writeFileSync(file, SPEC);
  await clock.advance(5001); // the reload applies; the waiting rerun still sits until a slot frees
  const out = await finish(p, 'i2');
  assert.match(out, /ESCALATE: rerun of i1 dropped, it stays skipped: resolve: step "x" is not in the spec any more/);
  assert.equal(notices.filter((t) => t.includes('rerun of i1 dropped')).length, 1);
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  assert.match(p.status('demo'), /\| i1 \| skipped \| \d+ \| skipped/);
  assert.match(p.status('demo'), /in progress 1/); // i3 goes on
});

test('rerun: retry of an item skipped at a step the auto-reload removed is refused with the step list', async () => {
  const { p, file, clock } = await skippedAtX();
  writeFileSync(file, SPEC);
  await clock.advance(5001);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /skipped at step "x", which the spec does not have any more: use step:<name>; steps: a, b/);
  await finish(p, 'i2');
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /step "x" is not in the spec any more; steps: a, b/); // a free slot: the move itself is refused
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:b' }), /ok: i1 x -> b, agent /);
});

test('rerun into a serial step: retry lands at the head of the line and the next free agent takes it first', async () => {
  const { p, log } = await reuseSetup(SERIAL(3));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // max_attempts 1, no transition for failed: escalates
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // i2 gets the agent, i3 waits
  const out = await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' });
  assert.match(out, /^i1 is queued at a \(head of the queue\)/);
  assert.match(p.status('demo'), /in progress 3/);
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // the agent of i2 is free: i1 is before i3
  assert.equal(dispatches(log).at(-1)?.item, 'i1');
});

test('rerun with a held serial escalation: only that holds the slot, the rerun waits and starts, at the head of the line, once the escalation is answered', async () => {
  const { p, spawned, log } = await reuseSetup(SERIAL(3).replace('pool: 3', 'pool: 2'));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // i1 escalates, i2 is dispatched behind it
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // i3 enters and waits in line
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' }); // i2 escalates and holds its serial slot; i3 is dispatched: 1 in progress + 1 held = 2
  const n = spawned.length;
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /pool is full \(1 of 2\).*before the queued items.*head of the line of step a/);
  assert.equal(spawned.length, n);
  assert.match(p.status('demo'), /rerun waiting 1/);
  const out = await p.advance({ pipeline: 'demo', item: 'i2', resolve: 'skip' }); // the held slot is free
  assert.doesNotMatch(out, /ESCALATE/);
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
  assert.match(p.status('demo'), /\| i1 \| a \| 1\/1 \| in line, rerun 1 \|/, 'i1 is back, at the head of the line');
  await p.advance({ pipeline: 'demo', item: 'i3', verdict: 'verified', agent: 'ag-3' }); // i3 moves on: the head of the line is dispatched
  assert.equal(dispatches(log).at(-1)?.item, 'i1'); // before any later item
});

test('rerun with only the slot of a working intake agent taken: the rerun waits before the queued items', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write(INTAKE.replace('pool: 2', 'pool: 1')) });
  await p.advance({ pipeline: 'tk', item: '@source', verdict: 'verified', agent: spawned[0].id, new_item: { id: 'T-1', title: 'one' } });
  await p.advance({ pipeline: 'tk', item: 'T-1', verdict: 'failed' });
  await p.advance({ pipeline: 'tk', item: 'T-1', resolve: 'skip' }); // 0 in progress; the next intake agent holds the one slot
  assert.equal(fetched(spawned).length, 2);
  const n = spawned.length;
  assert.match(await p.advance({ pipeline: 'tk', item: 'T-1', resolve: 'retry' }), /pool is full \(0 of 1\).*before the queued items/);
  assert.equal(spawned.length, n);
  assert.match(p.status('tk'), /rerun waiting 1/);
});

test('a stopped pipeline shows no waiting rerun', async () => {
  const { p } = await skippedAtX();
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' });
  await p.stop('demo');
  assert.doesNotMatch(p.status('demo'), /rerun waiting/);
});

test('a rerun that runs inside another call into a serial step reports it in line, not an agent it may get later', async () => {
  const { p } = await reuseSetup(SERIAL(3).replace('pool: 3', 'pool: 2'));
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }); // waits
  const out = await p.advance({ pipeline: 'demo', item: 'i2', resolve: 'skip' });
  assert.match(out, /ok: i1 a -> a, in line/);
  assert.equal(out.split('\n').filter((l) => l.includes('i1 a -> a')).length, 1);
});

const SPEC4 = SPEC.replace('{id: i3, title: Three}]', '{id: i3, title: Three}, {id: i4, title: Four}]').replace('pool: 2', 'pool: 1');
test('status of a paused pipeline lists the waiting items in the order a resume starts them', async () => {
  const { p, log } = setup();
  await p.start({ spec: write(SPEC4) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates: i2 takes the slot
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /rerun \(retry\) before the queued items/);
  await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'A', title: 'Add A' } });
  await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'B', title: 'Add B' }, position: 'front' });
  await p.stop('demo', true);
  await p.setPool('demo', 4);
  const text = p.status('demo');
  assert.match(text, /waiting, in start order:\n1\. rerun i1 \(retry\)\n2\. queued B \(@add\)\n3\. queued A \(@add\)\n4\. source: i3\n5\. source: i4\nresume would start: i1 \(step a\), B \(step a\), A \(step a\); 3 new agents$/);
  const want = text.match(/resume would start: (.*);/)![1].split(', ').map((s) => s.replace(/ \(step a\)$/, ''));
  const from = log.length;
  await p.start({ pid: 'demo', resume: true });
  const got = log.slice(from).flatMap((e) => (e.type === 'pipeline_moved' ? [e.item] : e.type === 'pipeline_item_added' ? [e.item.id] : []));
  assert.deepEqual(got, want);
  assert.match(p.status('demo'), /waiting, in start order:\n1\. source: i3\n2\. source: i4$/); // running: nothing more starts now
});

test('status of a paused pipeline with a full pool says a resume starts nothing, and it starts nothing; an ended pipeline has no waiting block', async () => {
  const { p, spawned } = setup();
  await p.start({ spec: write(SPEC4) });
  await p.stop('demo', true);
  assert.match(p.status('demo'), /1\. source: i2\n2\. source: i3\n3\. source: i4\nresume would start: nothing$/);
  const n = spawned.length;
  await p.start({ pid: 'demo', resume: true });
  assert.equal(spawned.length, n);
  await p.stop('demo');
  assert.doesNotMatch(p.status('demo'), /waiting|would start/);
});

test('resolve skip removes an @add item from the queue: gone from the status, after a restore, and never started', async () => {
  const { p, make, log, spawned } = setup();
  await p.start({ spec: write() }); // pool 2: i1, i2 work, i3 waits in the list
  await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'q1', title: 'Q' } });
  assert.match(p.status('demo'), /queued 1\b[^]*1\. queued q1 \(@add\)/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'nope', resolve: 'skip' }), /unknown item "nope" in pipeline demo; waiting: q1/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'q1', resolve: 'skip', note: 'not needed' }), /^ok: item q1 removed from the queue; it never started\n/);
  assert.deepEqual(log.at(-1), { type: 'pipeline_item_unqueued', pid: 'demo', item: 'q1', note: 'not needed', at: (log.at(-1) as { at: number }).at });
  assert.doesNotMatch(p.status('demo'), /q1|queued 1/);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), p.status('demo'));
  const n = spawned.length;
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 done: the slot goes to i3, not q1
  assert.equal(log.some((e) => e.type === 'pipeline_item_added' && e.item.id === 'q1'), false);
  assert.equal(spawned.slice(n).some((s) => s.task.includes('"q1"')), false);
  await fails(() => p.advance({ pipeline: 'demo', item: 'q1', resolve: 'skip' }), /unknown item "q1"/);
});

test('resolve skip on a waiting rerun drops it, also while paused: the item stays skipped and is not rerun later', async () => {
  const { p, log } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }); // i3 takes the slot
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }); // waits
  await p.stop('demo', true);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }), /^ok: the waiting rerun of i1 is dropped; the item stays skipped$/);
  assert.equal(log.at(-1)?.type, 'pipeline_rerun_dropped');
  await p.start({ pid: 'demo', resume: true });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' });
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified' }); // a slot frees
  assert.match(p.status('demo'), /\| i1 \| skipped \|/);
  assert.equal(log.filter((e) => e.type === 'pipeline_moved' && e.item === 'i1' && e.verdict === 'resolve').length, 1); // only the first skip
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' }), /already skipped/);
});

test('serial: resolve skip on an item in line skips it with no agent, and the next in line gets the agent', async () => {
  const s = await reuseSetup(SERIAL());
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i2', resolve: 'retry' }), /item i2 is in line at step a and no agent has worked on it: resolve skip removes it from the line/);
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i2', resolve: 'skip' }), /^ok: i2 a -> skip\n/);
  assert.match(s.p.status('demo'), /\| i2 \| skipped \|/);
  assert.equal(s.spawned.some((x) => x.task.includes('"i2"')), false);
  await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // i1 leaves step a: i3 is next, i2 never gets the agent
  assert.deepEqual(dispatches(s.log).map((e) => e.item), ['i1', 'i3']);
});

test('resolve done finishes a skipped item of a paused pipeline without an agent; the note is required and shows in the status', async () => {
  const { p, spawned, log } = setup();
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  await p.stop('demo', true);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done' }), /resolve done needs note/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: '  ' }), /resolve done needs note/);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i2', verdict: 'verified', collect: false }), /collect: false only goes with resolve done/);
  const n = spawned.length, before = p.status('demo').match(/done (\d+) of/)![1];
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'trial already has results' }), /^ok: i1 a -> done$/m);
  assert.equal(spawned.length, n);
  const text = p.status('demo');
  assert.match(text, /^demo \[paused\]: done 1 of all/);
  assert.equal(before, '0');
  assert.match(text, /\| i1 \| done \| 1 \| done \| by hand: trial already has results \|/);
  const mv = log.findLast((e) => e.type === 'pipeline_moved') as Extract<PipelineEvent, { type: 'pipeline_moved' }>;
  assert.deepEqual([mv.item, mv.to, mv.verdict, mv.note, mv.resolve], ['i1', 'done', 'resolve', 'trial already has results', true]);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'x' }), /item i1 is already done/);
});

test('resolve done of an escalated item that reaches the goal ends the pipeline', async () => {
  const { p } = setup();
  await p.start({ spec: write(SPEC.replace('goal: {done: all}', 'goal: {done: 1}')) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }); // escalates and holds its slot: the goal counts it, so no second item starts
  assert.doesNotMatch(p.status('demo'), /\| i2 \|/);
  const out = await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'fixed by hand' });
  assert.match(out, /pipeline demo finished: 1 done/);
  assert.match(p.status('demo'), /^demo \[done\]/);
});

test('resolve done collects the branch: a conflict refuses the call and the item stays skipped; collect: false skips the collect', async () => {
  let conflict = true;
  const asked: string[] = [];
  const { p } = setup({ collect: async (_pid, branch) => { asked.push(branch); return conflict ? { ok: false, error: 'CONFLICT in f' } : { ok: true, picked: 1 }; } });
  await p.start({ spec: write() });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'skip' });
  const before = p.status('demo');
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'done elsewhere' }), /could not collect the commits of item i1 from hatari\/one, so it stays skipped: CONFLICT in f/);
  assert.equal(p.status('demo'), before);
  assert.deepEqual(asked, ['hatari/one']);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'done', note: 'result is outside git', collect: false }), /^ok: i1 a -> done/);
  assert.deepEqual(asked, ['hatari/one']);
  conflict = false;
  await p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed' });
  await p.advance({ pipeline: 'demo', item: 'i2', resolve: 'done', note: 'merged by hand' });
  assert.deepEqual(asked, ['hatari/one', 'hatari/two']);
});

test('rerun of a done item into a watch step needs a new ref: the old run is not watched again', async () => {
  const { p, watched } = watching();
  await p.start({ spec: write(WATCH.replace('pool: 2', 'pool: 3')) });
  await toWatch(p); // i1 waits on CI-1
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-1' }); // the run ended: step b
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // done
  const n = watched.length;
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:w', rerun: true }), /pass ref/);
  assert.equal(watched.length, n, 'the old run is not watched again');
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:w', rerun: true, ref: 'CI-2' }), /^ok: i1 /);
  assert.deepEqual(watched.at(-1)!.slice(0, 2), ['ci', 'CI-2']);
});

test('rerun of a done item: a new agent gets {{rerun}} and {{prev_refs}}, the old ref is refused, a new one taken, and a restore gives the same status', async () => {
  const { p, make, log, spawned } = setup();
  await p.start({ spec: write(SPEC.replace('pool: 2', 'pool: 3').replace('prompt: finish {{item.id}} after {{last_report}}', 'prompt: finish {{item.id}} rerun {{rerun}} prev {{prev_refs}}')) });
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'R1' });
  assert.match(spawned.at(-1)!.task, /^finish "i1" rerun 0 prev none$/);
  await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }); // done
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:b' }), /item i1 is done: pass rerun: true/);
  const done = Number(p.status('demo').match(/done (\d+) of/)![1]);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', resolve: 'step:b', rerun: true }), /^ok: i1 b -> b, agent /);
  assert.equal(spawned.at(-1)!.task, 'finish "i1" rerun 1 prev R1');
  assert.equal(Number(p.status('demo').match(/done (\d+) of/)![1]), done - 1);
  await fails(() => p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'R1' }), /ref "R1" is a previous run of item i1/);
  assert.match(await p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'R2' }), /i1 b -> done/);
  assert.match(p.status('demo'), /\| i1 \| done \| 1 \| done, rerun 1 \| prev: R1 \|/);
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  assert.equal(again.status('demo'), p.status('demo'));
});

test('watch: after a restart an item at a watch step gets its lost watch row back, once', async () => {
  const rows = new Set<string>(), made: string[][] = [];
  const { p, make, log } = watching({ watching: (s, r) => rows.has(`${s}/${r}`), watch: (s, r, l, parent) => { rows.add(`${s}/${r}`); made.push([s, r, l, parent]); } });
  await p.start({ spec: write(WATCH) });
  await toWatch(p);
  assert.equal(made.length, 1);
  rows.clear(); // the restart: the row was cut by the jobs row cap
  const again = make();
  for (const e of JSON.parse(JSON.stringify(log)) as PipelineEvent[]) again.restore(e);
  again.syncWatches();
  again.syncWatches();
  assert.equal(made.length, 2, 'one new row, not two');
  assert.deepEqual(made[1], made[0]);
});

// A controller as after a restart: the log replayed, the jobs rows gone.
async function restarted(spec = WATCH) {
  const rows = new Set<string>(), made: string[][] = [], refuse = { on: false };
  const w = watching({ watching: (s, r) => rows.has(`${s}/${r}`), watch: (s, r, l, parent) => { if (refuse.on) throw new Error('refused'); rows.add(`${s}/${r}`); made.push([s, r, l, parent]); } });
  await w.p.start({ spec: write(spec) });
  return { ...w, rows, made, refuse, again: () => { rows.clear(); made.length = 0; const a = w.make(); for (const e of JSON.parse(JSON.stringify(w.log)) as PipelineEvent[]) a.restore(e); return a; } };
}
const WATCH_ESC = WATCH.replace('on: {verified: b, failed: a}', 'on: {verified: b, failed: escalate}');

test('watch: an escalated item at a watch step gets its watch row back at restore', async () => {
  const t = await restarted(WATCH_ESC);
  await toWatch(t.p);
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed', ref: 'CI-1' });
  assert.match(t.p.status('demo'), /escalated 1/);
  const again = t.again();
  again.syncWatches();
  assert.deepEqual(t.made.map((m) => m[1]), ['CI-1']);
});

test('watch: done, skipped and stopped items are not re-watched at restore', async () => {
  const t = await restarted(WATCH_ESC);
  await toWatch(t.p);
  await t.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified', ref: 'CI-1' }); // i1 leaves the watch step
  await toWatch(t.p, 'i2', 'CI-2');
  await t.p.advance({ pipeline: 'demo', item: 'i2', verdict: 'failed', ref: 'CI-2' });
  await t.p.advance({ pipeline: 'demo', item: 'i2', resolve: 'skip', note: 'not needed' });
  await toWatch(t.p, 'i3', 'CI-3');
  await t.p.stop('demo');
  const again = t.again();
  again.syncWatches();
  assert.deepEqual(t.made, []);
});

test('watch: a status source that refuses the ref at restore is swallowed', async () => {
  const t = await restarted();
  await toWatch(t.p);
  const again = t.again();
  t.refuse.on = true;
  assert.doesNotThrow(() => again.syncWatches());
});

test('watch: a row the user cleared is not re-added by a later commit', async () => {
  const t = await restarted();
  await toWatch(t.p);
  t.rows.clear(); // clear_runners on the row
  await toWatch(t.p, 'i2', 'CI-2');
  assert.deepEqual(t.made.map((m) => m[1]), ['CI-1', 'CI-2'], 'only the new item enlisted a row');
});

test('watch: a re-added row of an item whose run is already final gives one externalLine', async () => {
  const t = await restarted();
  await toWatch(t.p);
  const again = t.again();
  again.syncWatches();
  again.syncWatches();
  assert.equal(t.made.length, 1);
  assert.deepEqual((await again.restartNotes(() => false, () => 'failed')).length, 1);
  const re = await again.externalLine({ source: 'ci', id: 'CI-1', to: 'failed' });
  assert.ok(typeof re === 'object' && /^\[pipeline demo\] "i1"/.test(re.line));
});

// ---- script steps ----
const SCRIPT = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
start: s
steps:
  s:
    kind: script
    command: [node, check.js, '{{item.id}}', 'attempt {{attempt}}', '{{branch}}']
    on: {'0': done, failed: escalate}
`;
const ONE = SCRIPT.replace(', {id: i2, title: Two}', '');

// A controller whose exec runs no process: every call is held at a gate until the test answers it. scriptDir makes a real folder per item, so workdir none can be seen to go.
function scripts(extra: Partial<PipelineDeps> = {}, o: { reports?: string } = {}) {
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), []));
  const scratch = tmp(), calls: { argv: string[]; cwd: string; timeoutMs: number }[] = [], killed: number[] = [], gate: ((r: ScriptRun) => void)[] = [];
  const s = setup({
    exec: (argv, x) => {
      const at = calls.length;
      calls.push({ argv, cwd: x.cwd, timeoutMs: x.timeoutMs });
      let res!: (r: ScriptRun) => void;
      const done = new Promise<ScriptRun>((r) => { res = r; });
      gate.push(res);
      return { done, kill: () => { killed.push(at + 1); } };
    },
    scriptDir: async (pid, branch, wd) => { const d = join(scratch, `${pid}-${wd}-${branch.replace(/\//g, '-')}-${calls.length}`); mkdirSync(d, { recursive: true }); return d; }, // a fresh folder per run, as the workspace dep makes one
    reportsDir: () => o.reports ?? `/reports/${scratch.length}`,
    ...extra,
  });
  const finish = async (run: ScriptRun, n = gate.length) => { for (const g of gate.splice(0, n)) g({ ...run }); await new Promise((r) => setImmediate(r)); };
  return { ...s, calls, killed, scratch, finish };
}
const movedOf = (log: PipelineEvent[]) => log.filter((e) => e.type === 'pipeline_moved') as Extract<PipelineEvent, { type: 'pipeline_moved' }>[];

test('script steps: the start step runs one command per item with whole-word placeholders and starts no agent', async () => {
  const s = scripts();
  await s.p.start({ spec: write(SCRIPT) });
  assert.equal(s.spawned.length, 0);
  assert.deepEqual(s.calls.map((c) => c.argv), [['node', 'check.js', 'i1', 'attempt 1', 'hatari/one'], ['node', 'check.js', 'i2', 'attempt 1', 'hatari/two']]);
  assert.deepEqual(s.calls.map((c) => c.timeoutMs), [600_000, 600_000], 'no timeout_s: the config default');
  await s.finish({ code: 0, stdout: 'ok\n', stderr: '' });
  assert.match(s.p.status('demo'), /^demo \[done\]: done 2 of all/);
  assert.deepEqual(movedOf(s.log).map((e) => [e.item, e.to, e.exit]), [['i1', 'done', 0], ['i2', 'done', 0]], 'the exit-code key 0 routed both, the exit rides along');
  assert.ok(s.log.some((e) => e.type === 'pipeline_advanced' && (e as Extract<PipelineEvent, { type: 'pipeline_advanced' }>).source === 'auto'));
  assert.equal(s.spawned.length, 0, 'a script step never starts an agent');
});

test('script steps: timeout_s of the step beats the config default', async () => {
  const s = scripts();
  await s.p.start({ spec: write(SCRIPT.replace('kind: script', 'kind: script\n    timeout_s: 5')) });
  assert.deepEqual(s.calls.map((c) => c.timeoutMs), [5_000, 5_000]);
});

test('script steps: a VERDICT line classifies the move, the last one wins, and REPORT passes on', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {partial: b, failed: escalate}').replace('start: s\nsteps:\n', 'start: s\nsteps:\n  b:\n    agent: {name: wb, role: coder}\n    workdir: none\n    prompt: finish {{item.id}}\n    on: {verified: done}\n')) });
  await s.finish({ code: 0, stdout: 'VERDICT: failed\nVERDICT: partial\nREPORT: /r/x.md\n', stderr: '' }); // code 0 alone would be verified: the last VERDICT line wins
  assert.equal(s.spawned.length, 1, 'the partial route entered the agent step');
  assert.equal(s.spawned[0].task, 'finish "i1"');
  assert.deepEqual(movedOf(s.log).map((e) => [e.to, e.verdict, e.exit, e.report]), [['b', 'partial', 0, '/r/x.md']]);
});

test('script steps: a REF line of the output feeds a following watch step', async () => {
  const watched: string[][] = [];
  const s = scripts({ checkSource: () => {}, watch: (src, ref, label) => { watched.push([src, ref, label]); } });
  await s.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {verified: w, failed: escalate}').replace('start: s\nsteps:\n', 'start: s\nsteps:\n  w:\n    kind: watch\n    status_source: ci\n    on: {verified: done}\n')) });
  await s.finish({ code: 0, stdout: 'VERDICT: verified\nREF: CI-9\n', stderr: '' });
  assert.deepEqual(watched, [['ci', 'CI-9', 'One']]);
  assert.match(s.p.status('demo'), /\| i1 \| w \|/);
});

test('script steps: a timeout and a spawn failure fail with their signatures and carry no exit', async () => {
  const esc = ONE.replace("on: {'0': done, failed: escalate}", 'on: {failed: escalate}');
  const s = scripts();
  await s.p.start({ spec: write(esc) });
  await s.finish({ code: null, stdout: '', stderr: '', timedOut: true });
  assert.deepEqual(movedOf(s.log).map((e) => [e.to, e.verdict, e.signature, e.exit]), [['escalate', 'failed', 'script-timeout', undefined]]);
  const t = scripts();
  await t.p.start({ spec: write(esc) });
  await t.finish({ code: null, stdout: '', stderr: '', error: 'spawn ENOENT' });
  assert.deepEqual(movedOf(t.log).map((e) => [e.to, e.signature, e.exit]), [['escalate', 'script-error', undefined]]);
  const u = scripts();
  await u.p.start({ spec: write(esc) });
  await u.finish({ code: 1, stdout: 'SIGNATURE: flaky-net\n', stderr: '' }); // a printed SIGNATURE passes on, no invented one
  assert.deepEqual(movedOf(u.log).map((e) => [e.signature, e.exit]), [['flaky-net', 1]]);
  assert.equal(movedOf(u.log).every((e) => e.signature !== '1' && e.signature !== 'exit 1'), true, 'no automatic exit-code signature');
});

test('script steps: the output lands in a log file and an escalation names its path', async () => {
  const reports = tmp();
  const s = scripts({}, { reports: join(reports, 'rep') });
  await s.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {}')) }); // nothing matches: escalate
  await s.finish({ code: 3, stdout: 'some\noutput\n', stderr: 'boom\n' });
  const file = join(reports, 'rep', 'one.s.log');
  assert.equal(readFileSync(file, 'utf8'), 'some\noutput\n[stderr]\nboom\n');
  assert.match(s.notices[0], new RegExp(`^ESCALATE: i1 s step s exit 3: no transition; log: ${file.replace(/\//g, '\\/')}$`));
});

test('script steps: stop kills the running commands; a pause lets them finish', async () => {
  const s = scripts();
  await s.p.start({ spec: write(SCRIPT) });
  await s.p.stop('demo');
  assert.deepEqual(s.killed, [1, 2]);
  await s.finish({ code: null, stdout: '', stderr: '' });
  assert.match(s.p.status('demo'), /\| i1 \| s \|/, 'a killed command of a stopped pipeline moves nothing');
  const t = scripts();
  await t.p.start({ spec: write(SCRIPT) });
  await t.p.stop('demo', true);
  assert.deepEqual(t.killed, [], 'a pause kills nothing');
  await t.finish({ code: 0, stdout: '', stderr: '' });
  assert.match(t.p.status('demo'), /done 2 of all/);
});

test('script steps: after a restart an in-flight script item tells the arbiter the failed call to make', async () => {
  const s = scripts();
  await s.p.start({ spec: write(SCRIPT) });
  const again = s.make();
  for (const e of JSON.parse(JSON.stringify(s.log)) as PipelineEvent[]) again.restore(e);
  assert.deepEqual(await again.restartNotes(() => false), [
    '[pipeline demo] "i1" step s: the command was interrupted by a restart and no answer will come from it; call pipeline_advance("demo","i1", verdict: "failed", signature: "script-error").',
    '[pipeline demo] "i2" step s: the command was interrupted by a restart and no answer will come from it; call pipeline_advance("demo","i2", verdict: "failed", signature: "script-error").',
  ]);
});

test('script steps: an escalated item resolves back into the script step and the command runs again; a plain retry is refused', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE) });
  await fails(() => s.p.advance({ pipeline: 'demo', item: 'i1', retry: true }), /step s is not an agent step: nothing to run again/); // while it works: a plain retry needs an agent to run again
  await s.finish({ code: 5, stdout: '', stderr: '' }); // no 5 key: the failed classification escalates
  assert.match(s.p.status('demo'), /escalated 1/);
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', resolve: 'retry' }), /ok: i1 s -> s/);
  assert.deepEqual(s.calls[1].argv, ['node', 'check.js', 'i1', 'attempt 1', 'hatari/one'], 'the attempts reset with the resolve');
  await s.finish({ code: 0, stdout: '', stderr: '' });
  assert.match(s.p.status('demo'), /done 1 of all/);
});

test('script steps: the Add-next control starts a queued item at a script start step and says the command runs', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE.replace('pool: 2', 'pool: 2\nescalate: {open_escalations: 1}')) });
  await s.finish({ code: 5, stdout: '', stderr: '' }); // escalates: the open-escalations cap holds every new item
  assert.match(await s.p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'i9', title: 'Nine' } }), /queued/);
  assert.match(await s.p.next('demo'), /ok: item i9 of pipeline demo started, the command runs/);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[1].argv.slice(0, 3), ['node', 'check.js', 'i9']);
});

test('script steps: parallel items get their own working folders, and a workdir none folder goes when the command ends', async () => {
  const s = scripts();
  await s.p.start({ spec: write(SCRIPT) });
  assert.equal(new Set(s.calls.map((c) => c.cwd)).size, 2, 'one folder per item branch');
  const t = scripts();
  await t.p.start({ spec: write(SCRIPT.replace('kind: script', 'kind: script\n    workdir: none')) });
  const cwds = t.calls.map((c) => c.cwd);
  assert.equal(new Set(cwds).size, 2);
  await t.finish({ code: 0, stdout: '', stderr: '' });
  assert.ok(!existsSync(cwds[0]) && !existsSync(cwds[1]), 'the fresh folders go');
  await s.finish({ code: 0, stdout: '', stderr: '' });
  assert.ok(existsSync(s.calls[0].cwd) && existsSync(s.calls[1].cwd), 'an item workdir stays');
});

test('script steps: an escalation of the move wakes the arbiter, a clean move wakes nobody', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {}')) }); // nothing matches: the move escalates
  await s.finish({ code: 3, stdout: '', stderr: '' });
  assert.equal(s.arbiterNotes.length, 1, 'one wake, as a dirty watch auto-move gives one line');
  assert.match(s.arbiterNotes[0], /^\[pipeline demo\] "i1" step s: the command ended with exit 3\.\nok: i1 s -> escalate\nESCALATE: i1 s step s exit 3: no transition$/);
  assert.match(s.notices[0], /^ESCALATE: i1 s step s exit 3: no transition$/, 'the chat line still reaches the user');
  const t = scripts();
  await t.p.start({ spec: write(ONE) });
  await t.finish({ code: 0, stdout: '', stderr: '' });
  assert.deepEqual(t.arbiterNotes, [], 'a clean move is quiet, exactly as a quiet watch auto-move');
});

test('script steps: the goal end kills a running command, as a stop does', async () => {
  const wide = (goal: number) => SCRIPT.replace(', {id: i2, title: Two}', ', {id: i2, title: Two}, {id: i3, title: Three}').replace('pool: 2', 'pool: 3').replace('goal: {done: all}', `goal: {done: ${goal}}`);
  const file = write(wide(3)), s = scripts();
  await s.p.start({ spec: file });
  writeFileSync(file, wide(2));
  await s.clock.advance(5_000); // the drift tick applies the edited goal: two done items now end the pipeline while the third command runs
  await s.finish({ code: 0, stdout: '', stderr: '' }, 2); // the first two commands answer: both reach done, the goal fires while the third still runs (a resolved command needs no kill)
  assert.deepEqual(s.killed, [3], 'the command of the third item dies with the pipeline');
  assert.equal(movedOf(s.log).filter((e) => e.item === 'i3').length, 0, 'the killed command moves nothing');
  assert.match(s.p.status('demo'), /^demo \[done\]: done 2 of 2/);
});

test('script steps: a stopped pipeline and a hand move both drop the workdir none folder', async () => {
  const t = scripts();
  await t.p.start({ spec: write(SCRIPT.replace('kind: script', 'kind: script\n    workdir: none')) });
  const cwds = t.calls.map((c) => c.cwd);
  await t.p.stop('demo');
  await t.finish({ code: null, stdout: '', stderr: '' });
  assert.ok(!existsSync(cwds[0]) && !existsSync(cwds[1]), 'the folders of killed commands go too');
  const u = scripts();
  await u.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {verified: done, failed: escalate}').replace('kind: script', 'kind: script\n    workdir: none')) });
  assert.match(await u.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'verified' }), /ok: i1 s -> done/, 'the arbiter routes the item away by hand while the command works');
  await u.finish({ code: 0, stdout: '', stderr: '' });
  assert.ok(!existsSync(u.calls[0].cwd), 'the folder of a command whose item moved by hand goes');
  assert.equal(u.log.filter((e) => e.type === 'pipeline_advanced').length, 0, 'the late result moves nothing');
});

test('script steps: a reroute back into the step while its command runs kills the old command first', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE.replace("on: {'0': done, failed: escalate}", 'on: {failed: s, verified: done}')) });
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }), /ok: i1 s -> s/, 'the arbiter routes the in-flight item back into the step');
  assert.deepEqual(s.killed, [1], 'the running command dies before the new one starts');
  assert.equal(s.calls.length, 2, 'the command starts again');
  await s.finish({ code: 0, stdout: '', stderr: '' }); // both commands answer: the old one is stale
  assert.deepEqual(movedOf(s.log).filter((e) => e.to === 'done').map((e) => e.item), ['i1'], 'only the new command result moves the item on');
  assert.equal(s.log.filter((e) => e.type === 'pipeline_advanced').length, 1, 'one auto move, not two');
});

test('script steps: a reroute into the same workdir-none step leaves the replacement its folder', async () => {
  const s = scripts();
  await s.p.start({ spec: write(ONE.replace('kind: script', 'kind: script\n    workdir: none').replace("on: {'0': done, failed: escalate}", 'on: {failed: s, verified: done}')) });
  const old = s.calls[0].cwd;
  assert.match(await s.p.advance({ pipeline: 'demo', item: 'i1', verdict: 'failed' }), /ok: i1 s -> s/, 'the arbiter routes the in-flight item back into the step while the command hangs');
  const cur = s.calls[1].cwd;
  assert.notEqual(cur, old, 'the replacement runs in its own fresh folder');
  await s.finish({ code: null, stdout: '', stderr: '' }, 1); // the killed command answers: its own folder goes, the replacement keeps its
  assert.ok(!existsSync(old) && existsSync(cur), 'the folder of the replacement survives the old cleanup');
  await s.finish({ code: 0, stdout: '', stderr: '' }); // the replacement ends: the item completes, its folder goes
  assert.ok(!existsSync(cur));
  assert.deepEqual(movedOf(s.log).filter((e) => e.to === 'done').map((e) => e.item), ['i1'], 'the run completes');
});

test('script steps: two items of one title write two logs, named after their branches', async () => {
  const reports = tmp();
  const s = scripts({}, { reports });
  await s.p.start({ spec: write(SCRIPT.replace('{id: i1, title: One}, {id: i2, title: Two}', '{id: i1, title: Same}, {id: i2, title: Same}')) });
  await s.finish({ code: 3, stdout: '', stderr: '' }); // both escalate, each note names its own log
  assert.ok(existsSync(join(reports, 'same.s.log')) && existsSync(join(reports, 'same-2.s.log')), 'the -2 of the second branch tells the logs apart');
  assert.deepEqual([...new Set(s.notices.filter((n) => n.includes('log: ')).map((n) => n.split('log: ')[1]))].sort(), [join(reports, 'same-2.s.log'), join(reports, 'same.s.log')]);
});

test('a list file obeys limits.maxItems of the config: the default 500, then a set value', async () => {
  const dir = tmp(), list = join(dir, 'items.jsonl');
  const lines = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ id: `f${i}`, title: `T${i}` })).join('\n') + '\n';
  const spec = SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`);
  writeFileSync(list, lines(540));
  await fails(() => setup().p.start({ spec: write(spec) }), /list file has 540 items, at most 500 \(limits\.maxItems of pipelines\.json\)/);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { maxItems: 540 } }), []));
  try {
    const { p, spawned } = setup();
    await p.start({ spec: write(spec) });
    assert.equal(spawned.length, 2); // pool 2: the raised cap does not stop a start
    assert.match(p.status('demo'), /in progress 2/);
    writeFileSync(list, lines(541));
    await fails(() => setup().p.start({ spec: write(spec) }), /list file has 541 items, at most 540 \(limits\.maxItems of pipelines\.json\)/);
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
});

test('a ticket field: a list-file item and a new_item keep it, a blank one is refused', async () => {
  const dir = tmp(), list = join(dir, 'items.jsonl');
  writeFileSync(list, '{"id":"f1","title":"First","ticket":"JIRA-1"}\n');
  const spec = SPEC.replace(/source: .*\n/, `source: {kind: list, file: ${list}}\n`).replace('pool: 2', 'pool: 1');
  const { p, log } = setup();
  await p.start({ spec: write(spec) });
  assert.equal((log.find((e) => e.type === 'pipeline_item_added') as { item: { ticket?: string } }).item.ticket, 'JIRA-1'); // the JSONL intake keeps the field
  assert.match(await p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x1', title: 'Extra', ticket: ' JIRA-2 ' } }), /ok: item x1 queued/);
  assert.equal((log.find((e) => e.type === 'pipeline_item_queued') as { item: { ticket?: string } }).item.ticket, 'JIRA-2'); // the @add intake keeps it, trimmed
  await fails(() => p.advance({ pipeline: 'demo', item: '@add', new_item: { id: 'x2', title: 'Two', ticket: '  ' } }), /item: ticket: Too small/); // trimmed to empty: refused
});
