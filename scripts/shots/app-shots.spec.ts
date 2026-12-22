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

test('hero.png: Jarvis in the middle, two agents around it, the chat on the right @docs', async ({ page }) => {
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

test('agent.png: an agent log with its task, messages to its helper, a board note and the cost @docs', async ({ page }) => {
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
  await page.evaluate((id) => (window as any).select(id), lead); // the same call the Open log menu item makes
  const pane = page.locator('#log');
  await expect(pane).toContainText('leak is fake.ts'); // the helper's report
  await expect(pane).toContainText('✎ board #'); // the board line
  await expect(pane.locator('.tool .dur').first()).toContainText('·'); // the wall-time label of a tool call
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'agent.png') });
});

test('menu.png: the right-click menu on an agent node @docs', async ({ page }) => {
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
  for (const item of ['Open log', 'Model…', 'Effort…', 'Hide', 'Stop', 'Delete agent…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'menu.png') });
});

test('fold.png: two leads folded into +6 and +5, Jarvis hiding ten idle agents @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('shotfold'), ws = await createWs(page, name, { project: gitRepo() });
  await open(page, name);
  await say(page, ws,
    'tool mcp__jarvis__spawn_agent {"name":"frontend","task":"say done"}',
    'tool mcp__jarvis__spawn_agent {"name":"reviewer","task":"say done"}');
  await expect.poll(spawnedId(ws, 'frontend')).toBeTruthy();
  await expect.poll(spawnedId(ws, 'reviewer')).toBeTruthy();
  const frontend = spawnedId(ws, 'frontend')(), reviewer = spawnedId(ws, 'reviewer')();
  await idle(ws, frontend); await idle(ws, reviewer); // idle just now: still fresh, so they stay visible next to the folded crowd
  // Two idle leads with children, and ten idle agents of Jarvis, all long idle: appended straight into the
  // archived log like addFakeAgent does, with old `at` so the fold logic sees them as idle for a while.
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const old = Date.now() - 20 * 60 * 1000;
  const agent = (id: string, parentId: string) => ({ id, name: id, task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId });
  const lines = [];
  for (let i = 0; i < 6; i++) lines.push({ type: 'spawned', at: old, agent: agent(`fe-${i}`, frontend) });
  for (let i = 0; i < 5; i++) lines.push({ type: 'spawned', at: old, agent: agent(`rv-${i}`, reviewer) });
  for (let i = 0; i < 10; i++) lines.push({ type: 'spawned', at: old, agent: agent(`idle-${i}`, 'arbiter') });
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  await expect(page.locator('#log .report, #log .text').first()).toBeAttached(); // the replay is through
  const lead = (id: string) => page.locator('#nodes .node', { hasText: id });
  await expect(lead('frontend').locator('.badge')).toHaveText('+6');
  await expect(lead('reviewer').locator('.badge')).toHaveText('+5');
  // Jarvis folds: more than 8 children and the ten idle ones are idle for a while, so only the two fresh leads stay out.
  // The folded subs of the leads carry the same class, so count the hidden tops by name.
  await expect(page.locator('#nodes .node.folded', { hasText: /idle-/ })).toHaveCount(10);
  await expect(page.locator('#coreBadge')).toHaveText('+10');
  await settled(page);
  await via(page);
  await page.screenshot({ path: join(dir!, 'fold.png') });
});
