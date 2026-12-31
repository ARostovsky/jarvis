// The docs screenshots of the whole app view: docs/screenshots/hero.png, agent.png, agent-tools.png (the
// tool lines of a log, every call with its wall time), agent-menu.png, fold.png, fold-gray.png and watch-desk.png, by
// their committed names so the md references stay valid (both fold pngs carry USAGE.md references; the
// showcase tells the folding in prose). watch-desk.png is the Bugport watch desk of the showcase story: the
// walked lane's mid-run panel and the crons of the watch grown in the dock, the autoscale's breathing
// episode with the exact lines the product posts, and the Status pin's turn closing the chat. The
// scenes are seeded
// through the event log (scene.ts): human chat lines, clean agent ids, plausible costs - never a fake-SDK
// script on screen. approve.png lives in misc-shots.spec.ts: the permission ask it shows opens the
// Questions dialog now, not the chat's old ask card.
// Not part of `npm run e2e`. Usage: SHOTS_DIR=<folder> E2E_PORT=4744 npm run shots:docs
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, open, post, tmp, fakeRunnerSource, type Page } from '../../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME } from '../../../playwright.config.ts';
import { block, line } from '../../../e2e/pipeline/panel-support.ts';
import { seedWs, settled, spawned, user, said, finished, reported, usedContext, note, session, tool, toolDone, seedDocsGateway, wideChat, expectChatWide, expectChatHistory, growZones, centerCore, type Ev } from './scene.ts';
import { inst, laneMidRunEvents, PIPE_COLS, CRONS, REPO_OF, TICKETS, WALKED } from './bugport-universe.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4744 npm run shots:docs');
if (dir) { mkdirSync(dir, { recursive: true }); seedDocsGateway(DATA_HOME, CONFIG_HOME); } // the first spec of the shared docs server: the via line of every full-page shot names the generic gateway
test.describe.configure({ mode: 'serial' });

// The status bar of every shot shows the same via line, the plain default login of the desk squad.
const via = (page: Page) => expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');

test('hero.png: Jarvis in the middle, the team that fixed the nightly build around it, the chat on the right @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'Nightly build';
  // The week of build care before the red run: earlier asks, findings and costs, enough to overflow the pane.
  await seedWs(page, name, [
    user('The nightly went red at the contract step this morning, what died?'),
    said('arbiter', 'The payments contract timed out on the shared box:\n```\nError: connection pool exhausted (20/20 in use), waited 90s\n```\nA pool bump fixed the run locally, $0.11 spent.'),
    reported('arbiter', '', 0.11),
    user('Ship it, and keep the fix small.'),
    said('arbiter', 'One-line pool bump, pushed as config. The re-run went green at 04:10.'),
    reported('arbiter', '', 0.18),
    user('The deploy job was slow yesterday, 14 minutes against the usual 8.'),
    said('arbiter', 'The image rebuild pulls the full base layer on every run. Pin the digest and the pulls stop.'),
    reported('arbiter', '', 0.24),
    user('Do it.'),
    said('arbiter', 'Pinned. The last two deploys are back at 8 minutes.'),
    reported('arbiter', '', 0.33),
    user('The security report says an old dependency carries a critical.'),
    said('arbiter', 'The json parser from two releases back. The bump is queued behind the release freeze, it ships with the next cut.'),
    reported('arbiter', '', 0.39),
    user('How full is the build queue tonight?'),
    said('arbiter', 'Four jobs waiting, two running. The pool held at eight the whole week.'),
    reported('arbiter', '', 0.47),
    user('Anything new in the flake tracker?'),
    said('arbiter', 'Three repeats, all the checkout test. No new flakes since Monday, $0.07 of triage in total.'),
    reported('arbiter', '', 0.52),
    user('What does the nightly cover now?'),
    said('arbiter', 'Unit, integration, the API contract suite and the deploy dry run:\n- about 11 minutes end to end\n- the contract suite is the long pole at 4 minutes\n- everything runs on the pool, no local steps'),
    reported('arbiter', '', 0.61),
    user('The contract suite grew again, split it before it blocks the queue.'),
    said('arbiter', 'Split into auth and payments contracts. Both fit the pool slot again, 2 minutes each.'),
    reported('arbiter', '', 0.67),
    user('Remind me why the nightly runs at 3.'),
    said('arbiter', 'The deploy window closes at 2 and the test data refresh lands at 2:40. 3 is the first quiet slot.'),
    reported('arbiter', '', 0.74),
    user('What did the retention change do to the artifact store?'),
    said('arbiter', 'Down to five builds kept, 80 GB freed. The store holds about a week of rollbacks now.'),
    reported('arbiter', '', 0.82),
    user('Summarize Monday\'s red run for the channel.'),
    said('arbiter', 'Monday 03:40, red on the checkout suite:\n- cold cache timeout, the known flake\n- re-run green, no code change\n- the flake stays quarantined until the warm-up lands'),
    reported('arbiter', '', 0.87),
    user('Is the pool big enough for the contract split?'),
    said('arbiter', 'Yes: the two contracts run in parallel slots, the pool holds eight, five free at the peak.'),
    reported('arbiter', '', 0.95),
    user('Anything I should decide on this week?'),
    said('arbiter', 'One: the dependency bump after the freeze. Everything else runs on the standing policy.'),
    reported('arbiter', '', 1.02),
    user('The nightly build is red again: find out why it fails and fix it.'),
    said('arbiter', 'On it. I put two agents on the failure: one to find the cause, one to ship the fix.'),
    reported('arbiter', '', 1.08),
    spawned('searcher', 'Find why the nightly build fails', { text: 'Found it: the auth middleware times out under load' }),
    finished('searcher', 'Found it: the auth middleware times out under load'),
    reported('searcher', 'Found it: the auth middleware times out under load', 0.18),
    usedContext('searcher'),
    spawned('codegen-fix', 'Fix the timeout and push the branch', { text: 'Added the missing retry and pushed the fix to the integration branch' }),
    finished('codegen-fix', 'Added the missing retry and pushed the fix to the integration branch'),
    reported('codegen-fix', 'Added the missing retry and pushed the fix to the integration branch', 0.31),
    usedContext('codegen-fix'),
    said('arbiter', 'Both done: the timeout was the missing retry in the auth middleware. The nightly build is green again, $0.49 spent.'),
    reported('arbiter', '', 1.16),
    session('arbiter'),
  ], { freshMs: 2 * 60_000 }); // a fresh scene: both agents sit bright on the ring, not behind the gray handle their half-hour idle selves would hide behind
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await expectChatHistory(page); // the week of history overflows the pane, the scrollbar's thumb shows
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $1.160'); // the turn results: every turn of the chat ends in its done and cost line
  await expect(page.locator('#nodes .node')).toHaveCount(2);
  // No backing highlight on the subagent caption rows: the paint-order stroke halo the graph once
  // painted behind the .sub and .act label lines is gone from the product, and this assert keeps
  // it from creeping back into the frame (and the png) silently.
  const caps = await page.evaluate(() => [...document.querySelectorAll('#nodes .node :is(.sub, .st, .act)')].map((t) => { const s = getComputedStyle(t); return `${s.paintOrder}/${s.stroke}`; }));
  expect(caps.length, 'the hero graph paints subagent caption rows').toBeGreaterThan(0);
  expect([...new Set(caps)], 'a node caption row carries a backing highlight').toEqual(['normal/none']);
  await expect(page.locator('#log')).toContainText('nightly build is green again');
  await settled(page);
  await via(page);
  await centerCore(page);
  // The parked view centers Jarvis on the map's own width (the space left of the chat pane): the
  // core's screen centre matches the svg's, the way the reader's own reset desk looks.
  await expect.poll(() => page.evaluate(() => {
    const core = document.getElementById('core')!.getBoundingClientRect();
    const svg = document.getElementById('view')!.getBoundingClientRect();
    return Math.abs(core.x + core.width / 2 - (svg.left + svg.right) / 2);
  })).toBeLessThan(2);
  await page.screenshot({ path: join(dir!, 'hero.png') });
});

