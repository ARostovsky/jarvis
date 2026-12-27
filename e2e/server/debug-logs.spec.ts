import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, ORIGIN, uniq, tmp, tab, type Page } from '../helpers.ts';

// JARVIS_DEBUG_LOGS=1 on a server of its own: the requests Jarvis itself sends (the LLM gateway test) are logged
// with method, URL, status and bodies. The agent log in the UI caps a big tool call text the same way flag or
// not: that half runs on the worker's shared server, which has the flag off.
const PORT = MAIN_PORT + 2100;
const URL = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | undefined;
let err = '';
test.use({ baseURL: URL });
test.afterEach(async ({ page }) => {
  await page.close(); // the page holds the event stream open: stopping the server first would make the browser log a cut stream
  if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
  server = undefined;
  err = '';
});

// A fake gateway for the connection test: answers POST /v1/messages with the model it was asked for.
const gateway = async (): Promise<{ url: string; close: () => void }> => {
  const srv: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (x) => (b += x)).on('end', () => {
      const j = (() => { try { return JSON.parse(b); } catch { return {}; } })();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: j.model, content: [{ type: 'text', text: 'ok' }] }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/v1/`, close: () => srv.close() };
};

// Opens a workspace on the server the page sits on and waits until its log is replayed.
const openWs = async (page: Page, name: string) => {
  await tab(page, name).click();
  await expect(tab(page, name)).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying');
};

test('with the flag on, Jarvis logs its own requests with method, URL, status and bodies', async ({ page }) => {
  const data = tmp('dbg'), config = tmp('dbgcfg');
  const gw = await gateway();
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_DEBUG_LOGS: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr!.on('data', (c) => { err += c; });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  try {
    // The connection test is a request Jarvis itself sends: request and answer are on stderr, bodies included.
    const headers = { origin: URL };
    const post = (path: string, body: object) => page.request.post(`${URL}${path}`, { headers, data: body });
    const models = [{ id: 'qwen3-max', capabilities: { vision: false } }];
    const id = (await (await post('/api/connections/create', { name: uniq('dbg'), baseUrl: gw.url, apiKey: 'sk-e2e-secret-0123456789wxyz', models })).json()).id;
    const t = await (await post('/api/connections/test', { id, baseUrl: gw.url, apiKey: '', models })).json();
    expect(t.ok, JSON.stringify(t)).toBe(true);
    await expect.poll(() => err, { timeout: 10_000 }).toContain(`debug -> POST ${gw.url}messages`);
    expect(err).toMatch(/debug <- 200 [^\n]*qwen3-max/);
    expect(err).not.toContain('sk-e2e-secret-0123456789wxyz'); // the gateway key travels in a header, never in a log line
  } finally {
    gw.close();
  }
});

test('a big tool call caps its raw line and unfolds the pretty tree, flag or not', async ({ page }) => {
  // Absolute URLs: the page's baseURL is the debug-logs server above, this test sits on the worker's shared server.
  const headers = { origin: ORIGIN };
  const name = uniq('dbg'), mark = uniq('mark'), cmd = `echo ${'x'.repeat(500)}`;
  const ws = (await (await page.request.post(`${ORIGIN}/api/workspaces`, { headers, data: { name } })).json()).id;
  await page.request.post(`${ORIGIN}/api/say`, { headers, data: { ws, text: [`bash ${cmd}`, `say ${mark}`].join('\n') } });
  await page.goto(ORIGIN);
  await openWs(page, name);
  await expect(page.getByText(mark).first()).toBeVisible();
  await page.locator('#pview').click(); // the tool lines sit behind the off-by-default Tool calls toggle
  await page.locator('#viewMenu label').filter({ hasText: 'Tool calls' }).locator('input').check();
  await page.mouse.click(1, 1); // an outside press closes the menu
  const line = page.locator('#log .tool').filter({ hasText: 'Bash' }).first();
  await expect(line).toBeVisible();
  await expect(line).toContainText(`→ Bash ${JSON.stringify({ command: cmd }).slice(0, 200)}…`); // the 200-char cap of the raw one-liner
  expect(await line.textContent()).not.toContain('x'.repeat(500)); // the whole payload never rides the line
  await line.locator('.unf').click(); // the unfold grows the pretty tree below the line, no fetch
  const block = page.locator('#log .unfold.tool');
  await expect(block).toBeVisible();
  await expect(block).toContainText('"command"'); // the root opens its one level: the key of the value node
  await expect(block).toContainText(`(${cmd.length} chars)`); // the long string starts folded to its counter
  await block.locator('.unf').last().click(); // the node's link (the root's fold link is the first), one level in
  await expect(block).toContainText('x'.repeat(500)); // the whole command, the full text is the point
  await block.locator('.unf').last().click(); // the node folds back in place
  await expect(block).not.toContainText('x'.repeat(500));
  await line.locator('.unf').click(); // the line's own link collapses the whole block
  await expect(page.locator('#log .unfold.tool')).toHaveCount(0);
});
