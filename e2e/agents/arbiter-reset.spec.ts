import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, open, post, uniq, tmp, say, events, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

// The bounds (src/agents/reset.ts, resetBounds): percents of the context window the session reports, defaults 50 and 75,
// each lowered to at most 60% of the window. The fake reports a 200k window until `window` says otherwise, so a first
// turn widens it to 1M and waits for the server to know: soft 500k, hard 600k. The reset acts one quiet second after a result.
async function workspace(page: Page) {
  const project = tmp('rstproj'), notes = tmp('rstnotes');
  const ws = await createWs(page, uniq('rst'), { project, notes });
  await say(page, ws, 'window 1000000', 'say warm');
  await expect.poll(() => events(ws).some((e) => e.type === 'context' && e.agentId === 'arbiter' && e.max === 1_000_000)).toBe(true);
  return { ws, notes };
}
// 'session' events without an id are the reset clearing the old one.
const arbiter = (ws: string, type: string) => events(ws).filter((e) => e.agentId === 'arbiter' && e.type === type && (type !== 'session' || e.sessionId));
const resets = (ws: string) => events(ws).filter((e) => e.type === 'compacted' && e.trigger === 'reset');
const saves = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && e.text.includes('The server resets your context after this turn'));
const echoed = (ws: string) => arbiter(ws, 'text').map((e) => e.text).find((t: string) => t.includes('[context reset]'));
// The helper runs `ms`, then its result reaches the arbiter as a script line that makes it say CHILD-REPORT-OK.
const helperTask = (ms: number, word = 'CHILD-REPORT-OK') => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'slowhelper', task: `sleep ${ms}\nsay say ${word}` })}`;

test('hard bound: reset with a busy agent, state saved once, child report still arrives', async ({ page }) => {
  const { ws, notes } = await workspace(page);
  await say(page, ws, 'usage 650000', helperTask(4500), 'say first');

  await expect.poll(() => arbiter(ws, 'session').length, { timeout: 10_000 }).toBe(2); // the new session started
  expect(saves(ws)).toHaveLength(1);
  expect(saves(ws)[0].text).toContain(`${notes}/workspaces/${ws}/status.md`);
  expect(saves(ws)[0].text).toContain(`${notes}/workspaces/${ws}/open-items.md`);
  expect(resets(ws)[0]).toMatchObject({ agentId: 'arbiter', pre: 650_000 });
  const [old, fresh] = arbiter(ws, 'session').map((e) => e.sessionId);
  expect(old).not.toBe(fresh);
  // The UI does not keep the old size.
  expect(events(ws).filter((e) => e.type === 'context' && e.agentId === 'arbiter').some((e) => e.tokens === 0)).toBe(true);

  const helper = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'slowhelper').agent;
  await expect.poll(() => echoed(ws)).toContain(notes);
  expect(echoed(ws)).toContain(`- ${helper.id} (slowhelper): running`);
  expect(echoed(ws)).toContain(`${notes}/workspaces/${ws}/status.md, ${notes}/workspaces/${ws}/open-items.md`);

  // The child ran through the reset; its report reaches the new arbiter.
  await expect.poll(() => arbiter(ws, 'text').some((e) => e.text === 'CHILD-REPORT-OK'), { timeout: 15_000 }).toBe(true);
  expect(arbiter(ws, 'session')).toHaveLength(2); // the fresh session starts small: no second reset
  expect(resets(ws)).toHaveLength(1);
});

test('soft bound: no reset while an agent runs, reset after it has reported', async ({ page }) => {
  const { ws } = await workspace(page);
  await say(page, ws, 'usage 550000', helperTask(2500), 'say first');
  await expect.poll(() => arbiter(ws, 'result').length).toBe(2);
  await new Promise((r) => setTimeout(r, 1500));
  expect(resets(ws)).toHaveLength(0);
  expect(arbiter(ws, 'session')).toHaveLength(1);

  await expect.poll(() => resets(ws).length, { timeout: 15_000 }).toBe(1);
  const log = events(ws);
  const helper = log.find((e) => e.type === 'spawned' && e.agent.name === 'slowhelper').agent;
  const done = log.findIndex((e) => e.type === 'result' && e.agentId === helper.id);
  expect(done).toBeGreaterThan(-1);
  expect(done).toBeLessThan(log.findIndex((e) => e.type === 'compacted' && e.trigger === 'reset'));
  await expect.poll(() => arbiter(ws, 'session').length).toBe(2);
});

// Messages that reach the old session while it saves: a real SDK may run them as their own turn or fold them into the running one.
for (const fold of ['', ' fold']) {
  test(`a message sent during the save turn${fold} is listed as already handled`, async ({ page }) => {
    const { ws } = await workspace(page);
    try {
      await say(page, ws, `savedelay 1500${fold}`, 'usage 650000', 'say first');
      await expect.poll(() => saves(ws).length).toBe(1);
      await say(page, ws, 'say SENT-DURING-SAVE');
      await expect.poll(() => echoed(ws), { timeout: 15_000 }).toContain('SENT-DURING-SAVE');
      expect(echoed(ws)).toMatch(/do not redo them[^]*SENT-DURING-SAVE/);
      expect(echoed(ws)).not.toContain('The server resets your context'); // the save request is not carried
      expect(resets(ws)).toHaveLength(1);
      // The old session finished the turn that carried the message before it was reset.
      const log = events(ws);
      expect(log.findIndex((e) => e.type === 'text' && e.text === 'SENT-DURING-SAVE')).toBeLessThan(log.findIndex((e) => e.type === 'compacted' && e.trigger === 'reset'));
    } finally {
      await say(page, ws, 'savedelay 0');
    }
  });
}

test('a child report during the save turn is not lost, and mail waits for the seed', async ({ page }) => {
  const { ws } = await workspace(page);
  const other = await createWs(page, uniq('rstmail'));
  try {
    await say(page, ws, 'savedelay 2500 fold', 'usage 650000', helperTask(1800, 'HELPER-DONE-DURING-SAVE'), 'say first');
    await expect.poll(() => saves(ws).length, { timeout: 10_000 }).toBe(1);
    await say(page, other, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [ws], text: 'MAIL-DURING-SAVE', urgent: false })}`);
    await expect.poll(() => echoed(ws), { timeout: 20_000 }).toContain('MAIL-DURING-SAVE'); // unread mail rides with the seed
    expect(echoed(ws)).toContain('[messages from other workspaces]');
    expect(echoed(ws)).toContain('HELPER-DONE-DURING-SAVE');
  } finally {
    await say(page, ws, 'savedelay 0');
  }
});