test('agent.png: the lead\'s log with its task, the helper\'s report, a board note and the cost @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'CI audit';
  await seedWs(page, name, [
    user('Audit the CI logs for leaked secrets before the release.'),
    said('arbiter', 'On it. I put a lead on the audit, with a helper for the log scan.'),
    spawned('audit-lead', 'Audit CI logs for leaked secrets', { lead: true, text: 'The redaction patch is up for review' }),
    // The audit before the verdict: the lead's own log carries the scan in progress, so the pane overflows.
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Start with the last 30 days of CI output. Plain greps, batches of 200, no tooling.' },
    said('audit-lead', 'The window holds 4,120 log files, 61 GB. First greps already running.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Skip the vendor noise, keep the scan on our own service logs.' },
    said('audit-lead', 'Right, that drops 70% of the files. Three batches left: build, deploy, smoke.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Rotate anything you find before you write the report. Rotation first, paperwork second.' },
    said('audit-lead', 'Agreed. Anything live gets rotated on sight and the finding logged with the timestamp.'),
    spawned('log-scanner', 'Scan the CI logs for tokens', { parent: 'audit-lead', text: 'Three findings: the deploy log prints the staging OAuth token' }),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Batch 1, the build logs: clean. No tokens, no keys, no base64 blobs.' },
    said('audit-lead', 'Build logs clean, as expected. Deploy next, that is where the raw output lands.'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Batch 2, the deploy logs: a hit.\n```\n00:14:02 deploy: Authorization: Bearer eyJhbGciOiJ9... (staging)\n```\nThree occurrences across two runs.' },
    said('audit-lead', 'Confirmed live: the staging token prints raw in the deploy log. Rotated on sight, the new one stays out of the output path.'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Batch 3, the smoke logs: an expired test key in an old run, plus a base64 password in a migration log from March.' },
    said('audit-lead', 'The key is dead but leaves the repo anyway. The migration log moves behind the sealed store.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Check the artifacts bucket too, the CI writes the raw output there.' },
    said('audit-lead', 'The grep covered it inside batch 3. Thirty days of artifacts, nothing new.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Anything older than 30 days we take as sealed, no archaeology before the release.' },
    said('audit-lead', 'Agreed. The 30-day cut goes into the report scope, cold storage stays untouched.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Draft the finding template before anything else, so the report writes itself.' },
    said('audit-lead', 'Template up:\n- the finding, one line\n- the file and its timestamp\n- what closed it: rotation or move'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Scan done: 4,120 files, three findings, all inside the deploy and smoke batches.' },
    said('audit-lead', 'Report drafting: one rotation, two closed by the sealed move. No false hits, $0.09 of scan time.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Check the pull request logs too, the CI echoes the diff there.' },
    said('audit-lead', 'The echo strips secrets by default, but two raw diff lines from February slipped in. Sealed window, noted for the report.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'What is the report shape for the release notes?' },
    said('audit-lead', 'One paragraph for the notes:\n- three findings, all closed\n- one rotation, two redactions\n- 30 days, 61 GB, 4,120 files covered'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Re-scan of the two fixed paths comes back clean.' },
    said('audit-lead', 'Loop closed: the token path and the migration log both pass the second sweep.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Cost check, where does the audit stand?' },
    said('audit-lead', 'Scans $0.09, my own passes $0.42. Under the $1 audit budget, no page needed.'),
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'One last pass: anything in the deploy config that prints more than it should?' },
    said('audit-lead', 'One flag: debug level is on in staging. Request ids, not secrets, but it drops to info before the release.'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: 'Config re-read after the change: the debug lines are gone from the new runs.' },
    { type: 'routed', from: 'arbiter', to: 'audit-lead', text: 'Any surprises in the smoke batch worth a second look?' },
    said('audit-lead', 'One: the old run prints a key split across two lines by a newline. The grep catches both halves, the report merges them into a single finding.'),
    said('audit-lead', 'Closed. Three findings and one config fix, everything verified twice.'),
    { type: 'routed', from: 'log-scanner', to: 'audit-lead', text: '[agent log-scanner finished, status idle]\nThree findings: the deploy log prints the staging OAuth token' },
    reported('log-scanner', 'Three findings: the deploy log prints the staging OAuth token', 0.09),
    usedContext('log-scanner'),
    note('audit-lead', ['log-scanner'], 'Redact the token before any log write, never print it raw'),
    finished('audit-lead', 'The leak is patched: the redaction is up for review.'),
    reported('audit-lead', 'The leak is patched: the redaction is up for review.', 0.42),
    usedContext('audit-lead'),
    said('arbiter', 'The audit is done: one leaked staging token, patched and rotated. $0.51 total.'),
    session('audit-lead'),
  ]);
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await page.evaluate(() => (window as any).select('audit-lead')); // the same call the Open log menu item makes
  await expectChatHistory(page); // the whole scan sits in the pane's history, the scrollbar's thumb shows
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the lead's chat carries COMPACT, no RESET (not the arbiter)
  const pane = page.locator('#log');
  await expect(pane).toContainText('Three findings: the deploy log prints the staging OAuth token');
  await expect(pane).toContainText('✎ board #'); // the board line
  await settled(page);
  await via(page);
  await centerCore(page);
  await page.screenshot({ path: join(dir!, 'agent.png') });
});

// agent-tools.png: the tool lines of an open log. Every call renders as `→ <name> <input>` and its wall
// time rides the same line as a muted label (the `dur` span a tool_done rewrites in place): the point of
// the shot, so the assertions pin every label before the capture. The lines sit behind the VIEW menu's
// "Tool calls" filter, off by default: the test ticks it the way a user does, before anything else.
test('agent-tools.png: the tool calls of an agent\'s log, every wall-time label on its line @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'Flaky checkout';
  await seedWs(page, name, [
    user('The checkout test went red twice this week, both times green on the retry. Find the cause.'),
    said('arbiter', 'On it. A digger reads the red runs and the fixture, the first pass fits in $0.20.'),
    spawned('test-digger', 'Find the cause of the flaky checkout test', { text: 'A retry race in the fixture, four red runs out of twenty' }),
    { type: 'routed', from: 'arbiter', to: 'test-digger', text: 'Start with the run history: every red checkout run this week, the failing assertion and the seed.' },
    said('test-digger', 'Reading the two red runs and their retries first.'),
    tool('test-digger', 'Read', { file_path: 'test/checkout/retry.test.js' }, 'toolu_read_1'),
    toolDone('test-digger', 'toolu_read_1', 1200),
    said('test-digger', 'Both failures sit at the same assertion: the retry counter reads zero after a slow first attempt.'),
    tool('test-digger', 'Bash', { command: 'node test/checkout/retry.test.js --repeat 20' }, 'toolu_bash_1'),
    toolDone('test-digger', 'toolu_bash_1', 28400),
    said('test-digger', 'Four of twenty runs red, always after a first attempt over two seconds: the counter resets while the timer is still live.'),
    tool('test-digger', 'Read', { file_path: 'src/checkout/retry.js' }, 'toolu_read_2'),
    toolDone('test-digger', 'toolu_read_2', 900),
    said('test-digger', 'Found it: the reset skips the running timer. The fix clears the timer first, one line plus a test.'),
    finished('test-digger', 'A retry race in the fixture, four red runs out of twenty'),
    reported('test-digger', 'A retry race in the fixture, four red runs out of twenty', 0.18),
    session('test-digger'),
  ]);
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, like agent.png
  await page.evaluate(() => (window as any).select('test-digger')); // the digger's own log, where its tool lines live
  // Tool calls sit behind the VIEW menu's "Tool calls" filter, off by default (public/js/views.js):
  // the shot shows the log of a user who turned them on, the way the docs' own line reads. The tick
  // lands in the per-agent view store, so the seeded scene keeps it.
  await page.locator('#pview').click();
  await page.locator('#viewMenu label').filter({ hasText: 'Tool calls' }).locator('input').check();
  await page.locator('#pview').click();
  const pane = page.locator('#log');
  await expect(pane.locator('.tool')).toHaveCount(3);
  await expect(pane.locator('.tool').nth(0)).toContainText('→ Read {"file_path":"test/checkout/retry.test.js"}');
  await expect(pane.locator('.tool').nth(1)).toContainText('→ Bash {"command":"node test/checkout/retry.test.js --repeat 20"}');
  await expect(pane.locator('.tool').nth(0).locator('.dur')).toHaveText(' · 1.2 s'); // the wall time of the read
  await expect(pane.locator('.tool').nth(1).locator('.dur')).toHaveText(' · 28.4 s'); // the long rerun
  await expect(pane.locator('.tool').nth(2).locator('.dur')).toHaveText(' · 0.9 s');
  // every tool line sits inside the pane's visible window, so the capture cannot crop the labels out.
  // One evaluate reads the pane and its lines together: a rebuild that swaps the log nodes between two
  // separate measurements would answer a stale pair, so the whole check rides one poll round.
  await expect.poll(async () => pane.evaluate((el) => {
    const box = el.getBoundingClientRect(), rows = [...el.querySelectorAll('.tool')].map((t) => t.getBoundingClientRect());
    return rows.length === 3 && rows.every((r) => r.y >= box.y - 1 && r.y + r.height <= box.y + box.height + 1);
  }), { timeout: 15_000 }).toBe(true);
  await settled(page);
  await via(page);
  await centerCore(page);
  await page.screenshot({ path: join(dir!, 'agent-tools.png') });
});

test('agent-menu.png: the right-click menu open right at the auth agent\'s node @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = 'Auth refactor';
  // The groundwork the refactor stands on: earlier questions, findings and baselines.
  await seedWs(page, name, [
    user('Before the refactor: why does the login take three round trips?'),
    said('arbiter', 'The session check runs on every hop, one trip per middleware layer, all three sequential.'),
    reported('arbiter', '', 0.04),
    user('What did the last incident review say about the login?'),
    said('arbiter', 'The review blamed the retry storm: the middleware retried expired tokens instead of failing fast.'),
    reported('arbiter', '', 0.12),
    user('Run the login benchmarks before we touch anything.'),
    said('arbiter', 'Baseline saved: 40 ms median, 310 ms at p99. The refactor has numbers to beat.'),
    reported('arbiter', '', 0.18),
    user('How large is the middleware today?'),
    said('arbiter', 'One file, 1,400 lines, the whole auth surface in one module. The split takes each piece under 400.'),
    reported('arbiter', '', 0.27),
    user('Summarize what breaks if the middleware splits.'),
    said('arbiter', 'Nothing in the public API changes:\n- the guards keep the route list\n- the providers own the token work\n- the session check moves to one place'),
    reported('arbiter', '', 0.33),
    user('The review on the split branch left notes.'),
    said('arbiter', 'Two nits: a guard imports the session store directly, and the refresh path has no revoke case. Both small.'),
    reported('arbiter', '', 0.41),
    user('Addressed?'),
    said('arbiter', 'Addressed, pushed. The store now goes through the provider and the revoke test covers the fresh token.'),
    reported('arbiter', '', 0.46),
    user('The reviewer re-requested a pass on the token conversion.'),
    said('arbiter', 'Fair: the old format converts on read, not on write. A comment now says so at the conversion site.'),
    reported('arbiter', '', 0.55),
    user('Does the split need a feature flag?'),
    said('arbiter', 'No: the split is internal and the public surface is identical. A flag would be dead weight.'),
    reported('arbiter', '', 0.62),
    user('Which branches touch the auth middleware right now?'),
    said('arbiter', 'Two: a session cache attempt from last month, stale and behind, and the fresh refactor branch.'),
    reported('arbiter', '', 0.69),
    user('Do the guards need new tests or do the old ones move?'),
    said('arbiter', 'The old ones move with the routes. The providers get new ones: rotation, refresh and the revocation list.'),
    reported('arbiter', '', 0.77),
    user('Where do the revocation lists live today?'),
    said('arbiter', 'In the session store, one list per region. The refactor reads them through the provider, never the store direct.'),
    reported('arbiter', '', 0.82),
    user('What must not regress when it merges?'),
    said('arbiter', 'Three things:\n- the token expiry test stays green\n- p99 stays under the 310 ms baseline\n- the route list changes nowhere'),
    reported('arbiter', '', 0.91),
    user('How did the rotation drill go last month?'),
    said('arbiter', 'Clean: keys rotated in 90 seconds, no failed logins. The drill notes stay pinned in this workspace.'),
    reported('arbiter', '', 0.97),
    user('What is the plan for the session cache idea?'),
    said('arbiter', 'It returns after the refactor: the provider hooks make it a one-line change instead of the old rewrite.'),
    reported('arbiter', '', 1.05),
    user('Who else reviewed the plan?'),
    said('arbiter', 'The counsel pass liked the split and flagged the migration order: guards first, providers second.'),
    reported('arbiter', '', 1.13),
    user('The login flow is a mess: refactor the auth middleware before the release.'),
    said('arbiter', 'On it. The refactor runs on its own branch.'),
    reported('arbiter', '', 1.19),
    spawned('auth-fix', 'Refactor the auth middleware', { text: 'The middleware is split into guards and providers, tests pass' }),
    finished('auth-fix', 'The middleware is split into guards and providers, tests pass'),
    reported('auth-fix', 'The middleware is split into guards and providers, tests pass', 0.12),
    usedContext('auth-fix'),
    session('arbiter'),
  ], { freshMs: 2 * 60_000 }); // a fresh scene: the finished agent sits on the ring, not behind the gray handle a half-hour idle self would hide behind
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await expectChatHistory(page); // the groundwork overflows the pane above the refactor story
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $1.190'); // the turn results: every turn of the chat ends in its done and cost line
  const node = page.locator('#nodes .node', { hasText: 'auth-fix' });
  await expect(node).toBeVisible();
  await settled(page); // the click needs real node coordinates: the core disc sits where an unsettled node may still be
  const b = await node.boundingBox();
  expect(b).toBeTruthy();
  await page.mouse.click(b!.x + b!.width / 2, b!.y + b!.height / 2, { button: 'right' }); // real coordinates, so the menu opens at the node
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Copy hash id', 'Model', 'Effort', 'Hide', 'Delete agent…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible(); // the node menu of an arbiter child that finished, no Open log (the plain click already selects)
  const m = await menu.boundingBox();
  expect(m).toBeTruthy();
  expect(Math.abs(m!.x - b!.x), 'the menu sits next to its node').toBeLessThan(b!.width + 120);
  await settled(page);
  // the right-click parks the pointer where the menu opens: on its first item, whose hover shows the
  // cyan inset stripe. Move away, and prove no item carries the hover style in the shot.
  await page.mouse.move(1, 1);
  expect(await menu.evaluate((m) => getComputedStyle(m.querySelector('button')!).boxShadow)).toBe('none');
  await via(page);
  await centerCore(page);
  await page.screenshot({ path: join(dir!, 'agent-menu.png') });
});

// The fold scene, both views of one big team: fold.png shows the two leads open, their helpers as
// bright moons on the ring and the ten idle keepers still behind the gray handle; fold-gray.png
// shows the gray second orbit, the handle opened to its last page and the whole keeper pool one
// ring further out, the folded +6 and +5 leads inside it. The helpers are fresh by the restore rule
// (a spawned-only seed restores as just-idle), so an open lead carries them on its bright inner
// arc; the keepers carry old status events, so they restore gray (25 minutes, safely past the
// 10-minute line for the whole run of the test).
test('fold.png + fold-gray.png: the leads open with their helpers, and the gray orbit of the ten idle keepers @docs', async ({ page }) => {
  await page.setViewportSize({ width: 2600, height: 1500 }); // both states sit one ring out (moons and gray orbit at the same radius), the wider frame keeps the glyphs readable at the fit scale
  const name = 'Big team';
  const old = Date.now() - 25 * 60_000, recent = Date.now() - 60_000;
  const kids = (parent: string, names: string[], task: string) => names.map((n, i) => spawned(n, `${task} (#${i + 1})`, { parent, at: old }));
  const KEEPERS = ['docs-sync', 'lint-runner', 'dep-hydrate', 'changelog-bot', 'seed-job', 'flake-triage', 'load-test', 'branch-sweep', 'schema-diff', 'tag-release'];
  const events: Ev[] = [
    // The planning that shaped the team, seeded first so the chat overflows above the fold story.
    user('The redesign is 40 screens, how do we split the work?'),
    said('arbiter', 'By surface: checkout, pricing, search, navigation, cart and footer. One agent per screen, a lead above them.'),
    reported('arbiter', '', 0.04),
    user('Who reviews all of it?'),
    said('arbiter', 'A review lead with five passes: copy, accessibility, international, performance and the smoke run.'),
    reported('arbiter', '', 0.12),
    user('What happens to the housekeeping that piles up around a push like this?'),
    said('arbiter', 'Ten keepers: docs, lint, dependencies, changelog, seeds, flakes, load, branches, schema and tags. They fold away when idle.'),
    reported('arbiter', '', 0.19),
    user('How has the redesign run so far?'),
    said('arbiter', 'Six screens merged since Monday, review passes clear. $1.84 for the whole effort so far.'),
    reported('arbiter', '', 0.27),
    user('Any blockers I should know about?'),
    said('arbiter', 'The pricing page waits on the new tier table. Everything else moves on its own schedule.'),
    reported('arbiter', '', 0.33),
    user('Give the team the style tokens before anyone starts.'),
    said('arbiter', 'Tokens pinned in the notes:\n- the 8px spacing grid\n- the type scale, five steps\n- the two brand colors, no ad-hoc shades'),
    reported('arbiter', '', 0.42),
    user('Open both leads on the map, I want to see the helpers, not count badges.'),
    said('arbiter', 'Both fans open: six redesign helpers and five review passes as moons on the ring. The ten idle keepers stay behind the gray handle at my rim, one click brings them out.'),
    reported('arbiter', '', 0.48),
    user('What did the first review pass flag?'),
    said('arbiter', 'Contrast on the footer links and one hard-coded string in the cart. Both fixed the same day, $0.22 of review time.'),
    reported('arbiter', '', 0.57),
    user('The second pass left nits on the pricing screen.'),
    said('arbiter', 'Three: tier card spacing, a missing focus ring on the toggle, and a string not marked for translation. Addressed, the re-run is green.'),
    reported('arbiter', '', 0.63),
    user('Anything re-requested?'),
    said('arbiter', 'One: the reviewer wants the focus ring on every toggle, not just the first. On it.'),
    reported('arbiter', '', 0.72),
    user('Do the screens share any components?'),
    said('arbiter', 'The tier card and the empty state. Both live in the shared kit, the screens only compose them.'),
    reported('arbiter', '', 0.78),
    user('What sits in the review queue right now?'),
    said('arbiter', 'Five passes staged, two a day. Nothing waits longer than a day behind the lead.'),
    reported('arbiter', '', 0.87),
    user('Any budget concerns at this pace?'),
    said('arbiter', 'At $1.84 for six screens the full set lands under $12. Inside the budget, nothing needs a page.'),
    reported('arbiter', '', 0.93),
    user('What does the keeper fold look like on a quiet day?'),
    said('arbiter', 'Ten names under my disc, all idle:\n- docs, lint, dependencies, changelog\n- seeds, flakes, load, branches\n- schema and tags, the last two\nOne number, zero noise.'),
    reported('arbiter', '', 1.02),
    user('Split the redesign and the review work across a team, keep the map readable.'),
    said('arbiter', 'On it. The leads fold their teams, I fold my idle crowd.'),
    reported('arbiter', '', 1.08),
    user('And the helpers themselves, do they idle together?'),
    said('arbiter', 'Mostly yes: the six screen agents finish within an hour of each other, the review passes trail by a day. Whoever goes idle first waits inside its lead, gray only after ten quiet minutes.'),
    reported('arbiter', '', 1.10),
    user('Walk me through the evening wind-down.'),
    said('arbiter', 'The helpers finish, the leads fold back into their badges, and the keepers settle behind the gray handle:\n- the redesign helpers idle by nine\n- the review passes close their queue\n- the keepers go gray half an hour later\nThe map keeps the two leads and the counts.'),
    reported('arbiter', '', 1.12),
    spawned('frontend', 'Lead the website redesign', { lead: true, text: 'The redesign tasks are done', at: recent }),
    ...kids('frontend', ['checkout-flow', 'pricing-page', 'search-box', 'nav-refresh', 'cart-panel', 'footer-swap'], 'Redesign the website'),
    spawned('reviewer', 'Lead the code review', { lead: true, text: 'The review queue is clear', at: recent }),
    ...kids('reviewer', ['copy-review', 'a11y-pass', 'i18n-scan', 'perf-run', 'e2e-smoke'], 'Review the pull request'),
    ...KEEPERS.flatMap((n) => [spawned(n, 'Housekeeping', { at: old }),
      // The state batch (not the old log replay) carries an agent's idle age, and it reads it from the
      // log's status events: a spawned-only seed restores as just-idle, so the keepers never reach the
      // gray pool. A status event renders no chat line, so the scene's story is untouched.
      { type: 'status', agentId: n, status: 'idle', at: old } as Ev]),
    said('arbiter', 'The map carries the team now: the leads hold their helpers, the gray handle holds the idle crowd, and every count opens with one click.'),
    reported('arbiter', '', 1.17),
    session('arbiter'),
  ];
  await seedWs(page, name, events);
  await open(page, name);
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  await expectChatHistory(page); // the planning overflows the pane above the fold story
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText('■ done · $1.170'); // the turn results: every turn of the chat ends in its done and cost line
  const lead = (id: string) => page.locator('#nodes .node', { hasText: id });
  // the seeded view: both leads folded over their helpers, the keepers behind the gray handle
  await expect(lead('frontend').locator('.badge:not(.gray)')).toHaveText('+6');
  await expect(lead('reviewer').locator('.badge:not(.gray)')).toHaveText('+5');
  // Idle over 10 minutes puts the ten keepers in the gray pool: the gray handle at the core's rim
  // counts them, and the core's own badge draws its collapse dash.
  await expect(page.locator('#coreGray')).toHaveText('+10');
  await expect(page.locator('#coreBadge')).toHaveText('−');
  // fold.png: one press on each lead's badge opens the fan, the helpers come out as bright moons
  await lead('frontend').locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  await lead('reviewer').locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  // the map cuts a node's name at 12 glyphs (nodes.js short), so the 13-char helper matches by its
  // rendered cut, the ellipsis included in the g's text
  for (const n of ['checkout-flo', 'pricing-page', 'search-box', 'nav-refresh', 'cart-panel', 'footer-swap', 'copy-review', 'a11y-pass', 'i18n-scan', 'perf-run', 'e2e-smoke']) {
    const moon = page.locator('#nodes .node', { hasText: n });
    await expect(moon).toHaveClass(/^(?!.*folded)(?!.*gray)/); // a fresh idle helper: a bright moon of its lead
  }
  await expect(lead('frontend').locator('.badge:not(.gray)')).toHaveText('−'); // the open fan's own badge offers the fold back
  await expect(lead('frontend').locator('.badge.gray:not(.more)')).toBeHidden(); // no gray pool under an all-fresh lead
  await expect(page.locator('#nodes .node:not(.folded)')).toHaveCount(13); // the two leads and their eleven moons
  await expect(page.locator('#coreGray')).toHaveText('+10'); // the keepers stay behind the handle
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // nothing gray is open
  await settled(page);
  await via(page);
  await centerCore(page);
  // the readability gate of the two-ring scene: the fit must keep the 12px map labels at 10px and
  // up (the svg is the map's own share of the frame beside the chat pane, and the frame is wide
  // enough that the fit's scale stays near one)
  const fitScale = () => page.evaluate(() => { const svg = document.getElementById('view')!; return svg.getBoundingClientRect().width / Number.parseFloat(svg.getAttribute('viewBox')!.split(' ')[2]); });
  expect(await fitScale()).toBeGreaterThanOrEqual(0.8);
  await page.screenshot({ path: join(dir!, 'fold.png') });
  // fold-gray.png: fold the leads back, then open the gray handle to its last page. The whole
  // second orbit of idle keepers sits one ring further out, the dotted trail threading them to the
  // handle, the folded +6 and +5 leads on the ring inside.
  await lead('frontend').locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  await lead('reviewer').locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  await expect(lead('frontend').locator('.badge:not(.gray)')).toHaveText('+6');
  await expect(lead('reviewer').locator('.badge:not(.gray)')).toHaveText('+5');
  await page.locator('#coreGray').dispatchEvent('click'); // the parked +10 reveals the newest three
  await expect(page.locator('#coreGrayMore')).toHaveText('+7'); // the remainder at the arc's end, with the seven still hidden
  for (let i = 0; i < 3; i++) await page.locator('#coreGrayMore').dispatchEvent('click'); // three more pages, the last carries the tenth keeper
  for (const n of KEEPERS.map((k) => k.slice(0, 12))) { // the map's 12-glyph name cut (nodes.js short): a 13-char keeper matches by its rendered prefix
    const gray = page.locator('#nodes .node', { hasText: n });
    await expect(gray).toHaveClass(/^(?!.*folded).*gray$/); // every keeper sits on the open gray orbit
    await expect(gray.locator('.sub')).toHaveText(/^2[56]m$/); // the gray label trades the model line for the age; the status word sits on its own line
    await expect(gray.locator('.st')).toHaveText('idle');
  }
  await expect(page.locator('#coreGray')).toHaveText('−'); // the open pool's close affordance parked on the core's rim
  await expect(page.locator('#coreGrayMore')).toBeHidden(); // nothing remains: the remainder is gone
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the fresh idle leads stay hideable, the cyan minus keeps its post
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', / A /); // the trail threads the orbit to the handle
  await expect(page.locator('#nodes .node:not(.folded)')).toHaveCount(12); // the folded leads and the ten keepers
  await page.locator('#view').dispatchEvent('dblclick'); // the product's own reset: the auto-fit refits the taller scene after the parked view
  await settled(page);
  await via(page);
  await centerCore(page);
  expect(await fitScale()).toBeGreaterThanOrEqual(0.8); // the gray orbit sits at the same radius, the same gate holds
  // settled only proves the transforms hold still across two frames, which under load passes while a
  // transition is stalled mid-flight (starved rAFs read the same paused transform twice) and the shot
  // catches the keepers short of their orbit. Poll arrival instead: every visible node's computed
  // transform must equal the target layout() wrote into style.transform, so the pool png can only
  // come out on the finished orbit.
  await expect.poll(() => page.evaluate(() =>
    [...document.querySelectorAll<SVGElement>('#nodes .node:not(.folded)')].every((n) => {
      const nums = (s: string) => [...s.matchAll(/-?[\d.]+(?:e-?\d+)?/g)].map(Number);
      const c = nums(getComputedStyle(n).transform), t = nums(n.style.transform);
      if (!t.length) return true;
      const [cx, cy] = c.length >= 6 ? [c[4], c[5]] : [c[0] ?? NaN, c[1] ?? NaN];
      return Math.abs(cx - t[0]) < 0.05 && Math.abs(cy - t[1]) < 0.05;
    })
  ), { timeout: 30_000 }).toBe(true);
  await page.screenshot({ path: join(dir!, 'fold-gray.png') });
});

// watch-desk.png: the Bugport watch desk of the showcase story (docs/SHOWCASE.md). The walked lane at its
// mid-run hour, its panel and the three crons of the watch grown in the dock, the three pins of the
// daily asks on the orbit (Status, Freeze check, Digest), and the chat carrying the autoscale's
// breathing episode - the exact lines the product posts, each hold and shrink with its collector
// provenance (pipeline-wiring's announce format) - closed by the Status pin's turn. USAGE.md's
// caption stays true: three pins on the orbit, the Status pin's prompt and its answer in the chat.
test("watch-desk.png: three pins of the watch on the orbit, the Status pin's turn answered in the chat @docs", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const PID = WALKED.pipeline;
  // the batch source of the watch desk: the five live harness runs the watch rows read, one batch for
  // all. Its own folder name: the app spec runs first of the docs family, and a shared server would
  // carry this folder into the later specs' own shots (the Runners dialog counts its rows), so the
  // desk names its source alone and removes the folder once its picture is taken.
  const src = fakeRunnerSource({ label: 'Harness runs', description: 'Every due harness run of the Bugport lanes, one row per run, polled in one batch.', pollS: 5, batch: true, batchPollS: 5, args: ['{ids}'] }, undefined, 'harness-watch');
  await src.approve(page);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const RUN = (ref: string, n: number, step: string, done: number, min: number, cost: number, pod: string) =>
    src.set(ref, { state: 'running', label: TICKETS[n - 1].title, step, progress: { done, total: REPO_OF[n].tests }, startedAt: ago(min), costUsd: cost, link: `https://bugport.test/runs/${ref}`, fields: { runner: pod, region: pod.split('-')[0] } });
  RUN('pb-9041', 215, 'patch', 14, 52, 0.34, 'west-3');
  RUN('pb-9042', 216, 'verify', 26, 47, 0.29, 'east-1');
  RUN('pb-9043', 217, 'patch', 9, 41, 0.36, 'east-4');
  RUN('pb-9044', 218, 'setup', 2, 12, 0.08, 'west-2');
  RUN('pb-9045', 214, 'patch', 11, 34, 0.41, 'east-2'); // the healed rerun of instance 214
  // The breathing episode, the product's own words (src/pipeline/pipeline-wiring.ts): a grow posts the
  // bare move, a hold names its collector provenance, a shrink ends with the move; each transition posts
  // its own line, and the matching pipeline_pool events carry the reasons. The pool grew on the first
  // tick, held all day on the cluster's row, stepped to 4 through the cluster reload, and grew back.
  const auto = (text: string): Ev => ({ type: 'text', agentId: 'arbiter', notice: true, pipe: true, pn: true, text });
  const HOLD = 'collector inference-health row "action" says hold', SHRINK = 'collector inference-health row "action" says shrink';
  const poolAt = (min: number, o: object) => ({ type: 'pipeline_pool', pid: PID, at: Date.now() - min * 60_000, source: 'auto', ...o });
  const name = 'Bugport watch';
  const ws = await seedWs(page, name, [
    user('The matrix is frozen at eight lanes. Start the walked one, Meridian 4.2 on Loom, and keep me out of it unless money is involved.'),
    said('arbiter', 'Lane launched: one full pass over the 500 frozen instances, submit, wait and grade, pool of 4 with autoscale 4 to 12 on the pod and cluster action rows, ceiling $240. The watch is mine, you read the digest.'),
    reported('arbiter', '', 0.01),
    auto(`autoscale grows the pool of ${PID}: 4 -> 5`), // the first tick, both action rows said grow
    auto(`autoscale holds the pool of ${PID}: ${HOLD}`), // the cluster binds from the second tick on
    user('The pods have room for nine more. Why does the pool sit at five?'),
    said('arbiter', 'The cluster is the binding side: its KV share leaves room for zero more runs at this width, so its action row says hold. The autoscale reads the worst of the two rows, and five is the widest the lane honestly runs.'),
    reported('arbiter', '', 0.03),
    user('Why is the queue chip at 282?'),
    said('arbiter', 'The pool holds five at a time and the shuffle spreads the five repos across every stretch, so the queue drains at about eleven minutes an instance. At this pace the pass closes before the evening digest.'),
    reported('arbiter', '', 0.06),
    user('Did the freeze check pass this morning?'),
    said('arbiter', 'It did: every due instance id matched the frozen list, no drift. The check rides the afternoon batch again, the digest carries its line.'),
    reported('arbiter', '', 0.10),
    user('The tracker board fell behind on graded rows. Did we lose grades?'),
    said('arbiter', 'No: the board sync is behind, the grades are safe on the lane\'s own ledger. The board collector says so in red, the digest names the counts, and the sync heals on its own.'),
    reported('arbiter', '', 0.15),
    user('What reaches me, under the rule book?'),
    said('arbiter', 'Money class only: a rate limit, a quota, an expired key. The oom class heals itself, the reload class reruns, and nothing else wakes you.'),
    reported('arbiter', '', 0.21),
    user('An oom took a harness pod around noon. What happened?'),
    said('arbiter', 'The pod died mid-patch, the grade named the class, the heal rule reran the instance into submit and the rerun took the freed slot. Nobody was asked; the healed badge tells it on the board.'),
    reported('arbiter', '', 0.28),
    user('And the cluster reload that lost a run?'),
    said('arbiter', 'The pool breathed exactly once: the cluster said shrink through the reload, the pool stepped to 4 for ten minutes, then grew back when the queue refilled. The lines sit below, each with its reason.'),
    reported('arbiter', '', 0.36),
    auto(`autoscale shrinks the pool of ${PID}: ${SHRINK}, 5 -> 4`),
    auto(`autoscale holds the pool of ${PID}: ${HOLD}`),
    auto(`autoscale grows the pool of ${PID}: 4 -> 5`),
    user('Status of the lane please.'), // the Status pin's turn: the prompt the pin sends
    said('arbiter', 'Mid-run hour: 213 of the 500 graded, five harness runs live, the pool back at 5 under the cluster hold, spend on pace under the ceiling. Nothing waits on you.'),
    reported('arbiter', '', 0.45),
    session('arbiter'),
    ...laneMidRunEvents(false, 'harness-watch'), // the compact lane: no check columns, its own watch source
    poolAt(38, { pool: 4, reason: SHRINK }),
    poolAt(33, { pool: 4, reason: HOLD }),
    poolAt(28, { pool: 5 }), // the grow event carries no reason, the way the product writes it
  ]);
  const add = (label: string, text: string, side: string) => post(page, '/api/pins/add', { ws, label, text, side });
  for (const [label, text, side] of [
    ['Status', 'Status of the lane please.', 'right'],
    ['Freeze check', 'Run the freeze check: every due instance id against the frozen list, report any drift.', 'right'],
    ['Digest', 'Send the morning digest: pass rate so far, spend against the ceiling, the pod and cluster verdicts.', 'left'],
  ] as const) expect((await add(label, text, side)).ok()).toBe(true);
  for (const [cron, prompt, description, recurring] of CRONS) expect((await post(page, '/api/crons', { ws, cron, prompt, description, ...(recurring ? {} : { recurring: false }) })).ok()).toBe(true);
  await open(page, name);
  // the column order the user's own machine keeps: the instance id first, the title second
  await page.evaluate(([k, o]) => localStorage.setItem(k, o), [`jarvis.colorder.${ws}.pipeline:${PID}`, JSON.stringify(PIPE_COLS)]);
  // the chat pane the way a widescreen desk keeps it, BEFORE the panel asserts read it: the dock lives
  // inside the pane column, so at the pane's stepped default the lane panel sits in the narrow layout
  // and hides the very cells the asserts pin (the healed badge, the run chips)
  await wideChat(page); await expectChatWide(page); // the chat pane at 45% of the frame, the wide desk's own share
  // the lane's panel: the mid-run chips, the pool under AUTO, the five watched rows, the healed badge
  const rows = block(page, PID);
  await expect(rows.locator('li.pi')).toHaveCount(5, { timeout: 30_000 });
  await expect(rows.locator('.pn-sum .chip')).toHaveText(['5 running', '282 queued', '213 done', '500 total']);
  await expect(rows.locator('.pn-step-n')).toHaveValue('5');
  await expect(rows.locator('.pn-auto')).toHaveText('AUTO');
  const healed = line(page, PID, inst(214));
  await expect(healed.locator('.prt')).toHaveText('healed 1');
  await expect(healed.locator('.pwho')).toContainText('pb-9045', { timeout: 30_000 }); // the watch row reads the batch source
  // the crons of the watch: the three timers, every description in its own cell
  const crons = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(crons.locator('li.cr')).toHaveCount(3);
  const cronOf = (sched: string) => crons.locator('li.cr', { hasText: sched }); // the rows sort by next fire, a clock-dependent order: assert per schedule
  await expect(cronOf('*/15 * * * *').locator('.cr-description')).toHaveText('The lane heartbeat');
  // the watch panels grown to their content BEFORE the history assert reads the pane: the grown dock is
  // what leaves the log window narrow enough for the watch talk to overflow it by the 300px the assert
  // wants, and the log re-pins its bottom the way the product's resize handler does for a parked view
  await growZones(page, ws, [`pipeline:${PID}`, 'crons']);
  await page.evaluate(() => { const l = document.getElementById('log')!; l.scrollTop = l.scrollHeight; });
  await expectChatHistory(page); // the watch talk overflows the pane above the pin turn
  await expect(page.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
  await expect(page.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
  await expect(page.locator('#log')).toContainText(`autoscale shrinks the pool of ${PID}: ${SHRINK}, 5 -> 4`); // the breathing episode, provenance and all
  await expect(page.locator('#log')).toContainText(`autoscale holds the pool of ${PID}: ${HOLD}`);
  await expect(page.locator('#log')).toContainText(`autoscale grows the pool of ${PID}: 4 -> 5`);
  await expect(page.locator('#log')).toContainText('Status of the lane please.'); // the prompt the Status pin sends
  await expect(page.locator('#log')).toContainText('213 of the 500 graded'); // and its answer, the last turn of the chat
  await expect(page.locator('#log')).toContainText('■ done · $0.450'); // the closing turn's cost, the session's running total
  await expect(page.locator('#pmeta')).toContainText('$0.45 / $50'); // the open session's running total against the ceiling (a one-agent desk shows no Σ)
  const tags = page.locator('#orbit .sat:not(.add)');
  await expect(tags).toHaveCount(3);
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(0); // the faint no-pins arc is gone
  await settled(page);
  await via(page);
  await centerCore(page);
  await page.screenshot({ path: join(dir!, 'watch-desk.png') });
  // the family server keeps its registry clean for the later specs: the desk's own watch source leaves
  // with its workspace (the archive stops the polls first, so no refused poll logs a console error)
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
  rmSync(src.dir, { recursive: true, force: true });
});

// The self-check of the family: every png of this spec exists and is non-trivially sized.
const SHOTS = ['hero.png', 'agent.png', 'agent-tools.png', 'agent-menu.png', 'fold.png', 'fold-gray.png', 'watch-desk.png'];
test.afterAll(() => {
  if (!dir) return;
  for (const s of SHOTS) {
    const size = statSync(join(dir, s)).size; // a missing png fails the run here
    expect(size, `${s} is only ${size} bytes`).toBeGreaterThan(2048);
    console.log(`${s} -> ${join(dir, s)} (${size} bytes)`);
  }
});
