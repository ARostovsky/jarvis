// Zero workspaces shows an empty screen whose button opens the new-workspace dialog.
// The empty screen needs a server with no other workspace: on a shared server the test archived every
// workspace it found, which races other specs' agents and their worktree cleanup (an archive of a foreign
// workspace hit a worktree that spec was removing and failed). Runs on a server of its own.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 2500}`;
const data = tmp('empty');
test.use({ baseURL: URL });
let server: ChildProcess | undefined;
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 2500), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: import('@playwright/test').Page, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });

test('empty screen shows with no workspaces and its button creates one', async ({ page }) => {
  // One seed workspace only on this server, so the archive is never empty.
  expect((await post(page, '/api/workspaces', { name: uniq('empty-seed-') })).ok()).toBe(true);
  const { workspaces } = await (await page.request.get('/api/workspaces')).json();
  expect(workspaces).toHaveLength(1);
  await post(page, '/api/stopall', { ws: workspaces[0].id });
  expect((await post(page, '/api/workspaces/archive', { ws: workspaces[0].id, commit: true })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#empty h2')).toHaveText('NO WORKSPACES');
  await expect(page.locator('#emptyArchive')).toBeVisible(); // the archive now holds what we just archived
  await page.locator('#emptyArchive').click();
  await expect(page.locator('#archived')).toBeVisible();
  await page.keyboard.press('Escape');

  const name = uniq('empty-');
  await page.locator('#emptyNew').click();
  await page.locator('#wsName').fill(name);
  await page.locator('#newws button[value="ok"]').click();
  await expect(page.locator('#tabs button.active', { hasText: name })).toBeVisible();
  await expect(page.locator('#empty')).toBeHidden();
});
