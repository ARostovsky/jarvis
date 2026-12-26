// The squad cost ceiling over HTTP (plan 6.2, T8): a priced model accrues from the SDK token counts, the
// workspace cost grows, at 80% of the squad's costCeilingUsd the arbiter is warned once, at 100% a new spawn
// is refused naming the squad while running agents go on, and every workspace of the squad gets its own full
// ceiling. A workspace's own override (ceilingUsd of PATCH /api/workspaces/members) replaces the squad's
// number while it is set, and its removal falls back to it. Runs on a server of its own with its own
// config home (a priced connection) and data dir (the squad).
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 1008}`;
const data = tmp('squadcost');
const cfg = tmp('squadcostcfg'); // own config home: the priced connection must not leak into the worker's shared server
mkdirSync(join(cfg, 'jarvis'), { recursive: true });
const connFile = join(cfg, 'jarvis', 'connections.json');
writeFileSync(connFile, JSON.stringify({
  version: 1,
  connections: [{ id: 'c1', name: 'C1', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [
    { id: 'm1', capabilities: { vision: false }, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 2, cacheReadUsdPerMtok: 0.1 } },
  ] }],
}, null, 2));
chmodSync(connFile, 0o600);
// costCeilingUsd 10 on the squad: 80% is $8, 100% is $10. The priced role runs through c1/m1 ($1 per Mtok input).
writeSquadsFile(data, { squads: [testSquad({ costCeilingUsd: 10, roles: [
  { id: 'p', description: 'the priced role', connection: 'c1', model: 'm1' },
] })] });

let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1008), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const patch = (page: any, path: string, body: object) => page.request.patch(path, { headers: { origin: URL }, data: body });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const warnings = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && /^\[workspace cost /.test(e.text));
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const resultCost = (ws: string, id: string) => events(ws).find((e) => e.type === 'result' && e.agentId === id)?.costUsd;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const spawnP = (page: any, ws: string, name: string, task: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, role: 'p' })}` });

test('a priced model accrues from the token counts; 80% of the squad ceiling warns once; 100% refuses a new spawn naming the squad; running agents go on', async ({ page }) => {
  const ws = await newWs(page, uniq('squadcost'));
  await spawnP(page, ws, 'a80', 'usage 8000000\nsay eighty done'); // 8 Mtok of input at $1/Mtok: $8, 80% of the $10 ceiling
  await expect.poll(() => texts(ws, spawned(ws, 'a80')?.id ?? '')).toContain('eighty done');
  expect(resultCost(ws, spawned(ws, 'a80').id)).toBe(8); // the priced accrual from the token counts
  await expect.poll(() => warnings(ws).length).toBe(1);
  expect(warnings(ws)[0].text).toContain('80% of the $10 cost ceiling of squad "Default"');
  await spawnP(page, ws, 'sleeper', 'sleep 30000'); // still under the ceiling: it starts and keeps running
  await expect.poll(() => spawned(ws, 'sleeper')).toBeTruthy();
  await spawnP(page, ws, 'a100', 'usage 2000000\nsay hundred done'); // $2 more: the workspace total is $10
  await expect.poll(() => texts(ws, spawned(ws, 'a100')?.id ?? '')).toContain('hundred done');
  expect(warnings(ws)).toHaveLength(1); // no second warning
  await post(page, '/api/say', { ws, text: 'tool mcp__jarvis__spawn_agent {"name":"blocked","task":"say no","role":"p"}\nresult' });
  await expect.poll(() => texts(ws, 'arbiter')).toContain('squad "Default" cost ceiling reached: $10.00 spent, ceiling $10.');
  expect(spawned(ws, 'blocked')).toBeUndefined(); // nothing was spawned
  expect(lastStatus(ws, spawned(ws, 'sleeper').id)).toBe('running'); // the ceiling is economic: running agents go on
  await post(page, '/api/say', { ws, text: `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: spawned(ws, 'sleeper').id })}` });
  await expect.poll(() => lastStatus(ws, spawned(ws, 'sleeper').id)).toBe('stopped');
});

test('every workspace of the squad gets its own full ceiling: a fresh workspace still spawns', async ({ page }) => {
  const ws = await newWs(page, uniq('squadcost2'));
  await spawnP(page, ws, 'fresh', 'usage 1000000\nsay fresh done'); // $1 of the same $10: no warning, no refusal
  await expect.poll(() => texts(ws, spawned(ws, 'fresh')?.id ?? '')).toContain('fresh done');
  expect(resultCost(ws, spawned(ws, 'fresh').id)).toBe(1);
  expect(warnings(ws)).toHaveLength(0);
});

// The per-workspace ceiling override (ceilingUsd of PATCH /api/workspaces/members): while set it is
// the number both thresholds enforce and the messages name it; absent (or empty) it falls back to the
// squad's costCeilingUsd.
test('a ceiling override moves the warning and refusal thresholds to its number; removing it restores the squad number', async ({ page }) => {
  const ws = await newWs(page, uniq('squadover'));
  const put = (ceilingUsd?: unknown) => patch(page, '/api/workspaces/members', { ws, members: {}, ...(ceilingUsd === undefined ? {} : { ceilingUsd }) });
  expect((await put(-1)).ok()).toBe(false); // a non-positive number never lands
  await put(4); // the override: 80% is $3.2, 100% is $4 (the squad itself says $10)
  await spawnP(page, ws, 'over80', 'usage 3200000\nsay over eighty done'); // $3.2, 80% of the $4 override
  await expect.poll(() => texts(ws, spawned(ws, 'over80')?.id ?? '')).toContain('over eighty done');
  expect(resultCost(ws, spawned(ws, 'over80').id)).toBe(3.2);
  await expect.poll(() => warnings(ws).length).toBe(1);
  expect(warnings(ws)[0].text).toContain('80% of the $4 cost ceiling override of this workspace');
  expect(warnings(ws)[0].text).toContain('change the Override, USD row of the Members tab in Workspace setup');
  await spawnP(page, ws, 'over100', 'usage 800000\nsay over hundred done'); // $0.8 more: the workspace total is $4, the whole override
  await expect.poll(() => texts(ws, spawned(ws, 'over100')?.id ?? '')).toContain('over hundred done');
  expect(warnings(ws)).toHaveLength(1); // no second warning
  await post(page, '/api/say', { ws, text: 'tool mcp__jarvis__spawn_agent {"name":"overblocked","task":"say no","role":"p"}\nresult' });
  await expect.poll(() => texts(ws, 'arbiter')).toContain('cost ceiling override of this workspace reached: $4.00 spent, override $4.');
  expect(spawned(ws, 'overblocked')).toBeUndefined(); // nothing was spawned
  // removing the override (an absent ceilingUsd) restores the squad's $10: $4 spent is under it again
  await put();
  await spawnP(page, ws, 'after', 'usage 6000000\nsay after done'); // $6 more: the workspace total is $10, the whole squad ceiling
  await expect.poll(() => texts(ws, spawned(ws, 'after')?.id ?? '')).toContain('after done');
  await post(page, '/api/say', { ws, text: 'tool mcp__jarvis__spawn_agent {"name":"squadblocked","task":"say no","role":"p"}\nresult' });
  await expect.poll(() => texts(ws, 'arbiter')).toContain('squad "Default" cost ceiling reached: $10.00 spent, ceiling $10.');
  expect(spawned(ws, 'squadblocked')).toBeUndefined();
});
