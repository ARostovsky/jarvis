// The labels corpus gallery: every text label of the web UI outside the five settings dialogs of the
// connstyle corpus (#connDetail, #squadEdit, #runners, #collectors, #wsSetup) shot side by side: the
// panel titles and toolbar labels of the panels stack, the jobs column headers, the status strip with
// its health legend, the tab names, the graph node labels, the agent log head, the metrics tile
// captions, the pin dialog field labels, the squad picker, the squads list head, the archived list
// captions and the empty hero. The spec pins the tier invariants in the DOM: one computed
// font-size/weight/colour per tier everywhere it renders, the geometry (padding, margin, gap, height)
// each tier carries, and a css sweep that no label rule carries a raw hex colour outside tokens.css
// (no exceptions since the selected node's white label paint folded to var(--text)).
// The surfaces differ in scale by design (a panel title is not a caption), the spec pins the tier,
// not one look. Not part of `npm run e2e`; the pngs are never referenced by docs prose, they live in
// the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7851 npm run shots:labels
// Writes the shots, manifest-labels.json and labels-report.json into SHOTS_DIR.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type Locator } from '@playwright/test';
import { test, expect, createWs, open, patch, post, say, uniq, tmp, events, tab, fakeRunnerSource, fakeMetricCollector, metricsUiOn, watchRunners, showAllColumns, COLLECTOR_SOURCES_DIR, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7851 npm run shots:labels');

// The whole file shares one server, so its tests run one after another; the scene workspace stays for
// the gallery tests and everything is archived in afterAll (the shared-server pattern of
// scripts/shots/rows-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // labels are small strips of text: shoot them at 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
async function shot(page: Page, name: string, loc?: Locator) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
}
const taken: string[] = [];
const extraWs: string[] = []; // the per-test workspaces (the tabs test), archived with the scene in afterAll
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];
// The same-tier ledger: tier name -> set of "size/weight/colour" triples seen anywhere it renders.
// The report test fails any tier that renders as more than one triple.
const tiers = new Map<string, Set<string>>();
const tierOf = (name: string, triple: string) => {
  if (!tiers.has(name)) tiers.set(name, new Set());
  tiers.get(name)!.add(triple);
};

