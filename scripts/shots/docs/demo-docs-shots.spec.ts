// The animated docs picture docs/screenshots/demo.webp (README.md): "Jarvis splits a goal into tasks, hires
// agents and a lead with its own helpers, and asks for approval when needed". The video opens on a populated
// workspace mid-story (seeded through scene.ts: the hired team already around the core, the dig and the plan
// in the chat - never a fake-SDK script on screen, and never the ending), then the beats close it live: the
// user's ship request lands as the user's own line and the seeded session's reply queue answers with the
// summary, the helper's dbt build asks for Bash, the approval card appears, ALLOW is clicked, the lead reports
// the green build and that report wakes the session into the relay turn that ships the story. The recording
// starts at the settled workspace: the boot frames the page load leaves in the video are trimmed off, and the
// webp is built only after the recording closed, so the whole beat reaches the file. ffmpeg assembles the
// looping webp; without it the test skips. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4745 npm run shots:docs
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, post, tmp } from '../../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME } from '../../../playwright.config.ts';
import { ffmpeg, animate } from './animate.ts';
import { seedWs, spawned, user, said, finished, reported, session, sessionIdOf, seedDocsGateway, settled, wideChat, expectChatWide, centerCore } from './scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4745 npm run shots:docs');
if (dir) { mkdirSync(dir!, { recursive: true }); seedDocsGateway(DATA_HOME, CONFIG_HOME); } // the video runs on the generic gateway: no frame shows the built-in login

