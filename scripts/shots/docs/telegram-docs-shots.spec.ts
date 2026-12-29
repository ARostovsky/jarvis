// The docs screenshots of the Telegram bridge: docs/screenshots/telegram/01-topics.png .. 06-report.png and
// the animated chat.gif, by their committed names. The bridge is the real one (src/telegram/telegram-bridge.ts,
// started in-process) against a fake Telegram HTTP server; the chat pictures are drawn by the mock Telegram
// client (telegram-mock.html) from the messages the bridge really sent, as docs/TELEGRAM.md says. The web UI
// picture is a real screenshot of the same workspace on the shots server. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:docs
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { test, expect, tmp, events, say, open, post, metricsUiOff } from '../../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME, ORIGIN } from '../../../playwright.config.ts';
import { startBridge, type Cfg } from '../../../src/telegram/telegram-bridge.ts';
import { ffmpeg, animate } from './animate.ts';
import { seedDocsGateway, seedWsHistory, spawned, user, said, reported, session, settled, centerCore, GLM, wideChat, expectChatWide, expectChatHistory, type Ev } from './scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:docs');
if (dir) { mkdirSync(join(dir!, 'telegram'), { recursive: true }); seedDocsGateway(DATA_HOME, CONFIG_HOME, true); } // the free class: the whole gateway without pricing, so this spec's chats show $0.000 turns and the /status total keeps $0.00
test.describe.configure({ mode: 'serial' });
const out = (name: string) => join(dir!, 'telegram', name);

const TOKEN = '123456:FAKE-token_for-docs-shots', USER = 111, CHAT = -100222;
const WS_A = 'Website redesign', WS_B = 'Flaky tests'; // the two topics of the pictures

// ---- the fake Telegram server: what the bridge really sends lands in `calls` (from test/telegram/telegram-bridge.test.ts) ----
type Call = { method: string; params: any; thread?: number };
function fakeTelegram() {
  const calls: Call[] = [];
  const updates: any[] = [];
  let thread = 100;
  const server = createServer(async (req, res) => {
    const method = req.url!.split('/').pop()!;
    let body = ''; for await (const c of req) body += c;
    const params = body ? JSON.parse(body) : {};
    calls.push({ method, params });
    const reply = (o: object) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (method === 'getUpdates') { // a short long-poll, so an empty answer is not a hot loop
      await new Promise((r) => setTimeout(r, 250));
      return reply({ ok: true, result: updates.filter((u) => u.update_id >= (params.offset ?? 0)) });
    }
    if (method === 'getChat') return reply({ ok: true, result: { id: CHAT, is_forum: true } });
    if (method === 'createForumTopic') { calls.at(-1)!.thread = ++thread; return reply({ ok: true, result: { message_thread_id: thread, name: params.name } }); }
    reply({ ok: true, result: { message_id: calls.length } });
  });
  const msg = (text: string, threadId?: number) => updates.push({ update_id: updates.length + 1, message: { message_id: updates.length + 1, text, chat: { id: CHAT }, from: { id: USER }, ...(threadId && { message_thread_id: threadId }) } });
  return { server, calls, msg };
}

const t = fakeTelegram();
let bridge: { stop(): Promise<void> } | undefined;
const topicId = (name: string) => t.calls.find((c) => c.method === 'createForumTopic' && c.params.name === name)?.thread;
const sends = (thread?: number) => t.calls.filter((c) => c.method === 'sendMessage' && (thread === undefined ? c.params.message_thread_id === undefined : c.params.message_thread_id === thread));
const sentHtml = (thread: number | undefined, has: string) => sends(thread).find((c) => String(c.params.text).includes(has))?.params.text as string | undefined;
// The workspace id on the shots server, by name.
const wsOf = async (name: string) => (await (await fetch(`${ORIGIN}/api/workspaces`, { headers: { origin: ORIGIN } })).json()).workspaces.find((w: any) => w.name === name)?.id as string;

