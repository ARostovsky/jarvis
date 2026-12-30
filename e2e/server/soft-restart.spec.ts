import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, open, uniq, tmp } from '../helpers.ts';
import { writeServerConfigs, writeVoiceConfig } from '../runners-config-file.ts';

// The CLI stubs and runner shared by the jarvis-restart tests below.
const cliStubs = () => {
  // Tools the CLI spawns must not open a browser on the developer's machine.
  const stubs = tmp('softcli-stubs');
  mkdirSync(stubs, { recursive: true });
  for (const t of ['xdg-open', 'open']) { writeFileSync(join(stubs, t), '#!/bin/sh\n'); chmodSync(join(stubs, t), 0o755); }
  return stubs;
};
const runCli = (data: string, stubs: string, args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number | null; out: string }>((done) => {
  const c = spawn(process.execPath, ['bin/jarvis.mjs', ...args], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: FAKE_SDK, PATH: `${stubs}:${process.env.PATH}`, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout!.on('data', (d) => (out += d));
  c.stderr!.on('data', (d) => (out += d));
  c.on('close', (code) => done({ code, out }));
});

// The soft restart handoff needs a server of its own: the shared one must keep running for the other specs.
const PORT = MAIN_PORT + 1242;
const URL = `http://127.0.0.1:${PORT}`;
const FAKE_SDK = join(import.meta.dirname, '..', 'fake-sdk.ts');
const post = (path: string, data: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(data) });
const pidFile = (data: string) => join(data, 'jarvis', 'server.pid');
const pidOf = (data: string) => { try { return Number(readFileSync(pidFile(data), 'utf8')); } catch { return 0; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const list = async () => (await (await fetch(`${URL}/api/workspaces`)).json()).workspaces[0];
const running = () => list().then((w: any) => w.running);

let server: ChildProcess | undefined;
let dataDir: string | undefined;
// The handoff child drops every shell JARVIS_* of the old start (server.ts), so a spec server that
// handoff-restarts carries its plumbing in an env file instead: the fake SDK a post-restart turn needs, and
// the worker defaults (tmpguard off, no collector seeding) the child must not lose. JARVIS_ENV_FILE is the
// one JARVIS_* the handoff keeps, so the child reads this file.
const envFile = (data: string) => {
  const file = join(data, 'env-file');
  writeFileSync(file, `JARVIS_FAKE_SDK=${FAKE_SDK}\nJARVIS_TMPGUARD=0\nJARVIS_SEED_COLLECTORS=0\n`);
  return file;
};
async function boot(data: string, extra: Record<string, string> = {}) {
  dataDir = data;
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: FAKE_SDK, JARVIS_ENV_FILE: envFile(data), ...extra }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  return pidOf(data); // the server writes its own pid at listen
}
test.afterEach(async () => {
  // Kill everything this test left serving: the spawned server, a handoff child, a CLI-started one (pidfile).
  const pids = new Set<number>();
  if (server && server.exitCode === null && server.pid) pids.add(server.pid);
  if (dataDir) { const p = pidOf(dataDir); if (p) pids.add(p); }
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  server = undefined;
  if (pids.size) await expect.poll(() => [...pids].every((p) => !alive(p)), { timeout: 10_000 }).toBe(true);
});

// The afterEach kills this spec's own servers while a page may still be open on them.
test.use({ baseURL: URL, cutStream: true });
const send = async (page: import('@playwright/test').Page, text: string) => {
  await page.fill('#dinput', text);
  await page.locator('#dinput').press('Enter');
};
const line = (page: import('@playwright/test').Page, text: string) => page.locator('#log div:not(.user)').filter({ hasText: new RegExp(`^${text}$`) });
const arbiterSession = (data: string, id: string) =>
  readFileSync(join(data, 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e: any) => e.type === 'session' && e.agentId === 'arbiter')?.sessionId;

// A new workspace's arbiter first runs its seed turn; wait it out before the real one.
async function quietWorkspace(name: string) {
  const r = await post('/api/workspaces', { name });
  expect(r.status).toBe(200);
  return (await r.json()).id as string;
}

test('soft restart: the pid changes, the port never fails and the finished turn keeps its cost and session', async ({ page }) => {
  const data = tmp('softrestart');
  writeServerConfigs(data);
  const old = await boot(data, { JARVIS_RESTART_GRACE_S: '10' });
  expect(alive(old)).toBe(true);
  const name = uniq('soft');
  const id = await quietWorkspace(name);
  await expect.poll(running, { timeout: 10_000 }).toBe(0);
  await post('/api/say', { ws: id, text: 'cost 0.42\nsay during restart\nsleep 2500' });
  await expect.poll(running, { timeout: 10_000 }).toBe(1);

  // A tight request loop across the handoff: every request on the port must succeed. A fresh connection each time
  // (Node's global agent keeps them alive), like a browser tab that reconnects, not one pooled socket.
  const noKeep = new http.Agent({ keepAlive: false });
  const failures: string[] = [];
  let done = false;
  const loop = (async () => {
    while (!done) {
      try {
        const res = await new Promise<http.IncomingMessage>((ok, fail) => {
          const q = http.get({ host: '127.0.0.1', port: PORT, path: '/api/workspaces', agent: noKeep }, ok);
          q.on('error', fail);
        });
        if (res.statusCode !== 200) failures.push(`status ${res.statusCode}`);
        res.resume();
      } catch (e) { failures.push((e as Error).message); }
    }
  })();

  const r = await post('/api/restart', {});
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ restarting: true });
  // A second restart during the handoff is an idempotent no-op, never a stop + start: the route answers 200 too.
  const again = await post('/api/restart', {});
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ restarting: true });
  // The pidfile flips to the new, living pid while the old process is gone.
  await expect.poll(() => { const p = pidOf(data); return p !== old && alive(p) ? p : 0; }, { timeout: 20_000 }).toBeGreaterThan(0);
  // /api/boot answers the serving pid: what `jarvis restart` waits on for the outcome.
  expect(Number((await (await fetch(`${URL}/api/boot`)).json()).pid)).toBe(pidOf(data));
  done = true;
  await loop;
  expect(failures).toEqual([]);

  // The turn finished inside the grace; its cost is in the replayed log and the agent is idle.
  await expect.poll(running, { timeout: 10_000 }).toBe(0);
  expect((await list()).costUsd).toBe(0.42);
  const sessionId = arbiterSession(data, id);
  expect(sessionId).toBeTruthy();

  await open(page, name);
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  await expect(line(page, 'during restart')).toBeVisible(); // the transcript survived
  await send(page, 'option resume');
  await expect(line(page, `resume="${sessionId}"`)).toBeVisible(); // the session resumes by id
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('a turn still running when the grace runs out is interrupted, keeps its cost and resumes by session id', async ({ page }) => {
  const data = tmp('softcut');
  writeServerConfigs(data);
  const old = await boot(data, { JARVIS_RESTART_GRACE_S: '1' });
  const name = uniq('cut');
  const id = await quietWorkspace(name);
  await expect.poll(running, { timeout: 10_000 }).toBe(0);
  await post('/api/say', { ws: id, text: 'cost 0.42\nsleep 60000' });
  await expect.poll(running, { timeout: 10_000 }).toBe(1);

  const r = await post('/api/restart', {});
  expect(r.status).toBe(200);
  await expect.poll(() => { const p = pidOf(data); return p !== old && alive(p) ? p : 0; }, { timeout: 20_000 }).toBeGreaterThan(0);
  const sessionId = arbiterSession(data, id);
  expect(sessionId).toBeTruthy();

  // After the replay the cut agent is idle (not stopped) with its turn's cost.
  await open(page, name);
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  expect((await list()).costUsd).toBe(0.42);
  await send(page, 'option resume');
  await expect(line(page, `resume="${sessionId}"`)).toBeVisible();
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('jarvis restart uses the soft path while up and a plain start while down', async () => {
  const data = tmp('softcli');
  writeServerConfigs(data);
  const stubs = cliStubs();

  const old = await boot(data);
  const up = await runCli(data, stubs, ['restart']);
  expect(up.code).toBe(0);
  expect(up.out).toContain('restarting');
  // The wait reports the real outcome: the new server's pid, which is alive and not the old one.
  expect(up.out).toMatch(/jarvis: restarted, pid (\d+)\n/);
  const told = Number(/jarvis: restarted, pid (\d+)\n/.exec(up.out)![1]);
  expect(told).not.toBe(old);
  expect(alive(told)).toBe(true);
  await expect.poll(() => { const p = pidOf(data); return p !== old && alive(p) ? p : 0; }, { timeout: 20_000 }).toBeGreaterThan(0);

  // The server down: restart degrades to the plain stop + start path.
  try { process.kill(pidOf(data), 'SIGTERM'); } catch {}
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then(() => false, () => true), { timeout: 10_000 }).toBe(true);
  const down = await runCli(data, stubs, ['restart']);
  expect(down.code).toBe(0);
  expect(down.out).toContain(URL);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  expect(alive(pidOf(data))).toBe(true);
});

test('jarvis restart reports the abort and exits non-zero when the new server fails its boot validation', async () => {
  const data = tmp('softabort');
  writeServerConfigs(data);
  const stubs = cliStubs();
  const old = await boot(data, { JARVIS_RESTART_GRACE_S: '1' });
  await quietWorkspace(uniq('abort')); // a workspace makes the registry file the corruption targets
  await expect.poll(running, { timeout: 10_000 }).toBe(0);
  const before = Number((await (await fetch(`${URL}/api/boot`)).json()).pid);
  expect(before).toBe(old);
  // The registry goes bad only now: the old server keeps its in-memory copy and serves on, the handoff child
  // dies at loadWorkspaces, so softRestart aborts after its 10 s window and keeps the old process.
  writeFileSync(join(data, 'jarvis', 'workspaces.json'), '{');

  const out = await runCli(data, stubs, ['restart']);
  expect(out.code).toBe(1);
  expect(out.out).toContain('jarvis: restart aborted: the new server did not come up - see');
  // The old server is still the one serving, on the same pid.
  expect(Number((await (await fetch(`${URL}/api/boot`)).json()).pid)).toBe(old);
  expect(alive(old)).toBe(true);
  const still = await fetch(`${URL}/api/workspaces`);
  expect(still.ok).toBe(true); // the port never went down
});

// The general rule of the handoff environment: every shell JARVIS_* of the old start is gone in the child,
// and the env file is the only thing that re-applies. JARVIS_VOICE set in the shell (with the stub voice
// config, so its preflight passes) is on in the old start and off in the child, because the env file does
// not name it; the fake SDK, which lives only in the env file, still answers a turn in the child.
test('the handoff child drops every shell JARVIS_* and keeps only what the env file names', async ({ page }) => {
  const data = tmp('softenv');
  writeServerConfigs(data);
  writeVoiceConfig(data, {
    command: [process.execPath, join(import.meta.dirname, '..', 'fake-voice.ts')],
    captureCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-capture.ts')],
    muteCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-mute.ts'), join(tmp('softenvmute'), 'sink')],
    muteOutput: false, // the stub mute never runs: nothing records
  });
  const voiceOn = async () => fetch(`${URL}/api/workspaces`).then((r) => r.json()).then((b: any) => !!b.voice, () => true);
  const old = await boot(data, { JARVIS_VOICE: '1' }); // shell-only: this start's setting
  await expect.poll(voiceOn, { timeout: 15_000 }).toBe(true); // the flag and the stub config passed the preflight
  const name = uniq('softenv');
  const id = await quietWorkspace(name);
  await post('/api/say', { ws: id, text: 'say during restart\nsleep 2500' }); // a real turn, so a session id exists to resume
  await expect.poll(() => arbiterSession(data, id), { timeout: 10_000 }).toBeTruthy();
  const sessionId = arbiterSession(data, id);
  await expect.poll(running, { timeout: 10_000 }).toBe(0);

  const r = await post('/api/restart', {});
  expect(r.status).toBe(200);
  await expect.poll(() => { const p = pidOf(data); return p !== old && alive(p) ? p : 0; }, { timeout: 20_000 }).toBeGreaterThan(0);
  // the shell flag did not carry: voice is off in the child, and no env-file line re-applies it
  await expect.poll(voiceOn, { timeout: 15_000 }).toBe(false);
  // the env-file line still applies: the fake SDK (JARVIS_FAKE_SDK lives only in the env file) answers a turn
  await open(page, name);
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  await send(page, 'option resume');
  await expect(line(page, `resume="${sessionId}"`)).toBeVisible();
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});
