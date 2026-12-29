// The docs screenshots of voice input: docs/screenshots/voice/01-mic-button.png .. 06-cancel-by-dragging.png
// and the animated hold-to-talk.gif, by their committed names. Voice is off on the shared shots server, so
// this spec starts its own server with the stub capture, the stub mute and the docs voice stub (fake-voice-docs.ts:
// a plain spoken sentence, answered after 2.5 s), like scripts/shots/voice-shots.spec.ts. All six pngs and
// the gif tell one story in one workspace ('Voice demo': the flaky login test); the agents of 04 and 05 are
// seeded through the event log (scene.ts), never a fake-SDK script on screen. Each test archives its
// workspace at the end, so the tab bar never accumulates. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4753 npm run shots:docs
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, tmp, type Page } from '../../../e2e/helpers.ts';
import { writeServerConfigs } from '../../../e2e/runners-config-file.ts';
import { PORT as MAIN_PORT } from '../../../playwright.config.ts';
import { ffmpeg, animate } from './animate.ts';
import { seedWs, spawned, user, said, finished, reported, usedContext, session, seedDocsGateway, MODEL, wideChat, expectChatWide, expectChatHistory, centerCore, type Ev } from './scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4753 npm run shots:docs');
test.describe.configure({ mode: 'serial' });
const out = (name: string) => { mkdirSync(join(dir!, 'voice'), { recursive: true }); return join(dir!, 'voice', name); };

const PORT = MAIN_PORT + 1000; // the shots server owns MAIN_PORT; the voice server its own slot
const URL = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | undefined;
let serverData = ''; // the voice server's XDG_DATA_HOME
test.beforeAll(() => {
  const data = tmp('docvoiceshots');
  serverData = join(data, 'jarvis');
  writeServerConfigs(data); // a fresh data dir would otherwise log the two config-created lines
  const cfg = tmp('docvoiceshots-cfg');
  seedDocsGateway(data, cfg); // the via line of every full-page shot names the plain default login, and the server gets its own config home, never the real one
  server = spawn(process.execPath, ['src/server/server.ts'], {
    cwd: join(import.meta.dirname, '..', '..', '..'),
    env: {
      ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg,
      JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', '..', 'e2e', 'fake-sdk.ts'),
      JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_VOICE: '1',
      JARVIS_FAKE_SDK_MODEL: MODEL, // a paid scene: a live session reports the anthropic-class model, never the bare fake default
      JARVIS_VOICE_CMD: `${process.execPath} ${join(import.meta.dirname, 'fake-voice-docs.ts')}`,
      JARVIS_VOICE_MUTE_CMD: `${process.execPath} ${join(import.meta.dirname, '..', '..', '..', 'e2e', 'fake-mute.ts')} ${join(tmp('docvoicesink'), 'sink')}`,
      JARVIS_VOICE_MUTE_OUTPUT: '0',
      JARVIS_VOICE_CAPTURE_CMD: `${process.execPath} ${join(import.meta.dirname, '..', '..', '..', 'e2e', 'fake-capture.ts')}`,
    },
    stdio: 'ignore',
  });
  return expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });
test.use({ baseURL: URL });

