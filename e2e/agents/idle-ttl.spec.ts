// The idle-TTL sweep of the regular agents over HTTP: a plain agent left idle past agentIdleTtlMinutes in the
// squads store (1 here, the default is 90) is stopped by the 30 s sweep while the arbiter never is, and the next
// send resumes the transcript: stopAgent keeps the session id, so `option resume` reports it and no new session
// event appears. The knob's 0-disables, junk fallback, live re-read and the running/waiting/stopped, logist and
// pipeline exclusions are unit tests (test/agents/idle-ttl.test.ts); waiting a disabled sweep out here would only
// slow the run. Runs on a server of its own.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeSquadsFile } from '../write-squads-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 2200}`;
const data = tmp('idle-ttl');
let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  writeSquadsFile(data, { agentIdleTtlMinutes: 1 }); // the store is re-read live, so it must exist before the boot check
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 2200), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true); // a loaded host can starve the boot for a long time
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, text: string) => post(page, '/api/say', { ws, text });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e: any) => e.text).join('\n');
const sessionId = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id).at(-1)?.sessionId;

test('a regular agent idle past the TTL is stopped by the sweep; the arbiter never is, and the next send resumes the transcript', async ({ page }) => {
  test.setTimeout(180_000); // the sweep runs every 30 s and the test TTL is one minute
  const ws = await newWs(page, uniq('idle-ttl'));
  const spawned = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'sleeper')?.agent.id;
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'sleeper', task: 'say done' })}`);
  await expect.poll(spawned).toBeTruthy();
  const id = spawned()!;
  await expect.poll(() => lastStatus(ws, id)).toBe('idle'); // the turn ended: the idle clock starts here
  const sid = sessionId(ws, id);
  expect(sid).toBeTruthy();
  // The sweep stops the sleeper. The arbiter has been idle since the same spawn turn yet stays alive.
  await expect.poll(() => lastStatus(ws, id), { timeout: 120_000 }).toBe('stopped');
  expect(['idle', 'running']).toContain(lastStatus(ws, 'arbiter'));
  // The next send resumes from the transcript: the same session id, no fresh session event.
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message: 'option resume' })}`);
  await expect.poll(() => texts(ws, id)).toContain(`resume="${sid}"`);
  expect(sessionId(ws, id)).toBe(sid);
});