// The panel at a given width: set on every try and let a beat pass before measuring, as in ux-shots.spec.ts.
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The tier audit, rows-offence style: one pass in the page over the checked selectors of the audited
// root. Every check names a selector and the computed values its tier carries: fontSize/weight, a
// colour token, letter-spacing in em (compared against the element's own computed size),
// text-transform, the mono family and the geometry (padding, the margin sides, column gap,
// border-box height, line-height). A check with no visible match is itself an offence: a vacuous pass
// is a skipped check. `fill` reads the SVG text paint of the graph labels. The audit never throws in
// the page; the collected offences fail the report test, and every audited element feeds the
// same-tier ledger.
type Check = {
  sel: string; min?: number; tier?: string; size?: string; weight?: string; color?: string; fill?: string;
  ls?: number; upper?: boolean; mono?: boolean; pad?: string; mt?: string; mb?: string; gap?: string; h?: number; lh?: string;
};
const AUDIT_FN = (root: Element | null, json: string) => {
  const checks = JSON.parse(json) as Check[];
  const out: { rule: string; path: string; detail: string }[] = [];
  const doc = root ?? document;
  const probe = (prop: string, val: string) => {
    const d = document.createElement('div');
    d.style.setProperty(prop, val);
    document.body.append(d);
    const v = String(getComputedStyle(d)[prop as never]);
    d.remove();
    return v;
  };
  const visible = (n: Element) => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  for (const c of checks) {
    const nodes = [...doc.querySelectorAll(c.sel)].filter(visible);
    if (nodes.length < (c.min ?? 1)) { out.push({ rule: 'the selector renders', path: c.sel, detail: `${nodes.length} visible, need ${c.min ?? 1}` }); continue; }
    for (const n of nodes) {
      const s = getComputedStyle(n);
      const path = `${c.sel} [${(n.textContent ?? '').trim().slice(0, 24)}]`;
      const bad = (rule: string, detail: string) => out.push({ rule, path, detail });
      if (c.size && s.fontSize !== c.size) bad('one size per tier', `font-size ${s.fontSize}, expected ${c.size}`);
      if (c.weight && s.fontWeight !== c.weight) bad('one weight per tier', `font-weight ${s.fontWeight}, expected ${c.weight}`);
      if (c.color && s.color !== probe('color', `var(${c.color})`)) bad('one colour per tier', `color ${s.color}, expected var(${c.color})`);
      if (c.fill && s.fill !== probe('fill', `var(${c.fill})`)) bad('one paint per tier', `fill ${s.fill}, expected var(${c.fill})`);
      if (c.mono && !s.fontFamily.includes('Mono')) bad('the mono label family', `font-family ${s.fontFamily}`);
      if (c.upper && s.textTransform !== 'uppercase') bad('the uppercase toolbar tier', `text-transform ${s.textTransform}`);
      if (c.ls !== undefined) {
        const px = parseFloat(s.letterSpacing);
        if (Number.isNaN(px) || Math.abs(px - c.ls * parseFloat(s.fontSize)) > 0.02) bad('the tier letter-spacing', `letter-spacing ${s.letterSpacing}, expected ${c.ls}em of ${s.fontSize}`);
      }
      if (c.pad && s.padding !== c.pad) bad('the tier padding', `padding ${s.padding}, expected ${c.pad}`);
      if (c.mt && s.marginTop !== c.mt) bad('the tier margin', `margin-top ${s.marginTop}, expected ${c.mt}`);
      if (c.mb && s.marginBottom !== c.mb) bad('the tier margin', `margin-bottom ${s.marginBottom}, expected ${c.mb}`);
      if (c.gap && s.columnGap !== c.gap) bad('the tier gap', `column-gap ${s.columnGap}, expected ${c.gap}`);
      if (c.h !== undefined && Math.round(n.getBoundingClientRect().height) !== c.h) bad('the tier height', `${Math.round(n.getBoundingClientRect().height)}px high, expected ${c.h}px`);
      if (c.lh && s.lineHeight !== c.lh) bad('the tier line-height', `line-height ${s.lineHeight}, expected ${c.lh}`);
      if (c.tier) (globalThis as unknown as { __tier: (t: string, v: string) => void }).__tier(c.tier, `${s.fontSize}/${s.fontWeight}${c.color ? `/${s.color}` : c.fill ? `/${s.fill}` : ''}`);
    }
  }
  return out;
};
async function audit(page: Page, screen: string, root: Locator | null, checks: Check[]) {
  await page.evaluate(() => { (globalThis as unknown as { __tier: unknown }).__tier = (t: string, v: string) => { const w = window as unknown as { __tiers?: Map<string, Set<string>> }; w.__tiers ??= new Map(); if (!w.__tiers.has(t)) w.__tiers.set(t, new Set()); w.__tiers.get(t)!.add(v); }; });
  const found = await (root ?? page.locator('body')).evaluate(AUDIT_FN, JSON.stringify(checks));
  for (const f of found) offences.push({ screen, ...f });
  for (const [t, vs] of await page.evaluate(() => [...((window as unknown as { __tiers?: Map<string, Set<string>> }).__tiers ?? [])].map(([t, vs]) => [t, [...vs]] as [string, string[]]))) for (const v of vs) tierOf(t, v);
  await page.evaluate(() => delete (window as unknown as { __tiers?: Map<string, Set<string>> }).__tiers);
}

const gitRepo = () => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
};

// The empty hero: the fresh server holds no workspace, so the page opens on the empty state. This
// test runs first: every later test creates workspaces, and the hero never comes back.
test('labels-hero-1: the empty hero, the app title and its lead line', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(page.locator('body')).toHaveClass(/empty/);
  const hero = page.locator('#empty');
  await expect(hero.locator('h2')).toHaveText('NO WORKSPACES');
  await expect(hero.locator('p')).toHaveText('Create a workspace to start.');
  await expect(hero.getByRole('button', { name: 'NEW WORKSPACE' })).toBeVisible();
  // the SETTINGS head button of the chrome joins the panel toolbar tier
  await expect(page.locator('#gear')).toHaveText('SETTINGS');
  await audit(page, 'labels-hero-1', null, [
    { sel: '#empty h2', size: '24px', weight: '700', color: '--cyan', ls: 0.3 },
    { sel: '#empty p', size: '16px', color: '--muted' },
    // the head SETTINGS button rides the #tabs button height (32px, status.css), not the 24px panel tier
    { sel: '#gear', tier: 'toolbar-label', size: '11.5px', weight: '600', color: '--cyan', upper: true, ls: 0.08, h: 32, pad: '0px 8px' },
  ]);
  await shot(page, 'labels-hero-1', hero);
});

