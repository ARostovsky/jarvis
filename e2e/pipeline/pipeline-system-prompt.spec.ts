import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, say, tmp, uniq, open, archivePolling, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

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

  await node(page, `${pid}a`).press('Enter');
  await expect(page.locator('#stepprompt')).toBeVisible();
  await expect(page.locator('#stepprompt')).not.toHaveAttribute('open', '');
  await page.locator('#stepprompt summary').click();
  await expect(page.locator('#stepprompt pre')).toHaveText(TEXT);
  // The task and cwd header sits under the step prompt, collapsed like it: the full task text shows only when expanded.
  const th = page.locator('#taskhead');
  await expect(th).toBeVisible();
  await expect(th.locator('summary')).toHaveText('task + cwd');
  await expect(th).not.toHaveAttribute('open', '');
  await expect(th.locator('pre')).toBeHidden();
  await th.locator('summary').click();
  await expect(th.locator('pre')).toContainText('task: option systemPrompt\nsay go "i1"');
  await th.locator('summary').press('Enter'); // the keyboard collapses it, like the step prompt control
  await expect(th.locator('pre')).toBeHidden();
  await node(page, `${pid}b`).press('Enter');
  await expect(page.locator('#stepprompt')).toBeVisible(); // the role's static prompt shows too
  await expect(page.locator('#stepprompt pre')).toHaveText(/coder/);
  // The switch refilled the header with agent b's values: its task is the prompt without the item render.
  await expect(th.locator('summary')).toHaveText('task + cwd');
  await th.locator('summary').click();
  await expect(th.locator('pre')).toHaveText(/^task: option systemPrompt\ncwd: /);
  await th.locator('summary').press('Enter');
});

// A restart needs a server of its own.
const PORT = MAIN_PORT + 1300, URL = `http://127.0.0.1:${PORT}`;
test.describe('restart', () => {
  const data = tmp('pipesp-restart');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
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
    await open(page, pid);
    await node(page, `${pid}a`).press('Enter');
    await expect(page.locator('#stepprompt')).toBeVisible();
    await page.locator('#stepprompt summary').click();
    await expect(page.locator('#stepprompt pre')).toHaveText(TEXT);
    // Item 1 goes on to b and ends; item 2 reaches the parked agent as a resumed turn.
    await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: id });
    const b = named(log(), `${pid}b`)[0].agent.id;
    await expect.poll(() => log().some((e) => e.type === 'result' && e.agentId === b)).toBe(true);
    await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'verified', agent: b });
    await expect.poll(() => appends(log(), id).length).toBe(2);
    expect(appends(log(), id)[1].endsWith(`\n\n${TEXT}`)).toBe(true);
  });
});
