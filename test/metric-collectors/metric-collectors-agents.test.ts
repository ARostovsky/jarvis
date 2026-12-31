// Metric collectors wiring in agents.ts: prompt, arbiter-only tools, approval note, panel from the sink, allow list resync. Fake SDK and a fake metric collector, no API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testCollectorConfig, testRunnersConfig } from '../../e2e/runners-config-file.ts';
import { resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';
import { getCollectorConfig, resolveCollectorConfig, setCollectorConfig } from '../../src/metric-collectors/metric-collectors-config.ts';
import { hashCollectorFolder } from '../../src/metric-collectors/metric-collector-sources.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-collectors-agents-test-')));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.XDG_CONFIG_HOME = join(tmp, 'config');
setRunnersConfig(resolveRunnersConfig(testRunnersConfig(join(tmp, 'runner-sources')), [], join(tmp, 'data')));
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(join(tmp, 'config', 'jarvis', 'metric-collectors')), [])); // the metric collectors folder comes from the config
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, ARBITER, approveMetricCollector, setWorkspaceMetricCollectors } = await import('../../src/agents/agents.ts');
const { REPO_ROOT } = await import('../../src/runners/runners-wiring.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const until = async (f: () => boolean, n = 200) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
const settled = (id: string, before: number) => until(() => log(id).slice(before).some((e) => e.type === 'result' && e.agentId === ARBITER));
const notes = join(tmp, 'notes');
const collectorsOff = () => { const on = getCollectorConfig(); setCollectorConfig({ ...on, enabled: false }); return () => setCollectorConfig(on); };

const ctl = join(tmp, 'ctl.json');
const draft = (name: string) => {
  const d = join(tmp, 'drafts', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name, description: 'fake metrics', command: [process.execPath, 'run.mjs'], pollS: 1, env: { set: { CTL: ctl } } }));
  writeFileSync(join(d, 'run.mjs'), `import {readFileSync} from 'node:fs';console.log(readFileSync(process.env.CTL,'utf8'));\n`);
  return d;
};
writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'q', label: 'Queue', group: 'Load', value: 4, unit: 'req' }, { id: 'v', label: 'Verdict', value: 'ok', state: 'ok' }] }));

test('the arbiter prompt carries the metric collectors paragraph; without a notes folder the offer stays and the decision note degrades to a warning', () => {
  const w = addWorkspace('mprompt', undefined, {}, notes), bare = addWorkspace('mprompt bare');
  const p = w.arbiterPrompt(), b = bare.arbiterPrompt();
  for (const s of ['list_metric_collectors', 'metric_collector_status', 'Offer to build a metric collector', join(REPO_ROOT, 'templates', 'metric-collector', 'SKILL.md')]) assert.ok(p.includes(s), s);
  assert.ok(existsSync(join(REPO_ROOT, 'templates', 'metric-collector', 'SKILL.md')));
  // the proposal works everywhere: the offer text and the template path stay, only the record clause goes
  for (const s of ['metric_collector_status', 'Offer to build a metric collector', 'propose_metric_collector', join(REPO_ROOT, 'templates', 'metric-collector', 'SKILL.md'), 'no notes folder']) assert.ok(b.includes(s), s);
  assert.ok(!b.includes('metric-collectors.md'));
  const restore = collectorsOff();
  try { assert.ok(!w.arbiterPrompt().includes('metric_collector_status')); } finally { restore(); }
});

test('only the arbiter gets the metric collector tools, and not with the feature off', async () => {
  const w = addWorkspace('mtools', undefined, {}, notes), id = w.meta.id;
  let n = log(id).length;
  w.tellArbiter('option allowedTools');
  await settled(id, n);
  const arb = log(id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text).join('\n');
  for (const t of ['list_metric_collectors', 'metric_collector_status']) assert.ok(arb.includes(`mcp__jarvis__${t}`), t);
  w.tellArbiter('tool mcp__jarvis__spawn_agent {"name":"lead","task":"option allowedTools","lead":true}\nresult');
  await until(() => log(id).some((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)));
  const sub = log(id).find((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)).text;
  for (const t of ['list_metric_collectors', 'metric_collector_status']) assert.ok(!sub.includes(t), t);
  const restore = collectorsOff(); // a new session reads it
  try {
    const off = addWorkspace('mtools off', undefined, {}, notes);
    n = log(off.meta.id).length;
    off.tellArbiter('option allowedTools');
    await settled(off.meta.id, n);
    const txt = log(off.meta.id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text).join('\n');
    // the collectors config is their own off-switch: the runner tools stay, the collector tools go (board_post is always there)
    assert.ok(txt.includes('mcp__jarvis__board_post') && txt.includes('mcp__jarvis__watch_runners') && !txt.includes('metric_collector_status'));
  } finally { restore(); }
});

