// Screenshots of every visual state of the agent graph (the tab strip with its badges, the map nodes
// in every status, the fold state, the core and tag menus, the pins orbit and the pin dialog) for the
// full-UI-shots goal. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4751 npx playwright test -c scripts/shots/shots.config.ts graph-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run
// unless every png exists and is non-trivially sized.
import { existsSync, mkdirSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, say, uniq, tmp, events, tab, watchRunners, jobRows, callTool, fakeRunnerSource, type Page } from '../../e2e/helpers.ts';
import { RUNNER_SOURCES_DIR } from '../../playwright.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4751 npx playwright test -c scripts/shots/shots.config.ts graph-shots.spec.ts');

// One server for the whole file: the tests run one after another and every test cleans up its
// workspaces, squads and runner sources (the shared-server pattern of scripts/shots/states-shots.spec.ts).
test.describe.configure({ mode: 'serial' });

const made: string[] = [], squads: string[] = [], srcs: string[] = [];
const store = async (page: Page) => (await page.request.get('/api/squads')).json();
test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1600, height: 900 }); });
test.afterEach(async ({ page }) => {
  await page.keyboard.press('Escape');
  await page.unroute('**/api/events*');
  // The badge workspaces keep runners working or waiting, and the archive is refused while any is:
  // stop everything first, then retry the archive until the workspace is gone.
  for (const ws of made.splice(0)) {
    await post(page, '/api/stopall', { ws });
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
  const s = await store(page);
  if (s.defaultSquadId && s.defaultSquadId !== 'default') await post(page, '/api/squads/default', { id: 'default' });
  for (const id of squads.splice(0).reverse()) await post(page, '/api/squads/delete', { id });
  for (const n of srcs.splice(0)) rmSync(join(RUNNER_SOURCES_DIR, n), { recursive: true, force: true });
});

const spawnedId = (ws: string, name: string) => () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;
const idleAgent = (ws: string, id: string) => expect.poll(() => events(ws).some((e) => e.type === 'status' && e.agentId === id && e.status === 'idle')).toBe(true);
const spawn = (page: Page, ws: string, name: string, task: string) => say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
const node = (page: Page, name: string) => page.locator('#nodes .node', { hasText: name });
// The sub-label paint must equal the token: the dim state inks (idle, stopped) fall back to the
// readable var(--label), the running state carries the bright status cyan.
const subPaintIs = (loc: Locator, token: string) => loc.evaluate((n, t) => {
  const probe = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  probe.style.fill = `var(${t})`;
  document.body.append(probe);
  const want = getComputedStyle(probe).fill;
  probe.remove();
  return getComputedStyle(n).fill === want;
}, token);
const park = (page: Page) => page.mouse.move(1, 1); // the pointer sits in the corner unless the state itself is a hover or a drag
const addPin = (page: Page, ws: string, label: string, text: string, side: string) => post(page, '/api/pins/add', { ws, label, text, side });
// The arbiter back at rest: every wake turn (a report, a note) is over.
const arbiterIdle = (ws: string) => expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle');
// The mail badge shows and keeps showing: a wake turn that consumes the mail would clear it inside the tab's 2 s poll.
const mailStays = async (page: Page, name: string) => {
  const mail = tab(page, name).locator('.mail');
  await expect(mail).toHaveText('1', { timeout: 10_000 });
  await page.waitForTimeout(2500);
  await expect(mail).toHaveText('1');
};

// A spawn moves the circles out of the core on a .8s transition and refits the view: a shot taken
// mid-flight catches the satellites on top of Jarvis. Wait until every node's transform and the
// viewBox hold still across two frames, then shoot (copied from app-shots.spec.ts).
const settled = (page: Page) => expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve) => {
  const read = () => [...document.querySelectorAll('#nodes .node')].map((n) => getComputedStyle(n).transform).join('|') + '#' + document.getElementById('view')!.getAttribute('viewBox');
  const now = read();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(now === read())));
})), { timeout: 15_000 }).toBe(true);