// The scene: one workspace with every panel a label renders on. The checklist comes from the notes
// folder, the jobs from a fake runner source with a done row (so the Jobs head shows its Clear done
// toolbar label), the metrics from an approved collector with a group heading. The project folder
// gives the workspace its pins zone for the pin dialog test.
let WS = '';
let WS_NAME = '';
let MSRC: ReturnType<typeof fakeMetricCollector> | null = null;
test('scene: one workspace with the checklist, jobs, metrics and a project', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const notes = tmp('labnotes');
  WS_NAME = uniq('lab');
  WS = await createWs(page, WS_NAME, { project: gitRepo(), notes });
  const openLine = (text: string, you: boolean) => `- [ ] 01-02-2026 ${you ? '(you) ' : ''}${text}`;
  const doneLine = (text: string) => `- [x] ${text} verified 02-02-2026: ran npm test`;
  writeFileSync(join(notes, 'workspaces', WS, 'open-items.md'), [openLine('Send the weekly digest to the team', true), doneLine('Archive the old log exports')].join('\n') + '\n');
  const jobs = fakeRunnerSource();
  await jobs.approve(page);
  expect((await patch(page, '/api/runner-sources/enabled', { ws: WS, runnerSources: [jobs.name] })).ok()).toBe(true);
  jobs.set('run-1', { state: 'running', label: 'Job one', startedAt: Date.now() - 44 * 60_000 });
  jobs.set('done-1', { state: 'done', label: 'Job done', startedAt: Date.now() - 3600_000, finishedAt: Date.now() - 1800_000 });
  await watchRunners(page, WS, jobs.name, ['run-1', 'done-1']);
  MSRC = fakeMetricCollector();
  await MSRC.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: WS, metricCollectors: [MSRC.name] })).ok()).toBe(true);
  MSRC.set([
    { id: 'queue', label: 'Pending tasks', group: 'Throughput', value: 42, unit: 'jobs' },
    { id: 'lat', label: 'p95 latency', group: 'Throughput', value: 1.4, unit: 's' },
  ]);
  await metricsUiOn(page, WS, { groups: true });
  await open(page, WS_NAME);
  await expect(page.locator('#panels .pn')).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator('.pn-title')).toHaveText(['Jobs', 'Metrics', 'Open items']);
});

// The panels stack: the three panel heads side by side, every title on the one 17px/600 tier, the
// count chips on the title line, the last-check meta in mono and the toolbar labels (Clear done,
// the refresh glyph, Panel metrics, the settings gear) on the shared 24px uppercase button tier.
test('labels-panels-head-2: the panel titles, meta line and toolbar labels of the stack', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  showAllColumns(page);
  await open(page, WS_NAME);
  await panelWidth(page, 1000);
  const panels = page.locator('#panels');
  await expect(panels.locator('.pn')).toHaveCount(3);
  await expect(panels.getByRole('button', { name: 'Clear done' })).toBeVisible();
  await expect(panels.getByRole('button', { name: 'Panel metrics' })).toBeVisible();
  await expect(panels.getByRole('button', { name: 'Metrics panel settings' })).toBeVisible();
  await audit(page, 'labels-panels-head-2', panels, [
    { sel: '.pn-tog', min: 3, tier: 'panel-title', size: '17px', weight: '600', color: '--text', pad: '2px 8px 2px 12px', gap: '8px' },
    { sel: '.pn-title', min: 3, lh: '24px' },
    { sel: '.pn-meta', mono: true, size: '12px', color: '--muted' },
    { sel: '.pn-btn:not(.ms-gear)', min: 3, tier: 'toolbar-label', size: '11.5px', weight: '600', color: '--cyan', upper: true, ls: 0.08, h: 24, pad: '0px 8px' },
    // the settings gear of the Metrics head: the square icon slot of the tier, same text look without the label, its dropped side padding pinned below with the glyph
    { sel: '.pn-btn.ms-gear', min: 1, tier: 'icon-slot', size: '11.5px', weight: '600', color: '--cyan', upper: true, ls: 0.08, h: 24 },
  ]);
  // the gear glyph paints inside its square and centres: base.css fixes every bare svg to the viewport as the graph canvas, so the pin is part of the look, and the side padding the tier's text buttons keep would leave a 6px content box and bias the glyph right
  const gear = panels.locator('.pn-btn.ms-gear');
  await expect(gear.locator('svg')).toHaveCSS('position', 'static');
  // the poll redraw that rebuilds the heads can detach the button between the locator read and the
  // evaluate: keep reading until the box lands (the popovers loop pattern)
  let g: { pad: string; w: number; in: boolean; off: number } | null = null;
  await expect.poll(async () => {
    g = await gear.evaluate((b) => {
      if (!b.isConnected) return null;
      const s = b.querySelector('svg')!.getBoundingClientRect(), r = b.getBoundingClientRect();
      return s.width ? { pad: getComputedStyle(b).padding, w: s.width, in: s.x >= r.x && s.y >= r.y && s.right <= r.right && s.bottom <= r.bottom, off: s.x + s.width / 2 - (r.x + r.width / 2) } : null;
    }).catch(() => null);
    return !!g;
  }).toBe(true);
  expect(g!.pad, 'the gear square drops the tier side padding').toBe('0px');
  expect(g!.w, 'the gear glyph is the 14px icon').toBe(14);
  expect(g!.in, 'the gear glyph rect sits inside its button box').toBe(true);
  expect(Math.abs(g!.off), 'the gear glyph centres in its square').toBeLessThanOrEqual(0.5);
  await shot(page, 'labels-panels-head-2', panels);
});

