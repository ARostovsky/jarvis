import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, post, say, tmp, uniq, DATA } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

const SPEC = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: say step a {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: wb, role: coder}
    workdir: none
    prompt: say step b {{item.id}}
    on: {verified: done}
`;
const specFile = () => { const f = join(tmp('pipe'), 'demo.yaml'); writeFileSync(f, SPEC); return f; };

// Runs a tool through the fake SDK and returns its result text. A marker line ends the script, so a turn that a step agent's report started cannot be mistaken for ours.
const caller = (say_: (...lines: string[]) => Promise<unknown>, log: () => any[]) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say_(`tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result', `say ${mark}`);
  const texts = () => log().filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const named = (log: any[], name: string) => log.filter((e) => e.type === 'spawned' && e.agent.name === name);
const itemAgent = (log: any[], item: string) => ([...log].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string;

test('a list pipeline: pool of 2, the third item starts when one is done, illegal moves are errors, goal all ends it', async ({ page }) => {
  const ws = await createWs(page, uniq('pipe'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  const started = await call('pipeline_start', { spec: specFile() });
  expect(started).toContain('started demo');
  expect(named(events(ws), 'wa')).toHaveLength(2); // exactly 2 items in flight
  const status = await call('pipeline_status', { pid: 'demo' });
  expect(status).toContain('in progress 2');
  expect(status).toMatch(/\| i1 \|/);
  expect(status).not.toMatch(/\| i3 \|/);

  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'zzz', verdict: 'verified' })).toContain('unknown item "zzz"');
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: 'not-its-agent' })).toMatch(/not bound to item i1.*Allowed at step a/);
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', resolve: 'retry' })).toContain('not escalated');
  for (let i = 0; i < 2; i++) expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified' })).toContain('agent is required'); // asked twice: still refused

  const finish = async (item: string) => {
    expect(await call('pipeline_advance', { pipeline: 'demo', item, verdict: 'verified', agent: itemAgent(events(ws), item) })).toContain(`${item} a -> b`);
    return call('pipeline_advance', { pipeline: 'demo', item, verdict: 'verified', agent: itemAgent(events(ws), item) });
  };
  expect(await finish('i1')).toContain('i1 b -> done');
  expect(named(events(ws), 'wa')).toHaveLength(3); // the third item started after one reached done
  await finish('i2');
  const last = await finish('i3');
  expect(last).toContain('pipeline demo finished: 3 done');
  expect(await call('pipeline_status', { pid: 'demo' })).toMatch(/^demo \[done\]: done 3 of all/);
  expect(events(ws).filter((e) => e.type === 'pipeline_stopped').map((e) => e.reason)).toEqual(['goal']); // goal all stopped it after 3
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified' })).toContain('is done');
});

test('resolve done finishes an escalated item of a paused pipeline by hand: no agent, the note in the status', async ({ page }) => {
  const ws = await createWs(page, uniq('pipe'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile() });
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'failed', agent: itemAgent(events(ws), 'i1') })).toContain('ESCALATE');
  await call('pipeline_stop', { pid: 'demo', pause: true });
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', resolve: 'done' })).toContain('resolve done needs note');
  const spawned = events(ws).filter((e) => e.type === 'spawned').length;
  expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', resolve: 'done', note: 'already has results' })).toContain('ok: i1 a -> done');
  expect(events(ws).filter((e) => e.type === 'spawned')).toHaveLength(spawned);
  const status = await call('pipeline_status', { pid: 'demo' });
  expect(status).toMatch(/^demo \[Paused by arbiter\]: done 1 of all, in progress 1, retrying 0, escalated 0/); // the agent tool paused it: the escalated item held its slot, so i3 waits for the resume
  expect(status).toContain('| i1 | done | 1 | done | by hand: already has results |');
});

