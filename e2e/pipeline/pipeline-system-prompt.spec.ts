import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

// A step system_prompt: appended to the step agent's system prompt, never sent in a message, and a reused agent keeps it.
const TEXT = 'You review one item. Be terse.';
const SPEC = (pid: string) => `pipeline: ${pid}
version: 2
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: ${pid}a, role: coder, reuse: true}
    workdir: none
    system_prompt: ${JSON.stringify(TEXT)}
    prompt: "option systemPrompt\\nsay go {{item.id}}"
    on: {verified: b, failed: escalate}
  b:
    agent: {name: ${pid}b, role: coder}
    workdir: none
    prompt: option systemPrompt
    on: {verified: done}
`;
const writeSpec = (pid: string) => { const f = join(tmp('pipesp'), 'sp.yaml'); writeFileSync(f, SPEC(pid)); return f; };
const caller = (say_: (...lines: string[]) => Promise<unknown>, log: () => any[]) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say_(`tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result', `say ${mark}`);
  const texts = () => log().filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const named = (log: any[], name: string) => log.filter((e) => e.type === 'spawned' && e.agent.name === name);
// The `append` of every `option systemPrompt` output of an agent.
const appends = (log: any[], id: string): string[] => log.filter((e) => e.type === 'text' && e.agentId === id && /^systemPrompt=/.test(e.text)).map((e) => JSON.parse(e.text.slice('systemPrompt='.length)).append);
const node = (page: Page, name: string) => page.locator('#nodes .node', { hasText: name });

test.afterEach(({ page }) => archivePolling(page));

test('a step system_prompt ends the agent system prompt, the messages carry only the prompt, item 2 reuses the agent, the detail shows the text', async ({ page }) => {
  const pid = uniq('sp').slice(0, 10), ws = await createWs(page, pid);
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the card rows are the spec's subject, hidden by the off-by-default Agent run details toggle
  await open(page, pid);
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: writeSpec(pid) })).toContain(`started ${pid}`);
  const first = named(events(ws), `${pid}a`)[0].agent;
  expect(first.stepPrompt).toBe(TEXT);
  await expect.poll(() => appends(events(ws), first.id).length).toBe(1);
  expect(appends(events(ws), first.id)[0].endsWith(`\n\n${TEXT}`)).toBe(true);
  expect(events(ws).find((e) => e.type === 'routed' && e.to === first.id).text).toBe('option systemPrompt\nsay go "i1"'); // the first message: the rendered prompt only
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === first.id)).toBe(true);
  await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: first.id });
  const b = named(events(ws), `${pid}b`)[0].agent;
  await expect.poll(() => appends(events(ws), b.id).length).toBe(1);
  expect(appends(events(ws), b.id)[0]).not.toContain(TEXT); // a step without system_prompt
  expect(b.stepPrompt).toMatch(/coder/); // no step system_prompt: the coder role's own static prompt (its base hint)
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === b.id)).toBe(true);
  await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: b.id });
  await expect.poll(() => appends(events(ws), first.id).length).toBe(2); // item 2 went to the same agent
  expect(named(events(ws), `${pid}a`)).toHaveLength(1);
  expect(appends(events(ws), first.id)[1].endsWith(`\n\n${TEXT}`)).toBe(true);
  const sent = events(ws).filter((e) => e.type === 'routed' && e.to === first.id).map((e) => e.text as string);
  expect(sent.some((t) => t.includes('go "i2"'))).toBe(true);
  expect(sent.every((t) => !t.includes(TEXT))).toBe(true);

  // GET /api/agent-prompt answers the composed prompt byte-equal to the append the live session sent (the
  // verbatim proof): the step text is the role agent's tail, and the arbiter serves its own full prompt.
  // A missing workspace or an unknown agent id is a 404.
  await say(page, ws, 'option systemPrompt');
  await expect.poll(() => appends(events(ws), 'arbiter').length).toBe(1);
  const route = async (id: string) => (await (await page.request.get(`/api/agent-prompt?ws=${ws}&id=${encodeURIComponent(id)}`)).json()).text as string;
  expect(await route('arbiter')).toBe(appends(events(ws), 'arbiter')[0]);
  expect(await route(first.id)).toBe(appends(events(ws), first.id).at(-1));
  expect((await route(first.id)).endsWith(`\n\n${TEXT}`)).toBe(true);
  expect((await page.request.get(`/api/agent-prompt?ws=nope&id=x`)).status()).toBe(404);
  expect((await page.request.get(`/api/agent-prompt?ws=${ws}&id=nobody`)).status()).toBe(404);

  await node(page, `${pid}a`).press('Enter');
  const sp = page.locator('#stepprompt'), task = page.locator('#taskrow'), cwd = page.locator('#cwdrow');
  await expect(sp).toBeVisible();
  await expect(sp.locator('summary')).toHaveText('Step system prompt');
  await expect(sp).not.toHaveAttribute('open', ''); // every card row is collapsed by default
  await sp.locator('summary').click();
  await expect(sp.locator('pre')).toHaveText(appends(events(ws), first.id).at(-1)!); // the FULL composed prompt, the step text its tail (the lazy fetch of the row)
  expect((await sp.locator('pre').textContent())?.endsWith(`\n\n${TEXT}`)).toBe(true);
  // Task and Working folder are separate uniform rows under the prompt row, collapsed like it.
  await expect(task).toBeVisible();
  await expect(task.locator('summary')).toHaveText('Task');
  await expect(task).not.toHaveAttribute('open', '');
  await expect(task.locator('pre')).toBeHidden();
  await task.locator('summary').click();
  await expect(task.locator('pre')).toHaveText('option systemPrompt\nsay go "i1"'); // the task text alone, no cwd line
  await task.locator('summary').press('Enter'); // the keyboard collapses it, like the prompt control
  await expect(task.locator('pre')).toBeHidden();
  await expect(cwd).toBeVisible();
  await expect(cwd.locator('summary')).toHaveText('Working folder');
  await expect(cwd.locator('pre')).toBeHidden();
  await cwd.locator('summary').click();
  await expect(cwd.locator('pre')).toHaveText(first.cwd); // the plain path, a first-class row
  await cwd.locator('summary').press('Enter');
  await node(page, `${pid}b`).press('Enter');
  await expect(sp).toBeVisible(); // the role's static prompt shows too
  await expect(sp.locator('summary')).toHaveText('Step system prompt');
  await sp.locator('summary').click();
  await expect(sp.locator('pre')).toHaveText(/coder/); // b's own composed prompt, refetched for its entry
  // The switch refilled the card with agent b's values: its task is the prompt without the item render.
  await expect(task.locator('summary')).toHaveText('Task');
  await task.locator('summary').click();
  await expect(task.locator('pre')).toHaveText('option systemPrompt');
  await expect(cwd.locator('pre')).toHaveText(b.cwd); // the collapsed cwd row keeps b's path, not a's
  await task.locator('summary').press('Enter');
});

// A restart needs a server of its own. Its coder role runs on a gateway connection with a context prompt
// (squads.json contextPrompts), so the composed prompt the route serves holds all three parts of a role
// session: the board wrapper, the step text and the context prompt. The gateway lives in the server's own
// config home (the squads-config.spec pattern), so a worker that is not the first one cannot see another
// worker's connections.json.
const CTX = 'CONTEXT LINE: tee outputs to files and grep them.';
const PORT = MAIN_PORT + 1300, URL = `http://127.0.0.1:${PORT}`;
test.describe('restart', () => {
  const data = tmp('pipesp-restart'), config = tmp('pipesp-cfg');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
    mkdirSync(join(config, 'jarvis'), { recursive: true });
    writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [{ id: 'gw', name: 'Gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'sonnet', capabilities: { vision: false } }] }] }, null, 2)); // the boot seeds the login catalog
    writeSquadsFile(data, { contextPrompts: { gw: CTX }, squads: [testSquad({ roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', connection: 'gw', base: 'coder' },
      { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer' },
    ] })] });
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  test.use({ baseURL: URL, cutStream: true });

  test('after a restart the agent still has its step system prompt and a resumed turn appends it', async ({ page }) => {
    await start();
    const pid = uniq('sr').slice(0, 10);
    const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ws = (await (await post('/api/workspaces', { name: pid })).json()).id;
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const call = caller((...l) => post('/api/say', { ws, text: l.join('\n') }), log);
    await call('pipeline_start', { spec: writeSpec(pid) });
    const id = named(log(), `${pid}a`)[0].agent.id;
    await expect.poll(() => appends(log(), id).length).toBe(1);
    await expect.poll(() => log().some((e) => e.type === 'result' && e.agentId === id)).toBe(true);
    await page.goto('about:blank');
    await stop();
    await start();
    expect(named(log(), `${pid}a`)[0].agent.stepPrompt).toBe(TEXT);
    // GET /api/agent-prompt: the role agent's composed prompt is byte-equal to the append its live session
    // sent, all three parts in one piece (wrapper + step text + the context prompt of the role's gateway);
    // the arbiter serves its own full prompt without the context prompt.
    const route = async (agent: string) => (await (await fetch(`${URL}/api/agent-prompt?ws=${ws}&id=${encodeURIComponent(agent)}`)).json()).text as string;
    expect(await route(id)).toBe(appends(log(), id)[0]);
    expect((await route(id)).endsWith(`\n\n${TEXT}\n\n${CTX}`)).toBe(true);
    await post('/api/say', { ws, text: 'option systemPrompt' });
    await expect.poll(() => appends(log(), 'arbiter').length).toBe(1);
    expect(await route('arbiter')).toBe(appends(log(), 'arbiter')[0]);
    expect(await route('arbiter')).not.toContain(CTX);
    await open(page, pid);
    // the card rows are the spec's subject, hidden by the off-by-default Agent run details toggle; set here, not
    // as an init script: the about:blank stop above would run it there, where localStorage is denied
    await page.evaluate(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]);
    await node(page, `${pid}a`).press('Enter');
    await expect(page.locator('#stepprompt')).toBeVisible();
    await expect(page.locator('#stepprompt summary')).toHaveText('Step system prompt');
    await page.locator('#stepprompt summary').click();
    await expect(page.locator('#stepprompt pre')).toHaveText(appends(log(), id)[0]); // the card serves the full composed prompt, the same bytes the route answered
    // Item 1 goes on to b and ends; item 2 reaches the parked agent as a resumed turn.
    await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: id });
    const b = named(log(), `${pid}b`)[0].agent.id;
    await expect.poll(() => log().some((e) => e.type === 'result' && e.agentId === b)).toBe(true);
    await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: b });
    await expect.poll(() => appends(log(), id).length).toBe(2);
    expect(appends(log(), id)[1].endsWith(`\n\n${TEXT}\n\n${CTX}`)).toBe(true); // the context prompt keeps its place after the step text
  });
});