// The webfonts must be in before any shot, so no png shows fallback metrics or a half-rendered frame.
const snap = (target: Locator | Page, file: string) => (target as unknown as Locator).screenshot({ path: join(dir!, file) });
const shot = async (page: Page, name: string, target: Locator | Page) => {
  await park(page);
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await snap(target, `${name}.png`);
};
// A clipped page shot of one region of the map (the orbit, one tag), with air around it.
const shotBox = async (page: Page, loc: Locator, name: string, pad = 24) => {
  await park(page);
  const b = (await loc.boundingBox())!;
  await page.screenshot({ path: join(dir!, `${name}.png`), clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + pad * 2, height: b.height + pad * 2 } });
};
// The chat panel overlays the right half of the map: close it for the map shots.
const mapOnly = async (page: Page) => { if (await page.locator('#panel').evaluate((p) => p.classList.contains('open'))) await page.locator('#pclose').click(); };

// graph-empty-screen: a fresh server, zero workspaces: the empty screen, no ARCHIVE button.
// graph-empty-screen-archive: one archived workspace: the ARCHIVE button back on the empty screen.
test('graph-empty-screen.png and graph-empty-screen-archive.png: the empty screen without and with an archived workspace', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  // Earlier specs on a shared server leave live and archived workspaces behind; force the empty
  // state: archive every live workspace, delete every archived one, then wait for both lists to drain.
  await expect.poll(async () => {
    const list = await (await page.request.get('/api/workspaces')).json();
    for (const w of list.workspaces) { await post(page, '/api/stopall', { ws: w.id }); await post(page, '/api/workspaces/archive', { ws: w.id }); }
    for (const w of list.archived) await post(page, '/api/workspaces/archived/delete', { id: w.id, name: w.name });
    const after = await (await page.request.get('/api/workspaces')).json();
    return after.workspaces.length + after.archived.length;
  }).toBe(0);
  await page.goto('/');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#emptyArchive')).toBeHidden();
  await shot(page, 'graph-empty-screen', page);
  const ws = await createWs(page, uniq('shotempty'));
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  await page.reload();
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#emptyArchive')).toBeVisible();
  await shot(page, 'graph-empty-screen-archive', page);
});

// Every tab badge at once: the run dot of a running agent, the mail badge of unread intercom, the
// jobs pbadge of a row waiting for the user, and the cost chip against the squad ceiling.
// The chip turns warn at 80 percent of the ceiling and full at 100 and above; below 80 there is no chip.
// The cost rides a spawned agent's result, so no arbiter turn is needed for it; every turn that any
// wake causes (the jobs note, the finished report, the ceiling warning, the budget alert) must be over
// before the intercom mail is sent, or the arbiter's next turn consumes the badge.
test('graph-tab-badges-warn.png and graph-tab-badges-full.png: every tab badge, the cost chip warn at 80 percent and full over the ceiling', async ({ page }) => {
  test.setTimeout(180_000);
  const squad = ((await (await post(page, '/api/squads/create', { name: 'Shots ceiling squad', costCeilingUsd: 10, roles: [{ id: 'coder', description: 'Writes code.', model: 'sonnet' }] })).json()) as { id: string }).id;
  expect(squad).toBeTruthy();
  squads.push(squad);
  const name = uniq('shotbadge');
  const ws = await createWs(page, name, { squadId: squad });
  made.push(ws);
  const src = fakeRunnerSource();
  srcs.push(src.name);
  await src.approve(page);
  await open(page, name);
  // a job that waits for the user: the jobs pbadge on the tab, and its wake turn comes and goes first
  await watchRunners(page, ws, src.name, ['a']);
  await src.set('a', { state: 'waiting' });
  await expect.poll(async () => (await jobRows(page, ws)).find((r) => r.id === 'a')?.state).toBe('waiting');
  await expect(tab(page, name).locator('.pbadge')).toHaveText('◐1', { timeout: 10_000 });
  // a running agent: the run dot on the tab (its 60 s sleep outlasts the test)
  await spawn(page, ws, 'sleeper', 'sleep 60000');
  await expect.poll(spawnedId(ws, 'sleeper')).toBeTruthy();
  await expect(node(page, 'sleeper')).toHaveClass(/running/);
  // the cost comes from a spawned agent, so raising it later needs no arbiter turn
  await spawn(page, ws, 'spender', 'cost 8\nsay done');
  const spender = spawnedId(ws, 'spender');
  await expect.poll(spender).toBeTruthy();
  // its turn end reports finished to the arbiter and the 80 percent ceiling warning reaches it too
  await expect.poll(() => events(ws).filter((e) => e.type === 'routed' && e.from === spender()).length).toBeGreaterThanOrEqual(2);
  await arbiterIdle(ws);
  await expect(tab(page, name).locator('.tcost')).toHaveText('80%', { timeout: 10_000 });
  await expect(tab(page, name).locator('.tcost')).toHaveClass(/warn/);
  await expect(tab(page, name)).toHaveClass(/hasc/);
  await expect(tab(page, name).locator('.dot.run')).toHaveCount(1); // the sleeper alone is running
  // unread mail from another workspace: the mail badge, kept while nothing wakes the arbiter
  const senderName = uniq('shotsend');
  const sender = await createWs(page, senderName);
  made.push(sender);
  // urgent false: the mail only queues, so the sleeping arbiter never wakes to consume the badge
  await say(page, sender, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [name], text: 'The shared branch is mine', urgent: false })}`);
  await mailStays(page, name);
  await settled(page);
  await shot(page, 'graph-tab-badges-warn', page.locator('#tabs'));
  // over the ceiling: the spender reports 12; its budget alert and finished report wake the arbiter once more
  expect((await post(page, '/api/send', { ws, id: spender(), text: 'cost 12\nsay done' })).ok()).toBe(true);
  await expect.poll(() => events(ws).filter((e) => e.type === 'routed' && e.from === spender()).length).toBeGreaterThanOrEqual(4);
  await arbiterIdle(ws);
  await expect(tab(page, name).locator('.tcost')).toHaveText('120%', { timeout: 10_000 });
  await expect(tab(page, name).locator('.tcost')).toHaveClass(/full/);
  await say(page, sender, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [name], text: 'The shared branch is still mine', urgent: false })}`);
  await mailStays(page, name);
  await settled(page);
  await shot(page, 'graph-tab-badges-full', page.locator('#tabs'));
});

