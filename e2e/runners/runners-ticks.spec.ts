// Editable ticks: the queue tick of a runner type (server-wide) and the tick of one runner, through the endpoints behind the Runners dialog (the dialog itself is covered by runners-dialog.spec.ts).
import { existsSync, readFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { test, expect, post, patch, callTool, uniq, tmp, fakeRunnerSource, jobsWorkspace, archivePolling, type Page } from '../helpers.ts';
import { writeRunnersConfig, writeCollectorConfig } from '../runners-config-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

test.afterEach(({ page }) => archivePolling(page));

const typeInfo = async (page: Page, name: string) => (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((p: any) => p.name === name);
const runners = async (page: Page, ws: string): Promise<any[]> => (await page.request.get(`/api/runners?ws=${ws}`)).json();

test('queue tick: bad values 400, valid 204 and visible in the list (effective and override), null resets', async ({ page }) => {
  const p = await jobsWorkspace(page);
  const base = (await typeInfo(page, p.name)).queueTickS;
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickOverride: null });
  for (const v of [0, 0.01, 4000, 'fast']) {
    const r = await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: v });
    expect(r.status(), String(v)).toBe(400);
    expect(await r.text()).toMatch(/^runner settings: queueTickS \(queue tick\) is .*Allowed: a number of seconds from 0\.1 to 3600\.$/);
  }
  expect((await patch(page, '/api/runner-sources/settings', { name: 'no-such-type', queueTickS: 2 })).status()).toBe(404);
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: 2.5 })).status()).toBe(204);
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickS: 2.5, queueTickOverride: 2.5 });
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: null })).status()).toBe(204);
  expect(await typeInfo(page, p.name)).toMatchObject({ queueTickS: base, queueTickOverride: null });
});

// The queue of a runner type is server-wide, shared by every poller of that type. A lone entry always dispatches at once
// (the drained-queue test below), so the tick is observable only on an entry that waits behind another waiting one: that
// needs a full process cap. The spec runs its own server with a cap of one process, outside the shared worker server.
const TICK_PORT = MAIN_PORT + 2744;
const TICK_URL = `http://127.0.0.1:${TICK_PORT}`;
let tickServer: ChildProcess | undefined;
test.afterEach(() => { tickServer?.kill('SIGKILL'); tickServer = undefined; });