// The jobs column headers: the wide sticky header row with its draggable label cells, one size and
// one weight for every column, the 10px text-indent air and the 22px row every header shares.
test('labels-jobs-columns-3: the jobs column header row', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  showAllColumns(page);
  await open(page, WS_NAME);
  await panelWidth(page, 1000);
  const head = page.locator('section.pn[data-panel="jobs"] .pn-wrap .ch');
  await expect(head.locator('.chc')).toHaveCount(8, { timeout: 15_000 });
  await audit(page, 'labels-jobs-columns-3', head, [
    { sel: '.chc', min: 8, tier: 'column-head', size: '12px', weight: '600', color: '--ch-fg', lh: '22px', h: 22 },
  ]);
  await shot(page, 'labels-jobs-columns-3', head);
});

// The metrics card: the collector identity tag over the top rule, the group heading on its own line
// and the row labels of the tile grid, each on its own caption tier.
test('labels-metrics-tiles-4: the tile captions, group heading and row labels of the metrics card', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await panelWidth(page, 1000); // pin the dock past the 640px container breakpoint of the tiles: the caption tier the wide dock carries is not the narrow one, and the default geometry sits 8px over the line
  const card = page.locator('section.pn[data-panel="metrics"] .ms');
  await expect(card.locator('.ms-tag')).toBeVisible();
  await expect(card.locator('.grp')).toHaveText('Throughput');
  await expect(card.locator('.mt .lb')).toHaveText(['Pending tasks', 'p95 latency']);
  await audit(page, 'labels-metrics-tiles-4', card, [
    { sel: '.ms-tag', tier: 'tag-11', size: '11px', weight: '500', color: '--muted', mono: true, h: 18, pad: '0px 8px' },
    { sel: '.grp', size: '12.5px', weight: '600', color: '--muted', mt: '12px', gap: '8px' },
    { sel: '.mt .lb', min: 2, size: '12px', weight: '400', color: '--muted' }, // the wide-dock caption tier of the min-width:640 container block (metrics.css); a dock under 640px keeps the 14px/500 default
  ]);
  // the tag floats above the block and never touches the group label's text: the straddling variant
  // painted the opaque tag over the 16px label row at the card's top
  const clear = await card.evaluate((el) => {
    const t = el.querySelector('.ms-tag')!.getBoundingClientRect();
    const g = el.querySelector('.grp')!.getBoundingClientRect();
    return Math.round(g.top - t.bottom);
  });
  expect(clear, 'the tag must clear the group label row').toBeGreaterThanOrEqual(0);
  await shot(page, 'labels-metrics-tiles-4', card);
});

// The status strip and the hint: the via label of the squad picker, the connection label and the
// fixed hint line at the bottom left, all on the muted --label colour of the strip.
test('labels-status-5: the status strip labels and the hint line', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  await expect(page.locator('#hint')).toHaveText('DRAG TO PAN · WHEEL TO ZOOM · DOUBLE-CLICK TO RESET');
  await audit(page, 'labels-status-5', null, [
    { sel: '#via', tier: 'status-label', size: '12px', weight: '400', color: '--label', ls: 0.04 },
    { sel: '#conn', tier: 'status-label', size: '12px', weight: '400', color: '--label', ls: 0.08 },
    { sel: '#hint', tier: 'hint-11', size: '11px', weight: '400', color: '--label', ls: 0.2 },
  ]);
  const [s, h] = [await page.locator('#status').boundingBox(), await page.locator('#hint').boundingBox()];
  const clip = { x: Math.min(s!.x, h!.x), y: Math.min(s!.y, h!.y), width: Math.max(s!.x + s!.width, h!.x + h!.width) - Math.min(s!.x, h!.x), height: Math.max(s!.y + s!.height, h!.y + h!.height) - Math.min(s!.y, h!.y) };
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'labels-status-5.png'), clip });
  taken.push('labels-status-5');
});

// The health legend: the popover above the strip, its current-state block and the seven state rows
// with the dim detail column, the legend head the one 14px/600 heading of the corpus.
test('labels-health-6: the health dot legend and its heading', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const pop = page.locator('.hpop');
  await expect(pop).not.toHaveClass(/open/);
  await page.locator('#health').hover();
  await expect(pop).toHaveClass(/open/);
  await expect(pop.locator('.hleg h4')).toHaveText('Health dot states');
  await expect(pop.locator('.hst')).toHaveCount(7);
  await audit(page, 'labels-health-6', pop, [
    { sel: 'h4', size: '14px', weight: '600', color: '--text', mt: '0px', mb: '4px' },
    { sel: '.hst', min: 7, size: '14px', h: 34, gap: '12px' },
    { sel: '.hst .wdet', min: 6, tier: 'caption-13', size: '13px', weight: '400', color: '--label' }, // one state carries no detail line
    { sel: '.hcur b', weight: '600' },
    { sel: '.hcur .hlines i', color: '--label' },
  ]);
  const [s, p] = [await page.locator('#status').boundingBox(), await pop.boundingBox()];
  const clip = { x: Math.min(s!.x, p!.x), y: Math.min(s!.y, p!.y), width: Math.max(s!.x + s!.width, p!.x + p!.width) - Math.min(s!.x, p!.x), height: Math.max(s!.y + s!.height, p!.y + p!.height) - Math.min(s!.y, p!.y) };
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'labels-health-6.png'), clip });
  taken.push('labels-health-6');
  await page.mouse.move(1, 1);
  await expect(pop).not.toHaveClass(/open/);
});