// The worked history of the Flaky tests workspace: enough triage behind the phone task that the web UI shot
// shows a chat that overflowed long before the task arrived, then the phone task beat itself: the task, the
// arbiter's answer and the two hired agents, seeded like the rest so no fake-SDK script line ever shows in
// the web UI. The bridge replays the answer as its backfill (backfill: 1 below) and forwards it to the
// topic: the message the mock client of 03-task.png draws. No cost events, so the /status answer of
// 05-status.png keeps its committed text.
const TASK = 'The login test went flaky again: it fails every third CI run. Please put two agents on it.';
const WS_B_HISTORY: Ev[] = [
  user('The login test went flaky after the CI migration.'),
  said('arbiter', 'One run in three fails since the migration, always at the database reset step.'),
  reported('arbiter', '', 0),
  user('Ask the CI team for the migration notes.'),
  said('arbiter', 'They moved the reset to a parallel job. The test races it on a cold start, that is the whole failure.'),
  reported('arbiter', '', 0),
  user('Try a retry after the reset.'),
  said('arbiter', 'Retried twice on a branch: green both times. The race is real but narrow, the retry hides it.'),
  reported('arbiter', '', 0),
  user('Quarantine it or fix it, what would you do?'),
  said('arbiter', 'Quarantine now, fix next quarter: the reset hook rewrite is the CI team\'s, not ours, and the nightly cannot stay red until then.'),
  reported('arbiter', '', 0),
  user('I would rather fix it now.'),
  said('arbiter', 'The retry is a stopgap, it masks the race without closing it. Quarantine plus retry keeps the signal clean while the rewrite waits.'),
  reported('arbiter', '', 0),
  user('Fine, quarantine with a note.'),
  said('arbiter', 'Quarantined: "reset race, retry on branch, lift when the hook rewrite lands".'),
  reported('arbiter', '', 0),
  user('How often does it fail without the retry?'),
  said('arbiter', 'Every third CI run on average, six failures this week, all at the same step.'),
  reported('arbiter', '', 0),
  user('Put the retry fix on the review queue anyway.'),
  said('arbiter', 'Queued with the trace and the two green reruns.'),
  reported('arbiter', '', 0),
  user('What does the rest of the suite look like?'),
  said('arbiter', 'Stable: the auth suite is green all month, only the reset test flakes after the migration.'),
  reported('arbiter', '', 0),
  user('Did the nightly stay green with the quarantine on?'),
  said('arbiter', 'Two green nights in a row. The quarantine note says to lift it when the rewrite lands.'),
  reported('arbiter', '', 0),
  user('Who owns the reset hook rewrite?'),
  said('arbiter', 'The CI team, this quarter. Until then the retry holds and the quarantine stays.'),
  reported('arbiter', '', 0),
  user('Is the review moving on the retry fix?'),
  said('arbiter', 'One approval in. The second reviewer asked for the rerun logs, they ride with the queue item.'),
  reported('arbiter', '', 0),
  user('Any other flakes this week?'),
  said('arbiter', 'One checkout timeout on Monday, gone after the cache warm-up. Nothing since.'),
  reported('arbiter', '', 0),
  user('What did the CI team answer to the flake report?'),
  said('arbiter', 'They confirmed the race. Retry as the stopgap, the rewrite goes on next quarter\'s board.'),
  reported('arbiter', '', 0),
  user('Give me the one-line state for the standup.'),
  said('arbiter', 'Login test quarantined and stable, the retry fix one review from done, the rest of the suite green all month.'),
  reported('arbiter', '', 0),
  user(TASK),
  said('arbiter', 'On it. I will put two agents on the flaky login test and report back.'),
  reported('arbiter', '', 0),
  spawned('tests', 'Fix the flaky login test', { model: GLM, text: '' }),
  spawned('docs', 'Update the changelog with the fix', { model: GLM, text: '' }),
  session('arbiter', GLM),
  session('tests', GLM),
  session('docs', GLM),
];