test('only the arbiter has the pipeline tools', async ({ page }) => {
  const ws = await createWs(page, uniq('pipegate'));
  const task = 'option allowedTools';
  await say(page, ws, 'option allowedTools', `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'plain', task })}`, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', task, lead: true })}`);
  const text = (id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text as string).join('\n');
  const idOf = (n: string) => named(events(ws), n)[0]?.agent.id;
  await expect.poll(() => /allowedTools=/.test(text('arbiter')) && /allowedTools=/.test(text(idOf('plain') ?? '-')) && /allowedTools=/.test(text(idOf('boss') ?? '-'))).toBe(true);
  for (const t of ['pipeline_start', 'pipeline_advance', 'pipeline_status', 'pipeline_stop', 'pipeline_list']) {
    expect(text('arbiter')).toContain(`mcp__jarvis__${t}`);
    expect(text(idOf('plain'))).not.toContain(t);
    expect(text(idOf('boss'))).not.toContain(t); // not even a lead, which has team tools
  }
});

test('a bound agent report carries the pipeline_advance line the arbiter receives; an unbound agent report does not', async ({ page }) => {
  const ws = await createWs(page, uniq('pipenote'));
  const file = join(tmp('pipe'), 'echo.yaml');
  writeFileSync(file, SPEC.replace('say step a {{item.id}}', 'say echo').replace('pipeline: demo', 'pipeline: echo'));
  await say(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: file })}`, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'loose', task: 'say echo' })}`);
  const reports = () => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && /^\[agent .* finished/.test(e.text));
  await expect.poll(() => reports().length).toBeGreaterThanOrEqual(3); // two step agents and the loose one
  const bound = (item: string) => reports().find((r) => r.from === itemAgent(events(ws), item));
  const call = (item: string) => `pipeline_advance("echo","${item}",verdict, report?, ref?, signature?, agent: "${itemAgent(events(ws), item)}")`;
  expect(bound('i1').text).toContain(`[pipeline echo] "i1" step a attempt 1/2: route with ${call('i1')}.`);
  expect(bound('i2').text).toContain(call('i2'));
  const loose = reports().find((r) => r.from !== itemAgent(events(ws), 'i1') && r.from !== itemAgent(events(ws), 'i2'));
  expect(loose.text).not.toContain('[pipeline');
  // what the arbiter received, as its own echo says it: the report body is the line "echo", which the fake SDK runs
  await expect.poll(() => events(ws).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes(call('i1')))).toBe(true);
  // the exact call from the line works
  const run = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await run('pipeline_advance', { pipeline: 'echo', item: 'i1', verdict: 'verified', agent: itemAgent(events(ws), 'i1') })).toContain('i1 a -> b');
  expect(await run('pipeline_advance', { pipeline: 'echo', item: 'i2', verdict: 'verified', agent: 'wrong-agent' })).toContain('not bound');
});

// A one-item pipeline whose step prompt is the given script lines.
const oneItem = (name: string, script: string, extra = '') => {
  const f = join(tmp('pipe'), `${name}.yaml`);
  writeFileSync(f, `pipeline: ${name}\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\n${extra}start: a\nsteps:\n  a:\n    agent: {name: wa, role: coder}\n    workdir: none\n    prompt: |\n${script.split('\n').map((l) => `      ${l}`).join('\n')}\n    on: {verified: done, failed: escalate}\n`);
  return f;
};
const toArbiter = (ws: string) => () => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter').map((e) => e.text as string);