// The week of gateway work behind the voice story: enough worked history that every chat overflows its pane.
const WEEK: Ev[] = [
  user('The gateway config loader is a mess, 800 lines in one file.'),
  said('arbiter', 'One loader, four formats and the env overrides, all tangled. The refactor pulls each format into its own module.'),
  reported('arbiter', '', 0.03),
  user('What breaks if we split it?'),
  said('arbiter', 'Nothing public: same parse API, same error types. The loader keeps the entry point, the formats move out.'),
  reported('arbiter', '', 0.06),
  user('Do it on a branch, keep the diff boring.'),
  said('arbiter', 'Branch up. Four modules, one shared validator, the entry point shrinks to 120 lines.'),
  reported('arbiter', '', 0.09),
  user('How do the tests look?'),
  said('arbiter', 'The old suite moves with the code. New cases only for the env override order, that had no coverage.'),
  reported('arbiter', '', 0.12),
  user('Any tech-debt notes worth keeping from the dig?'),
  said('arbiter', 'Three:\n- the env override order was never written down\n- the legacy format has two readers, both ours\n- the validator duplicates the schema file'),
  reported('arbiter', '', 0.15),
  user('Fix the override order while you are in there?'),
  said('arbiter', 'It gets documented and pinned by a test, the behavior stays. No silent order changes.'),
  reported('arbiter', '', 0.18),
  user('The review came back with notes.'),
  said('arbiter', 'Two nits: the legacy reader swallows parse errors, and the validator copy drifted from the schema. Real catches, $0.22 of review time.'),
  reported('arbiter', '', 0.21),
  user('Addressed?'),
  said('arbiter', 'Addressed: the legacy reader logs and skips, the validator is generated from the schema. Pushed.'),
  reported('arbiter', '', 0.24),
  user('Anything re-requested?'),
  said('arbiter', 'One: a test for the skip path in the legacy reader. Added, green.'),
  reported('arbiter', '', 0.27),
  user('What does the gateway gain from all this?'),
  said('arbiter', 'Cold start down from 2.1 s to 0.9 s, and the parse errors finally say which file and which line.'),
  reported('arbiter', '', 0.3),
  user('Does the runtime config reload still work?'),
  said('arbiter', 'Yes, covered by the moved test. The reload watches the same files, nothing changed there.'),
  reported('arbiter', '', 0.33),
  user('Any debt left in the gateway?'),
  said('arbiter', 'Two notes on the board: the rate limiter config wants the same split, and the legacy format retires in 2.0.'),
  reported('arbiter', '', 0.36),
  user('How much did the refactor cost?'),
  said('arbiter', '$0.71 all told: the dig, the branch and two review passes. Under the $1 debt budget.'),
  reported('arbiter', '', 0.39),
  user('Ship it.'),
  said('arbiter', 'Merged to main, the changelog notes the new error format. The nightly stays the judge.'),
  reported('arbiter', '', 0.42),
  user('Did the nightly stay green after the merge?'),
  said('arbiter', 'Green both nights since. The faster cold start already shows in the run times.'),
  reported('arbiter', '', 0.45),
  user('Anything else on the gateway this week?'),
  said('arbiter', 'A log line pointed at the wrong upstream in the retry path. One-line fix, pushed Tuesday.'),
  reported('arbiter', '', 0.48),
  user('Give me the one-line state for the standup.'),
  said('arbiter', 'Gateway loader refactored and merged, cold start halved, two debt notes parked on the board.'),
  reported('arbiter', '', 0.51),
  session('arbiter'),
];
// The one story of all six pngs: yesterday's question and answer.
const NIGHT: Ev[] = [
  ...WEEK,
  user('What broke in last night\'s run?'),
  said('arbiter', 'The login test: it fails every third CI run. I would put two agents on it.'),
  reported('arbiter', '', 0.54),
];
// 04: the spoken request, the dispatch, the two agents on the map.
const WORKING: Ev[] = [
  ...NIGHT,
  user('The login test went flaky again: it fails every third CI run. Please put two agents on it.'),
  said('arbiter', 'On it. I put tests and docs on the flaky login test.'),
  reported('arbiter', '', 0.57),
  spawned('tests', 'Fix the flaky login test', { text: 'The retry after the database reset is in place' }),
  spawned('docs', 'Update the changelog with the fix', { text: 'The changelog entry covers the flaky login test' }),
  session('tests'),
  session('docs'),
];
// 05: the same story one beat later: both agents done, the report in the chat.
const REPORT: Ev[] = [
  ...WORKING,
  finished('tests', 'The flaky login test is fixed: I added the missing retry after the database reset'),
  reported('tests', 'The flaky login test is fixed: I added the missing retry after the database reset', 0.07),
  usedContext('tests'),
  finished('docs', 'The changelog entry is written and pushed'),
  reported('docs', 'The changelog entry is written and pushed', 0.05),
  usedContext('docs'),
  said('arbiter', 'Both agents finished: the login test is fixed and the changelog updated. $0.12 total.'),
  reported('arbiter', '', 0.6),
];

// One fresh 'Voice demo' workspace per test (archived by the next line, so the tabs never pile up).
async function scene(page: Page, events: Ev[]): Promise<string> {
  const ws = await seedWs(page, 'Voice demo', events, { url: URL, data: serverData });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  await page.locator('#tabs button', { hasText: 'Voice demo' }).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)'); // the strip shows in every shot and every gif frame
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame in every png and gif frame
  await expectChatHistory(page); // the week of triage overflows the pane, the voice story stays at the bottom
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $'); // the turn results: every seeded turn ends in its done and cost line
  await page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
  return ws;
}
const done = (page: Page, ws: string) => page.request.post(`${URL}/api/workspaces/archive`, { headers: { origin: URL }, data: { ws } });

