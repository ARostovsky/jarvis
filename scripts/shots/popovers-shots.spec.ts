// The popovers corpus gallery: the anchored menus and the panel and dialog popovers of the web UI shot
// side by side, plus the automated DOM invariants of the shared frame rules (the tooltips are their own
// corpus, not this one). This is a GUARD corpus: the surfaces differ in
// geometry by design, so the spec pins what they share (an opaque fill from the popover tokens, never the
// translucent --panel; the pinned z-index of each tier, clearing the column resize handles; one padding
// and one item height per menu; border and hover colors from the tokens; no raw hex inside the popover
// rules), it does not force one look. Not part of `npm run e2e`; the pngs are never referenced by docs
// prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4781 npm run shots:popovers
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, say, uniq, tmp, events, writeConnections, fakeRunnerSource, fakeMetricCollector, metricsWorkspace, metricsBlock, metricCard, jobsWorkspace, jobsBlock, watchRunners, onlyRunnerSources, tab, archivePolling, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4781 npm run shots:popovers');

// The whole file shares one server, so its tests run one after another and every test cleans up its
// workspaces (the shared-server pattern of scripts/shots/states-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // close-ups of small menus: shoot them at 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
// The panel at a given width: set on every try and let a beat pass before measuring, as in ux-shots.spec.ts.
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};
// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};
// The computed value of one design token, read through a throwaway probe element (the connstyle pattern).
const tok = (page: Page, name: string) => page.evaluate((v) => {
  const d = document.createElement('div');
  d.style.backgroundColor = v;
  document.body.append(d);
  const c = getComputedStyle(d).backgroundColor;
  d.remove();
  return c;
}, `var(${name})`);

// The shared frame rules, asserted in the DOM on the open surface. `cfg.z` pins the surface's tier;
// `cfg.item` (with optional `cfg.skip` for two-line items) turns on the one-padding/one-height check of
// the menu tier. A failed invariant fails the spec: this is the guard, not a report.
const AUDIT_FN = (root: Element, cfgJson: string) => {
  const cfg = JSON.parse(cfgJson) as { item?: string; skip?: string; z?: number };
  const out: string[] = [];
  const cs = (n: Element, p = '') => getComputedStyle(n, p);
  const probe = (prop: string, val: string) => { const d = document.createElement('div'); d.style.setProperty(prop, val); root.appendChild(d); const v = String(getComputedStyle(d)[prop as never]); d.remove(); return v; };
  const s = cs(root);
  // an opaque fill from the popover tokens, never the translucent --panel
  const bg = s.backgroundColor;
  const alpha = bg.startsWith('rgba') ? parseFloat(bg.slice(bg.lastIndexOf(',') + 1, -1).trim()) : 1;
  if (alpha !== 1) out.push(`translucent fill ${bg}`);
  const fills = ['--pop-bg', '--panel-solid', '--surface'].map((t) => probe('background-color', `var(${t})`));
  if (!fills.includes(bg)) out.push(`fill ${bg} is not var(--pop-bg), --panel-solid or --surface`);
  // the border and the hover tier read from the tokens
  const borders = ['--line-strong', '--cyan', '--line', '--frame', '--amber'].map((t) => probe('border-top-color', `var(${t})`));
  if (s.borderTopStyle !== 'none' && !borders.includes(s.borderTopColor)) out.push(`border ${s.borderTopColor} is not a token`);
  // the pinned z-index of the tier, above the dock's column resize handles wherever both share the page
  if (cfg.z !== undefined && Number(s.zIndex) !== cfg.z) out.push(`z-index ${s.zIndex}, not ${cfg.z}`);
  const handles = [...document.querySelectorAll('.chc')].map((e) => Number(cs(e).zIndex) || 0);
  if (handles.length && Number(s.zIndex) <= Math.max(...handles)) out.push(`z-index ${s.zIndex} does not clear the column resize handles (z ${Math.max(...handles)})`);
  // one padding and one height per menu tier, among the one-line items
  if (cfg.item) {
    const items = [...root.querySelectorAll(cfg.item)].filter((e) => e.getBoundingClientRect().height > 1 && cs(e).visibility !== 'hidden' && cs(e).display !== 'none');
    const pads = new Set(items.map((e) => cs(e).padding));
    if (pads.size > 1) out.push(`mixed item padding ${[...pads].join(' vs ')}`);
    const plain = items.filter((e) => !cfg.skip || !e.querySelector(cfg.skip));
    const hs = new Set(plain.map((e) => Math.round(e.getBoundingClientRect().height)));
    if (hs.size > 1) out.push(`mixed item heights ${[...hs].join(' vs ')}`);
  }
  return out;
};
const audit = (loc: Locator, cfg: object) => loc.evaluate(AUDIT_FN, JSON.stringify(cfg));
const MENU = { item: 'button', skip: '.sub', z: 10 }; // the #menu tier of the gear and context menus