// The tabs: a second workspace puts two names on the bar, the active one on the --text colour, the
// inactive on the muted --label colour, both on the one tab-label tier.
test('labels-tabs-7: the workspace tab names, active and inactive', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const otherName = uniq('labtab');
  extraWs.push(await createWs(page, otherName));
  await open(page, otherName);
  await expect(tab(page, WS_NAME)).toBeVisible();
  await expect(tab(page, otherName)).toHaveClass(/active/);
  await audit(page, 'labels-tabs-7', page.locator('#tabs'), [
    { sel: 'button:not(.active)', min: 1, tier: 'tab-label', size: '14px', weight: '600', color: '--label', ls: 0.08, pad: '6px 16px 6px 12px', gap: '8px' },
    { sel: 'button.active', size: '14px', color: '--text' },
  ]);
  await shot(page, 'labels-tabs-7', page.locator('#tabs'));
});

// The graph: a spawned agent puts a node with its sub-label next to the core disc, the node names on
// the 15px node tier, the sub-labels on the 12px caption tier, the core's own label the biggest text
// of the canvas. The node is clicked before the shot, so the clip takes the core and the SELECTED
// node together and the var(--text) selection paint is visible in the png, not only in the ledger.
test('labels-graph-8: the node labels, sub-labels and the core label', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await say(page, WS, 'tool mcp__jarvis__spawn_agent {"name":"coder","task":"sleep 60000"}');
  const spawnedId = () => events(WS).find((e) => e.type === 'spawned' && e.agent.name === 'coder')?.agent.id;
  await expect.poll(spawnedId).toBeTruthy();
  const node = page.locator('#nodes .node', { hasText: 'coder' });
  await expect(node).toHaveClass(/running/);
  await expect(node.locator('.sub')).toBeVisible();
  await audit(page, 'labels-graph-8', null, [
    { sel: '.node text:not(.sub):not(.st):not(.act)', min: 1, tier: 'node-name', size: '15px', weight: '400', fill: '--text' },
    { sel: '.node .sub', min: 1, tier: 'graph-sub', size: '12px', weight: '400', fill: '--cyan' }, // a running node sets --c to the bright cyan; the idle and stopped states paint var(--label) instead (graph-shots)
    { sel: '#core > text', size: '22px', weight: '600', fill: '--text', ls: 0.3 }, // the JARVIS label; the badge text is the 12px tier of the graph
  ]);
  // the selected state rides the same token set: the clicked node paints its name var(--text) and
  // bold, its own tier in the ledger (the fold of the old raw-white selection paint), and the shot
  // below shows it: the selection is pinned in frame before the png is taken
  await node.press('Enter'); // the graph keeps moving and the node can sit under the core disc, so no click (the select key path, archive-shots pattern)
  await expect(node).toHaveClass(/selected/);
  const name = node.locator(':scope > text:not(.sub):not(.st):not(.act)'); // direct child: the badge's own text nest is not the name
  await expect(name).toBeVisible(); // the selected node's name text is in the shot, not only its style
  await audit(page, 'labels-graph-8', null, [
    { sel: '.node.selected text:not(.sub):not(.st):not(.act)', min: 1, tier: 'node-name-selected', size: '15px', weight: '600', fill: '--text' },
  ]);
  // selection switches #nodes to the focus layout, so the node travels for .8s (transform transition)
  // and the lock-on reticle runs its .35s scale-in: wait both out before any box is read. The reticle
  // (#lock, the two dashed circles around the selected node) and the dashed halo keep animating
  // forever, so their boxes are read too and the assert-before-shoot below covers the stable
  // surfaces (core, ring, name, sub): the png cannot slice the node by construction (the
  // empties/spark inFrame lesson)
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(1500);
  await expect.poll(async () => {
    const box = await page.evaluate(() => {
      const e = document.querySelector('.node.selected .ring');
      return e ? e.getBoundingClientRect().toJSON() : null;
    });
    await page.waitForTimeout(150);
    const box2 = await page.evaluate(() => {
      const e = document.querySelector('.node.selected .ring');
      return e ? e.getBoundingClientRect().toJSON() : null;
    });
    return JSON.stringify(box) === JSON.stringify(box2);
  }, { timeout: 10_000, message: 'the selected node ring never settles' }).toBe(true);
  // the frame is the full page: the graph canvas spans the whole window, the tab strip spans its
  // top and the right panel and the composer sit hard against its right and bottom edges, so any
  // smaller rect slices some element mid-glyph (the strip at the top, the gear and the panel's
  // close cross at the right, the composer's SEND at the bottom). A frame edge may only fall
  // where nothing is painted, and the full page is the only such rect here: every touched
  // element is whole by construction. The boxes below stay: they prove every graph surface
  // exists, and the in-frame assert below pins them all inside the frame.
  const boxes = await page.evaluate(() => {
    const out: { s: string; b: [number, number, number, number] }[] = [];
    for (const [s, e] of [['core', document.querySelector('#core')], ['ring', document.querySelector('.node.selected .ring')], ['name', document.querySelector('.node.selected > text:not(.sub):not(.st):not(.act)')], ['sub', document.querySelector('.node.selected > text.sub')], ['lock', document.querySelector('#lock')], ['halo', document.querySelector('.node.selected .halo')], ['tabs', document.querySelector('#tabs')]] as [string, Element | null][]) {
      if (!e) continue;
      const r = e.getBoundingClientRect();
      out.push({ s, b: [r.x, r.y, r.width, r.height] });
    }
    return out;
  });
  expect(boxes.map((x) => x.s)).toEqual(['core', 'ring', 'name', 'sub', 'lock', 'halo', 'tabs']); // every surface has a box
  const clip = await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight }));
  // assert-before-shoot, no wait in between: the stable surfaces sit fully inside the clip
  const escaped = await page.evaluate(([cx, cy, cw, ch]) => {
    const bad: string[] = [];
    for (const [s, e] of [['ring', document.querySelector('.node.selected .ring')], ['name', document.querySelector('.node.selected > text:not(.sub):not(.st):not(.act)')], ['sub', document.querySelector('.node.selected > text.sub')], ['tabs', document.querySelector('#tabs')]] as [string, Element | null][]) {
      if (!e) { bad.push(`${s} missing`); continue; }
      const r = e.getBoundingClientRect();
      if (!(r.x >= cx - 1 && r.y >= cy - 1 && r.x + r.width <= cx + cw + 1 && r.y + r.height <= cy + ch + 1)) bad.push(`${s} ${JSON.stringify([r.x, r.y, r.width, r.height])} escapes ${JSON.stringify([cx, cy, cw, ch])}`);
    }
    return bad;
  }, [clip.x, clip.y, clip.width, clip.height]);
  expect(escaped, 'a graph surface escapes the clip').toEqual([]);
  await page.screenshot({ path: join(dir!, 'labels-graph-8.png'), clip });
  taken.push('labels-graph-8');
});