test('queue tick change applies on the next dispatch without a restart', async () => {
  const data = tmp('qticksrv'), sources = join(data, 'runner-sources');
  writeRunnersConfig(data, sources, { limits: { maxProcesses: 1 } }); // the second entry waits behind the running one
  writeCollectorConfig(data, join(data, 'collector-sources'));
  tickServer = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(TICK_PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${TICK_URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const api = (method: string, path: string, body?: object) => fetch(`${TICK_URL}${path}`, { method, headers: { origin: TICK_URL, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const src = fakeRunnerSource({ pollS: 1 }, sources);
  const found = (await (await fetch(`${TICK_URL}/api/runner-sources`)).json()).runnerSources.find((p: any) => p.name === src.name);
  expect((await api('POST', '/api/runner-sources/approve', { name: src.name, hash: found.hash })).status).toBe(200);
  const mkWs = async () => (await (await api('POST', '/api/workspaces', { name: uniq('qtw') })).json()).id;
  const ws1 = await mkWs(), ws2 = await mkWs(), ws3 = await mkWs(); // one workspace per watch: their arbiter turns run side by side, so the entries queue while the first round still runs
  const eventsOf = (ws: string) => { try { return readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  // The tool-call flow of helpers.ts callTool, against this server: say, then wait for the result event of that workspace.
  const call = async (ws: string, input: object) => {
    const before = eventsOf(ws).filter((e: any) => e.type === 'result').length;
    await api('POST', '/api/say', { ws, text: `tool mcp__jarvis__watch_runners ${JSON.stringify(input)}` });
    await expect.poll(() => eventsOf(ws).filter((e: any) => e.type === 'result').length).toBeGreaterThan(before);
  };
  const row = async (ws: string, id: string) => (await (await fetch(`${TICK_URL}/api/runners?ws=${ws}`)).json()).find((r: any) => r.id === id);
  expect((await api('PATCH', '/api/runner-sources/settings', { name: src.name, queueTickS: 10 })).status).toBe(204);
  const hold = call(ws1, { source: src.name, ids: ['hang-1'] }); // occupies the only process slot until its 5 s timeout
  await expect.poll(() => (existsSync(join(src.jobs, 'sweeps.log')) ? readFileSync(join(src.jobs, 'sweeps.log'), 'utf8').trim() : '')).toBe('hang-1'); // the first round is running
  const lateX = call(ws2, { source: src.name, ids: ['x'] }); // its entry waits: the cap is full
  await expect.poll(async () => (await row(ws2, 'x'))?.queued, { timeout: 10_000 }).toBeTruthy();
  const lateY = call(ws3, { source: src.name, ids: ['y'] }); // waits behind x: the queue tick paces this one
  await expect.poll(async () => (await row(ws3, 'y'))?.queued, { timeout: 10_000 }).toBeTruthy();
  await hold; // the hang run timed out, the slot is free: x dispatches at once, y is due a full tick later
  await lateX;
  expect((await row(ws2, 'x'))?.state).toBe('running');
  await new Promise((r) => setTimeout(r, 1500)); // 1.5 s after x's dispatch: under the 0.1 s default tick y would long have run
  expect((await row(ws3, 'y'))?.state).toBe('unknown'); // the 10 s tick set through the dialog paces y, no restart
  const t = Date.now();
  expect((await api('PATCH', '/api/runner-sources/settings', { name: src.name, queueTickS: 0.1 })).status).toBe(204);
  await expect.poll(async () => (await row(ws3, 'y'))?.state, { timeout: 12_000 }).toBe('running'); // the change applies on the next dispatch: at once, not 10 s later
  expect(Date.now() - t).toBeLessThan(4000);
  await lateY;
});

test('a drained queue pays no leftover tick: a lone later poll dispatches at once', async ({ page }) => {
  const p = await jobsWorkspace(page, { pollS: 1 });
  expect((await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: 30 })).status()).toBe(204);
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['a', 'b'] }); // the first dispatch runs during the call, then the queue is empty: its tick clock restarts
  p.set('a', { state: 'done' }); p.set('b', { state: 'done' });
  const t0 = Date.now();
  // the next round arrives 1 s later, well inside the 30 s tick it would have to wait out; the drained queue dispatches it at once
  await expect.poll(async () => (await runners(page, p.ws)).filter((r) => r.state === 'done').length, { timeout: 10_000 }).toBe(2);
  expect(Date.now() - t0).toBeLessThan(6000);
  await patch(page, '/api/runner-sources/settings', { name: p.name, queueTickS: null });
});

test('runner tick: listed with its shape, set, reset, refused for bad values and unknown runners; a daemon keeps its pid', async ({ page }) => {
  const p = await jobsWorkspace(page, { mode: 'daemon', restart_policy: 'kill_on_stop', pollS: 5 });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['d1'] });
  await expect.poll(async () => (await runners(page, p.ws))[0]?.pid, { timeout: 15_000 }).toEqual(expect.any(Number));
  const [row] = await runners(page, p.ws);
  expect(Object.keys(row).sort()).toEqual(['id', 'mode', 'pid', 'pollS', 'pollSOverride', 'queued', 'runnerId', 'source', 'state']);
  expect(row).toMatchObject({ source: p.name, id: 'd1', mode: 'daemon', pollS: 5, pollSOverride: null });
  const set = (pollS: unknown, runnerId = row.runnerId) => patch(page, '/api/runners', { ws: p.ws, runnerId, pollS });
  for (const v of [0, 'x', 99999]) expect((await set(v)).status(), String(v)).toBe(400);
  expect((await set(10, 'ffffffffffffffff')).status()).toBe(404);
  expect((await set(10)).status()).toBe(204);
  expect((await runners(page, p.ws))[0]).toMatchObject({ runnerId: row.runnerId, pollS: 10, pollSOverride: 10 });
  expect((await runners(page, p.ws))[0].pid).toBe(row.pid); // not restarted
  expect((await set(null)).status()).toBe(204);
  expect((await runners(page, p.ws))[0]).toMatchObject({ pollS: 5, pollSOverride: null, pid: row.pid });
  expect((await post(page, '/api/runners', { ws: p.ws, runnerId: row.runnerId, pollS: 5 })).status()).toBe(404); // PATCH only
});