test('a message queued behind the crossing turn runs before the save request', async ({ page }) => {
  const { ws } = await workspace(page);
  await say(page, ws, 'usage 650000', 'sleep 1500', 'say first');
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter' && e.status === 'running').length).toBeGreaterThan(1);
  await say(page, ws, 'say QUEUED-DURING-TURN');
  await expect.poll(() => resets(ws).length, { timeout: 15_000 }).toBe(1);
  const log = events(ws);
  const queued = log.findIndex((e) => e.type === 'text' && e.text === 'QUEUED-DURING-TURN');
  expect(queued).toBeGreaterThan(-1);
  expect(queued).toBeLessThan(log.findIndex((e) => e.type === 'routed' && e.from === 'system' && e.text.includes('resets your context')));
  expect(saves(ws)).toHaveLength(1);
});

test('a notification after the result does not stop the reset', async ({ page }) => {
  const { ws } = await workspace(page);
  await say(page, ws, 'trailing', 'usage 650000', 'say first'); // the fake sends session_state_changed idle after this result
  await expect.poll(() => saves(ws).length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => resets(ws).length, { timeout: 10_000 }).toBe(1);
});

// The fake opens that turn with a status message and sends its first output 1.5 s later, longer than the quiet second.
test('a result nobody asked for delays the save request until it is quiet', async ({ page }) => {
  const { ws } = await workspace(page);
  await say(page, ws, 'usage 650000', 'later 300 say SPONTANEOUS', 'say first');
  await expect.poll(() => saves(ws).length, { timeout: 10_000 }).toBe(1);
  const log = events(ws);
  const spont = log.findIndex((e) => e.type === 'text' && e.text === 'SPONTANEOUS');
  expect(spont).toBeGreaterThan(-1);
  expect(spont).toBeLessThan(log.findIndex((e) => e.type === 'routed' && e.from === 'system'));
  await expect.poll(() => resets(ws).length, { timeout: 10_000 }).toBe(1);
});

