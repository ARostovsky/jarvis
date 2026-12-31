// Screenshots of the whole app view for the docs (hero, an agent log, the node menu, a folded team).
// Not part of `npm run e2e`. Usage: SHOTS_DIR=<folder> E2E_PORT=4744 npm run shots:app
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test, expect, createWs, open, say, post, uniq, tmp, events, DATA } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4744 npm run shots:app');

// All four pngs are 1600x900 whole-viewport shots, and the states build on each other's helpers.
test.describe.configure({ mode: 'serial' });

const gitRepo = () => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
};
const idle = (ws: string, id: string) => expect.poll(() => events(ws).some((e) => e.type === 'status' && e.agentId === id && e.status === 'idle')).toBe(true);
const spawnedId = (ws: string, name: string) => () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;

// The status bar of every shot must show the same via line as status-bar.png, not the bare LINK ONLINE of the old manual captures.
const via = (page: import('@playwright/test').Page) => expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');

// A spawn moves the circles out of the core on a .8s transition and refits the view: a shot taken mid-flight
// catches the satellites on top of Jarvis. Wait until every node's transform and the viewBox hold still
// across two frames, then shoot.
const settled = (page: import('@playwright/test').Page) => expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve) => {
  const read = () => [...document.querySelectorAll('#nodes .node')].map((n) => getComputedStyle(n).transform).join('|') + '#' + document.getElementById('view')!.getAttribute('viewBox');
  const now = read();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(now === read())));
})), { timeout: 15_000 }).toBe(true);

test('hero.png: Jarvis in the middle, two agents around it, the chat on the right', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('shothero'), ws = await createWs(page, name, { project: gitRepo() });
  await open(page, name);
  await say(page, ws,
    'say The nightly run is red again, I will put two agents on it.',
    'tool mcp__jarvis__spawn_agent {"name":"searcher","task":"say Found it: fake.ts prints the API token to stderr"}',
    'tool mcp__jarvis__spawn_agent {"name":"coder","task":"say Redacted the log line and pushed the fix"}');
  const searcher = spawnedId(ws, 'searcher'), coder = spawnedId(ws, 'coder');
  await expect.poll(searcher).toBeTruthy();
  await expect.poll(coder).toBeTruthy();
  await idle(ws, searcher()); await idle(ws, coder());
  await expect(page.locator('#log')).toContainText('nightly run is red');
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'hero.png') });
});