test('a metric collector: propose, approve (note), panel from the sink, tools, allow list resync, no panel event in the log', async () => {
  const w = addWorkspace('mflow', undefined, {}, notes), id = w.meta.id;
  const call = async (name: string, input: object) => {
    const n = log(id).length;
    w.tellArbiter(`tool mcp__jarvis__${name} ${JSON.stringify(input)}\nresult`);
    await settled(id, n);
    return log(id).slice(n).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string).join('\n');
  };
  assert.match(await call('list_metric_collectors', {}), /no approved metric collector is enabled/);
  assert.match(await call('propose_metric_collector', { name: 'fakem', dir: draft('fakem'), report: 'metric-collector-check OK' }), /approval card is waiting/);
  const before = log(id).length;
  approveMetricCollector('fakem', w.proposals().at(-1).hash);
  await settled(id, before);
  const note = log(id).slice(before).find((e) => e.type === 'routed' && /approved metric collector fakem/.test(e.text));
  assert.ok(note && /Metrics panel/.test(note.text) && !/watch_runners/.test(note.text));
  // the sink polls it and builds the panel (the empty panel is published from the start now, so wait for the source); the panel is never written to the log
  const panel = () => w.panels.panels().find((p) => p.panelId === 'metrics') as any;
  await until(() => panel()?.data?.sources?.some((s: any) => s.name === 'fakem'));
  assert.equal(panel().data.sources[0].name, 'fakem');
  assert.equal(panel().data.sources[0].state, 'ok');
  assert.deepEqual(panel().data.sources[0].metrics.map((m: any) => m.id), ['q', 'v']);
  assert.equal(log(id).filter((e) => e.type === 'panel' && e.panelId === 'metrics').length, 0);
  assert.ok(existsSync(join(tmp, 'data', 'jarvis', 'metric-collector-samples.jsonl')));
  // the tools: the collector is listed by list_metric_collectors; metric_collector_status reads memory
  const listed = JSON.parse(await call('list_metric_collectors', {}));
  assert.deepEqual([listed.length, listed[0].name, listed[0].pollS], [1, 'fakem', 1]);
  const st = JSON.parse(await call('metric_collector_status', { name: 'fakem' }));
  assert.deepEqual([st.source, st.state, st.metrics.map((m: any) => [m.id, m.value, m.unit])], ['fakem', 'ok', [['q', 4, 'req'], ['v', 'ok', undefined]]]);
  // the allow list: another collector only, the panel is re-published empty (the stub basis); empty list = all approved, the collector is back
  setWorkspaceMetricCollectors(id, ['other']);
  await until(() => panel().data.sources.length === 0);
  assert.match(await call('list_metric_collectors', {}), /no approved metric collector is enabled/);
  setWorkspaceMetricCollectors(id, []);
  await until(() => panel().data.sources.some((s: any) => s.name === 'fakem'));
  assert.equal(panel().data.sources[0].name, 'fakem');
});

// A workspace without a notes folder still gets propose_metric_collector: the tool is in the arbiter's list, the
// proposal succeeds with a warning, and the approval card still decides (nothing is usable before the click).
test('no notes folder: the arbiter still gets propose_metric_collector, the proposal warns, the approval card still decides', async () => {
  const w = addWorkspace('mbare'), id = w.meta.id;
  const call = async (name: string, input: object) => {
    const n = log(id).length;
    w.tellArbiter(`tool mcp__jarvis__${name} ${JSON.stringify(input)}\nresult`);
    await settled(id, n);
    return log(id).slice(n).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string).join('\n');
  };
  let n = log(id).length;
  w.tellArbiter('option allowedTools');
  await settled(id, n);
  assert.ok(log(id).slice(n).some((e) => e.type === 'text' && e.agentId === ARBITER && e.text.includes('mcp__jarvis__propose_metric_collector')), 'the propose tool is in the arbiter list');
  const listed = async () => JSON.parse(await call('list_metric_collectors', {})) as any[];
  assert.ok(!(await listed()).some((c) => c.name === 'barec')); // another test's approved collector may show, barec does not: approval still required
  const out = await call('propose_metric_collector', { name: 'barec', dir: draft('barec'), report: 'metric-collector-check OK' });
  assert.match(out, /approval card is waiting/);
  assert.match(out, /no notes folder/); // the degrade warning, not a withheld tool
  assert.equal(w.proposals().length, 1);
  assert.ok(!(await listed()).some((c) => c.name === 'barec')); // not usable before the click
  assert.match(await call('metric_collector_status', { name: 'barec' }), /no metric collector named/);
  const before = log(id).length;
  approveMetricCollector('barec', w.proposals().at(-1).hash);
  await settled(id, before);
  const note = log(id).slice(before).find((e) => e.type === 'routed' && /approved metric collector barec/.test(e.text));
  assert.ok(note && /no notes folder, the approval is not recorded/.test(note.text));
  assert.ok((await listed()).some((c) => c.name === 'barec')); // usable after the click
});

