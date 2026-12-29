import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, open, uniq, tmp, tab, type Page } from '../helpers.ts';
import { writeServerConfigs, writeVoiceConfig } from '../runners-config-file.ts';

// Voice is off on the shared server (the default), so the "on" cases run against servers of their own with the stub sidecar and the stub capture command (no PipeWire, no browser microphone).
const PORT = MAIN_PORT + 1000;
const URL = `http://127.0.0.1:${PORT}`;
const MAIN = `http://127.0.0.1:${MAIN_PORT}`;
let server: ChildProcess | undefined;
// POST to a /voice route of a server of ours; origin '' sends none.
const rpc = (base: string, path: string, body: object = {}, origin = base, type = 'application/json') =>
  fetch(`${base}${path}`, { method: 'POST', headers: { ...(origin ? { origin } : {}), 'content-type': type }, body: JSON.stringify(body) });
const startId = async (base: string) => { const r = await rpc(base, '/api/voice/start'); expect(r.status).toBe(200); return (await r.json()).id as string; };
const levelOf = async (base: string, id: string) => (await (await rpc(base, '/api/voice/level', { id })).json()) as { recording: boolean; level: number };
const start = (port: number, over: Record<string, unknown> = {}, env: Record<string, string> = {}) => {
  const data = env.XDG_DATA_HOME ?? tmp('voice');
  if (!env.XDG_DATA_HOME) writeServerConfigs(data); // a data dir of our own; a caller that passes XDG_DATA_HOME has written the configs into it already
  writeVoiceConfig(data, {
    command: [process.execPath, join(import.meta.dirname, '..', 'fake-voice.ts')],
    muteCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-mute.ts'), join(tmp('voicesink'), 'sink')],
    muteOutput: false, // the stub mute never runs unless a case turns it on
    captureCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-capture.ts')],
    ...over,
  });
  return spawn(process.execPath, ['src/server/server.ts'], {
  env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_VOICE: '1', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/', ...env },
  stdio: 'ignore',
});
};