// The agent log head: the arbiter's own panel, the 20px title, the context figure of the meta line on
// the 12px --label tier and the two card rows below it on the same tier.
test('labels-log-9: the agent log title, meta line and the card rows', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [WS]); // the card rows are the shot's subject, hidden by the off-by-default Agent run details toggle
  await open(page, WS_NAME);
  await page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
  await expect(page.locator('#panel.open')).toHaveCount(1);
  await expect(page.locator('#stepprompt summary')).toHaveText('System prompt'); // the arbiter's two-row card
  await expect(page.locator('#taskrow')).toBeHidden(); // its stored task is empty: no Task row
  await expect(page.locator('#cwdrow')).toBeVisible();
  await expect(page.locator('#cwdrow summary')).toHaveText('Working folder');
  await audit(page, 'labels-log-9', page.locator('#panel'), [
    { sel: 'header h2', size: '20px', ls: 0.1 },
    { sel: '#pmeta', tier: 'field-label', size: '12px', weight: '400', color: '--label', ls: 0.1 },
    { sel: '#stepprompt', tier: 'field-label', size: '12px', weight: '400', color: '--label', pad: '2px 12px' },
    { sel: '#cwdrow', tier: 'field-label', size: '12px', weight: '400', color: '--label', pad: '2px 12px' },
  ]);
  // the panel carries its own squeezed copy of the panels stack between the head and the card;
  // at the panel's narrow width its chips ellipsize (the documented tight-head rule), which reads as
  // clipped glyphs in a close crop. The stack is shot whole at its own width in labels-panels-head-2,
  // so the log-head crop hides the copy and keeps the head and the card tight.
  await page.evaluate(() => { const p = document.querySelector('#panel #panels'); if (p) (p as HTMLElement).style.display = 'none'; });
  await page.waitForTimeout(120);
  const [h, t] = [await page.locator('#panel header').boundingBox(), await page.locator('#cardsep').boundingBox()];
  const clip = { x: h!.x, y: h!.y, width: Math.max(h!.width, t!.width), height: t!.y + t!.height - h!.y };
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'labels-log-9.png'), clip });
  taken.push('labels-log-9');
});