test.beforeAll(async () => {
  const port = await new Promise<number>((r) => t.server.listen(0, '127.0.0.1', () => r((t.server.address() as any).port)));
  // The two workspaces of the topics picture, created on the shots server the way the bridge itself would.
  for (const name of [WS_A, WS_B]) {
    const r = await fetch(`${ORIGIN}/api/workspaces`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    const { id } = await r.json();
    expect(r.ok).toBe(true);
    if (name === WS_B) await seedWsHistory(id, WS_B_HISTORY, { url: ORIGIN }); // the web UI shot opens on a workspace with history
  }
  const cfg: Cfg = { token: TOKEN, user: USER, chat: CHAT, jarvis: ORIGIN, api: `http://127.0.0.1:${port}`, stateFile: join(tmp('tgdocs'), 'state.json'), debounceMs: 300, syncMs: 300, gapMs: 0, backfill: 1 }; // the seeded answer of the Flaky tests topic: the one message the bridge replays as its backfill
  bridge = await startBridge(cfg);
  await expect.poll(() => topicId(WS_A)).toBeTruthy();
  await expect.poll(() => topicId(WS_B)).toBeTruthy();
});
test.afterAll(async () => {
  await bridge?.stop();
  if (t.server.listening) { const closed = once(t.server, 'close'); t.server.closeAllConnections(); t.server.close(); await closed; }
});

// ---- the mock client ----
const mockHtml = readFileSync(join(import.meta.dirname, 'telegram-mock.html'), 'utf8');
// Renders one state of the mock phone and shoots it: 390x760 at scale 2 gives the 780x1520 of the committed pngs.
async function shootMock(browser: any, state: object, file: string, scale = 2) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  await page.setContent(mockHtml);
  await page.evaluate((s: object) => (window as any).render(s), state);
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(200);
  await page.screenshot({ path: file });
  await ctx.close();
}
const bubble = (text: string, o: { time?: string; reaction?: string } = {}) => ({ html: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'), mine: true, ...o });
const waitFor = async (thread: number | undefined, has: string) => {
  await expect.poll(() => sentHtml(thread, has), { timeout: 20_000 }).toBeTruthy();
  return sentHtml(thread, has)!;
};

test('01-topics.png: the group with a topic for each workspace @docs', async ({ browser }) => {
  await shootMock(browser, {
    kind: 'topics', ava: 'J', title: 'Jarvis',
    topics: [
      { name: 'General', icon: '💬', snippet: 'Jarvis: /help lists the topics and the commands', general: true, when: '9:38' },
      { name: WS_A, icon: '🎨', snippet: 'Jarvis: The new landing page is deployed to staging', when: '9:36' },
      { name: WS_B, icon: '🐞', snippet: 'Jarvis: On it. I will put two agents on the flaky login test', when: '9:40' },
    ],
  }, out('01-topics.png'));
});

test('02-help.png: the /help answer in the General topic @docs', async ({ browser }) => {
  t.msg('/help');
  const html = await waitFor(undefined, 'Write in a workspace topic');
  expect(html).toContain(WS_A); // the topics of the answer are the real workspace names
  await shootMock(browser, {
    kind: 'chat', ava: 'J', title: 'General', subtitle: 'bot', date: 'December 21',
    messages: [bubble('/help', { time: '9:39' }), { html, time: '9:39' }],
  }, out('02-help.png'));
});

test('03-task.png: a task, the eyes reaction and Jarvis\'s answer @docs', async ({ browser }) => {
  const thread = topicId(WS_B)!;
  const html = await waitFor(thread, 'On it.'); // the arbiter's seeded answer, which the bridge really forwarded as its backfill
  expect(html).toContain('two agents');
  await shootMock(browser, {
    kind: 'chat', ava: 'J', title: WS_B, subtitle: 'bot', date: 'December 21',
    messages: [bubble(TASK, { time: '9:40', reaction: '👀' }), { html, time: '9:40' }],
  }, out('03-task.png'));
});

test('04-jarvis-web-ui.png: the same moment in the web UI, the phone task in the log, two agents running @docs', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const ws = await wsOf(WS_B);
  await metricsUiOff(page, ws); // the bridge made this workspace, not seedWs: the chat scene keeps the Metrics panel off the same way
  await open(page, WS_B);
  await expect(page.locator('#log')).toContainText('fails every third CI run'); // the message from the phone, like a typed one
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame
  await expectChatHistory(page); // the triage history overflows the pane above the phone task
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $0.000'); // the free gateway: every turn of the chat ends in a zero-cost done line
  await expect(page.locator('#log')).toContainText('On it.'); // the seeded answer, the closing beat of the chat
  // The two agents run for the shot: a seeded record reads idle after the restore (the server parks everyone
  // at boot), so each session resumes live on a sleep script - the nodes hold 'running' and the script line
  // lands in the agent's own log, never in the chat the picture shows.
  for (const id of ['tests', 'docs']) expect((await post(page, '/api/send', { ws, id, text: 'sleep 10000' })).ok()).toBe(true);
  await expect(page.locator('#nodes .node.running')).toHaveCount(2);
  await expect(page.locator('#log')).not.toContainText('rmodel'); // no script-protocol line in the chat, the point of this shot
  await settled(page);
  // The shot carries the whole tab strip: no tab may wear the red cross of an error badge, a leak from an
  // earlier spec on the shared server must fail here, not land in the png.
  await expect(page.locator('#tabs .pbadge.error')).toHaveCount(0);
  await centerCore(page);
  await page.screenshot({ path: out('04-jarvis-web-ui.png') });
});

test('05-status.png: a status question and its answer @docs', async ({ browser }) => {
  const ws = await wsOf(WS_B);
  // Both agents are done, so the "idle" the answer shows is the truth.
  await expect.poll(() => {
    const ids = events(ws).filter((e) => e.type === 'spawned' && ['tests', 'docs'].includes(e.agent.name)).map((e) => e.agent.id);
    return ids.length === 2 && ids.every((id) => events(ws).some((e) => e.type === 'status' && e.agentId === id && e.status === 'idle'));
  }, { timeout: 20_000 }).toBe(true);
  t.msg('/status');
  const html = await waitFor(undefined, 'Total:');
  expect(html).toContain(WS_B);
  await shootMock(browser, {
    kind: 'chat', ava: 'J', title: 'General', subtitle: 'bot', date: 'December 21',
    messages: [
      bubble('/help', { time: '9:39' }), { html: sentHtml(undefined, 'Write in a workspace topic')!, time: '9:39' },
      bubble('/status', { time: '9:42' }), { html, time: '9:42' },
    ],
  }, out('05-status.png'));
});

test('06-report.png: the final report in the topic, formatted @docs', async ({ browser, page }) => {
  const thread = topicId(WS_B)!;
  await say(page, await wsOf(WS_B),
    'say **Both agents finished.**',
    'say - `tests`: the flaky login test is fixed, the missing retry is added',
    'say - `docs`: the changelog entry is written and pushed');
  const html = await waitFor(thread, 'Both agents finished');
  expect(html).toContain('<b>'); // the bridge's Markdown reached Telegram as formatting
  await shootMock(browser, {
    kind: 'chat', ava: 'J', title: WS_B, subtitle: 'bot', date: 'December 21',
    messages: [bubble('How did it go?', { time: '9:43' }), { html, time: '9:43' }],
  }, out('06-report.png'));
});

// chat.gif: the task flow of the topic as one animation, drawn frame by frame from the states above and
// assembled with ffmpeg. Skips with a message when ffmpeg is missing (the pngs above do not need it).
test('chat.gif: the task, the eyes, the typing indicator and the answers @docs', async ({ browser }) => {
  const ff = ffmpeg();
  test.skip(!ff, 'ffmpeg not found: the gif is not retaken; install ffmpeg to regenerate it');
  test.setTimeout(120_000);
  const thread = topicId(WS_B)!;
  const answer = sentHtml(thread, 'On it.')!, report = sentHtml(thread, 'Both agents finished')!;
  const base = { kind: 'chat', ava: 'J', title: WS_B, subtitle: 'bot', date: 'December 21' };
  const task = bubble(TASK, { time: '9:40' });
  const scenes = [
    { ...base, messages: [] },
    { ...base, messages: [task] },
    { ...base, messages: [{ ...task, reaction: '👀' }] },
    { ...base, messages: [{ ...task, reaction: '👀' }], typing: true },
    { ...base, messages: [{ ...task, reaction: '👀' }, { html: answer, time: '9:40' }] },
    { ...base, messages: [{ ...task, reaction: '👀' }, { html: answer, time: '9:40' }, { html: report, time: '9:43' }] },
  ];
  const frames = tmp('tgframes');
  for (let i = 0; i < scenes.length; i++) {
    await shootMock(browser, scenes[i], join(frames, `f-${String(i * 8).padStart(3, '0')}.png`), 1); // each state holds 1 s at 8 fps
    for (let k = 1; k < 8; k++) writeFileSync(join(frames, `f-${String(i * 8 + k).padStart(3, '0')}.png`), readFileSync(join(frames, `f-${String(i * 8).padStart(3, '0')}.png`)));
  }
  animate(join(frames, 'f-%03d.png'), out('chat.gif'), 8); // the committed gif runs at 8 fps
});

// The self-check of the family: every file of this spec exists and is non-trivially sized.
const SHOTS = ['01-topics.png', '02-help.png', '03-task.png', '04-jarvis-web-ui.png', '05-status.png', '06-report.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of [...SHOTS, 'chat.gif']) {
    if (s === 'chat.gif' && !ffmpeg()) continue; // skipped above, no file
    const size = statSync(out(s)).size;
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`telegram/${s} -> ${out(s)} (${size} bytes)`);
  }
});