test('a second reset happens after real growth, not at once; a session that starts large does not loop', async ({ page }) => {
  const { ws } = await workspace(page);
  await say(page, ws, 'usage 650000', 'say first');
  await expect.poll(() => resets(ws).length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => arbiter(ws, 'session').length).toBe(2);
  await say(page, ws, 'usage 750000', 'say again');
  await expect.poll(() => resets(ws).length, { timeout: 10_000 }).toBe(2);
  await expect.poll(() => arbiter(ws, 'session').length).toBe(3);

  const big = await workspace(page);
  try {
    await say(page, big.ws, 'resetusage 650000', 'usage 650000', 'say first');
    await expect.poll(() => big.ws && resets(big.ws).length, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => echoed(big.ws)).toContain('[context reset]'); // the fresh session's first turn already reports 650k
    await new Promise((r) => setTimeout(r, 3500));
    expect(resets(big.ws)).toHaveLength(1);
    expect(saves(big.ws)).toHaveLength(1);
  } finally {
    await say(page, big.ws, 'resetusage 0');
  }
});

async function startServer(page: Page, port: number, data: string, env: Record<string, string>, config?: string) {
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  const url = `http://127.0.0.1:${port}`;
  const server: ChildProcess = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), ...env, ...(config ? { XDG_CONFIG_HOME: config } : {}) }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${url}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const stop = async () => { if (server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  return { url, stop };
}
const logOf = (data: string, ws: string) => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('after a reset a restart resumes the new session', async ({ page }) => {
  const data = tmp('rstrestart'), port = MAIN_PORT + 1100;
  let server = await startServer(page, port, data, {});
  try {
    const headers = { origin: server.url };
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('rstrestart') } })).json()).id; // no notes: reset without a save turn
    await page.request.post(`${server.url}/api/say`, { headers, data: { ws, text: 'usage 210000\nsay first' } });
    await expect.poll(() => logOf(data, ws).some((e) => e.type === 'text' && e.text?.includes('[context reset]')), { timeout: 15_000 }).toBe(true);
    const ids = () => logOf(data, ws).filter((e) => e.type === 'session').map((e) => e.sessionId);
    await expect.poll(() => ids().length).toBe(3); // old, cleared, new
    const [old, cleared, fresh] = ids();
    expect([typeof old, cleared, typeof fresh]).toEqual(['string', undefined, 'string']);
    await server.stop();
    server = await startServer(page, port, data, {});
    await page.request.post(`${server.url}/api/say`, { headers: { origin: server.url }, data: { ws, text: 'option resume' } });
    await expect.poll(() => logOf(data, ws).some((e) => e.type === 'text' && e.text === `resume="${fresh}"`)).toBe(true);
  } finally {
    await server.stop();
  }
});

