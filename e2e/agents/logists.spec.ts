// Logists over HTTP (plan 3.5, T8): a send to a logist id spawns it once and reuses the session, the idle TTL
// stops it and a later send respawns with a fresh SDK session id over the same entry and worktree, the live
// cap refuses with the plain message listing the live logists, a server-scope logist is one session across
// the squad's workspaces and any of them may stop it, and a logist session carries exactly its declared MCP
// servers while a plain agent's carries none. Runs on a server of its own whose data dir carries the squads file.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 1007}`;
const data = tmp('logists');
// One squad, one catalog server: the logist tools stay declarative (the fake SDK never starts a stdio server).
// maxLiveLogists 2 and logistIdleTtlMinutes 1 come with the test store (write-squads-file.ts).
writeSquadsFile(data, {
  mcpServers: { pw: { command: 'true', args: [] } },
  maxLiveLogists: 2,
  squads: [testSquad({ logists: [
    { id: 'browser', description: 'the browser logist', model: 'haiku', tools: ['pw'] },
    { id: 'gitops', description: 'the git-ops logist', model: 'haiku' },
    { id: 'a', description: 'the a logist', model: 'haiku' },
    { id: 'b', description: 'the b logist', model: 'haiku' },
    { id: 'c', description: 'the c logist', model: 'haiku' },
    { id: 'ruled', description: 'the ruled logist', model: 'haiku', prompt: 'House rules of the logist.' },
    { id: 'pair', description: 'the pair logist', model: 'haiku' },
    { id: 'shared', description: 'the shared logist', model: 'haiku', scope: 'server' },
  ] })],
});

let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1007), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const newWsIn = async (page: any, name: string, project: string) => (await post(page, '/api/workspaces', { name, project })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const spawnCount = (ws: string, id: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.id === id).length;
const agentOf = (ws: string, id: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.id === id)?.agent;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const send = (page: any, ws: string, id: string, message: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message })}` });
const stop = (page: any, ws: string, id: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__stop_agent ${JSON.stringify({ id })}` });

test('a send to a logist id spawns it once and reuses the session; its MCP servers are exactly the declared ones', async ({ page }) => {
  const ws = await newWs(page, uniq('logists'));
  await send(page, ws, 'browser', 'say hi one');
  await expect.poll(() => texts(ws, 'browser')).toContain('hi one');
  await expect.poll(() => sessionIds(ws, 'browser').length).toBe(1);
  expect(spawnCount(ws, 'browser')).toBe(1);
  await send(page, ws, 'browser', 'say hi two');
  await expect.poll(() => texts(ws, 'browser')).toContain('hi two');
  expect(sessionIds(ws, 'browser')).toHaveLength(1); // reuse: no second SDK session
  expect(spawnCount(ws, 'browser')).toBe(1);
  // Exactly the declared servers from the catalog; a plain agent's session carries only the jarvis tools.
  await send(page, ws, 'browser', 'option allowedTools');
  await expect.poll(() => texts(ws, 'browser')).toContain('"mcp__pw"');
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'plain', task: 'option allowedTools' })}`, 'result');
  const plainId = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'plain')?.agent.id;
  await expect.poll(plainId).toBeTruthy();
  await expect.poll(() => texts(ws, plainId())).toContain('allowedTools=[');
  expect(texts(ws, plainId())).not.toContain('"mcp__pw"');
  await stop(page, ws, 'browser');
  await expect.poll(() => lastStatus(ws, 'browser')).toBe('stopped');
});

test('the idle TTL stops the session; a later send respawns with a fresh SDK session id over the same entry and worktree', async ({ page }) => {
  test.setTimeout(180_000); // the sweep runs every 30 s and the test store's TTL is one minute
  const ws = await newWs(page, uniq('logisttl'));
  await send(page, ws, 'gitops', 'say first');
  await expect.poll(() => texts(ws, 'gitops')).toContain('first');
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('idle');
  const first = sessionIds(ws, 'gitops');
  expect(first).toHaveLength(1);
  const cwd = agentOf(ws, 'gitops').cwd;
  expect(existsSync(cwd)).toBe(true);
  await expect.poll(() => lastStatus(ws, 'gitops'), { timeout: 120_000 }).toBe('stopped'); // the TTL sweep
  expect(existsSync(cwd)).toBe(true); // the worktree stays
  await send(page, ws, 'gitops', 'say second');
  await expect.poll(() => texts(ws, 'gitops')).toContain('second');
  const second = sessionIds(ws, 'gitops');
  expect(second).toHaveLength(2); // a fresh SDK session, no resume
  expect(second[1]).not.toBe(first[0]);
  expect(spawnCount(ws, 'gitops')).toBe(1); // the same entry, no new agent
  expect(agentOf(ws, 'gitops').cwd).toBe(cwd); // the same worktree
  await stop(page, ws, 'gitops');
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('stopped');
});

test('over the live cap a spawn is refused with the plain message listing the live logists', async ({ page }) => {
  const ws = await newWs(page, uniq('logistcap'));
  await send(page, ws, 'a', 'say a one');
  await expect.poll(() => texts(ws, 'a')).toContain('a one');
  await send(page, ws, 'b', 'say b one');
  await expect.poll(() => texts(ws, 'b')).toContain('b one');
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'c', message: 'say c one' })}`, 'result');
  const capText = () => texts(ws, 'arbiter');
  await expect.poll(capText, { timeout: 15_000 }).toContain('The live-logist cap (2) is reached, c cannot start.');
  expect(capText()).toContain(`- a (workspace ${ws})`);
  expect(capText()).toContain(`- b (workspace ${ws})`);
  expect(spawnCount(ws, 'c')).toBe(0);
  // Reuse is checked before the cap: a send to a live logist goes through.
  await send(page, ws, 'a', 'say a two');
  await expect.poll(() => texts(ws, 'a')).toContain('a two');
  await stop(page, ws, 'a');
  await stop(page, ws, 'b');
  await expect.poll(() => lastStatus(ws, 'a')).toBe('stopped');
  await expect.poll(() => lastStatus(ws, 'b')).toBe('stopped');
});