test('the context and cost alerts of a bound agent carry no advance line; its finished report does', async ({ page }) => {
  const ws = await createWs(page, uniq('pipealert'));
  await say(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: oneItem('alerts', 'usage 250000\ncost 11\nsay big done') })}`);
  const routed = toArbiter(ws);
  await expect.poll(() => routed().some((t) => /^\[agent \S+ finished/.test(t))).toBe(true);
  const alerts = routed().filter((t) => /^\[agent \S+ (context|cost) /.test(t));
  expect(alerts).toHaveLength(2);
  for (const t of alerts) expect(t).not.toContain('[pipeline');
  expect(routed().find((t) => /^\[agent \S+ finished/.test(t))).toContain('[pipeline alerts] "i1" step a attempt 1/2: route with pipeline_advance(');
});

test('a step agent the user stops reports to the arbiter with the failed hint, and the item can then be moved', async ({ page }) => {
  const ws = await createWs(page, uniq('pipestop'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await say(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: oneItem('stopit', 'sleep 60000\nsay never') })}`);
  await expect.poll(() => named(events(ws), 'wa')).toHaveLength(1);
  const id = named(events(ws), 'wa')[0].agent.id as string;
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status).toBe('running');
  await say(page, ws, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id })}`);
  const report = () => toArbiter(ws)().find((t) => t.startsWith(`[agent ${id} finished, status stopped,`));
  await expect.poll(report).toBeTruthy();
  expect(report()).toContain('[pipeline stopit] "i1" step a attempt 1/2');
  expect(report()).toContain('use verdict failed');
  expect(toArbiter(ws)().filter((t) => t.startsWith(`[agent ${id} finished`))).toHaveLength(1);
  expect(await call('pipeline_advance', { pipeline: 'stopit', item: 'i1', verdict: 'failed', agent: id })).toContain('ESCALATE: i1 a');
});

test('a reset mid-pipeline: the new arbiter is seeded with the counts and the pipeline_status tool', async ({ page }) => {
  const ws = await createWs(page, uniq('piperst'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile() });
  await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'failed', agent: itemAgent(events(ws), 'i1') }); // an escalation, so the seed has all counts
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle');
  expect((await post(page, '/api/reset', { ws })).ok()).toBe(true);
  const seed = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('[context reset]')).map((e) => e.text as string).at(-1) ?? '';
  await expect.poll(seed).toContain('Pipeline demo (running)');
  expect(seed()).toContain('0 of all done, 1 in progress, 0 retrying, 1 escalated. Call pipeline_status("demo") before acting; report lines marked [pipeline] need pipeline_advance.');
  expect(await call('pipeline_status', { pid: 'demo' })).toContain('escalated 1'); // the state is still there for the new session
});

test('pipeline_start warns when another workspace with the same notes folder works on the same spec name, and starts anyway', async ({ page }) => {
  const notes = tmp('pipenotes'), file = specFile();
  const [a, b, other] = [uniq('pipea'), uniq('pipeb'), uniq('pipec')];
  const wa = await createWs(page, a, { notes }), wb = await createWs(page, b, { notes }), wc = await createWs(page, other, { notes: tmp('pipenotes2') });
  const call = (ws: string) => caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call(wa)('pipeline_start', { spec: file })).not.toContain('warning');
  const second = await call(wb)('pipeline_start', { spec: file });
  expect(second).toContain(`warning: workspace "${a}" already works on a pipeline named "demo" with the same notes folder`);
  expect(second).toContain('started demo'); // started anyway
  expect(await call(wc)('pipeline_start', { spec: file })).not.toContain('warning'); // another notes folder
});

// The spec catalog of a workspace: <data>/workspaces/<ws>/pipelines/<name>.yaml.
const catalog = (ws: string, name: string, text: string) => { const dir = join(DATA, 'workspaces', ws, 'pipelines'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.yaml`), text); return dir; };
const DESCRIBED = SPEC.replace('version: 2', 'version: 2\ndescription: Two steps over three items');

test('the catalog: start by name, list, and an edit of the file applies on its own', async ({ page }) => {
  const ws = await createWs(page, uniq('pipecat'));
  const dir = catalog(ws, 'demo', DESCRIBED), file = join(dir, 'demo.yaml');
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_list', {})).toBe('demo: valid, 2 steps, source list, goal all, pool 2 | Two steps over three items');
  const cat = await (await page.request.get(`/api/pipelines?ws=${ws}`)).json();
  expect(cat.specs).toEqual([{ name: 'demo', file, description: 'Two steps over three items', steps: 2, source: 'list', goal: 'all', pool: 2, version: 2, globalEnabled: true }]);
  expect(cat.pipelines).toEqual([]);
  expect(await call('pipeline_start', { spec: 'demo' })).toContain('started demo');
  const api = await (await page.request.get(`/api/pipelines?ws=${ws}`)).json();
  expect(api.pipelines).toEqual([{ pid: 'demo', name: 'demo', paused: false, pool: 2, poolMax: 50, autoscale: null, escalateTo: 'arbiter', counts: { done: 0, skipped: 0, escalated: 0, inFlight: 2, n: 2 }, escalated: [] }]);
  expect(named(events(ws), 'wa')).toHaveLength(2);
  expect(await call('pipeline_list', {})).toContain(', running here: demo |');
  expect(await call('pipeline_status', { pid: 'demo' })).not.toContain('file changed');
  writeFileSync(file, DESCRIBED.replace('say step b {{item.id}}', 'say step b2 {{item.id}}').replace('pool: 2', 'pool: 3'));
  const said = (item: string, prompt: string) => events(ws).some((e) => e.type === 'text' && e.agentId === itemAgent(events(ws), item) && e.text.includes(`step ${prompt} "${item}"`));
  await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: itemAgent(events(ws), 'i1') });
  await expect.poll(() => said('i1', 'b') || said('i1', 'b2')).toBe(true); // the snapshot as it was when i1 moved
  await expect.poll(() => events(ws).filter((e) => e.type === 'pipeline_reloaded').length, { timeout: 15000 }).toBe(1); // the drift tick applies the file
  expect(await call('pipeline_status', { pid: 'demo' })).not.toContain('file changed');
  await call('pipeline_advance', { pipeline: 'demo', item: 'i2', verdict: 'verified', agent: itemAgent(events(ws), 'i2') });
  await expect.poll(() => said('i2', 'b2')).toBe(true); // the new prompt after the auto-reload
  expect(events(ws).filter((e) => e.type === 'pipeline_reloaded')).toHaveLength(1);
  // the same file started twice in one workspace: separate counters
  expect(await call('pipeline_start', { spec: 'demo' })).toContain('started demo-2');
  expect(await call('pipeline_status', { pid: 'demo-2' })).toContain('done 0 of all');
  expect(await call('pipeline_start', { spec: 'nope' })).toContain('ENOENT');
  expect(await call('pipeline_start', { spec: '../demo' })).toContain('must be an absolute path');
});