// The pin dialog: the two field labels with their hint lines, opened through the real path (the
// + PIN tag of the orbit zone), not through showModal.
test('labels-pin-10: the pin dialog field labels and hints', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const add = page.locator('#orbit .sat.add');
  await page.locator('#orbit .col:has(.add) .zone-bg').first().hover({ position: { x: 2, y: 2 } });
  await expect(add).toHaveCSS('opacity', '1');
  await add.click();
  const dlg = page.locator('#pinDlg');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('label')).toHaveCount(2);
  await expect(dlg.locator('label .hint')).toHaveCount(2);
  await audit(page, 'labels-pin-10', dlg, [
    { sel: 'label', min: 2, tier: 'field-label', size: '12px', weight: '400', color: '--label', ls: 0.15, mt: '14px', mb: '6px' },
    { sel: 'label .hint', min: 2, size: '12px', color: '--label' },
  ]);
  await shot(page, 'labels-pin-10', dlg);
  await dlg.getByRole('button', { name: 'CANCEL' }).click();
  await expect(dlg).toBeHidden();
});

// The via entry of the Squads dialog (pick mode): its question line, the squad names on the 600 row
// tier and the muted sub-lines on the 12px caption tier.
test('labels-squad-pick-11: the squad pick question line, names and sub-lines', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await page.locator('#via').click();
  const dlg = page.locator('#squads');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.sp-name').first()).toContainText('Default squad'); // the CURRENT tag rides the same name line
  await expect(dlg.locator('.sp-sub').first()).toBeVisible();
  await audit(page, 'labels-squad-pick-11', dlg, [
    { sel: '#squadListQ', size: '15px', color: '--text', pad: '0px 6px 10px' },
    { sel: '.sp-name', min: 1, size: '15px', weight: '600', color: '--text' },
    { sel: '.sp-sub', min: 1, tier: 'caption-12', size: '12px', weight: '400', color: '--muted' },
  ]);
  await shot(page, 'labels-squad-pick-11', dlg);
  await dlg.getByRole('button', { name: 'CANCEL' }).click();
  await expect(dlg).toBeHidden();
});

// The squads dialog: the Default column head over the radios of the list, the one column-header label
// of a dialog that is not one of the five connstyle dialogs.
test('labels-squads-list-12: the squads list and its column head', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const dlg = page.locator('#squads');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.sq-head')).toHaveText('Default');
  await expect(dlg.locator('.sq-row .sp-name').first()).toHaveText('Default squad');
  await audit(page, 'labels-squads-list-12', dlg, [
    { sel: '.sq-head', size: '12px', color: '--label', pad: '0px 6px 6px' },
  ]);
  await shot(page, 'labels-squads-list-12', dlg);
  await dlg.locator('.dlg-x').click();
  await expect(dlg).toBeHidden();
});

// The archived list: the group head with the workspace name, the caption columns (the count and the
// archived date) on the 12px caption tier.
test('labels-archived-13: the archived list names and captions', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const gone = await createWs(page, uniq('labgone'));
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws: gone })).ok()).toBe(true);
  await open(page, WS_NAME);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Archived workspaces…' }).click();
  const dlg = page.locator('#archived');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.agh')).toHaveCount(1, { timeout: 15_000 });
  await dlg.locator('.agh').click(); // the group head expands its rows, the dated ones carry the caption columns
  await expect(dlg.locator('.ard')).toHaveCount(1, { timeout: 15_000 });
  await audit(page, 'labels-archived-13', dlg, [
    { sel: '.agh', min: 1, color: '--cyan' },
    { sel: '.agc', min: 1, tier: 'archived-caption', size: '12px', weight: '400', color: '--text' },
    { sel: '.ard', min: 1, tier: 'archived-caption', size: '12px', weight: '400', color: '--text' },
  ]);
  await shot(page, 'labels-archived-13', dlg);
  await dlg.locator('.dlg-x').click();
  await expect(dlg).toBeHidden();
});