test('a restart resumes the session without counting its earlier cost twice, a reset keeps it as the base', async ({ page }) => {
  const data = tmp('rstcost'), port = MAIN_PORT + 1100;
  let server = await startServer(page, port, data, {});
  try {
    const headers = { origin: server.url };
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('rstcost') } })).json()).id;
    const costs = () => logOf(data, ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').map((e) => e.costUsd);
    await page.request.post(`${server.url}/api/say`, { headers, data: { ws, text: 'cost 2\nsay one' } });
    await expect.poll(() => costs().at(-1)).toBe(2);
    await server.stop();
    server = await startServer(page, port, data, {});
    await page.request.post(`${server.url}/api/say`, { headers: { origin: server.url }, data: { ws, text: 'say two' } }); // the resumed session reports its saved total, 2
    await expect.poll(() => costs().length).toBe(2);
    expect(costs().at(-1)).toBe(2);
    await page.request.post(`${server.url}/api/say`, { headers: { origin: server.url }, data: { ws, text: 'usage 210000\nsay three' } });
    await expect.poll(() => logOf(data, ws).some((e) => e.type === 'text' && e.text?.includes('[context reset]')), { timeout: 15_000 }).toBe(true);
    await page.request.post(`${server.url}/api/say`, { headers: { origin: server.url }, data: { ws, text: 'cost 0.5\nsay four' } }); // the fresh session starts at 0: its spend is added to the base
    await expect.poll(() => costs().at(-1), { timeout: 15_000 }).toBe(2.5);
  } finally {
    await server.stop();
  }
});

test('an agent over the budget is alerted once, not again after a restart and resume', async ({ page }) => {
  const data = tmp('rstbudget'), port = MAIN_PORT + 1100, repo = tmp('rstrepo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  let server = await startServer(page, port, data, {});
  try {
    const headers = { origin: server.url };
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('rstbudget'), project: repo } })).json()).id;
    const task = 'cost 11\nsay big done';
    await page.request.post(`${server.url}/api/say`, { headers, data: { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'big', task })}` } });
    const alerts = () => logOf(data, ws).filter((e) => e.type === 'routed' && /^\[agent \S+ cost \$11\.00, over \$10\]/.test(e.text ?? ''));
    const results = () => logOf(data, ws).filter((e) => e.type === 'result' && e.agentId !== 'arbiter');
    await expect.poll(() => alerts().length).toBe(1);
    const id = results()[0].agentId;
    await server.stop();
    server = await startServer(page, port, data, {});
    await page.request.post(`${server.url}/api/say`, { headers: { origin: server.url }, data: { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message: 'say again' })}` } });
    await expect.poll(() => results().length, { timeout: 15_000 }).toBe(2);
    await new Promise((r) => setTimeout(r, 1000));
    expect(results().at(-1).costUsd).toBe(11);
    expect(alerts()).toHaveLength(1);
  } finally {
    await server.stop();
  }
});

test('the bounds come from the percents of the arbiter model entry; a login arbiter from the session window', async ({ page }) => {
  const data = tmp('rstpct'), config = tmp('rstpctc');
  writeServerConfigs(data);
  // One connection whose model entry declares the window and the percents (src/agents/reset.ts, resetBounds). The
  // arbiter runs on its squad's arbiter.connection (plan 3.4), so the gateway squad names the connection and its
  // model 'sonnet'; a workspace without it keeps the Anthropic login.
  mkdirSync(join(config, 'jarvis'), { recursive: true });
  writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [
    { id: 'gw', name: 'Gateway', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', harness: 'claude-code', models: [{ id: 'sonnet', capabilities: { vision: false }, contextWindow: 1_000_000, reset: { softPercent: 30, hardPercent: 60 } }] },
  ] }, null, 2));
  writeSquadsFile(data, { squads: [
    testSquad(), // the file default: no arbiter block, the login
    testSquad({ id: 'gwarb', name: 'Gateway arbiter', arbiter: { connection: 'gw', model: 'sonnet' } }),
  ] });
  const server = await startServer(page, MAIN_PORT + 1100, data, {}, config);
  try {
    const headers = { origin: server.url };
    const mk = async (name: string, squadId?: string) => (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq(name), ...(squadId ? { squadId } : {}) } })).json()).id;
    const onGw = await mk('rstg', 'gwarb'), login = await mk('rstl');
    const say = (ws: string, text: string) => page.request.post(`${server.url}/api/say`, { headers, data: { ws, text } });
    for (const ws of [onGw, login]) await say(ws, 'window 1000000\nsay warm'); // both sessions report a 1M window
    for (const ws of [onGw, login]) await expect.poll(() => logOf(data, ws).some((e) => e.type === 'context' && e.agentId === 'arbiter' && e.max === 1_000_000)).toBe(true);
    await say(onGw, 'usage 350000\nsay hi');
    await say(login, 'usage 350000\nsay hi');
    // 350k of the model entry's window: over its soft 30% (300k), under the login defaults (soft 50% = 500k).
    await expect.poll(() => logOf(data, onGw).filter((e) => e.trigger === 'reset').length, { timeout: 15_000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 3000));
    expect(logOf(data, login).filter((e) => e.trigger === 'reset')).toHaveLength(0);
    expect(logOf(data, login).filter((e) => e.type === 'session')).toHaveLength(1);
  } finally {
    await server.stop();
  }
});