test('graph-tab-long-name.png: a 40-char workspace name on its tab, the full name in the tooltip', async ({ page }) => {
  const name = ('shotgraph-long-tab-name' + 'x'.repeat(40)).slice(0, 40);
  made.push(await createWs(page, name));
  await open(page, name);
  await expect(tab(page, name).locator('.tn')).toHaveText(name);
  await expect(tab(page, name)).toHaveAttribute('title', new RegExp(name));
  await shot(page, 'graph-tab-long-name', page.locator('#tabs'));
});

// HTML5 drag and drop: the mouse cannot fire it, so the test dispatches the drag events with a
// DataTransfer, which is exactly what the handlers read (dragId, dropAfter).
test('graph-tab-drag.png: a dragged tab over its neighbour, the drop-after marker on the target', async ({ page }) => {
  const first = uniq('shotdrag'), second = uniq('shotdrop');
  made.push(await createWs(page, first), await createWs(page, second));
  await open(page, first);
  await page.evaluate(([a, b]) => {
    const dt = new DataTransfer();
    const el = (n: string) => [...(document.querySelector('#tabs')!.children as HTMLCollectionOf<HTMLButtonElement>)].find((x) => x.textContent!.startsWith(n))!;
    el(a).dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const r = el(b).getBoundingClientRect();
    el(b).dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + r.width * 0.8, clientY: r.y + 4 }));
  }, [first, second]);
  await expect(tab(page, second)).toHaveClass(/drop-after/);
  await shot(page, 'graph-tab-drag', page.locator('#tabs'));
  await page.evaluate((n) => {
    const el = [...(document.querySelector('#tabs')!.children as HTMLCollectionOf<HTMLButtonElement>)].find((x) => x.textContent!.startsWith(n))!;
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
  }, first);
  await expect(tab(page, second)).not.toHaveClass(/drop-after/);
});

