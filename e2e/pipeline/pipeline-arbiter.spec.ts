import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, open, post as uiPost, tmp, uniq, archivePolling, fakeRunnerSource, DATA, type Page } from '../helpers.ts';
import { caller, agentOf, line, specFile, block } from './panel-support.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// arbiter: false: a clean verified report of step a moves the item to step b without a turn of the arbiter; a failed gate or a non-verified report goes to the arbiter. Own server: the gate comes from JARVIS_VERIFY_GATE, per project repo.
const PORT = MAIN_PORT + 1700, URL = `http://127.0.0.1:${PORT}`;
const data = tmp('pipe-aa'), flag = join(tmp('pipe-aa-flag'), 'fail');
const repo = (name: string) => {
  const r = tmp(`pipe-aa-${name}`), g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); writeFileSync(join(r, 'f.txt'), 'x\n'); g('add', '.'); g('commit', '-qm', 'init');
  return r;
};
const repos = { ok: repo('ok'), gate: repo('gate'), long: repo('long') };
let server: ChildProcess;
test.beforeAll(async () => {
  // The gate fails while the flag file exists; it only runs for a turn that changed the worktree.
  const gate = Object.fromEntries(Object.values(repos).map((r) => [r, `test ! -e ${flag}`]));
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_VERIFY_GATE: JSON.stringify(gate), JARVIS_TELEGRAM: '0' }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });

const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function run(project: string, name: string, pad: string, verdict = 'verified') {
  const pid = uniq(name).slice(0, 12), ws = (await (await post('/api/workspaces', { name: pid, project })).json()).id as string;
  const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
  const spec = join(tmp('pipe-aa-spec'), 'aa.yaml');
  writeFileSync(spec, `pipeline: ${pid}
version: 2
arbiter: false
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: ${pid}a, role: coder}
    prompt: |
      bash printf x > ${pid}.txt && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm work
      say VERDICT: ${verdict}
      say ${pad}
    on: {verified: b}
  b:
    agent: {name: ${pid}b, role: coder}
    workdir: none
    prompt: "say VERDICT: verified"
    on: {verified: done}
`);
  await post('/api/say', { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec })}` });
  const named = (n: string) => log().find((e) => e.type === 'spawned' && e.agent.name === n)?.agent.id as string | undefined;
  await expect.poll(() => named(`${pid}a`)).toBeTruthy();
  const a = named(`${pid}a`)!;
  const toArbiter = () => log().filter((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter');
  return { log, named, pid, a, toArbiter };
}

test('arbiter: false: a clean verified report moves the item to the next step without a message to the arbiter', async () => {
  const t = await run(repos.ok, 'aaok', 'done');
  await expect.poll(() => t.named(`${t.pid}b`)).toBeTruthy();
  expect(t.log().some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'i1' && e.step === 'a' && e.to === 'b')).toBe(true);
  expect(t.toArbiter()).toHaveLength(0);
});

test('a failed server gate sends the report to the arbiter and moves nothing', async () => {
  writeFileSync(flag, '');
  try {
    const t = await run(repos.gate, 'aagate', 'done');
    await expect.poll(() => t.toArbiter().length).toBe(1);
    expect(t.toArbiter()[0].text).toContain(`[agent ${t.a} finished, VERDICT: verified, report 22 chars]`); // a gate downgrade is not green: the header and the gate note arrive
    expect(t.toArbiter()[0].text).toContain('[server gate FAILED');
    expect(t.toArbiter()[0].text).toContain(`[pipeline ${t.pid}] "i1" step a`);
    expect(t.log().some((e) => e.type === 'pipeline_advanced')).toBe(false);
    expect(t.named(`${t.pid}b`)).toBeUndefined();
  } finally { rmSync(flag, { force: true }); }
});

test('a non-verified report goes to the arbiter with the header only and moves nothing', async () => {
  const t = await run(repos.long, 'aalong', 'x'.repeat(1500), 'partial');
  await expect.poll(() => t.toArbiter().length).toBe(1);
  const text = `VERDICT: partial\n${'x'.repeat(1500)}`;
  expect(t.toArbiter()[0].text.startsWith(`[agent ${t.a} finished, VERDICT: partial, report ${text.length} chars]`)).toBe(true); // the header, no preview: the body waits behind the unfold route
  expect(t.toArbiter()[0].finish).toBe(true);
  expect(t.toArbiter()[0].text).not.toContain('x'.repeat(20)); // no slice of the report body rides the event
  expect(t.toArbiter()[0].text).toContain(`[pipeline ${t.pid}] "i1" step a`); // the annotation still rides after the header
  expect(t.log().some((e) => e.type === 'pipeline_advanced')).toBe(false);
  expect(t.named(`${t.pid}b`)).toBeUndefined();
});

// A pipeline with arbiter: false and a watch step: the step report and the external statuses both advance the item with no message to the arbiter at all.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test('arbiter: false end to end: the report moves the item into the watch step and the final external status moves it out, with zero wakes', async () => {
  const src = fakeRunnerSource({}, join(data, 'runner-sources'), uniq('aaw'));
  const info = async () => (await (await fetch(`${URL}/api/runner-sources`)).json()).runnerSources.find((x: any) => x.name === src.name);
  await expect.poll(info, { timeout: 10_000 }).toBeTruthy();
  expect((await post('/api/runner-sources/approve', { name: src.name, hash: (await info()).hash })).ok).toBe(true);
  const name = uniq('aaws'), ws = (await (await post('/api/workspaces', { name, project: repos.ok })).json()).id as string;
  const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
  const pid = uniq('aaw').slice(0, 12), spec = join(tmp('pipe-aa-w'), 'aw.yaml');
  writeFileSync(spec, `pipeline: ${pid}
