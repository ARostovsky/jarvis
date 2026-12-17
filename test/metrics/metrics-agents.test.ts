// Metrics wiring in agents.ts: prompt, arbiter-only tools, approval note by kind, panel from the sink, allow list resync. Fake SDK and a fake metric source, no API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-metrics-agents-test-')));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
const { testRunnersConfig } = await import('../../e2e/runners-config-file.ts');
const { resolveRunnersConfig, setRunnersConfig } = await import('../../src/runners/runners-config.ts');
setRunnersConfig(resolveRunnersConfig(testRunnersConfig(join(tmp, 'runner-sources')), [], tmp));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_PLAYWRIGHT = '0';
const { addWorkspace, ARBITER, approveRunnerSource, setWorkspaceRunnerSources } = await import('../../src/agents/agents.ts');
const { REPO_ROOT } = await import('../../src/runners/runners-wiring.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const until = async (f: () => boolean, n = 200) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
const settled = (id: string, before: number) => until(() => log(id).slice(before).some((e) => e.type === 'result' && e.agentId === ARBITER));
const notes = join(tmp, 'notes');

const ctl = join(tmp, 'ctl.json');
const draft = (name: string) => {
  const d = join(tmp, 'drafts', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name, kind: 'metrics', description: 'fake metrics', command: [process.execPath, 'run.mjs'], pollS: 1, env: { set: { CTL: ctl } } }));
  writeFileSync(join(d, 'run.mjs'), `import {readFileSync} from 'node:fs';console.log(readFileSync(process.env.CTL,'utf8'));\n`);
  return d;
};
writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'q', label: 'Queue', group: 'Load', value: 4, unit: 'req' }, { id: 'v', label: 'Verdict', value: 'ok', state: 'ok' }] }));

test('the arbiter prompt carries the metrics paragraph; the template path needs a notes folder', () => {
  const w = addWorkspace('mprompt', undefined, {}, notes), bare = addWorkspace('mprompt bare');
  const p = w.arbiterPrompt(), b = bare.arbiterPrompt();
  for (const s of ['list_metric_sources', 'metrics_status', 'Offer to build a metric source', join(REPO_ROOT, 'templates', 'metric-source', 'SKILL.md')]) assert.ok(p.includes(s), s);
  assert.ok(existsSync(join(REPO_ROOT, 'templates', 'metric-source', 'SKILL.md')));
  assert.ok(b.includes('metrics_status') && !b.includes('metric-source/SKILL.md'));
  process.env.JARVIS_METRICS = '0';
  try { assert.ok(!w.arbiterPrompt().includes('metrics_status')); } finally { delete process.env.JARVIS_METRICS; }
});

test('only the arbiter gets the metrics tools, and not with JARVIS_METRICS=0', async () => {
  const w = addWorkspace('mtools', undefined, {}, notes), id = w.meta.id;
  let n = log(id).length;
  w.tellArbiter('option allowedTools');
  await settled(id, n);
  const arb = log(id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text).join('\n');
  for (const t of ['list_metric_sources', 'metrics_status']) assert.ok(arb.includes(`mcp__jarvis__${t}`), t);
  w.tellArbiter('tool mcp__jarvis__spawn_agent {"name":"lead","task":"option allowedTools","lead":true}\nresult');
  await until(() => log(id).some((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)));
  const sub = log(id).find((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)).text;
  for (const t of ['list_metric_sources', 'metrics_status']) assert.ok(!sub.includes(t), t);
  process.env.JARVIS_METRICS = '0'; // a new session reads it
  try {
    const off = addWorkspace('mtools off', undefined, {}, notes);
    n = log(off.meta.id).length;
    off.tellArbiter('option allowedTools');
    await settled(off.meta.id, n);
    const txt = log(off.meta.id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text).join('\n');
    assert.ok(txt.includes('mcp__jarvis__watch_runners') && !txt.includes('metrics_status'));
  } finally { delete process.env.JARVIS_METRICS; }
});

test('a metric source: propose, approve (note by kind), panel from the sink, tools, allow list resync, no panel event in the log', async () => {
  const w = addWorkspace('mflow', undefined, {}, notes), id = w.meta.id;
  const call = async (name: string, input: object) => {
    const n = log(id).length;
    w.tellArbiter(`tool mcp__jarvis__${name} ${JSON.stringify(input)}\nresult`);
    await settled(id, n);
    return log(id).slice(n).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string).join('\n');
  };
  assert.match(await call('list_metric_sources', {}), /no approved metric source is enabled/);
  assert.match(await call('metrics_status', {}), /no metric source is shown/);
  assert.match(await call('propose_runner_source', { name: 'fakem', dir: draft('fakem'), report: 'runner-check OK' }), /approval card is waiting/);
  const before = log(id).length;
  approveRunnerSource('fakem', w.proposals().at(-1).hash);
  await settled(id, before);
  const note = log(id).slice(before).find((e) => e.type === 'routed' && /approved metric source fakem/.test(e.text));
  assert.ok(note && /Metrics panel/.test(note.text) && !/watch_jobs/.test(note.text));
  // the sink polls it and builds the panel; the panel is never written to the log
  await until(() => w.panels.panels().some((p) => p.panelId === 'metrics'));
  const panel = () => w.panels.panels().find((p) => p.panelId === 'metrics') as any;
  assert.equal(panel().data.sources[0].name, 'fakem');
  assert.equal(panel().data.sources[0].state, 'ok');
  assert.deepEqual(panel().data.sources[0].metrics.map((m: any) => m.id), ['q', 'v']);
  assert.equal(log(id).filter((e) => e.type === 'panel' && e.panelId === 'metrics').length, 0);
  assert.ok(existsSync(join(tmp, 'data', 'jarvis', 'metrics-samples.jsonl')));
  // the tools: the metric source is listed by list_metric_sources and not by list_job_sources; metrics_status reads memory
  const listed = JSON.parse(await call('list_metric_sources', {}));
  assert.deepEqual([listed.length, listed[0].name, listed[0].pollS], [1, 'fakem', 1]);
  assert.match(await call('list_runner_sources', {}), /no approved runner source is enabled/);
  const st = JSON.parse(await call('metrics_status', {}));
  assert.deepEqual([st[0].source, st[0].state, st[0].metrics.map((m: any) => [m.id, m.value, m.unit])], ['fakem', 'ok', [['q', 4, 'req'], ['v', 'ok', undefined]]]);
  assert.match(await call('watch_runners', { source: 'fakem', ids: ['a'] }), /is a metric source, not a runner source/);
  // the allow list: another source only, the panel goes; empty list = all approved, it comes back
  setWorkspaceRunnerSources(id, ['other']);
  await until(() => !panel());
  assert.match(await call('list_metric_sources', {}), /no approved metric source is enabled/);
  setWorkspaceRunnerSources(id, []);
  await until(() => !!panel());
  assert.equal(panel().data.sources[0].name, 'fakem');
});