// The RESET button: the same reset as the automatic one, started by hand.
async function selectArbiter(page: Page, notes?: string) {
  const name = uniq('rstbtn');
  const id = await createWs(page, name, notes ? { project: tmp('rstbp'), notes } : {});
  await open(page, name);
  await say(page, id, 'say warm');
  await expect.poll(() => arbiter(id, 'result').length).toBe(1);
  await page.locator('#core').click({ force: true }); // the core's arcs spin, so its box changes every frame and it is never stable
  await expect.poll(() => page.evaluate(`wsLive.has(${JSON.stringify(id)})`)).toBe(true); // the confirm text follows the polled state
  return id;
}

test('RESET button: notes saved once, then a fresh session seeded with the notes folder', async ({ page }) => {
  const notes = tmp('rstbtnnotes');
  const ws = await selectArbiter(page, notes);
  let said = '';
  page.once('dialog', (d) => (said = d.message(), d.accept()));
  await page.locator('#preset').click();
  await expect.poll(() => arbiter(ws, 'session').length, { timeout: 10_000 }).toBe(2);
  expect(said).toBe('Save state to notes, then reset the arbiter?');
  expect(saves(ws)).toHaveLength(1);
  expect(saves(ws)[0].text).toContain('explicitly ordered a reset');
  expect(saves(ws)[0].text).toContain(`${notes}/workspaces/${ws}/open-items.md`);
  expect(saves(ws)[0].text).toContain('[ ] <DD-MM-YYYY>');
  expect(resets(ws)).toHaveLength(1);
  await expect.poll(() => echoed(ws)).toContain(notes);
  await expect(page.locator('#log .result').filter({ hasText: '⇣ context reset' })).toBeVisible();
});

test('RESET button: the ordered reset still happens when the save turn ends in an error', async ({ page }) => {
  const ws = await selectArbiter(page, tmp('rstfailnotes'));
  try {
    await say(page, ws, 'savefail error_during_execution');
    await expect.poll(() => arbiter(ws, 'result').length).toBe(2);
    page.once('dialog', (d) => d.accept());
    await page.locator('#preset').click();
    await expect.poll(() => arbiter(ws, 'session').length, { timeout: 10_000 }).toBe(2);
    expect(saves(ws)).toHaveLength(1);
    expect(resets(ws)).toHaveLength(1);
  } finally {
    await say(page, ws, 'savefail off');
  }
});

test('RESET button: a save turn that hangs is cut off by the timeout and the reset happens', async ({ page }) => {
  const data = tmp('rsthang');
  writeSquadsFile(data, { squads: [testSquad({ reset: { saveTimeoutMs: 1500 } })] }); // the timeout lives on the squad's reset block now
  const server = await startServer(page, MAIN_PORT + 1100, data, {});
  try {
    const headers = { origin: server.url };
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('rsthang'), notes: tmp('rsthangn') } })).json()).id;
    await page.request.post(`${server.url}/api/say`, { headers, data: { ws, text: 'savedelay 20000\nsay warm' } });
    await expect.poll(() => logOf(data, ws).some((e) => e.text === 'warm')).toBe(true);
    await expect.poll(async () => (await page.request.post(`${server.url}/api/reset`, { headers, data: { ws } })).status(), { timeout: 10_000 }).toBe(204);
    await expect.poll(() => logOf(data, ws).filter((e) => e.type === 'compacted' && e.trigger === 'reset').length, { timeout: 10_000 }).toBe(1);
  } finally {
    await server.stop();
  }
});