version: 2
arbiter: false
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: ${pid}a, role: coder}
    workdir: none
    prompt: |
      say VERDICT: verified
      say REF: W-1
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done}
`);
  src.set('W-1', { state: 'running' });
  await post('/api/say', { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec })}` });
  // the clean report of step a moves the item into the watch step on its REF line, no arbiter turn.
  // Every event is polled, not sampled: the moved event and the advanced event are two writes, one
  // one-shot read between them can see the first and miss the second under load (the pipeline-checks fix)
  await expect.poll(() => log().some((e) => e.type === 'pipeline_moved' && e.item === 'i1' && e.to === 'wait'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => log().some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'i1' && e.step === 'a' && e.agent)).toBe(true);
  // the final external status moves the item out the same way
  src.set('W-1', { state: 'done' });
  await expect.poll(() => log().some((e) => e.type === 'pipeline_moved' && e.item === 'i1' && e.to === 'done'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => log().some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'i1' && e.step === 'wait' && e.agent === undefined)).toBe(true);
  await expect.poll(() => log().some((e) => e.type === 'pipeline_stopped' && e.reason === 'goal'), { timeout: 15_000 }).toBe(true);
  await sleep(2500); // more than one poll round after the final
  expect(log().filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === 'system')).toEqual([]); // zero wakes the whole way
});