// The strip is small and flat, so its png is taken at 4x like status-bar.png. A 404 on the event
// stream makes the EventSource fail at once (its console error is one of the exempted ones); the
// conn cell keeps the LINK LOST text because the browser does not retry a non-200.
test.describe(() => {
  test.use({ deviceScaleFactor: 4 });
  test('graph-conn-lost.png: the status strip after the event stream broke, LINK LOST', async ({ page }) => {
    const name = uniq('shotlost');
    made.push(await createWs(page, name));
    await open(page, name);
    await expect(page.locator('#conn')).toHaveText('Link online');
    await page.route('**/api/events*', (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
    // the open stream predates the route, so a fresh connect is forced: a reload plus the tab click,
    // whose new EventSource meets the 404 and errors at once
    await page.goto('/');
    await tab(page, name).click();
    await expect(page.locator('#conn')).toHaveText('LINK LOST · RETRYING');
    await shot(page, 'graph-conn-lost', page.locator('#status'));
    await page.unroute('**/api/events*');
    await open(page, name); // a fresh stream comes back and replays the snapshot
    await expect(page.locator('#conn')).toHaveText('Link online');
  });
});

test('graph-node-waiting.png: an agent node in the waiting state, its ask card open and unanswered', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotwait');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'asker', 'perm Bash {"command":"rm -rf build"}');
  await expect.poll(spawnedId(ws, 'asker')).toBeTruthy();
  const n = node(page, 'asker');
  await expect(n).toHaveClass(/waiting/);
  await expect(page.locator('#asks .ask')).toContainText('wants Bash');
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-node-waiting', page.locator('#view'));
});

test('graph-node-error.png: an agent node in the error state after a failed turn', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shoterr');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'broken', 'fail error_during_execution');
  await expect.poll(spawnedId(ws, 'broken')).toBeTruthy();
  await expect(node(page, 'broken')).toHaveClass(/error/, { timeout: 15_000 });
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-node-error', page.locator('#view'));
});

// A pace of 400 ms per delta keeps the stream alive while the shot is taken; the act line under the
// name holds the tail of the streamed text. The context percent is the mid-turn refresh: the window
// was measured by the first turn, and the second turn's assistant message reports 90k of the 200k
// window while the turn is still running (the trailing sleep holds it open for the shot).
test('graph-node-streaming.png: a node mid-stream, the act line under the name', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotstream');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'talker', 'say one');
  const id = spawnedId(ws, 'talker');
  await expect.poll(id).toBeTruthy();
  await idleAgent(ws, id()); // the first turn measured the window, so the live percent has a denominator
  expect((await post(page, '/api/send', { ws, id: id(), text: 'usage 90000\npace 400\nsay The build is green and the deploy window is open, so I will go ahead and push the release branch now\nsleep 5000' })).ok()).toBe(true);
  const n = node(page, 'talker');
  await expect(n).toHaveClass(/running/);
  await expect(n.locator('.sub')).toHaveText(/^running · .* · 45%$/, { timeout: 15_000 }); // the paced deltas run ~9 s before the assistant message reports its usage
  await expect.poll(() => subPaintIs(n.locator('.sub'), '--cyan')).toBe(true); // the running sub carries the bright status cyan
  await expect.poll(() => n.locator('.act').textContent()).toMatch(/^…/);
  await mapOnly(page);
  await shot(page, 'graph-node-streaming', page.locator('#view')); // no settle: the state is the live stream itself
});

test('graph-node-stopped.png: an agent node in the stopped state after STOP mid-run', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotstop');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'pauser', 'say one');
  const id = spawnedId(ws, 'pauser');
  await expect.poll(id).toBeTruthy();
  await idleAgent(ws, id());
  expect((await post(page, '/api/send', { ws, id: id(), text: 'say two' })).ok()).toBe(true);
  await expect(node(page, 'pauser').locator('.sub')).toHaveText(/^idle · .* · 30%$/); // two turns done: 30k each of the 200k window
  await expect.poll(() => subPaintIs(node(page, 'pauser').locator('.sub'), '--label')).toBe(true); // the idle sub paints the readable caption ink, not the ring's dim cyan
  expect((await post(page, '/api/send', { ws, id: id(), text: 'sleep 30000\nsay never' })).ok()).toBe(true);
  await expect(node(page, 'pauser')).toHaveClass(/running/);
  expect((await post(page, '/api/stop', { ws, id: id() })).ok()).toBe(true);
  await expect(node(page, 'pauser')).toHaveClass(/stopped/);
  await expect.poll(() => subPaintIs(node(page, 'pauser').locator('.sub'), '--label')).toBe(true); // the stopped sub keeps the readable caption ink, not the ring's gray
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-node-stopped', page.locator('#view'));
});