test('RESET button: the save timeout guards the save turn only, a turn queued behind it is not cut off', async ({ page }) => {
  const data = tmp('rstqueue');
  writeSquadsFile(data, { squads: [testSquad({ reset: { saveTimeoutMs: 1500 } })] });
  const server = await startServer(page, MAIN_PORT + 1100, data, {});
  try {
    const headers = { origin: server.url };
    const say = (ws: string, text: string) => page.request.post(`${server.url}/api/say`, { headers, data: { ws, text } });
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('rstq'), notes: tmp('rstqn') } })).json()).id;
    await say(ws, 'savedelay 1000\nsay warm');
    await expect.poll(() => logOf(data, ws).some((e) => e.text === 'warm')).toBe(true);
    await expect.poll(async () => (await page.request.post(`${server.url}/api/reset`, { headers, data: { ws } })).status(), { timeout: 10_000 }).toBe(204);
    await expect.poll(() => logOf(data, ws).some((e) => e.type === 'routed' && e.from === 'system')).toBe(true);
    await say(ws, 'sleep 4000\nsay QUEUED-AFTER-SAVE'); // queued behind the save turn; the 1.5 s timer must not reset during it
    await expect.poll(() => logOf(data, ws).filter((e) => e.type === 'compacted' && e.trigger === 'reset').length, { timeout: 15_000 }).toBe(1);
    const log = logOf(data, ws);
    expect(log.findIndex((e) => e.text === 'QUEUED-AFTER-SAVE')).toBeGreaterThan(-1);
    expect(log.findIndex((e) => e.text === 'QUEUED-AFTER-SAVE')).toBeLessThan(log.findIndex((e) => e.type === 'compacted' && e.trigger === 'reset'));
  } finally {
    await server.stop();
  }
});

test('RESET button without a notes folder resets at once, no save turn', async ({ page }) => {
  const ws = await selectArbiter(page);
  let said = '';
  page.once('dialog', (d) => (said = d.message(), d.accept()));
  await page.locator('#preset').click();
  await expect.poll(() => arbiter(ws, 'session').length, { timeout: 10_000 }).toBe(2);
  expect(said).toBe('No notes folder. Only a short summary survives (agents, last message, pending messages). Decisions from the chat are lost. Use Compact to keep detail. Reset anyway?');
  expect(saves(ws)).toHaveLength(0);
  expect(resets(ws)).toHaveLength(1);
});

test('RESET button: dismissed dialog does nothing; busy arbiter hides it and /reset refuses', async ({ page }) => {
  const ws = await selectArbiter(page);
  page.once('dialog', (d) => d.dismiss());
  await page.locator('#preset').click();
  await new Promise((r) => setTimeout(r, 1500));
  expect(resets(ws)).toHaveLength(0);

  await say(page, ws, 'sleep 1500');
  await expect(page.locator('#preset')).toBeHidden();
  const r = await post(page, '/api/reset', { ws });
  expect(r.status()).toBe(400);
  expect(await r.text()).toContain('is busy');
  expect(resets(ws)).toHaveLength(0);
  await expect(page.locator('#preset')).toBeVisible();
});

test('RESET button is hidden for a sub-agent', async ({ page }) => {
  const ws = await selectArbiter(page);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say helper done"}');
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  await node.press('Enter');
  await expect(page.locator('#ptitle')).toContainText('helper');
  await expect(page.locator('#pcompact')).toBeVisible();
  await expect(page.locator('#preset')).toBeHidden();
});