// First answer wins between the user's resolve endpoint and the arbiter's pipeline_advance (escalate.to: both).
test.afterEach(({ page }) => archivePolling(page));
test('the resolve endpoint and the arbiter race: the first answer moves the item, the second is refused with a plain message', async ({ page }) => {
  const name = uniq('aarace'), ws = await createWs(page, name), pid = 'race' + name.slice(5, 10);
  const spec = join(tmp('pipe-aa-race'), 'race.yaml');
  writeFileSync(spec, `pipeline: ${pid}
version: 2
escalate: {to: both}
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: ${pid}w, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec })).toContain(`started ${pid}`);
  const agent = agentOf(ws, 'i1')!;
  expect(agent).toBeTruthy();
  expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'failed', agent })).toContain('ESCALATE');
  // the panel's Decide opens the escalation dialog, whose who-decides line names both answerers
  await line(page, pid, 'i1').getByRole('button', { name: `Decide on i1 of ${pid}` }).click();
  const esc = page.locator('#escalateDlg');
  await expect(esc).toBeVisible();
  await expect(esc.locator('#escTitle')).toHaveText('i1 needs you');
  await expect(esc.locator('.esc-who')).toHaveText('Waiting for you or Jarvis (first answer wins)');
  await esc.locator('.dlg-x').click();
  await expect(esc).toBeHidden();
  // the user answers first, through the resolve endpoint
  const r = await uiPost(page, `/api/pipelines/${pid}/resolve`, { ws, item: 'i1', action: 'retry' });
  expect(r.ok()).toBe(true);
  expect(await r.text()).toContain(`ok: i1 a -> a`);
  // the arbiter's answer is late: refused with the plain state message, nothing changes
  const late = await call('pipeline_advance', { pipeline: pid, item: 'i1', resolve: 'retry' });
  expect(late).toContain('is in_flight, not escalated or skipped');
  expect(events(ws).filter((e) => e.type === 'pipeline_moved' && e.item === 'i1' && e.verdict === 'resolve')).toHaveLength(1);
});

// The arbiter tool pipeline_pool: a pool number is the same manual event the UI stepper writes (autoscale suspends), the autoscale params write the same workspace override entry the manage route writes, and a bad value is refused with the bound named.
test('the pipeline_pool tool: the arbiter sets the pool and one autoscale param, and the UI shows both', async ({ page }) => {
  const name = uniq('aapool'), ws = await createWs(page, name), pid = 'apl' + name.slice(5, 10);
  const spec = specFile(pid, `pipeline: ${pid}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
pool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}
start: a
steps:
  a:
    agent: {name: ${pid}w, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec })).toContain(`started ${pid}`);
  // the tool sets the pool: the same manual event the stepper writes, no source, and autoscale suspends
  expect(await call('pipeline_pool', { pid, pool: 1 })).toContain(`pool of ${pid} set to 1`);
  const poolEv = events(ws).filter((e) => e.type === 'pipeline_pool');
  expect(poolEv).toHaveLength(1);
  expect(poolEv[0].pool).toBe(1);
  expect(poolEv[0].source).toBeUndefined();
  // one autoscale param: the workspace override entry, exactly the manage route's, and the spec file stays untouched
  expect(await call('pipeline_pool', { pid, min: 2 })).toContain('{"min":2}');
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', ws, 'pipeline-overrides.json'), 'utf8'))).toEqual({ [pid]: { min: 2 } });
  // the bounds are the route's: the bound is named, nothing is stored
  expect(await call('pipeline_pool', { pid, every: 30 })).toContain('every must be a whole number of seconds from 60 to 86400');
  expect(await call('pipeline_pool', { pid, pool: 51 })).toContain('pool must be a whole number from 1 to 50');
  expect(JSON.parse(readFileSync(join(DATA, 'workspaces', ws, 'pipeline-overrides.json'), 'utf8'))).toEqual({ [pid]: { min: 2 } });
  // the UI shows both: the dialog pool line says manual with the stepper number, and the auto range reads the override
  await page.setViewportSize({ width: 1400, height: 900 });
  const d = page.locator('#pipelinesDlg');
  await block(page, pid).getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(d).toBeVisible();
  await d.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click(); // the pool line sits on the MANAGE tab
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: manual');
  await expect(d.locator('.pl-pool .pn-step-n')).toHaveValue('1'); // the stepper number cell is an editable field
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 2 to 3, max 50');
  // the tool reverts the entry and hands the pool back: the dialog follows
  expect(await call('pipeline_pool', { pid, revert: true })).toContain(`override entry of the spec of ${pid} cleared`);
  await expect(d.locator('.pl-plim')).toHaveText('Auto range 1 to 3, max 50');
  expect(await call('pipeline_pool', { pid, auto: true })).toContain(`autoscale of ${pid} active`);
  await expect(d.locator('.pl-pool-t')).toHaveText('Pool: auto');
});
