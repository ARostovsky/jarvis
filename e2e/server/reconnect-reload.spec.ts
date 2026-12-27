import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, tmp, uniq, tab } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// A server of its own: the spec kills it on purpose, which would cut the shared server's pages too.
const PORT = MAIN_PORT + 1243;
const URL = `http://127.0.0.1:${PORT}`;
const FAKE_SDK = join(import.meta.dirname, '..', 'fake-sdk.ts');
const pidFile = (data: string) => join(data, 'jarvis', 'server.pid');
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidOf = (data: string) => { try { return Number(readFileSync(pidFile(data), 'utf8')); } catch { return 0; } };

let server: ChildProcess | undefined;
let dataDir: string | undefined;
async function boot(data: string) {
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: FAKE_SDK }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
}
test.afterEach(async () => {
  if (dataDir) { const p = pidOf(dataDir); if (p) { try { process.kill(p, 'SIGKILL'); } catch {} } }
  server = undefined;
});

// The killed stream logs a console error the page cannot help.
test.use({ baseURL: URL, cutStream: true });

test('a stream drop then reconnect reloads the page, so a restarted server serves fresh assets', async ({ page }) => {
  const data = tmp('reconnectreload');
  dataDir = data;
  writeServerConfigs(data);
  await boot(data);
  const r = await fetch(`${URL}/api/workspaces`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify({ name: uniq('rr') }) });
  expect(r.status).toBe(200);
  await page.goto('/');
  await expect(page.locator('#conn')).toHaveText('Link online');
  await page.evaluate(() => { (window as any).__beforeDrop = 1; });
  const pid = pidOf(data);
  process.kill(pid, 'SIGKILL');
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
  await expect(page.locator('#conn')).toHaveText('LINK LOST · RETRYING');
  await boot(data);
  // The reconnect fires onopen with the drop flag set, so the page reloads: the marker set before the drop is gone.
  await expect(page.locator('#conn')).toHaveText('Link online', { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__beforeDrop), { timeout: 15_000 }).toBeUndefined();
});

test('a workspace switch reconnects without a reload: es.close() fires no onerror, so the flag stays unset', async ({ page }) => {
  const data = tmp('reconnectplain');
  dataDir = data;
  writeServerConfigs(data);
  await boot(data);
  const [a, b] = [uniq('rra'), uniq('rrb')];
  for (const name of [a, b]) {
    const r = await fetch(`${URL}/api/workspaces`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    expect(r.status).toBe(200);
  }
  await page.goto('/');
  await tab(page, b).click();
  await expect(tab(page, b)).toHaveClass('active');
  await expect(page.locator('#conn')).toHaveText('Link online');
  await page.evaluate(() => { (window as any).__marker = 1; });
  await tab(page, a).click(); // closes the stream by hand and reconnects: a new onopen, but no drop
  await expect(tab(page, a)).toHaveClass('active');
  await expect(page.locator('#conn')).toHaveText('Link online');
  expect(await page.evaluate(() => (window as any).__marker)).toBe(1); // no reload happened
});
