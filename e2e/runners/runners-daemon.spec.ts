// Daemon runners across a server restart: kill_on_stop daemons end with the server and start again, survive daemons keep their process and are re-attached.
// Each case starts its own server on MAIN_PORT + 1901 with a throwaway data dir and stops it with SIGTERM (the shutdown hook), then starts a second one on the same dir.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { runnerIdOf } from '../../src/runners/runner-process.ts';
import { test, expect, tmp, uniq } from '../helpers.ts';
import { testRunnersConfig, writeCollectorConfig } from '../runners-config-file.ts';

const PORT = MAIN_PORT + 1901, URL = `http://127.0.0.1:${PORT}`, ORIGIN = URL;
test.describe.configure({ mode: 'serial' });

let server: ChildProcess | undefined;
const killed = new Set<number>();
const up = () => fetch(`${URL}/api/health`).then((r) => r.ok, () => false);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const send = (path: string, data: object, method = 'POST') => fetch(`${URL}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(data) });
function start(data: string) {
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(data, 'cfg'), JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_HEALTH_PROBE: '0' }, stdio: 'ignore' });
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exit = once(server, 'exit'); server.kill('SIGTERM'); await exit;
}
test.afterEach(async () => {
  if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill('SIGKILL'); await exit; }
  server = undefined;
  for (const pid of killed) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  killed.clear();
});

for (const policy of ['kill_on_stop', 'survive'] as const) {
  test(`a ${policy} daemon after a server restart`, async () => {
    const data = tmp(`daemon-${policy}`), sources = join(data, 'sources'), jobs = tmp('daemon-jobs'), name = uniq('dm');
    mkdirSync(join(data, 'jarvis'), { recursive: true });
    writeFileSync(join(data, 'jarvis', 'runners.json'), JSON.stringify(testRunnersConfig(sources, { limits: { killGraceS: 2 } })));
    writeCollectorConfig(data, join(data, 'collector-sources')); // without it the server creates metric-collectors.json from the template, which points at the real home
    const dir = join(sources, name);
    cpSync(join(import.meta.dirname, '..', 'fake-runner-source'), dir, { recursive: true });
    const base = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...base, name, mode: 'daemon', restart_policy: policy, env: { set: { FAKE_JOBS_DIR: jobs } } }));

    start(data);
    await expect.poll(up, { timeout: 15_000 }).toBe(true);
    const found = (await (await fetch(`${URL}/api/runner-sources`)).json()).runnerSources.find((p: any) => p.name === name);
    expect((await send('/api/runner-sources/approve', { name, hash: found.hash })).ok).toBe(true);
    const ws = (await (await send('/api/workspaces', { name: uniq('dws') })).json()).id as string;
    await send('/api/say', { ws, text: `tool mcp__jarvis__watch_runners ${JSON.stringify({ source: name, ids: ['a'] })}\nresult` });

    const pidFile = join(data, 'jarvis', 'runners', runnerIdOf(ws, name, 'a'), 'pid');
    await expect.poll(() => existsSync(pidFile), { timeout: 15_000 }).toBe(true);
    const first = Number(readFileSync(pidFile, 'utf8'));
    killed.add(first);
    expect(alive(first)).toBe(true);

    await stop();
    if (policy === 'kill_on_stop') await expect.poll(() => alive(first), { timeout: 5000 }).toBe(false);
    else expect(alive(first)).toBe(true);

    start(data);
    await expect.poll(up, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => existsSync(pidFile) && alive(Number(readFileSync(pidFile, 'utf8'))), { timeout: 15_000 }).toBe(true);
    const second = Number(readFileSync(pidFile, 'utf8'));
    killed.add(second);
    if (policy === 'survive') expect(second).toBe(first);
    else expect(second).not.toBe(first);
  });
}
