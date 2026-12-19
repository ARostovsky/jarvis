// An alwaysOn logist is lazy like every other logist: no spawn at workspace creation or server boot, the first
// send starts it and its first turn is that message (never its description), and once running the idle sweep
// never stops it. One test on a server of its own that is restarted midway to cover the boot path.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 1235}`;
const data = tmp('logist-always');
// logistIdleTtlMinutes 1 comes with the test store (write-squads-file.ts); the cap stays at its default, one logist never reaches it.
writeSquadsFile(data, {
  squads: [testSquad({ logists: [{ id: 'keeper', description: 'the keeper logist', model: 'haiku', alwaysOn: true }] })],
});

const start = () => spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1235), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
const up = () => expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => { server = start(); await up(); });
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string);
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const spawnCount = (ws: string, id: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.id === id).length;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;

test('an alwaysOn logist spawns on its first send, never idles out, and does not respawn at server boot', async ({ page }) => {
  test.setTimeout(300_000); // the idle window waits past the 1-minute TTL plus the 30 s sweep
  const post = (path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
  const ws = await (await post('/api/workspaces', { name: uniq('logist-always') })).json().then((r: any) => r.id as string);
  await expect.poll(() => events(ws).length > 0).toBe(true); // the workspace exists, events flow
  expect(spawnCount(ws, 'keeper')).toBe(0); // no spawn at workspace creation
  expect(sessionIds(ws, 'keeper')).toHaveLength(0);
  // The first send spawns it; its first turn is that message, not its description.
  await post('/api/say', { ws, text: 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say kept one"}' });
  await expect.poll(() => texts(ws, 'keeper')).toContain('kept one');
  expect(spawnCount(ws, 'keeper')).toBe(1);
  expect(texts(ws, 'keeper')[0]).toContain('kept one');
  expect(texts(ws, 'keeper')[0]).not.toContain('the keeper logist');
  // Past the 1-minute TTL and past the 30 s sweep the alwaysOn logist is still running.
  const until = Date.now() + 100_000;
  while (Date.now() < until) await page.waitForTimeout(5_000);
  expect(lastStatus(ws, 'keeper')).toBe('idle');
  expect(sessionIds(ws, 'keeper')).toHaveLength(1);
  expect(spawnCount(ws, 'keeper')).toBe(1);
  // Server restart with the workspace on disk: no eager respawn at boot, the next send wakes it.
  const exit = once(server!, 'exit');
  server!.kill();
  await exit;
  server = start();
  await up();
  await page.waitForTimeout(1_000); // let the boot settle: an eager start would land in the events here
  expect(spawnCount(ws, 'keeper')).toBe(1); // still the one spawn from the first send
  expect(sessionIds(ws, 'keeper')).toHaveLength(1); // no fresh session out of nowhere
  await post('/api/say', { ws, text: 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say kept two"}' });
  await expect.poll(() => texts(ws, 'keeper')).toContain('kept two');
  expect(spawnCount(ws, 'keeper')).toBe(1); // the same entry, no new agent
  expect(sessionIds(ws, 'keeper')).toHaveLength(1); // the adopted live session resumes, the restart spawned nothing
});
