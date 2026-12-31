// host_load: the tool every agent gets on top of the "host-metrics" collector. Fake SDK and a fake collector draft, no API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testCollectorConfig, testRunnersConfig } from '../../e2e/runners-config-file.ts';
// No static import of src/ here: modules like local-file resolve DATA_DIR at load, and a static import would
// pin it to the real home before the env below switches it to the throwaway dir.
const { resolveRunnersConfig, setRunnersConfig } = await import('../../src/runners/runners-config.ts');
const { getCollectorConfig, resolveCollectorConfig, setCollectorConfig } = await import('../../src/metric-collectors/metric-collectors-config.ts');

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-host-load-test-')));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.XDG_CONFIG_HOME = join(tmp, 'config');
setRunnersConfig(resolveRunnersConfig(testRunnersConfig(join(tmp, 'runner-sources')), [], join(tmp, 'data')));
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(join(tmp, 'config', 'jarvis', 'metric-collectors')), [])); // the metric collectors folder comes from the config
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, ARBITER, approveMetricCollector } = await import('../../src/agents/agents.ts');
const { ARBITER_PROMPT, BOARD_PROMPT, HOST_LOAD_RULES, HOST_LOAD_SPAWN_RULES, LEAD_PROMPT } = await import('../../src/agents/agents-prompts.ts');
const { setGlobalEnabled } = await import('../../src/metric-collectors/metric-collector-settings.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const settled = (id: string, before: number) => new Promise((done, fail) => { const t = setInterval(() => { if (log(id).slice(before).some((e) => e.type === 'result' && e.agentId === ARBITER)) { clearInterval(t); done(true); } }, 50); setTimeout(() => { clearInterval(t); fail(new Error('no arbiter result')); }, 15_000); });
const textsOf = (id: string, from: number) => log(id).slice(from).filter((e) => e.type === 'text').map((e) => e.text as string);
const notes = join(tmp, 'notes');
const collectorsOff = () => { const on = getCollectorConfig(); setCollectorConfig({ ...on, enabled: false }); return () => setCollectorConfig(on); };

// A host-metrics draft: run.mjs prints whatever the ctl file holds, so a test flips the sample by rewriting it.
const ctl = join(tmp, 'ctl.json');
const draft = () => {
  const d = join(tmp, 'drafts', 'host-metrics');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name: 'host-metrics', description: 'fake host load', command: [process.execPath, 'run.mjs'], pollS: 1, env: { set: { CTL: ctl } } }));
  writeFileSync(join(d, 'run.mjs'), `import {readFileSync} from 'node:fs';console.log(readFileSync(process.env.CTL,'utf8'));\n`);
  return d;
};

test('host_load falls back to the os probe, not stale, when no workspace allows the collector: the hub never polls it', async () => {
  const w = addWorkspace('hl-nobody', undefined, {}, notes, undefined, undefined, ['other']), id = w.meta.id; // the list excludes host-metrics
  writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'load1', label: 'Load 1m', value: 2.3 }] }));
  const n = log(id).length;
  w.tellArbiter(`tool mcp__jarvis__propose_metric_collector ${JSON.stringify({ name: 'host-metrics', dir: draft(), report: 'metric-collector-check OK' })}\nresult`);
  for (let i = 0; i < 150; i++) { if (log(id).slice(n).some((e) => e.type === 'metric_collector_proposed')) break; await new Promise((s) => setTimeout(s, 100)); }
  approveMetricCollector('host-metrics', log(id).slice(n).find((e) => e.type === 'metric_collector_proposed').hash);
  const load = async () => {
    const m = log(id).length;
    w.tellArbiter('tool mcp__jarvis__host_load {}\nresult');
    for (let i = 0; i < 150; i++) {
      const r = log(id).slice(m).filter((e) => e.type === 'result' && e.agentId === ARBITER).at(-1);
      if (r && typeof r.text === 'string' && r.text.includes('"status"')) return JSON.parse(r.text);
      await new Promise((s) => setTimeout(s, 100));
    }
    throw new Error('no host_load result');
  };
  const silent = await load();
  assert.equal(silent.status, 'fallback'); // approved but never polled: the built-in os probe answers, not the collector
  assert.ok(['ok', 'hold', 'bad'].includes(silent.verdict) && typeof silent.values.load1 === 'number' && silent.ageS === 0);
  rmSync(join(getCollectorConfig().paths.sourcesDir, 'host-metrics'), { recursive: true, force: true }); // the next test starts from no folder again
});