test('a spec name with no catalog in the workspace data folder is a tool error with the way out', async ({ page }) => {
  const ws = await createWs(page, uniq('pipenonotes'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: 'demo' })).toContain(`no such file or directory, open '${join(DATA, 'workspaces', ws, 'pipelines', 'demo.yaml')}'`);
  expect(await call('pipeline_list', {})).toContain('no specs in');
  expect(await call('pipeline_start', { spec: specFile() })).toContain('started demo'); // an absolute path needs no catalog
});

// A restart needs a server of its own.
const PORT = MAIN_PORT + 1300, URL = `http://127.0.0.1:${PORT}`;
test.describe('restart', () => {
  const data = tmp('pipe-restart');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  test.use({ baseURL: URL });

  test('after a server restart pipeline_status gives the same text and the pipeline goes on', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: uniq('piperestart') })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const call = caller((...l) => post('/api/say', { ws, text: l.join('\n') }), log);
    await call('pipeline_start', { spec: specFile() });
    await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', report: '/tmp/x-report.md', agent: itemAgent(log(), 'i1') });
    const before = await call('pipeline_status', { pid: 'demo' });
    expect(before).toContain('/tmp/x-report.md');
    await stop();
    await start();
    expect(await call('pipeline_status', { pid: 'demo' })).toBe(before);
    expect(await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: itemAgent(log(), 'i1') })).toContain('i1 b -> done');
    expect(named(log(), 'wa')).toHaveLength(3);
  });

  test('after a server restart the pipeline panel shows the same items, rebuilt from the pipeline events', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: uniq('pipepanel') })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const view = async () => ((await (await fetch(`${URL}/api/panels?ws=${ws}`)).json()) as any[]).find((p) => p.panelId === 'pipeline:demo')?.data;
    const call = caller((...l) => post('/api/say', { ws, text: l.join('\n') }), log);
    await call('pipeline_start', { spec: specFile() });
    await call('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: itemAgent(log(), 'i1') });
    const before = await view();
    expect(before.items.map((i: any) => i.id)).toEqual(['i1', 'i2']);
    expect(before.items[0]).toMatchObject({ id: 'i1', step: 'b', state: 'running' });
    await stop();
    const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
    expect(readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('{"type":"panel"')).join('\n')).not.toContain('pipeline:'); // the log holds no pipeline panel
    // No panel event in the log: the rows can only come from the pipeline events, republished at start.
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    writeFileSync(file, `${lines.filter((l) => !/^\{"type":"panel(_removed)?"/.test(l)).join('\n')}\n`);
    expect(readFileSync(file, 'utf8')).not.toContain('"type":"panel"');
    await start();
    await expect.poll(view).toEqual(before);
  });

  test('after a server restart each interrupted item gets one note, and retry restarts its step without using an attempt', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: uniq('piperetry') })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const call = caller((...l) => post('/api/say', { ws, text: l.join('\n') }), log);
    await post('/api/say', { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: oneItem('retry', 'sleep 600000\nsay never') })}` });
    await expect.poll(() => named(log(), 'wa')).toHaveLength(1);
    const old = named(log(), 'wa')[0].agent.id as string;
    await expect.poll(() => log().filter((e) => e.type === 'status' && e.agentId === old).at(-1)?.status).toBe('running');
    await stop();
    await start();
    const notes = () => log().filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === 'system' && e.text.includes('interrupted by a restart')).map((e) => e.text as string);
    await expect.poll(notes).toHaveLength(1);
    expect(notes()[0]).toBe(`[pipeline retry] "i1" step a: agent ${old} interrupted by a restart; call pipeline_advance("retry","i1", retry: true, agent: "${old}").`);
    expect(await call('pipeline_advance', { pipeline: 'retry', item: 'i1', retry: true, agent: old })).toContain('step a runs again');
    expect(named(log(), 'wa')).toHaveLength(2);
    expect(await call('pipeline_status', { pid: 'retry' })).toMatch(/\| i1 \| a \| 1\/2 \| running/); // still attempt 1 of 2
    expect(await call('pipeline_advance', { pipeline: 'retry', item: 'i1', retry: true, agent: old })).toContain('not bound'); // the old agent is gone
    expect(notes()).toHaveLength(1);
    // the pipeline note covers the cut step agent, so the generic restart-cut note (resume with send_to_agent) must not appear on top of it
    expect(log().filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === 'system' && /interrupted by the server restart/.test(e.text ?? ''))).toHaveLength(0);
  });

  test('two workspaces run the same spec name with separate counters, also after a restart', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const mk = async () => {
      const ws = (await (await post('/api/workspaces', { name: uniq('pipetwo') })).json()).id as string;
      const dir = join(data, 'jarvis', 'workspaces', ws, 'pipelines'); // this server's own data folder, not the Playwright one
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'demo.yaml'), DESCRIBED);
      return { ws, log: (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) };
    };
    const a = await mk(), b = await mk();
    const callA = caller((...l) => post('/api/say', { ws: a.ws, text: l.join('\n') }), a.log), callB = caller((...l) => post('/api/say', { ws: b.ws, text: l.join('\n') }), b.log);
    await callA('pipeline_start', { spec: 'demo' });
    await callB('pipeline_start', { spec: 'demo' });
    await callA('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: itemAgent(a.log(), 'i1') });
    await callA('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: itemAgent(a.log(), 'i1') });
    const check = async () => {
      const sa = await callA('pipeline_status', { pid: 'demo' }), sb = await callB('pipeline_status', { pid: 'demo' });
      expect(sa).toContain('done 1 of all');
      expect(sb).toContain('done 0 of all');
      expect(sb).toMatch(/\| i1 \| a \| 1\/2 \| running/); // B's i1 never moved
      expect(sa).not.toMatch(/\| i1 \| a \| 1\/2 \| running/);
      expect(sa).not.toBe(sb);
      return [sa, sb];
    };
    const before = await check();
    await stop();
    await start();
    expect(await check()).toEqual(before);
  });

  test('a step agent whose session throws reports to the arbiter with the failed hint', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: uniq('pipethrow') })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    await post('/api/say', { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: oneItem('throws', 'apithrow server_error') })}` });
    const report = () => log().filter((e) => e.type === 'routed' && e.to === 'arbiter').map((e) => e.text as string).find((t) => /^\[agent \S+ finished, status error, report \d+ chars\]/.test(t));
    await expect.poll(report).toBeTruthy();
    expect(report()).toContain('[pipeline throws] "i1" step a attempt 1/2');
    expect(report()).toContain('use verdict failed');
    // The session-ended marker is a notice, so the finish line's unfold anchors on the agent's own last words
    // (what the header's "report 15 chars" names), never on the server's marker between them.
    const id = itemAgent(log(), 'i1');
    const ended = log().find((e) => e.type === 'text' && e.agentId === id && String(e.text).startsWith('session ended:'))!;
    expect(ended.notice).toBe(true);
    const pos = log().findIndex((e) => e.type === 'routed' && e.to === 'arbiter' && /^\[agent \S+ finished, status error/.test(e.text)) + 1; // a line's log position is its 1-based index
    const body = (p: number) => page.request.get(`/api/report-text?ws=${ws}&from=${id}&pos=${p}`).then((x) => x.json());
    expect((await body(pos)).text).toBe('Invalid API key'); // the agent's own last words, not 'session ended: ...'
    expect((await body(0)).text).toBe('Invalid API key'); // unbounded too: the marker is not the agent's message
  });

  test('chat: plain moves and a user pause say nothing, an escalation is one line without a table, and no arbiter turn', async ({ page }) => {
    await start();
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: uniq('pipechat') })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const script = async (...lines: string[]) => { const mark = uniq('mk'); await post('/api/say', { ws, text: [...lines, `say ${mark}`].join('\n') }); await expect.poll(() => log().some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text === mark)).toBe(true); };
    const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
    await script(tool('pipeline_start', { spec: specFile() }));
    const ids = (item: string) => itemAgent(log(), item);
    // Chat lines from Jarvis are the arbiter's own notice events; a step agent's server markers (the step move
    // stops the old step's agent, a "session ended" line) are notices in the agent's log, not chat lines.
    const notices = () => log().filter((e) => e.type === 'text' && e.notice && e.agentId === 'arbiter').map((e) => e.text as string);
    const tables = () => log().filter((e) => e.type === 'text' && /\| item \| step \|/.test(e.text));
    await script(tool('pipeline_advance', { pipeline: 'demo', item: 'i1', verdict: 'verified', agent: ids('i1') }), tool('pipeline_advance', { pipeline: 'demo', item: 'i2', verdict: 'verified', agent: ids('i2') }));
    await script(tool('pipeline_stop', { pid: 'demo', pause: true }), tool('pipeline_start', { pid: 'demo', resume: true }));
    expect(notices()).toEqual([]);
    await script(tool('pipeline_advance', { pipeline: 'demo', item: 'i2', verdict: 'failed', agent: ids('i2') }));
    expect(notices().filter((t) => /^ESCALATE: i2 b [^\n]*$/.test(t))).toHaveLength(1);
    expect(notices()).toHaveLength(1);
    // only the autoscale pool lines carry the pn marker: this workspace's notices (an escalation) never do
    expect(log().filter((e) => e.type === 'text' && e.notice).every((e) => e.pn === undefined)).toBe(true);
    expect(tables()).toEqual([]);
    await script(tool('pipeline_status', { pid: 'demo' })); // only this call shows the table
    expect(notices()).toHaveLength(1);
    // a notice is a chat line: it never reached the arbiter as a message
    expect(log().filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes('| item | step |'))).toEqual([]);
  });
});