// One idle agent hidden by hand: the node folds away and the core badge counts it. The plan's
// "coreBadge minus" does not match the DOM: with anything hidden the badge shows the count, a minus
// only when every agent is shown.
test('graph-fold-hidden.png: one idle agent hidden by hand, the core badge counting it', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotfold');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'vanisher', 'say done');
  await spawn(page, ws, 'stayer', 'say done');
  const vId = spawnedId(ws, 'vanisher'), sId = spawnedId(ws, 'stayer');
  await expect.poll(vId).toBeTruthy();
  await expect.poll(sId).toBeTruthy();
  await idleAgent(ws, vId()!);
  await idleAgent(ws, sId()!);
  const v = node(page, 'vanisher');
  await v.dispatchEvent('contextmenu');
  await page.locator('#menu').getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(v).toHaveClass(/folded/);
  await expect(node(page, 'stayer')).not.toHaveClass(/folded/);
  await expect(page.locator('#coreBadge')).toHaveText('+1');
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-fold-hidden', page.locator('#view'));
});

// The core menu with both fold entries: one agent hidden by hand (Show all agents) and one idle
// agent still shown (Hide idle agents).
test('graph-core-menu.png: the Jarvis core menu with Hide idle agents and Show all agents', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotcore');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawn(page, ws, 'hider', 'say done');
  await spawn(page, ws, 'worker', 'say done');
  const hId = spawnedId(ws, 'hider'), wId = spawnedId(ws, 'worker');
  await expect.poll(hId).toBeTruthy();
  await expect.poll(wId).toBeTruthy();
  await idleAgent(ws, hId()!);
  await idleAgent(ws, wId()!);
  await node(page, 'hider').dispatchEvent('contextmenu');
  await page.locator('#menu').getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(node(page, 'hider')).toHaveClass(/folded/);
  await page.locator('#core').dispatchEvent('contextmenu');
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Open log', 'Model…', 'Effort…', 'Hide idle agents', 'Show all agents', 'Stop all agents']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  await shot(page, 'graph-core-menu', menu);
  await page.keyboard.press('Escape');
});

// The menu clamps itself inside the window: opened at the right viewport edge it must end before it.
test('graph-menu-clamped.png: the core menu opened at the right edge, clamped inside the window', async ({ page }) => {
  const name = uniq('shotclamp');
  made.push(await createWs(page, name));
  await open(page, name);
  await page.evaluate(() => {
    const ev = new MouseEvent('contextmenu', { clientX: innerWidth - 6, clientY: 300, bubbles: true, cancelable: true });
    document.getElementById('core')!.dispatchEvent(ev);
  });
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  const b = (await menu.boundingBox())!;
  const vw = await page.evaluate(() => innerWidth);
  expect(b.x).toBeGreaterThanOrEqual(4);
  expect(b.x + b.width).toBeLessThanOrEqual(vw - 4);
  await shot(page, 'graph-menu-clamped', menu);
  await page.keyboard.press('Escape');
});

// The node cuts the name at 12 chars (public/js/nodes.js); there is no tooltip on a node, so the
// plan's title assertion is dropped: the DOM has none.
test('graph-node-long-name.png: a 30-char agent name cut to 12 on the node', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotnode');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const agentName = 'n'.repeat(30);
  await spawn(page, ws, agentName, 'say done');
  const id = spawnedId(ws, agentName);
  await expect.poll(id).toBeTruthy();
  await idleAgent(ws, id()!);
  const n = page.locator('#nodes .node', { hasText: 'n'.repeat(12) });
  await expect(n).toHaveCount(1);
  await expect(n.locator('text').first()).toHaveText('n'.repeat(12) + '…');
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-node-long-name', page.locator('#view'));
});

// Each pin test owns its workspace with its own project folder, so its pin list is its own.
test('graph-pins-empty-arc.png: the hint arc of the orbit with no pins', async ({ page }) => {
  const name = uniq('shotpins0');
  made.push(await createWs(page, name, { project: tmp('pins0') }));
  await open(page, name);
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(1);
  await mapOnly(page);
  await settled(page);
  await shotBox(page, page.locator('#orbit'), 'graph-pins-empty-arc');
});

