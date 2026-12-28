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
// Pushes an agent across the 10-minute gray-pool line without waiting: two status flips with an old `at`.
const stopOld = (page: Page, id: string) => page.evaluate((k) => {
  const old = Date.now() - 20 * 60 * 1000;
  (window as any).handlers.status({ agentId: k, status: 'running', at: old });
  (window as any).handlers.status({ agentId: k, status: 'stopped', at: old });
}, id);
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

// The gray geometry the vision round pinned, world points of the authored translates: the revealed gray
// nodes, the visible gray handles, how many visible links pass inside another node's ring (r 38) with
// their own two ends excluded, and the dotted trail #grayArcs: its ellipse segments, how far the
// revealed moons sit off them, and the world points where it ends (the handle must terminate it).
// The handle must sit next to the last revealed node of its own arc (one GAP at most, clear of the
// node itself), and no link may cross a node it does not touch.
const grayGeo = (page: Page) => page.evaluate(() => {
  const at = (n: Element) => {
    const m = /translate\(([^,]+)px, ([^)]+)px\)/.exec((n as HTMLElement).style.transform)!;
    return { x: +m[1], y: +m[2] };
  };
  const nodes = [...document.querySelectorAll('#nodes .node:not(.folded)')].map(at);
  const moons = [...document.querySelectorAll('#nodes .node.gray:not(.folded)')].map(at);
  // The label rules of place(): no gray link runs under the core's JARVIS name (the fresh cyan
  // ones keep their historic crossing), no link runs under its own node's caption lines, and no
  // visible name runs wider than its ring.
  const raw = [...document.querySelectorAll('#nodes .node')];
  const rlinks = [...document.querySelectorAll('#links .link')];
  const hits = (x1: number, y1: number, x2: number, y2: number, x0: number, y0: number, x3: number, y3: number) => {
    const dx = x2 - x1, dy = y2 - y1;
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, x1 - x0], [dx, x3 - x1], [-dy, y1 - y0], [dy, y3 - y1]]) {
      if (!p) { if (q < 0) return false; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  };
  const seg = (l: Element) => l as SVGLineElement;
  const labelHits = rlinks.filter((l) => { // the gray links alone: the fresh cyan ones keep their historic crossing of the core's name
    if (l.classList.contains('folded') || !l.classList.contains('gray')) return false;
    const s = seg(l);
    return hits(+s.getAttribute('x1')!, +s.getAttribute('y1')!, +s.getAttribute('x2')!, +s.getAttribute('y2')!, -72, 128, 72, 162);
  }).length;
  const capHits = rlinks.filter((l, i) => {
    const n = raw[i];
    if (!n || n.classList.contains('folded') || l.classList.contains('folded')) return false;
    const s = seg(l), m = /translate\(([^,]+)px, ([^)]+)px\)/.exec((n as HTMLElement).style.transform)!;
    const px = +m[1], py = +m[2];
    return hits(+s.getAttribute('x1')!, +s.getAttribute('y1')!, +s.getAttribute('x2')!, +s.getAttribute('y2')!, px - 96, py + 56, px + 96, py + 100);
  }).length;
  const nameHits = raw.filter((n) => !n.classList.contains('folded') && (n.children[2] as SVGTextElement).getBBox().width > 78).length;
  const handles = [...document.querySelectorAll('#nodes .badge.gray:not(.folded), #core .badge.gray:not(.folded)')].map((h) => {
    const c = h.children[0] as SVGCircleElement;
    const host = h.closest('.node');
    const off = { x: +c.getAttribute('cx')!, y: +c.getAttribute('cy')! };
    return host ? { x: at(host).x + off.x, y: at(host).y + off.y } : off; // the core sits at the origin
  });
  const crossings = [...document.querySelectorAll('#links .link:not(.folded)')].filter((l) => {
    const s = l as SVGLineElement;
    const x1 = +s.getAttribute('x1')!, y1 = +s.getAttribute('y1')!, x2 = +s.getAttribute('x2')!, y2 = +s.getAttribute('y2')!;
    const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy || 1;
    return nodes.some((n) => {
      if (Math.hypot(n.x - x1, n.y - y1) < 60 || Math.hypot(n.x - x2, n.y - y2) < 60) return false; // its own two ends
      const t = Math.max(0, Math.min(1, ((n.x - x1) * dx + (n.y - y1) * dy) / len));
      return Math.hypot(n.x - (x1 + t * dx), n.y - (y1 + t * dy)) < 38;
    });
  }).length;
  const d = (document.querySelector('#grayArcs') as SVGPathElement).getAttribute('d') ?? '';
  const arcs = [...d.matchAll(/A ([\d.]+) ([\d.]+) /g)].map((m) => ({ rx: +m[1]!, ry: +m[2]! }));
  const ends = d.split('M ').slice(1).map((s) => { const n = s.trim().split(' '); return { x: +n[n.length - 2]!, y: +n[n.length - 1]! }; });
  const off = arcs.length ? Math.max(...moons.map((m) => Math.min(...arcs.map((a) => Math.abs(Math.hypot(m.x / a.rx, m.y / a.ry) - 1))))) : 1;
  return { nodes, moons, handles, crossings, d, ends, off, labelHits, capHits, nameHits };
});
const near = (geo: Awaited<ReturnType<typeof grayGeo>>, i: number) =>
  Math.min(...geo.moons.map((m) => Math.hypot(m.x - geo.handles[i]!.x, m.y - geo.handles[i]!.y)));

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
  // every message wakes, so the window cap (4 wakes per 5 min, src/agents/agents.ts) must be full first: the shot mail is then queued only and no wake consumes the badge
  for (let i = 0; i < 4; i++) {
    await say(page, sender, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [name], text: `filler ${i}` })}`);
    await arbiterIdle(ws);
  }
  await say(page, sender, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [name], text: 'The shared branch is mine' })}`);
  await mailStays(page, name);
  await settled(page);
  await shot(page, 'graph-tab-badges-warn', page.locator('#tabs'));
  // over the ceiling: the spender reports 12; its budget alert and finished report wake the arbiter once more
  expect((await post(page, '/api/send', { ws, id: spender(), text: 'cost 12\nsay done' })).ok()).toBe(true);
  await expect.poll(() => events(ws).filter((e) => e.type === 'routed' && e.from === spender()).length).toBeGreaterThanOrEqual(4);
  await arbiterIdle(ws);
  await expect(tab(page, name).locator('.tcost')).toHaveText('120%', { timeout: 10_000 });
  await expect(tab(page, name).locator('.tcost')).toHaveClass(/full/);
  await say(page, sender, `tool mcp__jarvis__tell_workspace ${JSON.stringify({ to: [name], text: 'The shared branch is still mine' })}`);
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
  await expect(page.locator('#askPanes .ask-pane')).toContainText('wants Bash'); // its ask is the open dialog's pane
  await page.keyboard.press('Escape'); // collapse to the pill: the open dialog would paint over #view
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