// An approved collector with no good poll is never reported as "not shown": first no poll has finished, then every poll fails.
test('metric_collector_status of an approved collector with no good poll: pending, then the failure, also in a new workspace', async () => {
  const caller = (w: ReturnType<typeof addWorkspace>) => async (name: string, input: object) => {
    const id = w.meta.id, n = log(id).length;
    w.tellArbiter(`tool mcp__jarvis__${name} ${JSON.stringify(input)}\nresult`);
    await settled(id, n);
    return log(id).slice(n).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string).join('\n');
  };
  const w = addWorkspace('mfail'), call = caller(w), gate = join(tmp, 'gate'), dir = draft('failc');
  // the first poll hangs until the gate file exists, then every poll fails; a long tick keeps it in the backoff for the rest of the test
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, name: 'failc', description: 'fails', command: [process.execPath, 'run.mjs'], pollS: 600, timeoutS: 30, env: { set: { GATE: gate } } }));
  writeFileSync(join(dir, 'run.mjs'), `import {existsSync} from 'node:fs';while(!existsSync(process.env.GATE))await new Promise((r)=>setTimeout(r,20));console.error('no backend');process.exit(1);\n`);
  await call('propose_metric_collector', { name: 'failc', dir, report: 'metric-collector-check OK' });
  const before = log(w.meta.id).length;
  approveMetricCollector('failc', w.proposals().at(-1).hash);
  await settled(w.meta.id, before);
  assert.match(await call('metric_collector_status', { name: 'failc' }), /approved and enabled in this workspace, but no poll of it has finished yet/);
  writeFileSync(gate, '');
  const failed = (x: ReturnType<typeof addWorkspace>) => (x.panels.panels().find((p) => p.panelId === 'metrics') as any)?.data?.sources?.some((s: any) => s.name === 'failc' && s.state === 'failed');
  await until(() => failed(w));
  const w2 = addWorkspace('mfail2');
  await until(() => failed(w2));
  const st = JSON.parse(await caller(w2)('metric_collector_status', { name: 'failc' }));
  assert.deepEqual([st.source, st.state, st.error, st.metrics], ['failc', 'failed', 'no backend', []]);
});

// The dependents guard: an out-of-band edit flips an approved collector to 'changed' at its next poll, and each
// workspace whose pipelines tick on it gets one system note that names the collector and the pipelines. A collector
// nothing depends on stays as quiet as before.
test('an out-of-band edit of a collector with dependents wakes the arbiter once per flip; no dependents, no note - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  const w = addWorkspace('mflip', undefined, {}, notes), id = w.meta.id;
  const dir = getCollectorConfig().paths.sourcesDir;
  const make = (name: string) => {
    const d = join(dir, name);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name, description: name, command: [process.execPath, 'run.mjs'], pollS: 1, timeoutS: 5, env: { set: { CTL: ctl } } }));
    writeFileSync(join(d, 'run.mjs'), "import {readFileSync} from 'node:fs';console.log(readFileSync(process.env.CTL,'utf8'));\n");
    approveMetricCollector(name, hashCollectorFolder(d).sha256);
    return join(d, 'run.mjs');
  };
  const depFile = make('flipdep'), quietFile = make('flipquiet');
  // a pipeline spec of this workspace ticks on flipdep: the dependents join reads the catalog
  const cat = join(tmp, 'data', 'jarvis', 'workspaces', id, 'pipelines');
  mkdirSync(cat, { recursive: true });
  writeFileSync(join(cat, 'eval.yaml'), 'pipeline: eval\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: {metrics: [{name: flipdep, actionRow: q}], every: 60, min: 1, max: 3}\nstart: a\nsteps:\n  a:\n    prompt: do a\n    on: {verified: done}\n');
  const panel = () => w.panels.panels().find((p) => p.panelId === 'metrics') as any;
  await until(() => panel()?.data?.sources?.some((s: any) => s.name === 'flipdep'));
  const sysNotes = () => log(id).filter((e) => e.type === 'routed' && e.from === 'system').map((e) => e.text as string);
  writeFileSync(depFile, `${readFileSync(depFile, 'utf8')}\n`); // the out-of-band edit
  await until(() => sysNotes().some((t) => /flipdep/.test(t) && /eval/.test(t)));
  assert.match(sysNotes().find((t) => /flipdep/.test(t))!, /files changed since approval/);
  await new Promise((r) => setTimeout(r, 2500)); // a few more polls of the same flip
  assert.equal(sysNotes().filter((t) => /flipdep/.test(t)).length, 1, 'one note per flip, not per poll');
  writeFileSync(quietFile, `${readFileSync(quietFile, 'utf8')}\n`); // a collector no pipeline names
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(log(id).filter((e) => e.type === 'routed' && e.from === 'system' && /flipquiet/.test(e.text)).length, 0, 'no dependents: no note');
  assert.equal(panel().data.sources.find((s: any) => s.name === 'flipdep')?.state, 'stale', 'the flipped collector reads as stale');
});