// Every test cleans up its own workspaces: the agent workspaces stop first, the polling jobs
// workspaces go through archivePolling (the helpers' own list).
const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const ws of made.splice(0)) {
    await post(page, '/api/stopall', { ws }).catch(() => {});
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
  await archivePolling(page);
});

// The seeded connection of the choice-overlay test: one stored gateway (the connstyle sample shape).
const KEY = 'sk-shots-popovers-0123456789abcd';
const GATEWAY = { id: 'shots-gw', name: 'Shots gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: [{ id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000 }] };

// The gear menu: the global settings menu, anchored below the gear. On a fresh server its first item is
// the disabled "Archived workspaces" with the muted hint line, the one menu item that carries a .sub.
test('popovers-menu-gear-1: the settings menu with its disabled first item and hint line', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  await expect(menu.getByRole('menuitem')).toHaveCount(5); // the Memory entry is gone
  await expect(menu.getByRole('menuitem').first()).toHaveAttribute('aria-disabled', 'true');
  await expect(menu.locator('button .sub')).toHaveText(['No archived workspaces']);
  expect(await audit(menu, MENU)).toEqual([]);
  await shot(page, 'popovers-menu-gear-1', menu);
  await menu.getByRole('menuitem', { name: 'Runners…' }).hover(); // the hover fill is the --cyan-a10 token, the one menu-item hover tier, with no inner bar
  await expect(menu.getByRole('menuitem', { name: 'Runners…' })).toHaveCSS('background-color', await tok(page, '--cyan-a10'));
  await expect(menu.getByRole('menuitem', { name: 'Runners…' })).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass(/open/);
});

// The workspace tab menu: the anchored right-click menu of a tab, the final composition - the identity
// block with the grey hash value on its own row, the single Workspace setup row, the danger pair - with
// the two separators between the three blocks.
test('popovers-menu-tab-2: the tab context menu with its value column, blocks and the danger pair', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('poptab');
  made.push(await createWs(page, name));
  await open(page, name);
  await tab(page, name).click({ button: 'right' }); // a real right-click at the tab's hittable point
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  await expect(menu.locator('button .mn-l')).toHaveText(['Copy hash id', 'Rename', 'Workspace setup', 'Stop all agents', 'Archive workspace']);
  await expect(menu.getByRole('menuitem', { name: 'Copy hash id' }).locator('.mn-v')).toBeVisible(); // the grey value column
  await expect(menu.locator('hr.sep')).toHaveCount(2);
  await expect(menu.getByRole('menuitem', { name: 'Archive workspace' })).toHaveClass(/danger/);
  expect(await audit(menu, MENU)).toEqual([]);
  await shot(page, 'popovers-menu-tab-2', menu);
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass(/open/);
});

const gitRepo = () => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
};
const spawnedId = (ws: string, name: string) => () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;