// graph-gray-arc: an unfolded lead fan, the bright inner arc of fresh moons and the outer gray arc of
// the three newest long-stopped ones, the gray rim minus on the lead and the remainder +N at the
// arc's end that reveals the next three (Q5=C, the 10-minute rule of Q6=C).
test('graph-gray-arc.png: a lead fan split into a bright inner arc and a gray outer arc of the newest three, the rim minus and the arc-end remainder', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotgray');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('scan1')}\n${spawnKid('scan2')}\n${spawnKid('old1')}\n${spawnKid('old2')}\n${spawnKid('old3')}\n${spawnKid('old4')}\n${spawnKid('old5')}\nsay fixer done`, lead: true })}`);
  const fixer = node(page, 'fixer');
  await expect.poll(spawnedId(ws, 'old5')).toBeTruthy();
  for (const n of ['scan1', 'scan2', 'old1', 'old2', 'old3', 'old4', 'old5']) {
    await expect.poll(spawnedId(ws, n)).toBeTruthy(); // the moons spawn from a concurrent session: gate each before its idle wait
    await idleAgent(ws, spawnedId(ws, n)()!);
  }
  for (const n of ['old1', 'old2', 'old3', 'old4', 'old5']) await stopOld(page, spawnedId(ws, n)()!);
  await fixer.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // unfold: both arcs appear
  for (const n of ['scan1', 'scan2']) {
    const m = node(page, n);
    await expect(m).not.toHaveClass(/folded/);
    await expect(m).not.toHaveClass(/gray/);
  }
  // newest first: old5 stopped last, so the open pool pages old5, old4 and old3 before old1
  for (const n of ['old3', 'old4', 'old5']) {
    const m = node(page, n);
    await expect(m).not.toHaveClass(/folded/);
    await expect(m).toHaveClass(/gray/);
    await expect(m.locator('.sub')).toHaveText(/^stopped · \d+m$/);
  }
  for (const n of ['old1', 'old2']) { // the oldest stay behind the handle
    const m = node(page, n);
    await expect(m).toHaveClass(/folded/);
    await expect(m).toHaveClass(/gray/);
  }
  await expect(fixer.locator('.badge.gray:not(.more)')).toHaveText('−'); // the open pool's minus, parked on the lead's own rim
  await expect(fixer.locator('.badge.gray.more')).toHaveText('+2'); // the remainder at the arc's end, with the two still hidden
  const geo = await grayGeo(page);
  expect(geo.crossings).toBe(0); // no link crosses a node it does not touch
  expect(geo.labelHits).toBe(0); // no link runs under the core's own name
  expect(geo.capHits).toBe(0); // no link runs under its own node's caption
  expect(geo.nameHits).toBe(0); // every name fits inside its ring
  expect(geo.handles).toHaveLength(2);
  expect(Math.hypot(geo.nodes[0]!.x - geo.handles[0]!.x, geo.nodes[0]!.y - geo.handles[0]!.y)).toBeLessThan(100); // the rim minus sits on the lead's rim, not out at the arc
  expect(near(geo, 1)).toBeLessThan(165); // the remainder ends its own arc next to the last revealed moon
  expect(near(geo, 1)).toBeGreaterThan(40);
  expect(geo.off).toBeLessThan(0.02); // the dotted trail threads the revealed moons' slots
  expect(geo.ends).toHaveLength(1);
  expect(Math.hypot(geo.ends[0]!.x - geo.handles[1]!.x, geo.ends[0]!.y - geo.handles[1]!.y)).toBeLessThan(2); // the remainder terminates the trail
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the idle lead group is still hideable: the minus renders, no count
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-gray-arc', page.locator('#view'));
});

