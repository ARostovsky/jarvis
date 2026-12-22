// Screenshots of the voice input states: the idle mic button, the recording strip and the cancelled
// tap. Voice is off on the shared shots server (the e2e config strips JARVIS_* env), so this spec
// starts its own server with the stub sidecar, the stub mute and the stub capture command, like
// e2e/voice/voice.spec.ts. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4753 npm run shots:voice
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, open, uniq, tmp, type Page } from '../../e2e/helpers.ts';
import { writeServerConfigs } from '../../e2e/runners-config-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4753 npm run shots:voice');
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true });

const PORT = MAIN_PORT + 1000; // the shots server owns MAIN_PORT; the voice server its own slot
const URL = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | undefined;
test.beforeAll(() => {
  const data = tmp('voiceshots');
  writeServerConfigs(data); // a fresh data dir would otherwise log the two config-created lines
  server = spawn(process.execPath, ['src/server/server.ts'], {
    cwd: join(import.meta.dirname, '..', '..'),
    env: {
      ...process.env, PORT: String(PORT), XDG_DATA_HOME: data,
      JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', 'e2e', 'fake-sdk.ts'),
      JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_VOICE: '1', JARVIS_VOICE_AUTOSEND: '0',
      JARVIS_VOICE_CMD: `${process.execPath} ${join(import.meta.dirname, '..', '..', 'e2e', 'fake-voice.ts')}`,
      JARVIS_VOICE_MUTE_CMD: `${process.execPath} ${join(import.meta.dirname, '..', '..', 'e2e', 'fake-mute.ts')} ${join(tmp('voicesink'), 'sink')}`,
      JARVIS_VOICE_MUTE_OUTPUT: '0',
      JARVIS_VOICE_CAPTURE_CMD: `${process.execPath} ${join(import.meta.dirname, '..', '..', 'e2e', 'fake-capture.ts')}`,
    },
    stdio: 'ignore',
  });
  return expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });
test.use({ baseURL: URL });

const shoot = async (page: Page, name: string) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.locator('#direct').screenshot({ path: join(dir!, `${name}.png`) });
};
// The shared helpers hard-code the shots server's origin, so this file posts with its own.
const setup = async (page: Page) => {
  const name = uniq('voiceshot');
  expect((await page.request.post('/api/workspaces', { headers: { origin: URL }, data: { name } })).ok()).toBe(true);
  await open(page, name);
  await page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
  return name;
};

test('voice-mic-idle.png: with voice on the composer carries the mic button at rest', async ({ page }) => {
  test.setTimeout(60_000);
  expect((await (await page.request.get('/api/workspaces')).json()).voice).toBe(true);
  await setup(page);
  await expect(page.locator('#mic')).toBeVisible();
  await expect(page.locator('#send')).toBeVisible();
  await page.mouse.move(1, 1); // parked: no hover is part of this state
  await shoot(page, 'voice-mic-idle');
});

test('voice-recording.png: holding the mic swaps SEND for the recording strip mid-record', async ({ page }) => {
  test.setTimeout(60_000);
  await setup(page);
  await page.locator('#mic').hover();
  await page.mouse.down();
  await expect(page.locator('#mic')).toHaveClass('rec');
  await expect.poll(() => page.locator('#mic').evaluate((b) => getComputedStyle(b).getPropertyValue('--lvl'))).not.toBe(''); // the recorder is open
  await page.waitForTimeout(800); // the timer tick shows a full second strip
  await expect(page.locator('#send')).toBeHidden();
  await expect(page.locator('#recbar')).toHaveText(/^● 0:0\d release sends$/);
  await shoot(page, 'voice-recording');
  await page.mouse.up();
  await expect(page.locator('#dinput')).toHaveValue('hello from voice'); // the stub transcript lands in the box (autosend off)
  await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
  await page.locator('#dinput').fill('');
});

test('voice-cancel.png: a quick tap cancels and leaves the "Hold to talk" note', async ({ page }) => {
  test.setTimeout(60_000);
  await setup(page);
  await page.locator('#mic').hover();
  await page.mouse.down();
  await page.mouse.up(); // under the 400 ms tap threshold: a cancel, not a recording
  await expect(page.locator('#note')).toHaveText('Hold to talk');
  await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
  await page.waitForTimeout(300); // the cancel must be through before the shot
  await page.mouse.move(1, 1);
  // The note is a fixed overlay at the bottom-center, outside the right-docked #direct: a page-level
  // clip covers both, or the state's only visual artifact stays out of the png.
  const [d, n] = [await page.locator('#direct').boundingBox(), await page.locator('#note').boundingBox()];
  expect(n).toBeTruthy(); // the note is inside the clip, not just on the page
  const clip = { x: Math.min(d!.x, n!.x), y: Math.min(d!.y, n!.y), width: Math.max(d!.x + d!.width, n!.x + n!.width) - Math.min(d!.x, n!.x), height: Math.max(d!.y + d!.height, n!.y + n!.height) - Math.min(d!.y, n!.y) };
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'voice-cancel.png'), clip });
  await expect(page.locator('#dinput')).toHaveValue('');
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json
// (merged with the one of the chat spec when both run into the same folder).
const SHOTS = ['voice-mic-idle', 'voice-recording', 'voice-cancel'];
test.afterAll(() => {
  if (!dir) return;
  const mf = join(dir, 'manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