test('graph-pins-limit.png: twelve pins, no add tag at the limit', async ({ page }) => {
  const name = uniq('shotpins12');
  const ws = await createWs(page, name, { project: tmp('pins12') });
  made.push(ws);
  for (let i = 0; i < 12; i++) expect((await addPin(page, ws, `pin ${String(i + 1).padStart(2, '0')}`, `say step ${i} done`, i % 2 ? 'left' : 'right')).ok()).toBe(true);
  await open(page, name);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(12);
  await expect(page.locator('#orbit .sat.add')).toHaveCount(0);
  await mapOnly(page);
  await settled(page);
  await shotBox(page, page.locator('#orbit'), 'graph-pins-limit');
});

// The tag cuts the label at 24 chars (labelOf in public/js/pins.js) and uppercases it.
test('graph-pin-long-label.png: a 40-char pin label cut to 24 on the tag', async ({ page }) => {
  const name = uniq('shotpinlbl');
  const ws = await createWs(page, name, { project: tmp('pinlbl') });
  made.push(ws);
  expect((await addPin(page, ws, 'l'.repeat(40), 'say deploy', 'right')).ok()).toBe(true);
  await open(page, name);
  const tag = page.locator('#orbit .sat:not(.add)');
  await expect(tag).toHaveCount(1);
  await expect(tag.locator('.lbl')).toHaveText('L'.repeat(24) + '…');
  await mapOnly(page);
  await settled(page);
  await shotBox(page, tag, 'graph-pin-long-label');
});

test('graph-pin-dialog-edit.png and graph-pin-dialog-error.png: the pin dialog prefilled, and its empty-text error', async ({ page }) => {
  const name = uniq('shotpindlg');
  const ws = await createWs(page, name, { project: tmp('pindlg') });
  made.push(ws);
  expect((await addPin(page, ws, 'Deploy', 'say Deploy the green build', 'right')).ok()).toBe(true);
  await open(page, name);
  const tag = page.locator('#orbit .sat:not(.add)');
  await expect(tag).toHaveCount(1);
  await tag.click({ button: 'right' });
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  await menu.getByRole('menuitem', { name: 'Edit…' }).click();
  const dlg = page.locator('#pinDlg');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('#pinTitle')).toHaveText('Edit pin');
  await expect(dlg.locator('#pinText')).toHaveValue('say Deploy the green build');
  await expect(dlg.locator('#pinLabel')).toHaveValue('Deploy');
  await shot(page, 'graph-pin-dialog-edit', dlg);
  await dlg.locator('#pinText').fill('');
  await dlg.getByRole('button', { name: 'SAVE' }).click();
  await expect(dlg.locator('#pinErr')).toBeVisible();
  await expect(dlg.locator('#pinErr')).toHaveText('Write the text to send.');
  await shot(page, 'graph-pin-dialog-error', dlg);
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('graph-pin-menu.png: the right-click menu of a pin tag', async ({ page }) => {
  const name = uniq('shotpinmenu');
  const ws = await createWs(page, name, { project: tmp('pinmenu') });
  made.push(ws);
  expect((await addPin(page, ws, 'Logs', 'say Tail the service log', 'right')).ok()).toBe(true);
  await open(page, name);
  const tag = page.locator('#orbit .sat:not(.add)');
  await expect(tag).toHaveCount(1);
  await tag.click({ button: 'right' });
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Edit…', 'Move to the left side', 'Delete']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('aria-disabled', 'true'); // the only pin on its side
  await shot(page, 'graph-pin-menu', menu);
  await page.keyboard.press('Escape');
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json
// (merged with the ones of other specs that run into the same folder).
const SHOTS = [
  'graph-empty-screen', 'graph-empty-screen-archive',
  'graph-tab-badges-warn', 'graph-tab-badges-full', 'graph-tab-long-name', 'graph-tab-drag', 'graph-conn-lost',
  'graph-node-waiting', 'graph-node-error', 'graph-node-streaming', 'graph-node-stopped',
  'graph-fold-hidden', 'graph-core-menu', 'graph-menu-clamped', 'graph-node-long-name',
  'graph-pins-empty-arc', 'graph-pins-limit', 'graph-pin-long-label',
  'graph-pin-dialog-edit', 'graph-pin-dialog-error', 'graph-pin-menu',
];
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