// graph-gray-core-closed: every top agent long-stopped, nothing on the ring, the gray +N handle
// parked on the core's rim, alone (no cyan badge with nothing fresh to show); graph-gray-core-arc:
// after one click the three newest gray tops on the gray tail of the ring, the gray rim minus on the
// arbiter's rim that closes the pool fully, the remainder +N at the tail's end with the rest, and the
// core's cyan minus above them, the full-reach hide that would close the pool too (the live
// watcher's scenario).
test('graph-gray-core-closed.png and graph-gray-core-arc.png: the core gray handle parked on the rim, then the gray tail with its rim minus and arc-end remainder', async ({ page }) => {
  test.setTimeout(180_000);
  const name = uniq('shotgraycore');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  for (const n of ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7']) await spawn(page, ws, n, `say ${n} done`);
  for (const n of ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7']) {
    await expect.poll(spawnedId(ws, n)).toBeTruthy(); // the moons spawn from a concurrent session: gate each before its idle wait
    await idleAgent(ws, spawnedId(ws, n)()!);
  }
  for (const n of ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7']) await stopOld(page, spawnedId(ws, n)()!);
  const handle = page.locator('#coreGray');
  for (const n of ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7']) await expect(node(page, n)).toHaveClass(/folded/); // the pool is closed
  await expect(handle).toHaveText('+7');
  expect(await handle.evaluate((g) => (g.children[0] as SVGCircleElement).getAttribute('cx'))).toBe('90'); // parked on the rim, not out on the ring
  await expect(page.locator('#coreGrayMore')).toBeHidden(); // closed: the rim badge alone, no remainder
  await expect(page.locator('#coreBadge')).toBeHidden(); // nothing fresh, the pool closed: no cyan badge at all, the gray handle stands alone
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // closed pool: no trail
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-gray-core-closed', page.locator('#view'));
  await handle.dispatchEvent('click'); // one click: the three newest gray tops on the tail, the rim minus and the remainder at its end
  // newest first: old7 stopped last, so the open pool pages old7, old6 and old5 before old1
  for (const n of ['old5', 'old6', 'old7']) {
    const m = node(page, n);
    await expect(m).not.toHaveClass(/folded/);
    await expect(m).toHaveClass(/gray/);
    await expect(m.locator('.sub')).toHaveText(/^stopped · \d+m$/);
  }
  for (const n of ['old1', 'old2', 'old3', 'old4']) await expect(node(page, n)).toHaveClass(/folded/); // the older ones wait behind the remainder
  await expect(handle).toHaveText('−'); // the open pool's minus, parked on the arbiter's rim at any depth of the reveal
  expect(await handle.evaluate((g) => Math.hypot(+(g.children[0] as SVGCircleElement).getAttribute('cx')!, +(g.children[0] as SVGCircleElement).getAttribute('cy')!))).toBeLessThan(160); // on the rim, never out at the arc
  await expect(page.locator('#coreGrayMore')).toHaveText('+4'); // the remainder at the tail's end, with the four still hidden
  await expect.poll(() => subPaintIs(page.locator('#coreGrayMore text'), '--muted')).toBe(true); // the nit of the vision round: the core's gray badges read the gray ink, never the cyan leak
  await expect.poll(() => subPaintIs(page.locator('#coreGray text'), '--muted')).toBe(true);
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the open gray tail keeps the cyan minus alive: the cyan click closes the pool too
  const geo = await grayGeo(page);
  expect(geo.crossings).toBe(0); // no link crosses a node it does not touch
  expect(geo.labelHits).toBe(0); // no link runs under the core's own name
  expect(geo.capHits).toBe(0); // no link runs under its own node's caption
  expect(geo.nameHits).toBe(0); // every name fits inside its ring
  expect(geo.handles).toHaveLength(2);
  expect(near(geo, 1)).toBeLessThan(165); // the remainder takes the last slot of the tail, next to the last revealed top
  expect(near(geo, 1)).toBeGreaterThan(40);
  expect(geo.off).toBeLessThan(0.02); // the dotted trail threads the revealed tops' slots
  expect(geo.ends).toHaveLength(1);
  expect(Math.hypot(geo.ends[0]!.x - geo.handles[1]!.x, geo.ends[0]!.y - geo.handles[1]!.y)).toBeLessThan(2); // the remainder terminates the trail
  await settled(page);
  await shot(page, 'graph-gray-core-arc', page.locator('#view'));
});

// graph-hide-idle-after: after "Hide idle agents" every idle agent is gone at any level; the busy lead
// stays with its cyan count and its stopped moon behind its own parked gray handle, the stopped single
// lives on in the core's gray count (Q7=B).
test('graph-hide-idle-after.png: the graph after Hide idle agents, a busy lead with its badges and the core gray count', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shothide');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('m1')}\n${spawnKid('m2')}\n${spawnKid('old')}\nsleep 60000\nsay fixer done`, lead: true })}`);
  await spawn(page, ws, 'notes', 'say notes done');
  await spawn(page, ws, 'stale', 'say stale done');
  await expect.poll(spawnedId(ws, 'stale')).toBeTruthy();
  for (const n of ['m1', 'm2', 'old', 'notes', 'stale']) {
    await expect.poll(spawnedId(ws, n)).toBeTruthy(); // the moons spawn from a concurrent session: gate each before its idle wait
    await idleAgent(ws, spawnedId(ws, n)()!);
  }
  await stopOld(page, spawnedId(ws, 'old')()!);
  await stopOld(page, spawnedId(ws, 'stale')()!);
  const fixer = node(page, 'fixer');
  await fixer.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // the watched fan of the complaint
  await expect(node(page, 'm1')).not.toHaveClass(/folded/);
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  for (const n of ['m1', 'm2', 'old', 'notes', 'stale']) await expect(node(page, n)).toHaveClass(/folded/);
  await expect(fixer).not.toHaveClass(/folded/); // the busy lead stays, alone with its badges
  await expect(fixer.locator('.badge:not(.gray)')).toHaveText('+2');
  await expect(fixer.locator('.badge.gray:not(.more)')).toHaveText('+1'); // the stopped moon folds behind its lead's own parked handle: the count never loses it
  await expect(fixer.locator('.badge.gray.more')).toBeHidden(); // a closed pool carries no remainder
  await expect(page.locator('#coreGray')).toHaveText('+1'); // the stopped single lives on in the gray count
  await expect(page.locator('#coreBadge')).toHaveText('+1'); // the idle single folds into the cyan count
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // nothing revealed: no trail
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-hide-idle-after', page.locator('#view'));
});

// graph-lead-mixed: a busy lead mid-flight with both sides of its fan on stage at once - its two running
// moons out on their bright cyan dashed links with their captions, its idle moons folded into the cyan
// +N badge on its rim and its stopped one behind its own parked gray handle; one long-stopped single
// behind the core's own parked gray handle.
test('graph-lead-mixed.png: a busy lead with its running moons out, the hidden idle moons in its cyan badge and the stopped one behind its parked gray handle', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('shotmixed');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const spawnKid = (n: string, task: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task })}`;
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('run1', 'sleep 60000')}\n${spawnKid('run2', 'sleep 60000')}\n${spawnKid('idle1', 'say idle1 done')}\n${spawnKid('idle2', 'say idle2 done')}\n${spawnKid('old1', 'say old1 done')}\nsleep 60000\nsay fixer done`, lead: true })}`);
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'stale', task: 'say stale done' })}`);
  for (const n of ['idle1', 'idle2', 'old1', 'stale']) {
    await expect.poll(spawnedId(ws, n)).toBeTruthy();
    await idleAgent(ws, spawnedId(ws, n)()!);
  }
  for (const n of ['run1', 'run2']) await expect.poll(spawnedId(ws, n)).toBeTruthy();
  const lead = node(page, 'fixer');
  await expect(lead).toHaveClass(/running/); // the lead is busy, so "Hide idle agents" keeps it with its moons folded in
  for (const n of ['run1', 'run2']) {
    const m = node(page, n);
    await expect(m).toHaveClass(/running/);
    await expect(m).not.toHaveClass(/folded/);
    await expect(m.locator('.sub')).toHaveText(/^running · /); // the captions of the running moons are on stage
  }
  await stopOld(page, spawnedId(ws, 'old1')()!);
  await stopOld(page, spawnedId(ws, 'stale')()!);
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  for (const n of ['run1', 'run2']) await expect(node(page, n)).not.toHaveClass(/folded/); // running work never folds
  for (const n of ['idle1', 'idle2']) await expect(node(page, n)).toHaveClass(/folded/);
  await expect(node(page, 'old1')).toHaveClass(/folded/);
  await expect(node(page, 'old1')).toHaveClass(/gray/);
  await expect(lead.locator('.badge:not(.gray)')).toBeVisible();
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('+2'); // the hidden idle moons in the cyan badge on the rim
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('+1'); // the stopped moon folds behind its lead's own parked handle
  await expect(lead.locator('.badge.gray.more')).toBeHidden(); // a closed pool carries no remainder
  await expect(node(page, 'stale')).toHaveClass(/folded/); // the long-stopped single is behind the core's gray handle
  await expect(page.locator('#coreGray')).toHaveText('+1');
  expect(await page.locator('#coreGray').evaluate((g) => { const c = g.children[0] as SVGCircleElement; return Math.hypot(+(c.getAttribute('cx') ?? 0), +(c.getAttribute('cy') ?? 0)); })).toBeLessThan(160); // parked on the core's rim, nothing expanded
  await expect(page.locator('#coreBadge')).toBeHidden(); // no fresh top hidden: no cyan badge on the core
  const cyan = await page.evaluate(() => [...document.querySelectorAll('#links .link')].filter((l) => !l.classList.contains('folded') && !l.classList.contains('gray')).map((l) => (l as SVGLineElement).style.stroke));
  expect(cyan).toEqual(['var(--cyan)', 'var(--cyan)', 'var(--cyan)']); // the running lead and its two moons on bright cyan dashed links
  const geo = await grayGeo(page);
  expect(geo.crossings).toBe(0); // no link crosses a node it does not touch
  expect(geo.handles).toHaveLength(2); // the core's parked gray handle and the lead's own parked rim badge
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // both pools closed: no trail
  await mapOnly(page);
  await settled(page);
  await shot(page, 'graph-lead-mixed', page.locator('#view'));
});