const shoot = async (page: Page, file: string) => {
  await centerCore(page); // the graph frame behind the chat: Jarvis on the middle of the map's width
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: out(file) });
};

test('01-mic-button.png: the MIC button next to SEND at rest @docs', async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await scene(page, NIGHT);
  await expect(page.locator('#mic')).toBeVisible();
  await expect(page.locator('#send')).toBeVisible();
  await page.mouse.move(1, 1); // parked: no hover is part of this state
  await shoot(page, '01-mic-button.png');
  expect((await done(page, ws)).ok()).toBe(true);
});

test('02-recording.png: holding the mic: red button, timer strip @docs', async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await scene(page, NIGHT);
  await page.locator('#mic').hover();
  await page.mouse.down();
  await expect(page.locator('#mic')).toHaveClass('rec');
  await expect.poll(() => page.locator('#mic').evaluate((b) => getComputedStyle(b).getPropertyValue('--lvl'))).not.toBe(''); // the recorder is open
  await page.waitForTimeout(800); // the timer tick shows a full second strip
  await expect(page.locator('#send')).toBeHidden();
  await expect(page.locator('#recbar')).toHaveText(/^● 0:0\d release sends$/);
  await shoot(page, '02-recording.png');
  await page.mouse.up();
  expect((await done(page, ws)).ok()).toBe(true);
});

test('03-transcribing.png: after the release the strip says transcribing, Esc discards @docs', async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await scene(page, NIGHT);
  await page.locator('#mic').hover();
  await page.mouse.down();
  await expect(page.locator('#mic')).toHaveClass('rec');
  await page.waitForTimeout(600); // a real sentence, not a tap
  await page.mouse.up();
  await expect(page.locator('#recbar')).toHaveText('transcribing… Esc discards'); // the stub answers after 2.5 s
  await expect(page.locator('#mic')).toHaveClass('busy');
  await shoot(page, '03-transcribing.png');
  await expect(page.locator('#log')).toContainText('The login test went flaky again'); // the transcript, sent
  expect((await done(page, ws)).ok()).toBe(true);
});

test('04-agents-working.png: the spoken request in the chat, tests and docs on the task @docs', async ({ page }) => {
  test.setTimeout(90_000);
  const ws = await scene(page, WORKING);
  await expect(page.locator('#log')).toContainText('Please put two agents on it');
  await expect(page.locator('#nodes .node')).toHaveCount(2);
  // The agents work during the shot: a seeded record reads idle after the restore (the server parks
  // everyone at boot), so each session resumes live on a sleep script - the nodes hold 'running' and the
  // script line lands in the agent's own log, never in the chat the picture shows.
  for (const id of ['tests', 'docs']) {
    // helpers' post carries the main port as its Origin, but this spec's server is on its own port: send with
    // the voice server's own origin, the way seedWs does.
    const r = await fetch(`${URL}/api/send`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify({ ws, id, text: 'sleep 9000' }) });
    expect(r.ok, `${id}: ${await r.text()}`).toBe(true);
  }
  await expect(page.locator('#nodes .node.running')).toHaveCount(2);
  await expect(page.locator('#log')).not.toContainText('sleep'); // the script line stays out of the chat the picture shows
  await shoot(page, '04-agents-working.png');
  for (const id of ['tests', 'docs']) {
    // The workspace archives only with idle agents (archiveWorkspace refuses busy ones), and the sleep
    // scripts run past the shot: stop both turns the way a user would, then archive.
    const r = await fetch(`${URL}/api/stop`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify({ ws, id }) });
    expect(r.ok, `${id}: ${await r.text()}`).toBe(true);
  }
  expect((await done(page, ws)).ok()).toBe(true);
});

test('05-report.png: both agents finished, Jarvis reports in the chat @docs', async ({ page }) => {
  test.setTimeout(90_000);
  const ws = await scene(page, REPORT);
  await expect(page.locator('#log')).toContainText('Both agents finished: the login test is fixed and the changelog updated.');
  await expect(page.locator('#log')).toContainText('The changelog entry is written and pushed'); // 04 never shows this line
  await shoot(page, '05-report.png');
  expect((await done(page, ws)).ok()).toBe(true);
});