// The agent node menu, the core node menu and the log view menu, all on one running workspace: the node
// menu carries the moon menu's row style, the view menu shows the inherited marks of a fresh agent, the
// core menu is the arbiter's own list.
test('popovers-menu-node-3, popovers-view-5, popovers-menu-core-4: the node, view and core menus', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('popnode');
  const ws = await createWs(page, name, { project: gitRepo() });
  made.push(ws);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"coder","task":"sleep 60000"}');
  await expect.poll(spawnedId(ws, 'coder')).toBeTruthy();
  const node = page.locator('#nodes .node', { hasText: 'coder' });
  await expect(node).toHaveClass(/running/);
  await node.dispatchEvent('contextmenu');
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Copy hash id', 'Model', 'Effort', 'Hide', 'Stop', 'Delete agent…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  expect(await audit(menu, MENU)).toEqual([]);
  await shot(page, 'popovers-menu-node-3', menu);
  // the node's plain click selects the agent: the side panel opens, the view menu hangs off its header
  await page.keyboard.press('Escape');
  await page.evaluate((id) => (window as any).select(id), spawnedId(ws, 'coder')()!);
  await expect(page.locator('#panel')).toBeVisible();
  await page.locator('#pview').click();
  const view = page.locator('#viewMenu');
  await expect(view).toHaveClass(/open/);
  await expect(view.locator(':scope > label')).toHaveCount(7); // the seven log filter rows of the two groups (no Inputs row, no Pipeline notices without a pipeline)
  await expect(view.locator('small')).toHaveCount(7); // a fresh agent inherits every one
  expect(await audit(view, { item: ':scope > label', z: 10 })).toEqual([]);
  await shot(page, 'popovers-view-5', view);
  await page.mouse.click(5, 5); // the view menu closes on an outside press, not on Escape
  await expect(view).not.toHaveClass(/open/);
  // the arbiter's own menu on the core disc, a real right-click at its centre: the settings block with
  // the values and chevrons, then the single red stop (a running agent and nothing hidden: the
  // visibility block offers nothing, so the menu carries no separators)
  await page.locator('#core').click({ button: 'right', force: true });
  await expect(menu).toHaveClass(/open/);
  await expect(menu.locator('button .mn-l')).toHaveText(['Copy hash id', 'Effort', 'Model', 'Stop all agents']);
  await expect(menu.getByRole('menuitem', { name: 'Open log' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Effort' }).locator('.mn-v')).toBeVisible(); // the grey value column
  await expect(menu.getByRole('menuitem', { name: 'Model' }).locator('.mn-c')).toHaveText('›'); // the picker chevron at the right edge
  expect(await audit(menu, MENU)).toEqual([]);
  await shot(page, 'popovers-menu-core-4', menu);
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass(/open/);
});

// The columns popover and the runner filter popover of the Jobs panel head: both fixed body-level
// popovers, opened from the 24px control tier of the panel header.
test('popovers-columns-6, popovers-jobs-filter-7: the columns picker and the runner filter', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('a1', { state: 'running', label: 'Job one' });
  a.set('a2', { state: 'running', label: 'Job two' });
  await watchRunners(page, a.ws, a.name, ['a1', 'a2']);
  b.set('b1', { state: 'running', label: 'Job three' });
  await watchRunners(page, a.ws, b.name, ['b1']); // a second occupied runner: the filter button exists
  await onlyRunnerSources(page, () => [a.name, b.name]);
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(3, { timeout: 15_000 });
  // the wide layout: the header row with the columns button and the resize handles lives above the
  // 640px container breakpoint, so widen the dock first (the panels-extra pattern)
  await panelWidth(page, 1000);
  const cb = jobsBlock(page).locator('.ch .cb');
  await expect(cb).toBeVisible();
  // the columns picker: one checkbox per column, the essential Job column checked and disabled
  const cpop = page.locator('#cpop');
  for (let i = 0; i < 5 && !(await cpop.isVisible()); i++) { await cb.click().catch(() => {}); await page.waitForTimeout(200); }
  await expect(cpop).toBeVisible();
  await expect(cpop.locator('label')).toHaveCount(8);
  await expect(cpop.locator('input:disabled')).toHaveCount(1);
  await expect(cpop.locator('label').nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // the hovered row below gets the wash, the resting ones stay bare
  {
    const dim = await cpop.locator('input:disabled').evaluate((el) => getComputedStyle(el).opacity);
    const want = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--op-disabled').trim());
    expect(Math.abs(parseFloat(dim) - parseFloat(want))).toBeLessThanOrEqual(.01); // the disabled checkbox dims to the one --op-disabled token
  }
  expect(await audit(cpop, { item: 'label', z: 11 })).toEqual([]);
  await shot(page, 'popovers-columns-6', cpop);
  await cpop.locator('label').nth(1).hover(); // the hover fill is the --cyan-a10 token (the disabled essential row keeps none by design)
  await expect(cpop.locator('label').nth(1)).toHaveCSS('background-color', await tok(page, '--cyan-a10'));
  await page.keyboard.press('Escape');
  await expect(cpop).toBeHidden();
  // the runner filter: All runners plus one option per scoped source
  const jf = page.locator('.jf-pop');
  for (let i = 0; i < 5 && !(await jf.isVisible()); i++) { await jobsBlock(page).locator('button.jf').click().catch(() => {}); await page.waitForTimeout(200); }
  await expect(jf).toBeVisible();
  await expect(jf.locator('.jf-it')).toHaveCount(3);
  await expect(jf.locator('.jf-it').first()).toHaveAttribute('aria-selected', 'true');
  await expect(jf.locator('.jf-it').first()).toContainText('All runners');
  expect(await audit(jf, { item: '.jf-it', z: 11 })).toEqual([]);
  await shot(page, 'popovers-jobs-filter-7', jf);
  await jf.locator('.jf-it').nth(1).hover(); // the hover fill is the --cyan-a10 token, the one menu-item hover tier (the aria-selected first item keeps its own --selected fill)
  await expect(jf.locator('.jf-it').nth(1)).toHaveCSS('background-color', await tok(page, '--cyan-a10'));
  await page.keyboard.press('Escape');
  await expect(jf).toBeHidden();
});

// The full-text popover of a cut Metrics tile: the one popover of the tile grid, opened by the More
// button of a two-line-clamped text tile (the panels-extra pattern).
test('popovers-metrics-text-8: the full-text popover of a cut tile', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const src = fakeMetricCollector();
  const LONG = 'the queue is growing faster than the workers drain it, which has happened every afternoon this week and needs a bigger pool before the evening peak, and the percentile latencies have started to creep up as well';
  src.set([{ id: 'reason', label: 'Reason', text: true, value: LONG }]);
  await metricsWorkspace(page, src);
  await panelWidth(page, 1000);
  const card = metricCard(page, src.name);
  await expect(card).toBeVisible();
  const txt = card.locator('.mt', { hasText: 'the queue is growing' }).locator('.txt');
  await expect.poll(() => txt.evaluate((e) => e.scrollHeight > e.clientHeight), { timeout: 15_000 }).toBe(true); // the two-line clamp cuts it
  const more = card.getByRole('button', { name: 'More' });
  await expect(more).toBeVisible();
  const pop = page.locator('.ms-pop');
  for (let i = 0; i < 5 && !(await pop.isVisible()); i++) { await more.click().catch(() => {}); await page.waitForTimeout(200); }
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('before the evening peak');
  expect(await audit(pop, { z: 11 })).toEqual([]);
  await page.mouse.move(1, 1); // the popover closes on a press, not on the pointer leaving
  // The clip unions the whole panel section with every surface that pokes out of its box: the
  // identity tag straddles the card's top rule (an overlay with no row of its own), the popover
  // opens flush under the tile, and the margin above the tag reaches into the panel header, so
  // the header (title and its buttons, full height) joins the union too - an element the frame
  // touches is fully inside or fully outside, never sliced mid-glyph. Margin as the union clips
  // of the frames corpus.
  // the poll rerender that can eat a click (the loop above) can also drop a box between the reads:
  // keep reading, re-clicking when the popover went, until every surface box lands
  type Box = Awaited<ReturnType<Locator['boundingBox']>>;
  let c: Box = null, tag: Box = null, moreBox: Box = null, head: Box = null, p: Box = null;
  for (let i = 0; i < 10 && !(c && tag && moreBox && head && p); i++) {
    [c, tag, moreBox, head, p] = [await card.boundingBox(), await card.locator('.ms-tag').boundingBox(), await card.locator('.mt .more').boundingBox(), await metricsBlock(page).locator('.pn-h').boundingBox(), await pop.boundingBox()];
    if (c && tag && moreBox && head && p) break;
    if (!(await pop.isVisible())) await more.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  expect([c, tag, moreBox, head, p].every(Boolean), 'a metrics surface box never landed').toBe(true);
  const M = 12;
  const parts = [c!, tag!, moreBox!, head!, p!];
  const clip = { x: Math.min(...parts.map((b) => b.x)) - M, y: Math.min(...parts.map((b) => b.y)) - M, width: Math.max(...parts.map((b) => b.x + b.width)) - Math.min(...parts.map((b) => b.x)) + 2 * M, height: Math.max(...parts.map((b) => b.y + b.height)) - Math.min(...parts.map((b) => b.y)) + 2 * M };
  // assert-before-shoot: every surface sits fully inside the clip (the empties inFrame lesson)
  const escaped = parts.filter((b) => !(b.x >= clip.x - 1 && b.y >= clip.y - 1 && b.x + b.width <= clip.x + clip.width + 1 && b.y + b.height <= clip.y + clip.height + 1));
  expect(escaped, 'a metrics surface escapes the clip').toEqual([]);
  await page.screenshot({ path: join(dir!, 'popovers-metrics-text-8.png'), clip });
  taken.push('popovers-metrics-text-8');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

// The settings popover of the Metrics head gear: the panel's own switches (Group headers with its
// drag-scope hint, Show graphs) and one box per source, the section that moved out of the View menu.
// The source boxes sit flush with the toggles above: no indent carries over from the old View-menu
// subgroup list.
test('popovers-metrics-gear-13: the settings popover of the Metrics head gear', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const src = fakeMetricCollector();
  src.set([{ id: 'load', label: 'Load', value: 5 }]);
  await metricsWorkspace(page, src);
  await panelWidth(page, 1000);
  const gear = metricsBlock(page).locator('.pn-btn.ms-gear');
  await expect(gear).toBeVisible();
  const pop = page.locator('.ms-cfg');
  for (let i = 0; i < 5 && !(await pop.isVisible()); i++) { await gear.click().catch(() => {}); await page.waitForTimeout(200); }
  await expect(pop).toBeVisible();
  await expect(gear).toHaveAttribute('aria-expanded', 'true');
  await expect(pop.getByRole('checkbox', { name: 'Group headers' })).toBeVisible();
  await expect(pop.getByRole('checkbox', { name: 'Show graphs' })).toBeVisible();
  await expect(pop.locator('h3')).toHaveText('Sources');
  await expect(pop.locator('label[data-src]', { hasText: src.name })).toHaveCount(1);
  const srcX = (await pop.locator('label[data-src]', { hasText: src.name }).locator('input').boundingBox())!.x;
  expect(srcX, 'the source boxes sit flush with the Group headers toggle').toBe((await pop.getByRole('checkbox', { name: 'Group headers' }).boundingBox())!.x);
  expect(await audit(pop, { item: 'label', z: 11 })).toEqual([]);
  await shot(page, 'popovers-metrics-gear-13', pop);
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

// The health dot popover: the pure tooltip above the status strip, current state on top, the legend of
// every dot state below. The current state follows the run history of the server, so the shot pins the
// frame (the legend, the two blocks), not the state word.
test('popovers-health-9: the health dot popover with the legend', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('pophealth');
  made.push(await createWs(page, name));
  await open(page, name);
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  const pop = page.locator('.hpop');
  await expect(pop).not.toHaveClass(/open/);
  await page.locator('#health').hover();
  await expect(pop).toHaveClass(/open/);
  await expect(pop.locator('.hcur')).toContainText('Click to test now');
  await expect(pop.locator('.hleg h4')).toHaveText('Health dot states');
  await expect(pop.locator('.hst')).toHaveCount(7);
  expect(await audit(pop, { item: '.hst', z: 30 })).toEqual([]);
  // the hover is the state: the pointer stays, the shot takes the strip plus the popover above it
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  const [s, p] = [await page.locator('#status').boundingBox(), await pop.boundingBox()];
  const clip = { x: Math.min(s!.x, p!.x), y: Math.min(s!.y, p!.y), width: Math.max(s!.x + s!.width, p!.x + p!.width) - Math.min(s!.x, p!.x), height: Math.max(s!.y + s!.height, p!.y + p!.height) - Math.min(s!.y, p!.y) };
  await page.screenshot({ path: join(dir!, 'popovers-health-9.png'), clip });
  taken.push('popovers-health-9');
  await page.mouse.move(1, 1);
  await expect(pop).not.toHaveClass(/open/);
});

// The choice overlay: the modal confirm of destructive actions, on the shared dialog frame with the
// amber warning frame and the danger button. Reached here through the connection delete confirm.
test('popovers-choice-10: the delete confirm on the shared dialog frame', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  writeConnections([GATEWAY]);
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  await dlg.locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(dlg.getByLabel('Name')).toHaveValue('Shots gateway');
  await dlg.locator('button.cf-del').click();
  const choice = page.locator('#choice');
  await expect(choice).toBeVisible();
  await expect(choice).toHaveClass(/warn/); // amber is the warning frame, not the default
  await expect(choice.locator('#choiceTitle')).toHaveText('DELETE CONNECTION');
  await expect(choice.locator('#choiceQuestion')).toContainText('Delete "Shots gateway"?');
  const buttons = choice.locator('#choiceButtons button');
  await expect(buttons).toHaveText(['CANCEL', 'DELETE']); // CANCEL leads, the lone danger choice takes the confirm seat
  await expect(buttons.last()).toHaveClass(/warn/); // the danger choice wears the red outline tier, not a .danger class (button-layout spec)
  expect(await audit(choice, { item: '#choiceButtons button' })).toEqual([]);
  await shot(page, 'popovers-choice-10', choice);
  await buttons.first().click(); // CANCEL closes without deleting
  await expect(choice).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// The two squad-edit popovers: the effort-map tooltip of the Arbiter effort select (General tab) and
// the logist template picker (Logists tab), both children of the top-layer dialog with fixed coordinates.
test('popovers-effort-map-11, popovers-logist-templates-12: the squad edit popovers', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await expect(page.locator('#squads')).toBeVisible();
  await page.locator('#squads .sq-row', { hasText: 'Default squad' }).getByRole('button', { name: 'EDIT' }).click();
  const dlg = page.locator('#squadEdit');
  await expect(dlg).toBeVisible();
  // the effort map: focusing the Arbiter effort select opens the popover above it
  await dlg.getByLabel('Arbiter effort').click();
  const effpop = dlg.locator('.se-effpop');
  await expect(effpop).toHaveClass(/open/);
  await expect(effpop.locator('h4')).toContainText('effort map');
  await expect(effpop.locator('.se-effrow')).toHaveCount(3);
  expect(await audit(effpop, { item: '.se-effrow', z: 30 })).toEqual([]);
  await shot(page, 'popovers-effort-map-11', effpop);
  await dlg.getByLabel('Squad name').click(); // the focus leaves the wrap: the map closes
  await expect(effpop).not.toHaveClass(/open/);
  // the logist template picker: a se-pop anchored to the ADD FROM TEMPLATE button
  await dlg.getByRole('tab', { name: 'Logists' }).click();
  await expect(dlg.getByRole('tab', { name: 'Logists' })).toHaveAttribute('aria-selected', 'true');
  await dlg.getByRole('button', { name: 'ADD FROM TEMPLATE' }).click();
  const sepop = dlg.locator('.se-pop');
  await expect(sepop).toBeVisible();
  await expect(sepop.locator('.se-pop-head')).toHaveText('LOGIST TEMPLATES');
  const tpls = sepop.locator('.se-pop-tpl');
  await expect(tpls.first()).toBeVisible();
  expect(await audit(sepop, { item: '.se-pop-tpl', z: 30 })).toEqual([]);
  await shot(page, 'popovers-logist-templates-12', sepop);
  await tpls.first().hover(); // the hover fill is the --cyan-a10 token
  await expect(tpls.first()).toHaveCSS('background-color', await tok(page, '--cyan-a10'));
  await page.keyboard.press('Escape'); // the capture handler closes the picker without the dialog
  await expect(sepop).toHaveCount(0);
  await dlg.getByRole('button', { name: 'CANCEL' }).click();
  await expect(dlg).not.toBeVisible();
});

// The rule sweep: no raw hex color inside a popover rule. The popover selectors are pinned by name, so a
// hex that creeps into one of their blocks (the way .hdot.probe's mockup ring did) fails here.
test('the popover rules carry no raw hex colors', async ({ page }) => {
  const files = ['menu.css', 'panel.css', 'columns.css', 'jobs.css', 'status.css', 'metrics.css', 'squads.css'];
  const hex: string[] = [];
  for (const f of files) {
    const css = await (await page.request.get(`/css/${f}`)).text();
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|[\s,>~])(#menu|#viewMenu|\.cpop|\.jf-pop|\.hpop|\.ms-pop|\.ms-cfg|\.se-pop|\.se-effpop)([\s-]|$|[,:\[.])/.test(m[1])) continue;
      for (const h of m[2].matchAll(/#[0-9a-fA-F]{3,8}\b/g)) hex.push(`${f}: ${m[1].trim().split('\n').at(-1)} carries ${h[0]}`);
    }
  }
  expect(hex).toEqual([]);
});

// The self-check: every gallery png exists and is non-trivially sized; the mapping lands in manifest-popovers.json.
const SHOTS = [
  'popovers-menu-gear-1', 'popovers-menu-tab-2', 'popovers-menu-node-3', 'popovers-menu-core-4', 'popovers-view-5',
  'popovers-columns-6', 'popovers-jobs-filter-7', 'popovers-metrics-text-8', 'popovers-health-9', 'popovers-choice-10',
  'popovers-effort-map-11', 'popovers-logist-templates-12', 'popovers-metrics-gear-13',
];
test('the report: every shot exists', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
});
test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-popovers.json'), `${JSON.stringify(map, null, 2)}\n`);
});