// graph-gray-hidden-layout: the live complaint - a lead whose gray pool is closed (every second-orbit
// moon hidden behind the parked rim badge) must lay out its working moons exactly as a lead with no
// gray agents at all: the hidden pool reserves no sector width and shifts nothing. Two workspaces,
// one lead with the pool closed and one with no grays, the same visible structure; every translate
// and the viewBox must be equal.
test('graph-gray-hidden-layout.png: a closed gray pool shifts nothing, the working moons sit where they would with no grays at all', async ({ page }) => {
  test.setTimeout(180_000);
  // the world points of the visible nodes by name, plus the viewBox: the authored layout, not pixels
  const coords = () => page.evaluate(() => {
    const map: Record<string, string> = {};
    for (const n of document.querySelectorAll('#nodes .node:not(.folded)')) map[(n.children[2] as SVGTextElement).textContent!] = (n as HTMLElement).style.transform;
    return { map, view: document.getElementById('view')!.getAttribute('viewBox') };
  });
  const spawnKid = (n: string, task: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task })}`;
  const runs = `${spawnKid('run1', 'sleep 60000')}\n${spawnKid('run2', 'sleep 60000')}`;
  // the lead of the complaint: two working moons out, four long-stopped ones, the pool closed
  const grayName = uniq('shotgrayhid');
  const grayWs = await createWs(page, grayName);
  made.push(grayWs);
  await open(page, grayName);
  await say(page, grayWs, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('old1', 'say old1 done')}\n${spawnKid('old2', 'say old2 done')}\n${spawnKid('old3', 'say old3 done')}\n${spawnKid('old4', 'say old4 done')}\n${runs}\nsleep 60000\nsay fixer done`, lead: true })}`);
  await expect.poll(spawnedId(grayWs, 'old4')).toBeTruthy();
  for (const n of ['old1', 'old2', 'old3', 'old4']) {
    await expect.poll(spawnedId(grayWs, n)).toBeTruthy();
    await idleAgent(grayWs, spawnedId(grayWs, n)()!);
  }
  for (const n of ['old1', 'old2', 'old3', 'old4']) await stopOld(page, spawnedId(grayWs, n)()!);
  for (const n of ['run1', 'run2']) await expect.poll(spawnedId(grayWs, n)).toBeTruthy();
  const lead = node(page, 'fixer');
  await expect(lead).toHaveClass(/running/);
  await lead.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the rim minus closes the pool: every gray moon hidden
  for (const n of ['old1', 'old2', 'old3', 'old4']) await expect(node(page, n)).toHaveClass(/folded/);
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('+4'); // parked with the whole count
  for (const n of ['run1', 'run2']) await expect(node(page, n)).not.toHaveClass(/folded/); // the working moons stay out
  await mapOnly(page);
  await settled(page);
  const hidden = await coords();
  await shot(page, 'graph-gray-hidden-layout', page.locator('#view'));
  // the twin with no grays at all: the same lead, the same working moons, nothing stopped
  const plainName = uniq('shotgraynon');
  const plainWs = await createWs(page, plainName);
  made.push(plainWs);
  await open(page, plainName);
  await say(page, plainWs, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${runs}\nsleep 60000\nsay fixer done`, lead: true })}`);
  for (const n of ['run1', 'run2']) await expect.poll(spawnedId(plainWs, n)).toBeTruthy();
  await expect(node(page, 'fixer')).toHaveClass(/running/);
  for (const n of ['run1', 'run2']) await expect(node(page, n)).not.toHaveClass(/folded/);
  await mapOnly(page);
  await settled(page);
  const plain = await coords();
  expect(Object.keys(plain.map).sort()).toEqual(Object.keys(hidden.map).sort()); // the same visible structure: the lead and its two working moons
  expect(plain.map).toEqual(hidden.map); // the closed pool reserved nothing: every translate equal
  expect(plain.view).toBe(hidden.view); // and the fitted view is the same view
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
  await expect(menu.locator('button .mn-l')).toHaveText(['Copy hash id', 'Effort', 'Model', 'Hide idle agents', 'Show all agents', 'Stop all agents']);
  await expect(menu.getByRole('menuitem', { name: 'Open log' })).toHaveCount(0);
  await expect(menu.locator('hr.sep')).toHaveCount(2); // the settings block, the full visibility block, the red stop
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
  'graph-fold-hidden', 'graph-gray-arc', 'graph-gray-core-closed', 'graph-gray-core-arc', 'graph-hide-idle-after', 'graph-lead-mixed', 'graph-gray-hidden-layout', 'graph-core-menu', 'graph-menu-clamped', 'graph-node-long-name',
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