test('06-cancel-by-dragging.png: dragging away at 0:04, the strip says release cancels @docs', async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await scene(page, NIGHT);
  await page.locator('#mic').hover();
  await page.mouse.down();
  await expect(page.locator('#mic')).toHaveClass('rec');
  await page.waitForTimeout(4000); // the strip shows a real sentence length
  const away = (await page.locator('#mic').boundingBox())!;
  await page.mouse.move(away.x + away.width / 2 + 200, away.y + 200, { steps: 4 }); // more than 60 px from the button
  await expect(page.locator('#mic')).toHaveClass(/away/);
  await expect(page.locator('#recbar')).toHaveText(/^✕ 0:0[3-6] release cancels$/);
  await shoot(page, '06-cancel-by-dragging.png');
  await page.mouse.up();
  await expect(page.locator('#dinput')).toHaveValue(''); // nothing was sent
  expect((await done(page, ws)).ok()).toBe(true);
});

// hold-to-talk.gif: the whole cycle of the same story as six still states of the real UI, cropped to the
// chat pane with its input bar, assembled with ffmpeg. Skips without a message when ffmpeg is missing.
test('hold-to-talk.gif: hold, meter, release, transcribe, sent @docs', async ({ browser }) => {
  const ff = ffmpeg();
  test.skip(!ff, 'ffmpeg not found: the gif is not retaken; install ffmpeg to regenerate it');
  test.setTimeout(120_000);
  // 1024 wide, not 640: 45% of the frame must clear the product's own 440px minimum panel width, or the
  // input row the frames crop would squeeze below what the ui ever shows.
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 576 } });
  const page = await ctx.newPage();
  const frames = tmp('docvoicegif');
  let n = 0;
  const frame = async () => {
    const b = await page.locator('#direct').boundingBox();
    expect(b).toBeTruthy();
    const png = join(frames, `f-${String(n * 6).padStart(3, '0')}.png`);
    await page.screenshot({ path: png, clip: b! }); // the chat pane with the mic row, nothing else
    for (let k = 1; k < 6; k++) writeFileSync(join(frames, `f-${String(n * 6 + k).padStart(3, '0')}.png`), readFileSync(png)); // each state holds 1.2 s at 5 fps
    n++;
  };
  try {
    await seedWs(page, 'Voice demo', NIGHT, { url: URL, data: serverData });
    await page.goto('/');
    await page.locator('#tabs button', { hasText: 'Voice demo' }).click();
    await page.waitForFunction('es.readyState === 1 && !replaying');
    await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame in every gif frame
    await frame(); // the chat at rest, MIC next to SEND
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await page.waitForTimeout(700);
    await frame(); // the red button, the timer strip
    await expect(page.locator('#recbar')).toHaveText(/^● 0:01 release sends$/); // the meter reaches 0:01, never jumps over it
    await frame(); // the strip mid-counter
    await page.waitForTimeout(1200); // with the frame overhead the button stays held past 2 s, a real sentence
    await frame(); // the meter runs
    await page.mouse.up();
    await expect(page.locator('#recbar')).toHaveText('transcribing… Esc discards');
    await frame(); // transcribing
    await expect(page.locator('#log')).toContainText('The login test went flaky again', { timeout: 15_000 }); // the stub's 2.5 s are over
    await page.waitForTimeout(300);
    await frame(); // the spoken sentence in the chat
  } finally { await ctx.close(); }
  animate(join(frames, 'f-%03d.png'), out('hold-to-talk.gif'), 5); // the committed gif runs at 5 fps
});

// The self-check of the family: every file of this spec exists and is non-trivially sized.
const SHOTS = ['01-mic-button.png', '02-recording.png', '03-transcribing.png', '04-agents-working.png', '05-report.png', '06-cancel-by-dragging.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of [...SHOTS, 'hold-to-talk.gif']) {
    if (s === 'hold-to-talk.gif' && !ffmpeg()) continue; // skipped above, no file
    const size = statSync(out(s)).size;
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`voice/${s} -> ${out(s)} (${size} bytes)`);
  }
});
