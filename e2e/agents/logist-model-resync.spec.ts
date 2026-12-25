// A squads file hand edit re-syncs a reused logist entry: a logist spawned on model A, its def moved to model B
// by a direct file write (no update route, so no re-lift), respawns through the same entry and worktree on B,
// with the config event in the log. Runs on a server of its own whose data dir carries the squads file.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 1011}`;
const data = tmp('logistsync');
const gitops = (model: string, effort: string) => testSquad({ logists: [{ id: 'gitops', description: 'the git-ops logist', model, effort }] });
// The boot seed fills the login catalog from the file, so both model ids stay servable across the edit.
writeSquadsFile(data, { squads: [gitops('haiku', 'low')] });

let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1011), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const agentOf = (ws: string, id: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.id === id)?.agent;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const spawnCount = (ws: string, id: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.id === id).length;
const send = (page: any, ws: string, id: string, message: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message })}` });
const stop = (page: any, ws: string, id: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__stop_agent ${JSON.stringify({ id })}` });

test('a stopped logist respawned after a squads file hand edit runs the def model; the config event is in the log', async ({ page }) => {
  const ws = await newWs(page, uniq('lgsync'));
  await send(page, ws, 'gitops', 'say one');
  await expect.poll(() => texts(ws, 'gitops')).toContain('one');
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('idle');
  expect(sessionIds(ws, 'gitops')).toHaveLength(1);
  const cwd = agentOf(ws, 'gitops').cwd;
  // a direct file write, not the update route: no re-lift stops the live session, so it is stopped by hand
  writeSquadsFile(data, { squads: [gitops('sonnet', 'high')] });
  await stop(page, ws, 'gitops');
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('stopped');
  await send(page, ws, 'gitops', 'option model');
  await expect.poll(() => texts(ws, 'gitops')).toContain('model="sonnet"');
  expect(spawnCount(ws, 'gitops')).toBe(1); // the same entry, no new agent
  expect(agentOf(ws, 'gitops').cwd).toBe(cwd); // the same worktree
  expect(sessionIds(ws, 'gitops')).toHaveLength(2); // a fresh session, no resume
  expect(events(ws).some((e) => e.type === 'config' && e.agentId === 'gitops' && e.model === 'sonnet' && e.effort === 'high')).toBe(true); // the log carries the new ids
});