test.describe('voice on (autosend off)', () => {
  test.beforeAll(async () => {
    server = start(PORT, { autosend: false }); // these cases are about recording; the transcript lands in the input box
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true); // voice comes up just after listen
  });
  test.afterAll(async () => {
    if (!server || server.exitCode !== null) return;
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  });
  test.use({ baseURL: URL });

  const arbiter = (page: Page) => page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
  const setup = async (page: Page) => {
    const name = uniq('voice');
    expect((await page.request.post('/api/workspaces', { headers: { origin: URL }, data: { name } })).ok()).toBe(true);
    await open(page, name);
    await arbiter(page);
    return name;
  };
  const posts = (page: Page) => { const n = { count: 0 }; page.on('request', (r) => r.url().endsWith('/api/voice/stop') && n.count++); return n; };

  test('GET /api/workspaces reports voice and the mic button shows', async ({ page }) => {
    expect((await (await page.request.get('/api/workspaces')).json()).voice).toBe(true);
    await setup(page);
    await expect(page.locator('#mic')).toBeVisible();
  });

  // the rec class comes only after the /api/voice/start round-trip spawns the capture sidecar, which a
  // loaded host outruns past the 10 s default
  const hold = async (page: Page, ms = 500) => { await page.locator('#mic').hover(); await page.mouse.down(); await expect(page.locator('#mic')).toHaveClass('rec', { timeout: 30_000 }); await page.waitForTimeout(ms); };

  test('holding the button records, release inserts the text at the caret and Enter sends it', async ({ page }) => {
    await setup(page);
    await page.fill('#dinput', 'before after');
    await page.locator('#dinput').evaluate((t: HTMLTextAreaElement) => { t.focus(); t.setSelectionRange(6, 6); });
    await hold(page, 0);
    await expect.poll(() => page.locator('#mic').evaluate((b) => getComputedStyle(b).getPropertyValue('--lvl'))).not.toBe('');
    await page.waitForTimeout(500);
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('before hello from voice after');
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await expect(page.locator('#dinput')).toBeFocused();
    await page.locator('#dinput').press('Enter');
    await expect(page.locator('#log .user').filter({ hasText: 'before hello from voice after' })).toBeVisible();
  });

  test('a short tap sends nothing and shows no error', async ({ page }) => {
    await setup(page);
    const n = posts(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await expect(page.locator('#note')).toHaveText('Hold to talk');
    await page.waitForTimeout(300);
    expect(n.count).toBe(0);
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('releasing the pointer outside the button still ends the recording', async ({ page }) => {
    await setup(page);
    await hold(page);
    const b = (await page.locator('#mic').boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y - 30); // outside the button, inside the 60 px band
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
  });

  test('Ctrl+Space in the input and Alt+V anywhere record while held', async ({ page }) => {
    await setup(page);
    await page.focus('#dinput');
    await page.keyboard.down('Control');
    await page.keyboard.down('Space');
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.keyboard.down('Space'); // auto-repeat must not restart or stop it
    await page.waitForTimeout(400);
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.keyboard.up('Space');
    await page.keyboard.up('Control');
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    await page.locator('#dinput').evaluate((t) => t.blur());
    await page.keyboard.down('Alt');
    await page.keyboard.down('KeyV');
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.waitForTimeout(400);
    await page.keyboard.up('Alt'); // releasing the modifier first ends it too
    await expect(page.locator('#dinput')).toHaveValue('hello from voice hello from voice');
    await page.keyboard.up('KeyV');
  });

  test('window blur releases, pointercancel and lostpointercapture end the recording', async ({ page }) => {
    await setup(page);
    await hold(page, 500);
    await page.evaluate(() => dispatchEvent(new Event('blur')));
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    await page.mouse.up();
    for (const type of ['pointercancel', 'lostpointercapture']) {
      await hold(page, 400);
      await page.evaluate((t) => document.getElementById('mic')!.dispatchEvent(new PointerEvent(t, { pointerId: (window as any).eval('held.ptr') })), type);
      await expect(page.locator('#mic')).not.toHaveClass(/rec/);
      await expect(page.locator('#dinput')).toHaveValue(/^hello from voice( hello from voice)+$/);
      await page.mouse.up();
    }
  });

  test('Escape while holding cancels without a request and keeps the panel open', async ({ page }) => {
    await setup(page);
    const n = posts(page);
    await hold(page, 0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#mic')).not.toHaveClass(/rec/);
    await page.mouse.up();
    await expect(page.locator('#panel')).toHaveClass(/open/);
    await page.waitForTimeout(300);
    expect(n.count).toBe(0);
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('releasing while the recorder is still starting cancels and frees it', async ({ page }) => {
    await page.route('**/api/voice/start', async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
    let id = '';
    page.on('response', async (r) => { if (r.url().endsWith('/api/voice/start')) id = (await r.json()).id; });
    await setup(page);
    const n = posts(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up(); // before /api/voice/start answers
    await expect.poll(() => id, { timeout: 3000 }).not.toBe(''); // the start went through...
    await expect.poll(async () => (await levelOf(URL, id)).recording, { timeout: 3000 }).toBe(false); // ...and the UI cancelled it
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    expect(n.count).toBe(0);
    await page.unroute('**/api/voice/start');
    await hold(page); // not stuck: a new hold works
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
  });

  test('Escape while transcribing discards the text, the sidecar still finishes', async ({ page }) => {
    await setup(page);
    await page.route('**/api/voice/stop', async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
    await hold(page, 400);
    await page.mouse.up();
    await expect(page.locator('#mic')).toHaveClass('busy');
    await expect(page.locator('#recbar')).toHaveText('transcribing… Esc discards');
    await page.keyboard.press('Escape');
    await page.evaluate(() => dispatchEvent(new Event('blur')));
    await expect(page.locator('#mic')).toHaveClass('busy');
    await expect(page.locator('#mic')).not.toHaveClass(/busy/); // the answer arrived...
    await expect(page.locator('#direct')).not.toHaveClass(/vbar/);
    expect(await page.locator('#dinput').inputValue()).toBe(''); // ...and was dropped
    await page.unroute('**/api/voice/stop');
    await hold(page, 400); // not stuck: the next hold works
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
  });

  test('while recording a strip replaces SEND and shows the timer and the hints', async ({ page }) => {
    await setup(page);
    await expect(page.locator('#send')).toBeVisible();
    await hold(page, 1200);
    await expect(page.locator('#send')).toBeHidden();
    await expect(page.locator('#recbar')).toHaveText(/^● 0:0[1-9] release sends$/);
    await page.mouse.up();
    await expect(page.locator('#send')).toBeVisible();
  });

  test('a short press (under 400 ms) cancels: no stop request, nothing inserted', async ({ page }) => {
    await setup(page);
    const n = posts(page), cancels = { count: 0 };
    page.on('request', (r) => r.url().endsWith('/api/voice/cancel') && cancels.count++);
    await page.focus('#dinput');
    await page.keyboard.down('Alt'); await page.keyboard.down('KeyV'); // keyboard hold
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.keyboard.up('KeyV'); await page.keyboard.up('Alt');
    await expect.poll(() => cancels.count).toBe(1);
    await page.locator('#mic').hover(); // button hold
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.mouse.up();
    await expect.poll(() => cancels.count).toBe(2);
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await page.waitForTimeout(300);
    expect(n.count).toBe(0);
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('Escape while holding the keys cancels, the later key release sends nothing, and the panel stays open', async ({ page }) => {
    await setup(page);
    const n = posts(page);
    await page.focus('#dinput');
    await page.keyboard.down('Alt'); await page.keyboard.down('KeyV');
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await expect(page.locator('#mic')).not.toHaveClass(/rec/);
    await page.keyboard.up('KeyV'); await page.keyboard.up('Alt');
    await page.waitForTimeout(300);
    expect(n.count).toBe(0);
    await expect(page.locator('#panel')).toHaveClass(/open/); // Esc did not also close the panel
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('dragging away from the button enters the cancel state, moving back re-arms, releasing away cancels', async ({ page }) => {
    await setup(page);
    const n = posts(page), cancels = { count: 0 };
    page.on('request', (r) => r.url().endsWith('/api/voice/cancel') && cancels.count++);
    await hold(page, 500);
    const b = (await page.locator('#mic').boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y - 120);
    await expect(page.locator('#mic')).toHaveClass(/away/);
    await expect(page.locator('#recbar')).toContainText('release cancels');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); // back: re-armed
    await expect(page.locator('#mic')).not.toHaveClass(/away/);
    await expect(page.locator('#recbar')).toContainText('release sends');
    await page.mouse.move(b.x + b.width / 2, b.y - 120);
    await expect(page.locator('#mic')).toHaveClass(/away/);
    await page.mouse.up();
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await expect.poll(() => cancels.count).toBe(1);
    await page.waitForTimeout(300);
    expect(n.count).toBe(0);
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('the level poll is one request at a time and stops after release', async ({ page }) => {
    await setup(page);
    let open = 0, most = 0, total = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/voice/level')) { total++; most = Math.max(most, ++open); } });
    page.on('requestfinished', (r) => r.url().endsWith('/api/voice/level') && open--);
    page.on('requestfailed', (r) => r.url().endsWith('/api/voice/level') && open--);
    await page.route('**/api/voice/level', async (r) => { await new Promise((ok) => setTimeout(ok, 250)); await r.continue(); }); // a slow server must not pile requests up
    await hold(page, 1200);
    expect(most).toBe(1);
    expect(total).toBeGreaterThan(1);
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    const after = total;
    await page.waitForTimeout(700);
    expect(total).toBe(after);
  });

  test('a recording the server ended does not leave the button red', async ({ page }) => {
    let id = '';
    page.on('response', async (r) => { if (r.url().endsWith('/api/voice/start')) id = (await r.json()).id; });
    await setup(page);
    await page.route('**/api/voice/level', (r) => r.fulfill({ json: { recording: false, level: 0 } })); // lease expiry, a server restart, another tab
    await hold(page, 0);
    await expect(page.locator('#note')).toHaveText('Recording stopped');
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await page.mouse.up();
    expect(await page.locator('#dinput').inputValue()).toBe('');
    await page.unroute('**/api/voice/level');
    await rpc(URL, '/api/voice/cancel', { id }); // the real recorder was never told
    await hold(page); // and a new hold works (longer than the 400 ms tap threshold, which counts from the press, not from the recorder opening)
    await page.mouse.up();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
  });

  test('recording stops by itself after 60 s', async ({ page }) => {
    await page.clock.install();
    await setup(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.clock.fastForward(61_000);
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    expect(await page.evaluate('held')).toBeNull(); // the timer ends the hold, so the late release is a no-op
    await page.mouse.up();
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/); // pointer-events:none while busy must not leave it stuck
  });

  test('a recorder that cannot start shows a toast', async ({ page }) => {
    await page.route('**/api/voice/start', (r) => r.fulfill({ status: 409, body: 'pw-record not found' })); // 4xx: the helper ignores the console line the browser logs for it
    await setup(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#toastText')).toContainText('Microphone unavailable: pw-record not found'); // a release before the answer would count as a cancel and stay silent
    await page.mouse.up();
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
  });

  test('routes: Origin and content-type are checked on every /voice route, one recording at a time, ids, level, cancel', async ({ page }) => {
    for (const path of ['/api/voice/start', '/api/voice/stop', '/api/voice/cancel', '/api/voice/level']) {
      expect((await rpc(URL, path, {}, '')).status, `${path} without Origin`).toBe(403);
      expect((await rpc(URL, path, {}, 'http://evil.example')).status, `${path} foreign Origin`).toBe(403);
      expect((await rpc(URL, path, {}, URL, 'text/plain')).status, `${path} wrong type`).toBe(403);
    }
    expect((await fetch(`${URL}/api/voice/level`)).status).toBe(404); // no GET any more: a poll renews a lease and needs the checks
    expect((await rpc(URL, '/api/voice/stop', { id: 'x' })).status).toBe(409); // nothing recording
    const id = await startId(URL);
    const dup = await rpc(URL, '/api/voice/start');
    expect(dup.status).toBe(409);
    expect(await dup.text()).toBe('already recording');
    await new Promise((r) => setTimeout(r, 300));
    const lvl = await levelOf(URL, id);
    expect(lvl.recording).toBe(true);
    expect(lvl.level).toBeGreaterThan(0.5); // the stub plays a constant tone
    expect((await levelOf(URL, 'stale')).recording).toBe(false); // another tab sees nothing
    expect((await rpc(URL, '/api/voice/stop', { id: 'stale' })).status).toBe(409);
    expect((await rpc(URL, '/api/voice/cancel', { id: 'stale' })).status).toBe(409);
    expect((await levelOf(URL, id)).recording).toBe(true); // and did not touch it
    expect((await rpc(URL, '/api/voice/cancel', { id })).status).toBe(204);
    expect((await levelOf(URL, id)).recording).toBe(false);
    const id2 = await startId(URL);
    expect(await (await rpc(URL, '/api/voice/stop', { id: id2 })).json()).toEqual({ text: 'hello from voice' });
    expect((await (await page.request.get('/api/workspaces')).json()).voiceMaxS).toBe(60);
    await page.goto('about:blank');
  });
});

// Server-side limits, with short timers: the cap (1 s) and the lease (1 s) of a recording nobody polls.
test.describe('voice server limits', () => {
  const P = MAIN_PORT + 1002, U = `http://127.0.0.1:${P}`;
  const pidfile = join(tmp('voicecap'), 'pid');
  let srv: ChildProcess;
  test.beforeAll(async () => {
    srv = start(P, { maxS: 1, leaseS: 1, captureCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-capture.ts'), 'tone', pidfile] });
    await expect.poll(() => fetch(`${U}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (srv.exitCode !== null || srv.signalCode) return; const exit = once(srv, 'exit'); srv.kill(); await exit; }); // the last case already killed it
  const alive = () => { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 0); return true; } catch { return false; } };

  test('the 60 s cap (1 s here) stops capture, the samples still come out at stop, and the UI is told the cap', async () => {
    expect((await (await fetch(`${U}/api/workspaces`)).json()).voiceMaxS).toBe(1);
    const id = await startId(U);
    for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 250)); await levelOf(U, id); } // keeps the lease alive past the 1 s cap
    expect(alive()).toBe(false); // the recorder is closed
    expect(await (await rpc(U, '/api/voice/stop', { id })).json()).toEqual({ text: 'hello from voice' });
  });

  test('a client that vanishes without stop leaves no recorder and no open microphone', async () => {
    const id = await startId(U);
    expect(alive()).toBe(true);
    await expect.poll(async () => (await levelOf(U, id)).recording, { timeout: 4000, intervals: [1500] }).toBe(false); // nobody polled in time: the lease ran out
    await expect.poll(alive).toBe(false);
    await rpc(U, '/api/voice/cancel', { id: await startId(U) }); // and it is free again
  });

  test('killing Jarvis kills the recorder', async () => {
    await startId(U);
    expect(alive()).toBe(true);
    const exit = once(srv, 'exit');
    srv.kill('SIGKILL'); // no exit hook runs: setpriv --pdeathsig does it
    await exit;
    await expect.poll(alive, { timeout: 4000 }).toBe(false);
  });
});

test.describe('voice whose capture command fails', () => {
  const P = MAIN_PORT + 1004, U = `http://127.0.0.1:${P}`;
  let srv: ChildProcess;
  test.beforeAll(async () => {
    srv = start(P, { captureCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-capture.ts'), 'exit'] });
    await expect.poll(() => fetch(`${U}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { const exit = once(srv, 'exit'); srv.kill(); await exit; });
  test.use({ baseURL: U });

  test('start answers 500 with the reason and the UI shows it in a toast', async ({ page, errors }) => {
    const r = await rpc(U, '/api/voice/start');
    expect(r.status).toBe(500);
    expect(await r.text()).toMatch(/exited with code 1 before any audio: stub: no PipeWire daemon/);
    const name = uniq('voicefail');
    expect((await page.request.post('/api/workspaces', { headers: { origin: U }, data: { name } })).ok()).toBe(true);
    await open(page, name);
    await page.locator('#core').click({ force: true });
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#toastText')).toContainText('Microphone unavailable: ');
    await expect(page.locator('#toastText')).toContainText('stub: no PipeWire daemon');
    await page.mouse.up();
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await expect.poll(() => errors.length).toBeGreaterThan(0); // the browser logs the 500 as a console error
    errors.length = 0;
  });
});

test.describe('voice without pw-record', () => {
  test('voice stays off and the log has one clear line', async () => {
    const P = MAIN_PORT + 1003, nopw = tmp('nopw');
    writeServerConfigs(nopw); // no config-created lines: the test asserts on the whole log
    writeVoiceConfig(nopw, { command: [process.execPath, join(import.meta.dirname, '..', 'fake-voice.ts')], muteCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-mute.ts'), join(tmp('voicesink'), 'sink')], muteOutput: false, captureCommand: ['/nonexistent/pw-record'] });
    const srv = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(P), XDG_DATA_HOME: nopw, JARVIS_VOICE: '1', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_SEED_COLLECTORS: '0' /* no seeded collector line: the test asserts on the whole log */ }, stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    srv.stderr!.on('data', (d) => { log += d; });
    try {
      await expect.poll(() => log, { timeout: 15_000 }).toContain('voice disabled');
      // startup also logs default config creation (runners, metric collectors, pipelines, the squads file from the example squad); unrelated to voice
      const lines = log.trim().split('\n').filter((l) => !/^(\S+ )?[\w ]+ config: created \S+ (with defaults|from the example squad)$/.test(l));
      expect(lines).toEqual(['voice disabled: /nonexistent/pw-record not found (install pipewire: PipeWire\'s pw-record captures the microphone)']);
      // the log line comes before listen() binds the port
      await expect.poll(() => fetch(`http://127.0.0.1:${P}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => undefined), { timeout: 15_000 }).toBe(false);
      expect((await rpc(`http://127.0.0.1:${P}`, '/api/voice/start')).status).toBe(404);
    } finally { const exit = once(srv, 'exit'); srv.kill(); await exit; }
  });
});

test.describe('voice autosend', () => {
  const P = MAIN_PORT + 1001, U = `http://127.0.0.1:${P}`;
  const dir = tmp('voicesend');
  let srv: ChildProcess;
  test.beforeAll(async () => {
    writeServerConfigs(dir); // this call overrides the data dir, so it needs the configs too
    srv = start(P, {}, { XDG_DATA_HOME: dir });
    await expect.poll(() => fetch(`${U}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { const exit = once(srv, 'exit'); srv.kill(); await exit; });
  test.use({ baseURL: U });

  const setup = async (page: Page) => {
    const name = uniq('voicesend');
    expect((await page.request.post('/api/workspaces', { headers: { origin: U }, data: { name } })).ok()).toBe(true);
    await open(page, name);
    await page.locator('#core').click({ force: true });
  };
  const mk = async (page: Page) => { const name = uniq('voicesend'); const r = await page.request.post('/api/workspaces', { headers: { origin: U }, data: { name } }); expect(r.ok()).toBe(true); return { name, id: (await r.json()).id as string }; };
  const posts = (page: Page) => { const n = { count: 0 }; page.on('request', (r) => r.url().endsWith('/api/voice/stop') && n.count++); return n; };
  const sends = (page: Page) => { const l: any[] = []; page.on('request', (r) => r.url().endsWith('/api/send') && l.push(r.postDataJSON())); return l; };
  const hold = async (page: Page) => { await page.locator('#mic').hover(); await page.mouse.down(); await expect(page.locator('#mic')).toHaveClass('rec'); await page.waitForTimeout(500); await page.mouse.up(); };

  test('release sends draft and transcript to the agent selected at press time as one message', async ({ page }) => {
    expect((await (await page.request.get('/api/workspaces')).json()).voiceAutosend).toBe(true);
    await setup(page);
    const l = sends(page);
    await page.fill('#dinput', 'my draft');
    await page.route('**/api/voice/stop', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    expect(await page.evaluate('selected')).toBe('arbiter'); // the target is captured now
    await page.waitForTimeout(500);
    await page.mouse.up();
    await expect(page.locator('#mic')).toHaveClass('busy');
    await page.mouse.down(); // presses are ignored while transcribing
    await page.mouse.up();
    await page.locator('#pclose').click({ force: true }); // the user moves on meanwhile
    await expect(page.locator('#log .user').filter({ hasText: 'hello from voice' })).toHaveCount(0);
    await expect.poll(() => l.length).toBe(1);
    expect(l[0]).toMatchObject({ text: 'my draft\n\nhello from voice', id: 'arbiter' });
    await page.locator('#core').click({ force: true });
    await expect(page.locator('#log .user').filter({ hasText: 'hello from voice' })).toBeVisible();
    await expect(page.locator('#dinput')).toHaveValue(''); // the saved draft went with the message
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
  });

  test('a multi-line draft goes ahead of the transcript in one message and the box is cleared; empty box sends the transcript alone', async ({ page }) => {
    await setup(page);
    const l = sends(page);
    await page.fill('#dinput', 'line one\nline two');
    await hold(page);
    await expect.poll(() => l.length).toBe(1);
    expect(l[0].text).toBe('line one\nline two\n\nhello from voice');
    await expect(page.locator('#dinput')).toHaveValue('');
    const ws = await page.evaluate('WS');
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem('jarvis.drafts') || '{}')[k], `${ws}/arbiter`)).toBeUndefined();
    await hold(page);
    await expect.poll(() => l.length).toBe(2);
    expect(l[1].text).toBe('hello from voice');
  });

  test('text typed while it transcribes stays in the box, the sent draft part is cut, and it is not sent', async ({ page }) => {
    await setup(page);
    const l = sends(page);
    await page.fill('#dinput', 'draft');
    await page.route('**/api/voice/stop', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
    await hold(page);
    await expect(page.locator('#mic')).toHaveClass('busy');
    await page.fill('#dinput', 'draft and more'); // the draft part was sent already
    await expect.poll(() => l.length).toBe(1);
    expect(l[0].text).toBe('draft\n\nhello from voice');
    await expect(page.locator('#dinput')).toHaveValue('and more');
    const ws = await page.evaluate('WS');
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem('jarvis.drafts') || '{}')[k], `${ws}/arbiter`)).toBe('and more');
  });

  test('a cancelled or failed recording keeps the draft', async ({ page }) => {
    await setup(page);
    const l = sends(page);
    await page.fill('#dinput', 'keep me');
    await page.locator('#mic').hover(); // a tap cancels
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('#note')).toHaveText('Hold to talk');
    await page.waitForTimeout(500); // the cancel must be through before the next press
    await page.route('**/api/voice/stop', async (r) => r.fulfill({ response: await r.fetch(), status: 400, body: 'boom' })); // the server must still see the stop, or its recorder stays busy
    await hold(page);
    await expect(page.locator('#toastText')).toContainText('voice failed');
    await expect(page.locator('#dinput')).toHaveValue('keep me');
    expect(l.length).toBe(0);
  });

  test('an empty transcript sends nothing', async ({ page }) => {
    await setup(page);
    const l = sends(page);
    await page.route('**/api/voice/stop', async (r) => r.fulfill({ response: await r.fetch(), json: { text: ' ' } })); // the server must still see the stop, or its recorder stays busy
    await hold(page);
    await expect(page.locator('#note')).toHaveText('No speech recognized');
    await page.waitForTimeout(300);
    expect(l.length).toBe(0);
    expect(await page.locator('#dinput').inputValue()).toBe('');
  });

  test('Escape while transcribing: the transcript is not sent', async ({ page }) => {
    await setup(page);
    const l = sends(page);
    await page.route('**/api/voice/stop', async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
    await hold(page);
    await expect(page.locator('#mic')).toHaveClass('busy');
    await page.keyboard.press('Escape');
    await expect(page.locator('#mic')).not.toHaveClass(/busy/);
    await page.waitForTimeout(300);
    expect(l.length).toBe(0);
  });

  test('a failed send keeps the text in the draft', async ({ page }) => {
    await setup(page);
    await page.route('**/api/send', (r) => r.fulfill({ status: 400, body: 'boom' }));
    await hold(page);
    await expect(page.locator('#dinput')).toHaveValue('hello from voice');
    await expect(page.locator('#toastText')).toContainText('send failed');
  });

  test('window blur cancels instead of sending a partial clip', async ({ page }) => {
    await setup(page);
    const l = sends(page), n = posts(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.waitForTimeout(400);
    await page.evaluate(() => dispatchEvent(new Event('blur')));
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(n.count + l.length).toBe(0);
  });

  test('switching the workspace between press and release still sends to the original one', async ({ page }) => {
    const a = await mk(page), b = await mk(page);
    await open(page, a.name);
    await page.locator('#core').click({ force: true });
    const l = sends(page);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.waitForTimeout(400);
    await tab(page, b.name).evaluate((t) => (t as HTMLElement).click());
    await expect(tab(page, b.name)).toHaveClass('active');
    await page.mouse.up();
    await expect.poll(() => l.length).toBe(1);
    expect(l[0]).toMatchObject({ ws: a.id, id: 'arbiter', text: 'hello from voice' });
  });

  test('a guarded sub-agent: no recording until the input is unlocked, then the voice goes to it', async ({ page }) => {
    const { name, id } = await mk(page);
    expect((await page.request.post('/api/workspaces/archive', { headers: { origin: U }, data: { ws: id } })).ok()).toBe(true);
    const agent = { id: 'sub1', name: 'sub1', task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
    appendFileSync(join(dir, 'jarvis', 'archive', id, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent }) + '\n');
    expect((await page.request.post('/api/workspaces/restore', { headers: { origin: U }, data: { id } })).ok()).toBe(true);
    await open(page, name);
    const l = sends(page), n = posts(page), starts = { count: 0 };
    page.on('request', (r) => r.url().endsWith('/api/voice/start') && starts.count++);
    await page.locator('#nodes .node', { hasText: 'sub1' }).press('Enter');
    await expect(page.locator('#dinput')).toHaveJSProperty('readOnly', true);
    for (const sel of ['#send', '#mic']) { // the mic looks and acts disabled like SEND
      await expect(page.locator(sel)).toHaveCSS('opacity', '0.45');
      await expect(page.locator(sel)).toHaveCSS('pointer-events', 'none');
    }
    await page.keyboard.down('Alt'); await page.keyboard.down('KeyV'); await page.keyboard.up('KeyV'); await page.keyboard.up('Alt');
    await expect(page.locator('#toastText')).toContainText('double-click the input to unlock'); // the shortcut guard stays
    await page.waitForTimeout(300);
    expect(starts.count).toBe(0);
    expect(l.length + n.count).toBe(0);
    await page.locator('#dinput').dblclick();
    await expect(page.locator('#dinput')).toHaveJSProperty('readOnly', false);
    await expect(page.locator('#mic')).toHaveCSS('opacity', '1');
    await hold(page);
    await expect.poll(() => l.length).toBe(1);
    expect(l[0]).toMatchObject({ id: 'sub1', text: 'hello from voice' });
  });
});

test.describe('voice autosend guard', () => {
  const P = MAIN_PORT + 1005, U = `http://127.0.0.1:${P}`;
  const dir = tmp('voiceguard');
  let srv: ChildProcess;
  test.beforeAll(async () => {
    writeServerConfigs(dir); // this call overrides the data dir, so it needs the configs too
    srv = start(P, {}, { XDG_DATA_HOME: dir });
    await expect.poll(() => fetch(`${U}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { const exit = once(srv, 'exit'); srv.kill(); await exit; });
  test.use({ baseURL: U });

  test('selecting another agent while recording re-locks the guard: the text goes to the draft, not to /send', async ({ page }) => {
    const name = uniq('voiceguard');
    const r = await page.request.post('/api/workspaces', { headers: { origin: U }, data: { name } });
    const id = (await r.json()).id as string;
    expect((await page.request.post('/api/workspaces/archive', { headers: { origin: U }, data: { ws: id } })).ok()).toBe(true);
    const agent = { id: 'sub1', name: 'sub1', task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
    appendFileSync(join(dir, 'jarvis', 'archive', id, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent }) + '\n');
    expect((await page.request.post('/api/workspaces/restore', { headers: { origin: U }, data: { id } })).ok()).toBe(true);
    await open(page, name);
    const sends: any[] = [];
    page.on('request', (q) => q.url().endsWith('/api/send') && sends.push(q.postDataJSON()));
    await page.locator('#nodes .node', { hasText: 'sub1' }).press('Enter');
    await page.locator('#dinput').dblclick(); // unlock sub1
    await expect(page.locator('#dinput')).toHaveJSProperty('readOnly', false);
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await expect.poll(() => page.locator('#mic').evaluate((b) => getComputedStyle(b).getPropertyValue('--lvl'))).not.toBe(''); // the recorder is open: a release now ends it instead of cancelling a start
    await page.waitForTimeout(400);
    await page.evaluate("select('arbiter')"); // unlocking is per selection: coming back to sub1 would be guarded again
    await page.evaluate("select('sub1')");
    await page.mouse.up();
    await expect(page.locator('#toastText')).toContainText('Agent is guarded');
    await page.waitForTimeout(300);
    expect(sends).toEqual([]);
    await expect(page.locator('#dinput')).toHaveValue('hello from voice'); // the draft of the agent it was meant for
  });
});

test.describe('voice off', () => {
  test('no button, no recording, routes are 404', async ({ page }) => {
    const reqs: string[] = [];
    page.on('request', (r) => r.url().includes('/api/voice/') && reqs.push(r.url()));
    expect((await (await page.request.get('/api/workspaces')).json()).voice).toBe(false);
    const name = uniq('voiceoff');
    await page.request.post('/api/workspaces', { headers: { origin: MAIN }, data: { name } });
    await open(page, name);
    await page.locator('#core').click({ force: true });
    await expect(page.locator('#mic')).toBeHidden();
    await page.focus('#dinput');
    await page.keyboard.press('Control+Space');
    await page.keyboard.press('Alt+V');
    expect(reqs).toEqual([]);
    for (const path of ['/api/voice/start', '/api/voice/stop', '/api/voice/cancel', '/api/voice/level']) expect((await page.request.post(path, { headers: { origin: MAIN, 'content-type': 'application/json' }, data: {} })).status()).toBe(404);
    expect((await page.request.post('/api/voice/level', { headers: { origin: MAIN, 'content-type': 'application/json' }, data: {} })).status()).toBe(404);
  });
});

test.describe('voice mutes the output while recording', () => {
  const P = MAIN_PORT + 1006, U = `http://127.0.0.1:${P}`;
  const sink = join(tmp('voicemute'), 'sink');
  const muted = () => existsSync(sink) && readFileSync(sink, 'utf8') === '1';
  let srv: ChildProcess;
  test.beforeAll(async () => {
    srv = start(P, { muteOutput: true, muteCommand: [process.execPath, join(import.meta.dirname, '..', 'fake-mute.ts'), sink] });
    await expect.poll(() => fetch(`${U}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { const exit = once(srv, 'exit'); srv.kill(); await exit; });
  test.use({ baseURL: U });

  test('muted from the start of the recording, restored by stop, tap and Esc', async ({ page }) => {
    const name = uniq('vmute');
    expect((await page.request.post('/api/workspaces', { headers: { origin: U }, data: { name } })).ok()).toBe(true);
    await open(page, name);
    await page.locator('#core').click({ force: true });
    await page.focus('#dinput');
    const hold = async (ms: number) => { await page.keyboard.down('Alt'); await page.keyboard.down('KeyV'); await expect(page.locator('#mic')).toHaveClass('rec'); expect(muted()).toBe(true); await page.waitForTimeout(ms); };
    const release = async () => { await page.keyboard.up('KeyV'); await page.keyboard.up('Alt'); await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/); await expect.poll(muted).toBe(false); };
    await hold(0); await release(); // tap
    await hold(600); await page.keyboard.press('Escape'); await release(); // Esc
    await hold(600); await release(); // stop
    expect(readFileSync(`${sink}.log`, 'utf8').trim().split('\n')).toEqual(['1', '0', '1', '0', '1', '0']);
  });
});