test('a server-scope logist is one session across the squad workspaces; a stop from the second workspace stops it; its report goes to the sending workspace', async ({ page }) => {
  const one = await newWs(page, uniq('logistsrv1'));
  const two = await newWs(page, uniq('logistsrv2'));
  await send(page, one, 'shared', 'say from one');
  await expect.poll(() => texts(one, 'shared')).toContain('from one');
  expect(spawnCount(one, 'shared')).toBe(1);
  await send(page, two, 'shared', 'say from two');
  await expect.poll(() => texts(one, 'shared')).toContain('from two'); // the same session, owned by the first workspace
  expect(spawnCount(one, 'shared')).toBe(1);
  expect(spawnCount(two, 'shared')).toBe(0);
  expect(sessionIds(one, 'shared')).toHaveLength(1);
  // The report of the send from the second workspace reaches its arbiter, never the owner's.
  const arbiterGets = (ws: string, what: string) => events(ws).some((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes(what));
  await expect.poll(() => arbiterGets(two, 'from two')).toBe(true);
  expect(arbiterGets(one, 'from two')).toBe(false);
  expect(arbiterGets(one, 'from one')).toBe(true);
  await stop(page, two, 'shared'); // the stop grant: any workspace of the squad may stop it
  await expect.poll(() => lastStatus(one, 'shared')).toBe('stopped');
});

test('a logist prompt is the session step prompt; the description stays its task', async ({ page }) => {
  const ws = await newWs(page, uniq('logistprompt'));
  await send(page, ws, 'ruled', 'option systemPrompt');
  await expect.poll(() => texts(ws, 'ruled')).toContain('House rules of the logist.'); // the prompt reaches the session's system prompt
  const ruled = agentOf(ws, 'ruled');
  expect(ruled.stepPrompt).toBe('House rules of the logist.');
  expect(ruled.task).toBe('the ruled logist'); // the description is the user-facing task, not the prompt
  // a logist without a prompt: nothing is appended to the session's system prompt
  await send(page, ws, 'pair', 'option systemPrompt');
  await expect.poll(() => texts(ws, 'pair')).toContain('claude_code');
  expect(texts(ws, 'pair')).not.toContain('House rules of the logist.');
  expect('stepPrompt' in agentOf(ws, 'pair')).toBe(false);
  await stop(page, ws, 'ruled');
  await stop(page, ws, 'pair');
  await expect.poll(() => lastStatus(ws, 'ruled')).toBe('stopped');
  await expect.poll(() => lastStatus(ws, 'pair')).toBe('stopped');
});

test('two workspaces of a squad with the same logist id and the same project never share a folder or a branch', async ({ page }) => {
  const repo = tmp('collrepo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  writeFileSync(join(repo, 'f.txt'), 'one\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const one = await newWsIn(page, uniq('coll1'), repo);
  const two = await newWsIn(page, uniq('coll2'), repo);
  const hash = (ws: string) => createHash('sha256').update(ws).digest('hex').slice(0, 8);
  await send(page, one, 'pair', 'say one up');
  await expect.poll(() => texts(one, 'pair')).toContain('one up');
  await send(page, two, 'pair', 'say two up'); // the second workspace starts its own logist, not blocked by the first
  await expect.poll(() => texts(two, 'pair')).toContain('two up');
  const dirOne = agentOf(one, 'pair').cwd as string, dirTwo = agentOf(two, 'pair').cwd as string;
  expect(dirOne).not.toBe(dirTwo);
  expect(basename(dirOne)).toBe(`pair-${hash(one)}`); // the logist id slug plus hash8 of its workspace id
  expect(basename(dirTwo)).toBe(`pair-${hash(two)}`);
  expect(existsSync(dirOne)).toBe(true);
  expect(existsSync(dirTwo)).toBe(true);
  const branches = g('branch', '--list', 'jarvis/pair-*');
  expect(branches).toContain(`jarvis/pair-${hash(one)}`);
  expect(branches).toContain(`jarvis/pair-${hash(two)}`);
  // a dead session of the one never blocks the other: a stop and a respawn of the first leave the second's session alone
  await stop(page, one, 'pair');
  await expect.poll(() => lastStatus(one, 'pair')).toBe('stopped');
  await send(page, two, 'pair', 'say two again');
  await expect.poll(() => texts(two, 'pair')).toContain('two again');
  expect(sessionIds(two, 'pair')).toHaveLength(1); // still the same live session, no respawn
  await stop(page, two, 'pair');
  await expect.poll(() => lastStatus(two, 'pair')).toBe('stopped');
});