// The rule sweep: no raw hex colour inside a label rule of the corpus families. The label selectors
// are pinned by name, so a hex that creeps into one of their blocks fails here, whatever compound
// selector carries it (.node.selected text is a node-name label rule, not an escape hatch). Only
// colour-bearing declarations count: the tab mask gradient's #000 is a mask, not a paint. Nothing
// is whitelisted: the one former exemption, the selected node's white label paint, is folded to
// var(--text) and pinned in the labels-graph-8 audit instead.
const FAMILY: [string, RegExp][] = [
  ['blocks.css', /\.pn-(h|tog|title|sum|meta|btn|step|ver|note)\b/],
  ['columns.css', /^\.chc?\b/],
  ['status.css', /#via\b|#conn\b|#hint\b|\.hpop\b/],
  ['tabs.css', /#tabs\b|\.tcost\b|\.mail\b|\.tn\b/],
  ['panel.css', /#panel (header )?h2|#pmeta\b|#taskrow\b|#cwdrow\b|#stepprompt\b|#panel hr\.sep\b|#log th\b|#log \.codeblock button|#log:not\(\.hide-ts\) \[data-ts\]::before/],
  ['graph.css', /\.node\b[^{]*?(text|\.sub|\.st|\.act)\b|#core text\b|\.badge(\.\w+)? text\b/],
  ['metrics.css', /\.ms-tag\b|\.ms \.grp\b|\.ms \.lb\b/],
  ['pins.css', /#pinDlg (label|\.hint)\b/],
  ['squads.css', /#squadListQ\b|#squadList \.sp-(name|sub|tag)\b|#squadList \.(sq-head|sq-newdef)\b/],
  ['archived.css', /#archivedList \.(agh|agn|arn|agc|ard|are)\b/],
  ['empty.css', /#empty\b/],
];
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const COLOR_PROP = /^(color|background|background-color|border|border-top|border-right|border-bottom|border-left|border-color|fill|stroke|outline|box-shadow)\s*:/;
const rulesOf = (css: string) => {
  const rules: { sel: string; decls: string }[] = [];
  const walk = (text: string) => {
    let i = 0;
    for (;;) {
      const o = text.indexOf('{', i);
      if (o < 0) return;
      const sel = text.slice(i, o).trim();
      let d = 1, j = o + 1;
      for (; j < text.length && d > 0; j++) { if (text[j] === '{') d++; else if (text[j] === '}') d--; }
      const body = text.slice(o + 1, j - 1);
      if (/^@(media|supports|container|layer)/.test(sel)) walk(body); // recurse: a rule inside a block keeps its own selector
      else rules.push({ sel, decls: body.trim() }); // @keyframes and friends land whole: their inner blocks are no label rules
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, '')); // a comment with a brace must not corrupt the parse
  return rules;
};
test('the label rules of every stylesheet ride the tokens: no raw hex outside tokens.css', () => {
  const cssDir = join(import.meta.dirname, '../../public/css');
  const found: string[] = [];
  for (const [f, fam] of FAMILY) {
    for (const { sel, decls } of rulesOf(readFileSync(join(cssDir, f), 'utf8'))) {
      if (!fam.test(sel)) continue;
      for (const d of decls.split(';')) {
        const decl = d.trim();
        if (!COLOR_PROP.test(decl) || !HEX.test(decl.replace(/url\([^)]*\)/g, ''))) continue;
        found.push(`${f}: ${sel.trim().split('\n').at(-1)} carries ${decl}`);
      }
    }
  }
  expect(found).toEqual([]);
});

// The self-check: every gallery png exists and is non-trivially sized, every tier renders as exactly
// one triple, no audit offence stands; the mapping lands in manifest-labels.json and the tier ledger
// with the offences in labels-report.json.
const SHOTS = [
  'labels-hero-1', 'labels-panels-head-2', 'labels-jobs-columns-3', 'labels-metrics-tiles-4',
  'labels-status-5', 'labels-health-6', 'labels-tabs-7', 'labels-graph-8', 'labels-log-9',
  'labels-pin-10', 'labels-squad-pick-11', 'labels-squads-list-12', 'labels-archived-13',
];
test('the report: every shot exists, every tier is one look, no offence stands', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
  const split: string[] = [];
  for (const [t, triples] of tiers) if (triples.size > 1) split.push(`${t}: ${[...triples].join(' vs ')}`);
  expect(split, 'a tier rendered as more than one look').toEqual([]);
  expect(offences.map((o) => `${o.screen} ${o.rule}: ${o.path} ${o.detail}`), 'the label audit found offences').toEqual([]);
});
test.afterAll(async () => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-labels.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'labels-report.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), tiers: Object.fromEntries([...tiers].map(([t, vs]) => [t, [...vs]])), offenceCount: offences.length, offences }, null, 2)}\n`);
  // The scene workspaces and the metric collector leave with the run: the server goes down with it,
  // but a bare multi-spec invocation shares one server, so nothing may stay behind (the rows pattern).
  if (!WS) return;
  const origin = `http://127.0.0.1:${process.env.E2E_PORT || 7798}`; // shots.config runs one worker, so the server sits on the base port
  const ctx = await request.newContext({ baseURL: origin });
  for (const ws of [WS, ...extraWs.splice(0)]) {
    await ctx.post('/api/stopall', { headers: { origin }, data: { ws } }).catch(() => {});
    const r = await ctx.post('/api/workspaces/archive', { headers: { origin }, data: { ws } });
    expect(r.ok(), `archiving ${ws}: ${r.status()} ${await r.text()}`).toBe(true);
  }
  await ctx.dispose();
  if (MSRC) for (const d of [MSRC.dir, join(COLLECTOR_SOURCES_DIR, MSRC.name)]) rmSync(d, { recursive: true, force: true });
});