test('every agent gets host_load pre-approved and the pacing rule, whatever the collectors switch', async () => {
  assert.ok(BOARD_PROMPT.includes(HOST_LOAD_RULES) && ARBITER_PROMPT.includes(HOST_LOAD_RULES)); // workers, leads and the arbiter
  assert.ok(ARBITER_PROMPT.includes(HOST_LOAD_SPAWN_RULES) && LEAD_PROMPT.includes(HOST_LOAD_SPAWN_RULES)); // only the prompts of sessions with spawn_agent carry the spawn pacing rule
  assert.ok(!BOARD_PROMPT.includes(HOST_LOAD_SPAWN_RULES) && !HOST_LOAD_RULES.includes('spawn_agent')); // a plain agent has no spawn_agent
  const w = addWorkspace('hl-all', undefined, {}, notes), id = w.meta.id;
  const ask = async (script: string) => { const n = log(id).length; w.tellArbiter(script); await settled(id, n); return textsOf(id, n).join('\n'); };
  assert.ok((await ask('option allowedTools')).includes('mcp__jarvis__host_load')); // the arbiter
  const spawn = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'wk', task: 'option allowedTools' })}\nresult`;
  const n = log(id).length;
  w.tellArbiter(spawn);
  await new Promise((done, fail) => { const t = setInterval(() => { if (log(id).some((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text))) { clearInterval(t); done(true); } }, 50); setTimeout(() => { clearInterval(t); fail(new Error('no worker allowedTools')); }, 15_000); });
  const sub = log(id).find((e) => e.type === 'text' && e.agentId !== ARBITER && /allowedTools=/.test(e.text)).text;
  assert.ok(sub.includes('mcp__jarvis__host_load') && !sub.includes('metric_collector_status')); // a depth-1 worker, and no arbiter-only collector tool
  const restore = collectorsOff(); // the tool is not gated by the collectors switch
  try {
    const off = addWorkspace('hl-all-off', undefined, {}, notes);
    const m = log(off.meta.id).length;
    off.tellArbiter('option allowedTools');
    await settled(off.meta.id, m);
    assert.ok(textsOf(off.meta.id, m).join('\n').includes('mcp__jarvis__host_load'));
  } finally { restore(); }
});

test('host_load answers from the hub sample: ok with values, then hold, bad, stale, and the fallback probe on the silent branches - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  const w = addWorkspace('hl-flow', undefined, {}, notes), id = w.meta.id;
  // A queued turn (the approval note) ends with an empty result first, so wait for the result that carries the tool's JSON.
  const load = async () => {
    const n = log(id).length;
    w.tellArbiter('tool mcp__jarvis__host_load {}\nresult');
    for (let i = 0; i < 150; i++) {
      const r = log(id).slice(n).filter((e) => e.type === 'result' && e.agentId === ARBITER).at(-1);
      if (r && typeof r.text === 'string' && r.text.includes('"status"')) return JSON.parse(r.text);
      await new Promise((s) => setTimeout(s, 100));
    }
    throw new Error('no host_load result');
  };
  const untilStatus = async (want: string) => { for (let i = 0; i < 50; i++) { if ((await load()).status === want) return; await new Promise((r) => setTimeout(r, 300)); } assert.equal((await load()).status, want); };

  const bare = await load();
  assert.equal(bare.status, 'fallback'); // no folder yet: the built-in os probe answers
  assert.ok(['ok', 'hold', 'bad'].includes(bare.verdict) && typeof bare.values.load1 === 'number' && bare.ageS === 0);
  writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'load1', label: 'Load 1m', value: 2.3 }, { id: 'ramUsedPct', label: 'RAM used', value: 54, unit: '%' }, { id: 'diskFreePct', label: 'Disk free', value: 21 }] }));
  const n = log(id).length;
  w.tellArbiter(`tool mcp__jarvis__propose_metric_collector ${JSON.stringify({ name: 'host-metrics', dir: draft(), report: 'metric-collector-check OK' })}\nresult`);
  for (let i = 0; i < 150; i++) { if (log(id).slice(n).some((e) => e.type === 'metric_collector_proposed')) break; await new Promise((s) => setTimeout(s, 100)); }
  approveMetricCollector('host-metrics', log(id).slice(n).find((e) => e.type === 'metric_collector_proposed').hash);
  await untilStatus('ok'); // the sink polls it, the hub caches the sample
  const good = await load();
  assert.equal(good.verdict, 'ok');
  assert.deepEqual(good.values, { load1: 2.3, ramUsedPct: 54, diskFreePct: 21 });
  assert.equal(typeof good.ageS, 'number');

  writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'load1', label: 'Load 1m', value: 9, state: 'warn' }] }));
  for (let i = 0; i < 50; i++) { if ((await load()).verdict === 'hold') break; await new Promise((r) => setTimeout(r, 300)); }
  assert.equal((await load()).verdict, 'hold'); // a warn metric maps to hold
  writeFileSync(ctl, JSON.stringify({ schema: 1, metrics: [{ id: 'load1', label: 'Load 1m', value: 99, state: 'bad' }] }));
  for (let i = 0; i < 50; i++) { if ((await load()).verdict === 'bad') break; await new Promise((r) => setTimeout(r, 300)); }
  assert.equal((await load()).verdict, 'bad'); // a bad metric maps to bad

  writeFileSync(ctl, 'this is no json'); // the poll fails, no good sample within the hub's stale window
  await untilStatus('stale');
  assert.deepEqual(await load(), { verdict: null, values: null, ageS: null, status: 'stale' });
  setGlobalEnabled('host-metrics', false); // the Runs choice Nowhere
  assert.equal((await load()).status, 'fallback'); // the collector is off: the probe answers, never the bare status
  appendFileSync(join(getCollectorConfig().paths.sourcesDir, 'host-metrics', 'run.mjs'), '\n// changed'); // the program script changed since approval: it needs approval again (a manifest edit would not)
  assert.equal((await load()).status, 'fallback'); // the pin check names the change in the panel, the probe still answers
});

test('the built-in fallback probe: live numbers marked as fallback, the collector statuses only when the probe itself fails', async () => {
  const { hostLoad, fallbackHostLoad } = await import('../../src/metric-collectors/host-load.ts');
  const boom = () => { throw new Error('no os.loadavg here'); };
  const hub = {} as any, noFolder = { folderOf: () => join(tmp, 'no-such-folder') } as any;
  const okOrProbe = (r: any) => assert.ok(['ok', 'hold', 'bad'].includes(r.verdict) && typeof r.values.load1 === 'number' && r.values.cores >= 1 && r.ageS === 0 && r.status === 'fallback');
  okOrProbe(hostLoad(noFolder, hub)); // the real probe: missing collector, live answer
  assert.deepEqual(hostLoad(noFolder, hub, () => 0, boom), { verdict: null, values: null, ageS: null, status: 'missing' }); // the probe failed: the bare status
  const approved = { folderOf: () => tmp, info: () => ({ state: 'approved' }) } as any;
  const changed = { folderOf: () => tmp, info: () => ({ state: 'changed' }) } as any;
  assert.equal(hostLoad(changed, hub, () => 0, boom).status, 'unapproved'); // a probe failure on each silent branch keeps its own status
  setGlobalEnabled('host-metrics', false);
  assert.equal(hostLoad(approved, hub, () => 0, boom).status, 'disabled');
  setGlobalEnabled('host-metrics', true);
  const at = (load1: number, cores: number) => fallbackHostLoad(() => ({ load1, load5: 1, load15: 1, cores }));
  assert.deepEqual(at(2, 16), { verdict: 'ok', values: { load1: 2, load5: 1, load15: 1, cores: 16, core_load: 12.5 }, ageS: 0, status: 'fallback' });
  assert.equal(at(20, 16).verdict, 'hold'); // 125 percent of the cores: the collector's warn threshold
  assert.equal(at(32, 16).verdict, 'bad'); // 200 percent: the collector's bad threshold
});