test('demo.webp: the hired team, the request, the approval @docs', async ({ page, browser }) => {
  const ff = ffmpeg();
  test.skip(!ff, 'ffmpeg not found: the webp is not retaken; install ffmpeg to regenerate it');
  test.setTimeout(180_000);
  const name = 'Payments model';
  // One tight story, the way a person lived it, and the seed stops before the ending: the dig, the plan
  // that hires the team - no summary, no ship request, both are the video's own beats. The user's plain
  // request lands live and the seeded session answers from its reply queue with the summary (63334 input
  // tokens = $0.190002 of fresh spend on the priced model, the seeded $0.14 cumulative taken to the
  // reply's $0.330 done line), the helper's dbt build asks for Bash, ALLOW runs it, the lead reports the
  // green build, and that report wakes the same session into one more relay turn ($0.03 more, the $0.360
  // done line the story ends on). Every cost reconciles: the seeded done lines are Jarvis's running
  // totals ($0.110 the dig, $0.140 after the plan), and the header's workspace total is the sum the
  // surfaces show: $0.14 Jarvis + $0.07 searcher + $0.19 lead + $0.02 helper - $0.42 while the request
  // waits, $0.64 once the relay ships it.
  const ws = await seedWs(page, name, [
    user('The payments model failed the nightly run: find the cause.'),
    said('arbiter', 'On it. The dig came back with the receipt:\n```\nColumnNotFound: ledger_ref not in payments_daily\n  at reconcile(model.py:214)\n```\nThe model reads a column the March migration dropped. Fresh data hits it, the stale snapshot runs clean.'),
    reported('arbiter', '', 0.11),
    user('What does the fix need?'),
    said('arbiter', 'A backfill of the dropped column over the last 30 days, then a dbt build against staging before the push. I put a searcher on the trace and a lead with a helper on the backfill.'),
    reported('arbiter', '', 0.14),
    spawned('searcher', 'Trace the failing payments model', { text: 'Found it: the model reads the column that the migration dropped' }),
    finished('searcher', 'Found it: the model reads the column that the March migration dropped. Fresh data hits it, the stale snapshot does not.'),
    reported('searcher', 'Found it: the model reads the column that the migration dropped', 0.07),
    spawned('data-lead', 'Confirm the fix for the payments model', { lead: true, text: 'The helper confirmed it: the backfill covers the dropped column' }),
    spawned('ledger-check', 'Check the backfill of the dropped column', { parent: 'data-lead', text: 'The backfill covers 100% of the payments rows' }),
    { type: 'routed', from: 'ledger-check', to: 'data-lead', text: '[agent ledger-check finished, status idle]\nThe backfill covers 100% of the payments rows' },
    reported('ledger-check', 'The backfill covers 100% of the payments rows', 0.02),
    finished('data-lead', 'The helper confirmed it: the backfill covers the dropped column'),
    reported('data-lead', 'The helper confirmed it: the backfill covers the dropped column', 0.19),
    session('arbiter'), session('data-lead'), session('ledger-check'),
  ], { freshMs: 2 * 60_000 }); // today's story: nothing sits near the gray pool, the map keeps its bright nodes
  // The session's own answers to its two silent turns, in order (fake-sdk-reply-<id>, the fake's own
  // per-session file pattern, e2e/fake-sdk.ts): the ship request and the lead's report are plain user
  // words, no script line the fake SDK could run, so the queue answers both. Block one is the summary:
  // 63334 input tokens on the $3/Mtok model = $0.190002, the cents that take the seeded $0.14 cumulative
  // to the $0.330 done line. Block two is the ship: 10k tokens = $0.03, the $0.360 the story ends on.
  writeFileSync(join(DATA_HOME, `fake-sdk-reply-${sessionIdOf('arbiter')}`), [
    '63334 0 0',
    'The trace is confirmed and the backfill is written: the dig cost $0.11, the confirm $0.19. On it: the lead has the helper running the dbt build against staging, the changelog entry is drafted.',
    '---',
    '10000 0 0',
    'Shipped: the nightly now runs green on fresh data, the fix is out with the 0.4.2 changelog entry.',
  ].join('\n'));
  // The tab strip tells one server's story, not the gallery run's: the earlier specs' workspaces go
  // first, then a small deliberate set stays in the bar.
  for (const w of (await (await page.request.get('/api/workspaces')).json()).workspaces) if (w.id !== ws) await post(page, '/api/workspaces/archive', { ws: w.id });
  await createWs(page, 'Nightly CI');
  await createWs(page, 'Release notes');
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, recordVideo: { dir: tmp('docdemo'), size: { width: 1600, height: 900 } } });
  const t0 = Date.now(); // the recording starts with the context: the boot frames before `settled` are trimmed
  const vpage = await ctx.newPage(); // the recorded page; the fixture page only posts
  const video = vpage.video()!;
  let settledAt = 0; // everything before this ran with the workspace already loaded
  // The camera gate of every beat phase: the core parked on the middle of the map's strip (the view is
  // the space left of the chat pane), and every node with its whole caption (the node rect covers the
  // name, sub and act rows) inside the canvas. Round 2 lost this mid-beat: nothing held userView, so
  // the auto-fit owned the view, and the fan's auto-fold (the helper's idle settles, fold.js re-folds)
  // shrank the content box and re-zoomed the map around it, pushing ledger-check off screen. centerCore
  // parks the view first; each phase re-anchors and re-asserts it anyway. Phase three runs while the
  // fan may already have folded the helper back into its lead (the product's own next beat, the
  // reopen click below undoes it), so it gates on the two nodes that stay.
  const cameraHolds = (minNodes = 3) => expect.poll(() => vpage.evaluate((min) => {
    const v = document.getElementById('view')!.getBoundingClientRect();
    const c = document.getElementById('core')!.getBoundingClientRect();
    const nodes = [...document.querySelectorAll('#nodes .node:not(.folded), #nodes .node:not(.folded) > .badge')].map((n) => n.getBoundingClientRect());
    return Math.abs(c.left + c.width / 2 - (v.left + v.width / 2)) < 2
      && nodes.length >= min && nodes.every((r) => r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom);
  }, minNodes), { timeout: 15_000 }).toBe(true);
  // The caption gate of every phase (round 3's and round 4's vision findings): each visible node's sub
  // and act lines sit whole inside the canvas, clear of the core's own ink - the selection reticle
  // (r 118, dashed: a selected core wears it through the whole video), the animated arcs (r 96, 80,
  // 64), the disc (r 44) and the gray badge at (90,-90) - and, since round 4, clear of every OTHER
  // node's ink too: its ring, its badge and its own caption lines, with a 2px margin (the round-4
  // finding was a sibling hit: the lead's captions ran under the ledger-check's ring). The pack is
  // placed for it (the reticle is the widest reach: a caption band under |y| < 118 must start past
  // its arc); the gate holds the layout to it in screen space, at whatever scale the view sits.
  const captionsClear = () => expect.poll(() => vpage.evaluate(() => {
    const svg = document.getElementById('view')!;
    const v = svg.getBoundingClientRect();
    const ctm = (svg as unknown as SVGSVGElement).getScreenCTM()!;
    const o = new DOMPoint(0, 0).matrixTransform(ctm); // the core's center on screen
    const k = ctm.a; // world units to screen px at the current zoom
    const badge = document.getElementById('coreBadge')!.getBoundingClientRect();
    const near = (r: DOMRect, cx: number, cy: number, rad: number) => { // the ink circle overlaps the caption's box
      const dx = Math.max(r.left - cx, 0, cx - r.right), dy = Math.max(r.top - cy, 0, cy - r.bottom);
      return Math.hypot(dx, dy) < rad + 2;
    };
    const meet = (a: DOMRect, b: DOMRect) => a.left < b.right + 2 && a.right > b.left - 2 && a.top < b.bottom + 2 && a.bottom > b.top - 2; // two rects clear of each other only past a 2px margin
    const nodes = [...document.querySelectorAll('#nodes .node:not(.folded)')];
    const capsOf = (n: Element) => [...n.querySelectorAll('.sub, .act')].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 4); // an idle node's empty act line claims no room
    const caps = nodes.flatMap((n) => capsOf(n).map((r) => ({ n, r })));
    return caps.length >= 3 && caps.every(({ r }) => r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom
      && ![44, 64, 80, 96, 118].some((rad) => near(r, o.x, o.y, rad * k))
      && !meet(r, badge))
      && caps.every(({ n, r }) => !nodes.filter((m) => m !== n)
        .flatMap((m) => [...m.querySelectorAll('.ring, .badge, .sub, .act')].map((e) => e.getBoundingClientRect()))
        .some((s) => s.width > 0 && meet(r, s))); // a hidden badge (folded, gray) renders a width-0 rect: it claims no room
  }), { timeout: 15_000 }).toBe(true);
  try {
    await vpage.goto('/');
    // The map the way its user arranged it: dragged nodes (the positions a grip drag persists) packed
    // close around the core, so the auto-fit zooms in and the node labels read at video size. The pack
    // crowns the core - the searcher on the left, the lead on the right, the helper at the apex - a
    // symmetric fan around Jarvis, and it keeps the whole lower left free: that is where the approval
    // card lands, and no node or caption of the team sits under it while the question is on screen.
    // Every caption band clears the core's own ink (the selection reticle r 118, the arcs r 96/80/64,
    // the disc r 44) and the gray badge at (90,-90): the searcher and the lead sit at y -160, their
    // caption lines inside |y| < 118 start right of the reticle's arc, and the helper at the apex
    // (y -290) rides above the arc entirely - so no dashed circle runs through a label in any frame.
    // No caption runs under a sibling's ring or badge either (round 4's vision finding: the lead's
    // captions ran under the ledger-check's ring) - the captionsClear gate below holds the pack to it,
    // the layout is never left to its drift.
    await vpage.evaluate(({ k, pos }) => localStorage.setItem(k, JSON.stringify(pos)), { k: `jarvis.positions.${ws}`, pos: {
      searcher: { x: -250, y: -160 },
      'data-lead': { x: 250, y: -160 },
      'ledger-check': { x: 0, y: -290 },
    } }); // the crown: the helper at the apex, its lead and the searcher at the sides, the lower left free for the card
    await vpage.locator('#tabs button', { hasText: name }).click();
    await vpage.waitForFunction('es.readyState === 1 && !replaying');
    await wideChat(vpage); await expectChatWide(vpage); // the chat pane at 45% of the frame, the wide desk's own share
    await expect(vpage.locator('#pcompact')).toBeVisible(); // the session seed: the chat's action bar carries COMPACT
    await expect(vpage.locator('#preset')).toBeVisible(); // and RESET, the arbiter's own
    await expect(vpage.locator('#log')).toContainText('■ done · $0.140'); // the plan closed the seeded story: the seed stops before the summary, the $0.14 the header starts from
    await expect(vpage.locator('#log')).toContainText('■ done · $0.110'); // the dig's own line, the $0.11 the live summary later quotes
    await expect(vpage.locator('#log')).toContainText('at reconcile(model.py:214)'); // the trace in frame
    // The lead's helper shows as its own node: a folded team is expanded through the product's own badge.
    const helper = vpage.locator('#nodes .node', { hasText: 'ledger-check' });
    if (!(await helper.isVisible())) {
      await settled(vpage); // the nodes park first: the badge of an in-flight node is not clickable
      await vpage.locator('#nodes .node', { hasText: 'data-lead' }).locator('.badge:not(.gray)').click({ force: true }); // the map keeps its slow drifts: the fold toggle needs no stable target
    }
    await expect(helper).toBeVisible();
    for (const id of ['searcher', 'data-lead']) await expect(vpage.locator('#nodes .node', { hasText: id })).toBeVisible();
    // The trace of the dig reads whole in the opening frames: the seeded tail sits at the bottom of the
    // log, every line of the stack trace inside the pane (the live beats of the story push it up the
    // log, the early frames are where the video holds it).
    await expect.poll(() => vpage.evaluate(() => {
      const log = document.getElementById('log')!;
      const tr = [...log.children].find((ch) => (ch.textContent ?? '').includes('at reconcile(model.py:214)'));
      if (!tr) return false;
      const r = tr.getBoundingClientRect(), lr = log.getBoundingClientRect();
      return r.top >= lr.top && r.bottom <= lr.bottom;
    })).toBe(true);
    // The chat header carries the story's figures at its start: the model label, the effort, the
    // arbiter's own $0.14 and the workspace total of the pending story (the seeded $0.14 plus the
    // team's $0.28 = $0.42), and the whole line renders with room to spare at the 45% pane - the two
    // live relay turns are what later grow the line past its box (their context record, round 3's
    // vision finding); the end-state probe below measures that. The gate measures the text's own
    // width through a Range: an ellipsized line never grows scrollWidth, so a width assert there
    // would pass vacuously, while this one fails the day the row stops fitting.
    await expect(vpage.locator('#pmeta')).toContainText('claude-sonnet-5-6'); // the arbiter runs on the login at its default model: the header shows the id
    await expect(vpage.locator('#pmeta')).toContainText('Σ $0.42 / $50');
    await expect.poll(() => vpage.evaluate(() => {
      const m = document.getElementById('pmeta')!;
      const r = document.createRange(); r.selectNodeContents(m);
      return r.getBoundingClientRect().width <= m.getBoundingClientRect().width;
    })).toBe(true);
    await centerCore(vpage); await cameraHolds(); await captionsClear(); // phase one: the camera parks before the beat, so no mid-beat fold can re-zoom it
    // The stamp must not reach back into the map's restore settle (the fit's re-anchor, the fan's unfold):
    // the -0.3s trim of `animate` lands the video's first frame 0.3s before this moment, and a frame
    // caught mid-settle opens the video on a half-restored map (round 5's retake: the apex node popped
    // in one frame after the start). settled proves the viewBox and every transform still, the 400ms
    // hold gives the trim's whole reach a proven-still window to land in.
    await settled(vpage);
    await vpage.waitForTimeout(400);
    settledAt = (Date.now() - t0) / 1000;
    await vpage.waitForTimeout(1500); // the populated workspace: the team around the core, yesterday's chat
    // The story's pivot, live: the ship request lands as the user's own line (plain words, no script
    // command the fake SDK could run), and the resumed session answers from its reply queue - the
    // summary that quotes the dig and the confirm, with fresh cents of its own (63334 input tokens =
    // $0.190002 on the $3/Mtok model) that take the seeded $0.14 cumulative to the $0.330 done line.
    // The request's words stay the user's: the video keeps its story in the chat, the plumbing lives
    // in the session's reply file, never on screen.
    expect((await post(page, '/api/say', { ws, text: 'The backfill is done, ship the fix and update the changelog.' })).ok()).toBe(true);
    await expect(vpage.locator('#log')).toContainText('The backfill is done, ship the fix and update the changelog.'); // the request lands, the user's line
    await expect(vpage.locator('#log')).toContainText('The trace is confirmed and the backfill is written'); // the relay's summary, the queue's first block
    await expect(vpage.locator('#log')).toContainText('■ done · $0.330'); // the summary's own spend: the seeded $0.14 plus the turn's $0.19
    await centerCore(vpage); await cameraHolds(); await captionsClear(); // the map holds through the turn: the nodes do not move, the core runs
    await vpage.waitForTimeout(1500); // the summary on screen for a moment, the pivot of the story reads
    // The live beat: the helper runs the dbt build and its session asks for Bash (the ask is the video's
    // product moment), the lead relays the green build. Both scripts live in the agents' own logs, never in
    // the chat: the fake-SDK lines a /api/send carries stay out of the story the video tells. The helper's
    // ask opens once its turn reaches the perm; the lead sleeps past it, so the helper's report is waiting
    // when the lead's turn folds it in - one turn, one report, one closing line in the chat.
    for (const [id, text] of [
      ['ledger-check', 'sleep 1500\nperm Bash {"command":"dbt build --select payments"}\nsay The build is green: 41 models rebuilt, zero tests failed.'],
      ['data-lead', 'sleep 6000\nsay The dbt build ran green against staging: the fix is shipped and the changelog carries the 0.4.2 entry.\nfold'],
    ] as const) expect((await post(page, '/api/send', { ws, id, text })).ok()).toBe(true);
    await expect(vpage.locator('#nodes .node.running')).toHaveCount(2); // the helper and the lead work; the searcher's trace is done
    await expect(vpage.locator('#askDlg')).toBeVisible(); // the helper's build asks for Bash: the approval the README animation shows
    const pane = vpage.locator('#askPanes .ask-pane:not([hidden])');
    await expect(pane).toContainText('ledger-check wants Bash');
    // Two product-true looks of this moment, for the future reader of its frames: the lead wears no
    // minus badge while its helper waits on the Bash ask (a fan's badge appears only once it holds an
    // idle sub, fold.js - a waiting sub is not folded away), and the approval card sits on the core
    // ring's lower-right arc for its moment - the ask dialog's own fixed geometry, mid-video, accepted.
    await centerCore(vpage); await cameraHolds(); await captionsClear(); // phase two: the question on screen, the map and its labels still hold
    await vpage.waitForTimeout(1500); // the dialog alone for a moment, the question is legible
    await pane.getByRole('button', { name: 'ALLOW' }).click();
    await expect(vpage.locator('#askPanes .ask-pane')).toHaveCount(0); // answered: the pane empties, the dialog is gone before the final frames
    await centerCore(vpage); await cameraHolds(2); // phase three opens at the answer: the helper's turn ends within moments and its fan folds, so this gate takes the two nodes that never leave
    // The fold-and-reopen beat: the helper's build spell ends, the product folds the idle fan (fold.js:
    // auto-agrees once no child works; the helper's running spell already pruned the opening click's
    // override, nodes.js) and the helper leaves the map for a moment. The story's reader re-opens it at
    // once: one click on the lead's badge. The override that click writes survives - no child transition
    // is left to prune it - so the fan stays open through the settled closing frames, all three nodes on
    // the map for the rest of the video.
    await expect(helper).toBeHidden(); // the fold lands: the helper's turn finished
    await vpage.locator('#nodes .node', { hasText: 'data-lead' }).locator('.badge:not(.gray)').click({ force: true });
    await expect(helper).toBeVisible();
    await centerCore(vpage); await cameraHolds(); await captionsClear(); // phase three settles: three nodes again, the camera never moved
    // The story finishes on screen: the lead reports the green build, and the report wakes the session
    // into the closing relay turn whose own words and done line ship the story - the end state is the
    // finished story, not a frame caught mid-work.
    // The chat's tier read renders the lead's live report folded: the finish line carries the report's
    // size, its body sits one unfold click away (never on screen mid-video). The size is the say text's
    // own length, so the affordance is the gate: it names the green-build report the relay answers to.
    await expect(vpage.locator('#log')).toContainText(`report ${'The dbt build ran green against staging: the fix is shipped and the changelog carries the 0.4.2 entry.'.length} chars`);
    await expect(vpage.locator('#log')).toContainText('Shipped: the nightly now runs green on fresh data'); // the relay's own words, the queue's second block
    await expect(vpage.locator('#log')).toContainText('■ done · $0.360'); // the relay's done line: the $0.33 of the summary plus the relay's fresh $0.03
    await expect(vpage.locator('#log .result', { hasText: '$0.360' })).toHaveCount(1); // the story's only $0.360: each relay turn spent once
    await expect(vpage.locator('#nodes .node.running')).toHaveCount(0); // the team settled
    await expect(vpage.locator('#askDlg')).toBeHidden(); // the final frames show the map, not the question
    await settled(vpage);
    await centerCore(vpage); await cameraHolds(); await captionsClear(); // phase four: the settled story, three nodes, the camera never moved
    // The packed map zooms the auto-fit in: the node subtitles (model, effort, cost share) read at video
    // size, and every node sits inside the canvas with its whole caption - nothing clipped at the edge.
    await expect.poll(() => vpage.evaluate(() => {
      const subs = [...document.querySelectorAll('#nodes .node .sub')].map((s) => s.getBoundingClientRect().height);
      const v = document.getElementById('view')!.getBoundingClientRect();
      const nodes = [...document.querySelectorAll('#nodes .node:not(.folded), #nodes .node:not(.folded) > .badge')].map((n) => n.getBoundingClientRect());
      return subs.length >= 3 && Math.min(...subs) >= 14 && nodes.every((r) => r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom);
    })).toBe(true);
    // The geometry probe: no tree link runs under any node's caption lines (the name and the sub and act
    // rows below the ring). The layout trims a link's end at its own caption's edge; the probe holds the
    // whole pack to it, in screen space, every link against every caption, with a hair of margin.
    await expect.poll(() => vpage.evaluate(() => {
      const svg = document.getElementById('view') as unknown as SVGSVGElement;
      const ctm = svg.getScreenCTM()!;
      const caps = [...document.querySelectorAll('#nodes .node .sub, #nodes .node .act')].map((c) => {
        const r = c.getBoundingClientRect();
        return { l: r.left - 2, t: r.top - 2, r: r.right + 2, b: r.bottom + 2 };
      });
      const hit = (x1: number, y1: number, x2: number, y2: number, c: { l: number; t: number; r: number; b: number }) => {
        const dx = x2 - x1, dy = y2 - y1;
        let t0 = 0, t1 = 1;
        for (const [p, q] of [[-dx, x1 - c.l], [dx, c.r - x1], [-dy, y1 - c.t], [dy, c.b - y1]]) {
          if (!p) { if (q < 0) return false; continue; }
          const r = q / p;
          if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
        }
        return true;
      };
      return [...document.querySelectorAll('#links .link')].every((l) => {
        const a = new DOMPoint(+(l as SVGLineElement).getAttribute('x1')!, +(l as SVGLineElement).getAttribute('y1')!).matrixTransform(ctm);
        const b = new DOMPoint(+(l as SVGLineElement).getAttribute('x2')!, +(l as SVGLineElement).getAttribute('y2')!).matrixTransform(ctm);
        return caps.every((c) => !hit(a.x, a.y, b.x, b.y, c));
      });
    }), { timeout: 15_000 }).toBe(true);
    // The end-state header (round 3's vision item): the two live relay turns leave the arbiter a real
    // context record (the fake's every turn adds 30k tokens), so the metadata line grows its ctx figure
    // - the DOM keeps the whole text while the rendered row ellipsizes inside it, the header's own fixed
    // geometry (panel.css: the metadata gives up its width before the name and the buttons do). No
    // spec-side fix exists for that: the segments are the product's. Probed and logged, not gated.
    await expect(vpage.locator('#pmeta')).toContainText('Σ $0.64 / $50'); // the relay's fresh cents complete the story's sum (the header's Σ rides the 2s workspace poll, so it lands a moment after the relay's line)
    await expect(vpage.locator('#pmeta')).toContainText('ctx 60k/120k/200k'); // the two live relay turns' context record, the figure the vision pass reads
    console.log('demo end header: ' + await vpage.evaluate(() => {
      const m = document.getElementById('pmeta')!;
      const r = document.createRange(); r.selectNodeContents(m);
      return `"${m.textContent}" (${Math.round(r.getBoundingClientRect().width)}px of text in ${Math.round(m.getBoundingClientRect().width)}px)`;
    }));
    // The webp ends at the settle moment, on purpose: the lossy temporal compression wobbles a static
    // frame's small text deeper with every still frame, and the round-5 vision pass read the cost digit
    // of a header held still for 2.5s as one cent off (the DOM never changed - the server's cost only
    // accumulates and no result fires in the hold). The ending takes its settled frames from the assert
    // window above (~1-2s, the Σ assert rides the 2s workspace poll) plus this short floor; the loop then
    // restarts on the settled open. No long tail hold.
    await vpage.waitForTimeout(600); // a floor under the ending beat: the last frames hold the story whole
  } finally { await ctx.close(); }
  // The webp is built only now, after the context closed and the webm holds the whole beat: encoding a
  // recording still in flight truncates the video where the last write stopped (round 1's 60-frame stall).
  animate(await video.path(), join(dir!, 'demo.webp'), 15, Math.max(0, settledAt - 0.3));
  const size = statSync(join(dir!, 'demo.webp')).size;
  expect(size, 'demo.webp is only ' + size + ' bytes').toBeGreaterThan(2048);
  console.log(`demo.webp -> ${join(dir!, 'demo.webp')} (${size} bytes)`);
});