test('agent.png: an agent log with its task, messages to its helper, a board note and the cost', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('shotagent'), ws = await createWs(page, name, { project: gitRepo() });
  await open(page, name);
  const leadTask = [
    'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say The leak is fake.ts line 60: it prints the API token"}',
    'tool mcp__jarvis__board_post {"to":["helper"],"text":"Redact the token before the log write, never print it raw"}',
    'usage 40000',
    'say Helper is on it, I wait for the report.',
  ].join('\n');
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: leadTask, lead: true })}`);
  await expect.poll(spawnedId(ws, 'lead')).toBeTruthy();
  const lead = spawnedId(ws, 'lead')();
  await idle(ws, lead);
  await page.evaluate((id) => (window as any).select(id), lead); // the same call the node's plain click makes
  const pane = page.locator('#log');
  await expect(pane).toContainText('leak is fake.ts'); // the helper's report
  await expect(pane).toContainText('✎ board #'); // the board line
  await expect(pane.locator('.tool .dur').first()).toContainText('·'); // the wall-time label of a tool call
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'agent.png') });
});

test('menu.png: the right-click menu on an agent node', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('shotmenu'), ws = await createWs(page, name, { project: gitRepo() });
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"coder","task":"sleep 60000"}');
  await expect.poll(spawnedId(ws, 'coder')).toBeTruthy();
  const node = page.locator('#nodes .node', { hasText: 'coder' });
  await expect(node).toHaveClass(/running/);
  await node.dispatchEvent('contextmenu');
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Copy hash id', 'Model', 'Effort', 'Hide', 'Stop', 'Delete agent…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'menu.png') });
});

test('fold.png: an expanded fan split into a bright and a gray arc, a folded lead, a long-stopped top behind the core gray handle @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1650 });
  const name = uniq('shotfold'), ws = await createWs(page, name, { project: gitRepo() });
  await open(page, name);
  await say(page, ws,
    'tool mcp__jarvis__spawn_agent {"name":"frontend","task":"say done"}',
    'tool mcp__jarvis__spawn_agent {"name":"reviewer","task":"say done"}');
  await expect.poll(spawnedId(ws, 'frontend')).toBeTruthy();
  await expect.poll(spawnedId(ws, 'reviewer')).toBeTruthy();
  const frontend = spawnedId(ws, 'frontend')(), reviewer = spawnedId(ws, 'reviewer')();
  await idle(ws, frontend); await idle(ws, reviewer); // idle just now: still fresh, so they stay visible next to the folded crowd
  // A fresh lead with two fresh moons and four stopped days-old ones, a second lead folded over two
  // stopped moons, four fresh singles to keep the fans compact, and one long-stopped single on the
  // gray tail: appended straight into the archived log like addFakeAgent does, `at` deciding fresh
  // (a minute) against gray-pool (stopped two days ago).
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const fresh = Date.now() - 60_000, days = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const agent = (id: string, parentId: string, status = 'idle') => ({ id, name: id, task: '', cwd: tmp('agent'), status, lastText: '', costUsd: 0, parentId });
  const lines = [];
  for (let i = 0; i < 2; i++) lines.push({ type: 'spawned', at: fresh, agent: agent(`fe-${i}`, frontend) });
  for (let i = 2; i < 6; i++) lines.push({ type: 'spawned', at: days, agent: agent(`fe-${i}`, frontend, 'stopped') });
  for (let i = 0; i < 2; i++) lines.push({ type: 'spawned', at: days, agent: agent(`rv-${i}`, reviewer, 'stopped') });
  for (let i = 0; i < 4; i++) lines.push({ type: 'spawned', at: fresh, agent: agent(`single-${i}`, 'arbiter') });
  lines.push({ type: 'spawned', at: days, agent: agent('stale', 'arbiter', 'stopped') });
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  await expect(page.locator('#log .report, #log .text').first()).toBeAttached(); // the replay is through
  const lead = (id: string) => page.locator('#nodes .node', { hasText: id });
  // Unfold the fresh lead: its two fresh moons stay on the bright inner arc, the three newest of its
  // stopped ones sit dimmed on the gray outer arc, the gray minus handle at their end.
  await lead('frontend').locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  for (let i = 0; i < 2; i++) await expect(lead(`fe-${i}`)).toHaveClass(/^(?!.*folded)(?!.*gray)/);
  for (let i = 2; i < 5; i++) {
    await expect(lead(`fe-${i}`)).toHaveClass(/gray/);
    await expect(lead(`fe-${i}`)).not.toHaveClass(/folded/);
    await expect(lead(`fe-${i}`).locator('.sub')).toHaveText(/^2d$/); // the gray label trades the model line for the age; the status word sits on its own line
  }
  await expect(lead('fe-5')).toHaveClass(/folded/); // the pool's cap holds the fourth stopped moon behind the remainder
  await expect(lead('frontend').locator('.badge.gray:not(.more)')).toHaveText('−'); // the open pool's minus, parked on the lead's own rim
  await expect(lead('frontend').locator('.badge.gray.more')).toHaveText('+1'); // the remainder at the arc's end, with the one still hidden
  // The other lead stays folded over its two stopped moons: one cyan badge, +2.
  await expect(lead('reviewer').locator('.badge:not(.gray)')).toHaveText('+2');
  await expect(lead('reviewer').locator('.badge.gray:not(.more)')).toBeHidden();
  await expect(lead('reviewer').locator('.badge.gray.more')).toBeHidden();
  // The long-stopped single never joins the ring: the pool is closed behind the core's gray handle,
  // parked on the core's rim, until a click opens the gray tail.
  await expect(lead('stale')).toHaveClass(/gray/);
  await expect(lead('stale')).toHaveClass(/folded/);
  await expect(page.locator('#coreGray')).toHaveText('+1');
  await expect(page.locator('#coreBadge')).toHaveText('−'); // zero fresh hidden, idle tops still hideable: the minus renders, no count
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', / A /); // the open fan's dotted trail threads its gray moons to the handle
  await settled(page);
  await via(page);
  // Close the side panel: with it open the graph fits in under half the window and the glyphs come
  // out unreadable in the docs picture.
  if (await page.locator('#panel').evaluate((p) => p.classList.contains('open'))) await page.locator('#pclose').click();
  await settled(page);
  // Legibility guard: the viewport is tall enough that the fit itself renders the 12px fonts at
  // 14px and up, and the badge circles at 20px and up.
  const probe = await page.evaluate(() => {
    const svg = document.querySelector('#view')!;
    const vbW = Number.parseFloat(svg.getAttribute('viewBox')!.split(' ')[2]);
    const svgR = svg.getBoundingClientRect();
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    return {
      scale: svgR.width / vbW,
      svg: { x: svgR.x, y: svgR.y, width: svgR.width, height: svgR.height },
      core: rect(document.querySelector('#core')!),
      coreGray: rect(document.querySelector('#coreGray')!),
      handles: [...document.querySelectorAll('#nodes .badge.gray:not(.folded)')].map(rect),
      glyphs: [...document.querySelectorAll('#core .badge:not(.folded) text:not(.folded), #nodes .badge:not(.folded) text:not(.folded)')].map((t) => t.getBoundingClientRect().height),
      dashes: [...document.querySelectorAll('#core .badge .dash:not(.folded), #nodes .badge .dash:not(.folded)')].map((l) => {
        const cs = getComputedStyle(l);
        return { span: (l as SVGGraphicsElement).getBBox().width, sw: Number.parseFloat(cs.strokeWidth), da: cs.strokeDasharray, op: Number(cs.opacity) };
      }),
      nodes: [...document.querySelectorAll('#nodes .node:not(.folded)')].map(rect),
      subs: [...document.querySelectorAll('#nodes .node:not(.folded) .sub')].map(rect),
      hint: rect(document.querySelector('#hint')!),
    };
  });
  expect(probe.scale).toBeGreaterThanOrEqual(1.2); // every 12px font renders at 14px or more
  for (const h of probe.handles) expect(h.w).toBeGreaterThanOrEqual(20); // the badge circles read as controls
  for (const g of probe.glyphs) expect(g).toBeGreaterThanOrEqual(12); // the badge glyphs carry real ink: '+N' reads, not decorate
  expect(probe.dashes.length).toBeGreaterThanOrEqual(1); // the collapse state is on stage: the unfolded lead's dash replaces its minus glyph
  for (const d of probe.dashes) { // the dash carries the same weight as the '+N' glyphs: a solid stroke, no hairline, a wide span
    expect(d.sw).toBeGreaterThanOrEqual(2.4);
    expect(d.span).toBeGreaterThanOrEqual(18); // 60 percent of the 30px badge circle's diameter
    expect(d.da).toBe('none');
    expect(d.op).toBeGreaterThanOrEqual(0.9);
  }
  // Every visible node, both gray handles and the core stay inside the frame.
  const framed = [probe.core, probe.coreGray, ...probe.handles, ...probe.nodes];
  for (const r of framed) {
    expect(r.x).toBeGreaterThan(probe.svg.x - 1);
    expect(r.right).toBeLessThan(probe.svg.x + probe.svg.width + 1);
    expect(r.y).toBeGreaterThan(probe.svg.y - 1);
    expect(r.bottom).toBeLessThan(probe.svg.y + probe.svg.height + 1);
  }
  // No sub-label runs under the fixed hint strip at the bottom-left corner.
  for (const s of probe.subs) {
    const under = s.x < probe.hint.right && s.right > probe.hint.x && s.y < probe.hint.bottom && s.bottom > probe.hint.y;
    expect(under).toBe(false);
  }
  await page.screenshot({ path: join(dir!, 'fold.png') });
});