test('reuse: a parked step agent takes the next item instead of a new agent, and goes when the pipeline ends', async ({ page }) => {
  const ws = await createWs(page, uniq('pipereuse'));
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  const file = join(tmp('pipe'), 'reuse.yaml');
  writeFileSync(file, SPEC.replace('pipeline: demo', 'pipeline: reuse').replace('agent: {name: wa, role: coder}', 'agent: {name: wa, role: coder, reuse: true}'));
  await call('pipeline_start', { spec: file });
  expect(named(events(ws), 'wa')).toHaveLength(2);
  const first = itemAgent(events(ws), 'i1');
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === first)).toBe(true); // idle: it may be parked
  const adv = (item: string) => call('pipeline_advance', { pipeline: 'reuse', item, verdict: 'verified', agent: itemAgent(events(ws), item) });
  await adv('i1');
  expect(events(ws).find((e) => e.type === 'pipeline_moved' && e.item === 'i1')?.parked).toBe(true);
  expect(await call('send_to_agent', { id: first, message: 'hello' })).toContain('belongs to the server'); // parked: the arbiter cannot message it
  expect(events(ws).some((e) => e.type === 'routed' && e.to === first && e.text === 'hello')).toBe(false);
  await adv('i1'); // b -> done frees the slot: i3 takes the parked agent
  expect(named(events(ws), 'wa')).toHaveLength(2); // no third step a agent
  expect(itemAgent(events(ws), 'i3')).toBe(first);
  expect(events(ws).some((e) => e.type === 'routed' && e.to === first && /^New item\. The previous item is closed/.test(e.text) && e.text.includes('say step a "i3"'))).toBe(true);
  await adv('i2'); await adv('i2');
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === first).length >= 2).toBe(true);
  await adv('i3');
  expect(await adv('i3')).toContain('pipeline reuse finished: 3 done');
  const released = events(ws).filter((e) => e.type === 'pipeline_agent_released');
  expect(released.length).toBeGreaterThanOrEqual(1);
  expect(released.every((e) => e.reason === 'ended')).toBe(true);
});
