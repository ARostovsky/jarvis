// The scrollbar corpus gallery: every scrollable surface of the web UI with its scrollbar tier
// asserted before the png. The design is one global rule (base.css: thin standard bars, the thumb
// --line-strong on the --raised track) plus deliberate exceptions: the mockup dialog bodies hide
// their bar but keep the scroll (scrollbar-width: none: .dlg-list, .dlg-scroll, .md-list, #tabs),
// the squad-edit name list pins its own visible webkit bar (8px, the mockup thumb #2f8fb3) and the
// panel bodies reserve a stable gutter so a bar never shifts the columns. Chromium 121+ paints the
// standard bar and ignores the webkit pseudos wherever scrollbar-width/scrollbar-color is not auto,
// so the pins are computed styles, CSS-rule walks and scroll geometry; the pngs (the shots config
// drops --hide-scrollbars) paint the bars on the surfaces that show one and prove the hidden tiers
// show none. Not part of
// `npm run e2e`; the pngs are never referenced by docs prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7880 npm run shots:scroll
// Writes the shots, manifest-scroll.json and scroll-report.json into SHOTS_DIR.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, patch, say, uniq, fakeRunnerSource, fakeMetricCollector, jobsBlock, watchRunners, metricsCleanup, archivePolling, type Page } from '../../e2e/helpers.ts';
import { DATA_HOME } from '../../playwright.config.ts';
import { writeSquadsFile, testSquad } from '../../e2e/write-squads-file.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7880 npm run shots:scroll');

// One server for the whole file: the tests run one after another and every test cleans up its
// workspaces, runner sources and metric collectors (the shared-server pattern of the shots specs).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // bars are 8-10px strips: every shot of this spec is 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];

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
// The scrollbar tier of one element as one object: the computed overflow pair, the standard
// scrollbar-width and scrollbar-color, the gutter mode, and the width a classic bar takes from the
// content box on either axis (a vertical bar cuts clientWidth, a horizontal one clientHeight; the
// callers with bordered boxes account for the border).
const scrollTier = (loc: Locator) => loc.evaluate((e) => {
  const s = getComputedStyle(e);
  const el = e as HTMLElement;
  return { x: s.overflowX, y: s.overflowY, w: s.scrollbarWidth, c: s.scrollbarColor, g: s.scrollbarGutter, bar: Math.max(el.offsetWidth - el.clientWidth, el.offsetHeight - el.clientHeight) };
});
const off = (screen: string, rule: string, path: string, detail: string) => offences.push({ screen, rule, path, detail });

const made: string[] = [], srcs: string[] = [];
test.afterEach(async ({ page }) => {
  await page.keyboard.press('Escape');
  for (const ws of made.splice(0)) {
    await post(page, '/api/stopall', { ws }).catch(() => {});
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
  await archivePolling(page);
  for (const d of srcs.splice(0)) rmSync(d, { recursive: true, force: true });
  await metricsCleanup(page);
});

// The global thin tier: the * rule paints every standard bar with the thumb --line-strong on the
// --raised track, and a classic bar takes its width from the content box.
const expectThinBar = async (page: Page, loc: Locator, screen: string) => {
  const t = await scrollTier(loc);
  if (t.w !== 'thin') off(screen, 'the global scrollbar tier is thin', screen, `scrollbar-width ${t.w}`);
  const want = `${await tok(page, '--line-strong')} ${await tok(page, '--raised')}`;
  if (t.c !== want) off(screen, 'thumb --line-strong on the --raised track', screen, `scrollbar-color ${t.c}, want ${want}`);
  if (t.bar <= 0) off(screen, 'a classic bar takes width from the content box', screen, `bar width ${t.bar}`);
  return t;
};

// scroll-log-1: the chat pane with more lines than fit. The vertical thin bar sits inside #log; the
// page itself never scrolls (html/body overflow hidden, the invariant of the one-screen layout).
test('scroll-log-1: the chat log scrolls in itself with the thin global bar', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const name = uniq('scrlog'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  // every say is a turn: the say line, the answer, the status move (three log lines a turn).
  for (let i = 0; i < 14; i++) await say(page, ws, `say scroll scene turn ${i} of the log corpus`);
  const log = page.locator('#log');
  await expect.poll(() => log.locator('div').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(40);
  await expect.poll(() => log.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  const t = await expectThinBar(page, log, 'scroll-log-1');
  expect(t.y).toBe('auto');
  const pageScroll = await page.evaluate(() => `${getComputedStyle(document.documentElement).overflow} ${getComputedStyle(document.body).overflow}`);
  expect(pageScroll).toBe('hidden hidden'); // the app never scrolls as a page, only its panes do
  await shot(page, 'scroll-log-1', log);
});

// scroll-jobs-2: the Jobs panel body with 30 watched rows at a fixed 160px body height, on a real
// wide panel (900px: the default --panel-w is 440, the narrow tier, so the width must be set). The
// thin bar scrolls the body only, the stable gutter keeps the columns from shifting. The horizontal
// zone belongs to the WIDE grid tier (jobs.css arms overflow-x: auto inside @container panels
// (min-width: 640px), so the grid zone scrolls sideways as a whole); overflow-x computes to auto in
// every tier (overflow-y: auto clamps a visible overflow-x to auto), so the tiers are pinned by
// what actually differs: .pn-list lays out as grid at 900 and as the plain ul default at 440.
test('scroll-jobs-2: the Jobs panel body scrolls its 30 rows with a stable gutter', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const R = { ci: 'scroll-ci' };
  const ci = fakeRunnerSource({ description: 'Runs of the scroll corpus' }, undefined, R.ci);
  srcs.push(ci.dir);
  await ci.approve(page);
  const name = uniq('scrjobs'), ws = await createWs(page, name);
  made.push(ws);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [R.ci] })).ok()).toBe(true);
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const ids = Array.from({ length: 30 }, (_, i) => `scr-job-${String(i).padStart(2, '0')}`);
  for (const [i, id] of ids.entries()) ci.set(id, { state: 'running', label: `Release build ${String(i).padStart(2, '0')}`, startedAt: at((i % 60) + 1) });
  await watchRunners(page, ws, R.ci, ids);
  await page.addInitScript((w) => localStorage.setItem(`jarvis.panels.${w}`, JSON.stringify({ jobs: { collapsed: false, h: 160 } })), ws);
  await open(page, name);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(30, { timeout: 30_000 });
  // the wide grid tier: a real 900px panel (the rows spec panelWidth pattern; the default is the 440 narrow tier)
  const panelWidth = async (w: number) => {
    await expect.poll(async () => {
      await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
      await page.waitForTimeout(120);
      return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
    }).toBeLessThan(5);
  };
  await panelWidth(900);
  const list = jobsBlock(page).locator('.pn-list');
  if (await list.evaluate((e) => getComputedStyle(e).display) !== 'grid') off('scroll-jobs-2', 'the wide tier lays the list out as a grid', '.pn-list', `display ${await list.evaluate((e) => getComputedStyle(e).display)} at 900px`);
  const body = jobsBlock(page).locator('.pn-body');
  await expect.poll(() => body.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  const t = await expectThinBar(page, body, 'scroll-jobs-2');
  expect(`${t.y} ${t.g} ${t.x}`).toBe('auto stable auto'); // the gutter is reserved, so the bar never shifts the columns; overflow-x is the armed wide zone (and clamps to auto in every tier)
  await shot(page, 'scroll-jobs-2', body);
  // the narrow tier (the 440 default): the plain list replaces the grid (no display rule: the ul default)
  await page.evaluate(() => document.documentElement.style.removeProperty('--panel-w'));
  await expect.poll(async () => Math.abs((await page.locator('#panels').boundingBox())!.width - 440)).toBeLessThan(6); // the default --panel-w, back in the narrow tier (the box adds its own 2px)
  if (await list.evaluate((e) => getComputedStyle(e).display) !== 'block') off('scroll-jobs-2', 'the narrow tier drops the grid layout', '.pn-list', `display ${await list.evaluate((e) => getComputedStyle(e).display)} at 440px`);
});

// scroll-code-3: the code viewer of the Manifests tab with one 300-char manifest value. The .code-pre
// scrolls both ways with the thin global tier; its own scroll never bubbles to the dialog body.
test('scroll-code-3: the code viewer scrolls a long manifest line with the thin bar', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const src = fakeMetricCollector();
  const mf = join(src.dir, 'manifest.json');
  const m = JSON.parse(readFileSync(mf, 'utf8'));
  m.env.set.EXTRA = 'x'.repeat(300); // one pretty-printed line wider than the pane
  writeFileSync(mf, JSON.stringify(m));
  await src.approve(page);
  await page.goto('/');
  await page.evaluate(() => (window as any).openMetricCollectors());
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await dlg.locator('.md-list .md-row').first().click();
  await dlg.getByRole('tab', { name: 'Manifests' }).click();
  const pre = dlg.locator('.code-pre');
  await expect(pre).toBeVisible({ timeout: 30_000 });
  await expect(pre).toContainText('EXTRA');
  await expect.poll(() => pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0);
  const t = await expectThinBar(page, pre, 'scroll-code-3');
  expect(`${t.x} ${t.y}`).toBe('auto auto');
  await shot(page, 'scroll-code-3', dlg.locator('.code'));
});

// The 20 workspaces of the tabs and archived shots: created once for the tab strip, archived once
// for the Archived dialog. They never enter `made`: the archived test archives them itself.
const SCENE_WS: string[] = [];

// scroll-tabs-4: twenty workspace tabs in a 1000px strip. #tabs scrolls horizontally but shows no
// bar (scrollbar-width none, the webkit rule display none), so the strip keeps its full height.
test('scroll-tabs-4: the tab strip scrolls sideways with no bar at all', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1000, height: 800 });
  for (let i = 0; i < 20; i++) SCENE_WS.push(await createWs(page, `scr-w${String(i).padStart(2, '0')}`));
  await page.goto('/');
  const tabs = page.locator('#tabs');
  await expect(tabs.locator('button')).toHaveCount(21, { timeout: 30_000 }); // twenty workspaces plus New workspace
  await expect.poll(() => tabs.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0);
  const t = await scrollTier(tabs);
  if (t.x !== 'auto') off('scroll-tabs-4', 'the strip scrolls sideways', '#tabs overflow-x', t.x);
  if (t.w !== 'none' || t.bar !== 0) off('scroll-tabs-4', 'no bar shows and none takes width', '#tabs', `scrollbar-width ${t.w}, bar width ${t.bar}`);
  await shot(page, 'scroll-tabs-4', tabs);
});

// scroll-archived-5: the Archived dialog over the same twenty workspaces. The .dlg-list is the
// mockup tier: it scrolls (overflow-y scroll, the region is always scrollable) but no bar shows and
// none takes width, the fold is marked by the rows alone.
test('scroll-archived-5: the archived list scrolls twenty rows with no visible bar', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1000, height: 800 });
  for (const ws of SCENE_WS.splice(0)) await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Archived workspaces…' }).click();
  const list = page.locator('#archivedList');
  await expect(list).toBeVisible();
  await page.locator('#archSearch').fill('scr-w'); // the groups start collapsed: a search opens every matching group
  await expect.poll(() => list.locator('.ari').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(20); // the twenty rows landed and the search opened their group
  await expect.poll(() => list.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  const t = await scrollTier(list);
  if (t.y !== 'scroll' || t.w !== 'none' || t.bar !== 0) off('scroll-archived-5', 'the mockup bodies scroll with no bar', '#archivedList', `overflow-y ${t.y}, scrollbar-width ${t.w}, bar width ${t.bar}`);
  await shot(page, 'scroll-archived-5', page.locator('#archived'));
});

// scroll-names-6: the squad-edit delete-refusal card (a save refusal now lands as the short footer
// line inside the button bar). The name list is the one box with its own visible bar:
// scrollbar-width/color auto re-arm the webkit pseudos (8px, the mockup thumb #2f8fb3 on the --raised
// track), brighter than the global thin tier so the fold reads.
test('scroll-names-6: the squad-edit name list pins its own visible 8px bar', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  writeSquadsFile(DATA_HOME, { squads: [testSquad({ name: 'Default squad' })] });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const listDlg = page.locator('#squads');
  await expect(listDlg).toBeVisible();
  await listDlg.locator('.sq-row', { hasText: 'Default squad' }).getByRole('button', { name: 'EDIT' }).click();
  const dlg = page.locator('#squadEdit');
  await expect(dlg).toBeVisible();
  const names = Array.from({ length: 30 }, (_, i) => `- name-taken-${String(i).padStart(2, '0')}`).join('\n');
  await page.route('**/api/squads/delete', async (route) => {
    await route.fulfill({ status: 400, contentType: 'text/plain', body: `These workspaces hold this squad:\n${names}\nSwitch them first.` });
  });
  await dlg.getByRole('button', { name: 'DELETE SQUAD' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
  const ul = dlg.locator('.se-result .se-names');
  await expect(ul).toBeVisible();
  await expect(ul.locator('li')).toHaveCount(30);
  await expect.poll(() => ul.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  const t = await scrollTier(ul);
  if (t.w !== 'auto' || t.c !== 'auto') off('scroll-names-6', 'the box falls back to auto so the webkit rules apply', '.se-names', `scrollbar-width ${t.w}, scrollbar-color ${t.c}`);
  if (t.bar !== 8) off('scroll-names-6', 'the webkit rule pins an 8px bar', '.se-names', `bar width ${t.bar}`);
  await shot(page, 'scroll-names-6', dlg.locator('.se-result'));
  await page.unroute('**/api/squads/delete');
});

// scroll-runs-7: the Runners dialog, Logs tab. The run history list is overflow-y scroll, so its bar
// is always on (a reserved strip even at one run); the opened log view scrolls its own .log-pre with
// the thin global tier, never the dialog body.
test('scroll-runs-7: the run history keeps an always-on bar, the log view scrolls its own pre', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const R = { ci: 'scroll-runs' };
  const p = fakeRunnerSource({ description: 'Runs of the scroll corpus' }, undefined, R.ci);
  srcs.push(p.dir);
  await p.approve(page);
  const name = uniq('scrruns'), ws = await createWs(page, name);
  made.push(ws);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [R.ci] })).ok()).toBe(true);
  const id = 'scr-big-one';
  const fields = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field_${String(i).padStart(2, '0')}`, `value-${String(i).padStart(2, '0')}`]));
  p.set(id, { state: 'running', ...fields }); // every tick prints about 40 lines of pretty JSON
  await watchRunners(page, ws, R.ci, [id]);
  await open(page, name);
  await page.evaluate(() => (window as any).openRunnerSources());
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  await dlg.locator('.md-list .md-row').first().click();
  const d = dlg.locator('.md-detail');
  await expect(d).toBeVisible();
  await d.locator('.dtab[data-tab="logs"]').click();
  const runsList = d.locator('.runs-list');
  await expect(runsList.locator('.runs-row').first()).toBeVisible({ timeout: 30_000 });
  const rt = await scrollTier(runsList);
  if (rt.y !== 'scroll' || rt.bar <= 2) off('scroll-runs-7', 'the run history keeps an always-on bar', '.runs-list', `overflow-y ${rt.y}, bar width ${rt.bar} (2px is the border alone)`);
  await runsList.locator('.runs-row').first().click();
  const view = d.locator('.log-view');
  await expect(view).toBeVisible();
  await expect.poll(async () => d.locator('.log-line').count(), { timeout: 90_000 }).toBeGreaterThan(60);
  const pre = d.locator('.log-pre');
  await expect.poll(() => pre.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  const pt = await expectThinBar(page, pre, 'scroll-runs-7');
  expect(`${pt.x} ${pt.y}`).toBe('auto auto');
  await shot(page, 'scroll-runs-7', view);
});

// The static scrollers of the index markup: every one carries its documented tier, computed, even
// before any dialog opens. The dynamic ones (.md-list, .md-detail, .pl-scroll, .mt-left, .mt-right,
// .se-panel) are pinned by their shots and the rule sweep below.
test('every static scroll container carries its documented tier', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/');
  const T = (sel: string) => scrollTier(page.locator(sel));
  // the mockup bodies: the region scrolls, no bar shows, none takes width
  for (const sel of ['#newwsForm', '#pinForm', '#escBody', '#archivedList', '#squadList']) {
    const t = await T(sel);
    if (t.y !== 'scroll' || t.w !== 'none' || t.bar !== 0) off('static tiers', 'the mockup dialog bodies scroll with no bar', sel, `overflow-y ${t.y}, scrollbar-width ${t.w}, bar width ${t.bar}`);
  }
  // the md viewer pane column: the squads F10 exception, it scrolls whole documents and shows its thumb
  const md = await T('#mdPanes');
  if (md.y !== 'scroll' || md.w !== 'auto') off('static tiers', 'the viewer pane column scrolls with its own visible bar', '#mdPanes', `overflow-y ${md.y}, scrollbar-width ${md.w}`);
  const toast = await T('#toast span');
  if (toast.x !== 'auto' || toast.y !== 'auto' || toast.w !== 'thin') off('static tiers', 'a toast scrolls its own text with the global tier', '#toast span', `${toast.x}/${toast.y}/${toast.w}`);
  for (const sel of ['#choiceText', '#stepprompt pre', '#taskrow pre', '#cwdrow pre']) {
    const t = await T(sel);
    if (t.x !== 'auto' || t.y !== 'auto' || t.w !== 'thin') off('static tiers', 'the pre views scroll with the global tier', sel, `${t.x}/${t.y}/${t.w}`);
  }
  const log = await T('#log');
  if (log.y !== 'auto' || log.w !== 'thin') off('static tiers', 'the chat pane scrolls with the global tier', '#log', `overflow-y ${log.y}, scrollbar-width ${log.w}`);
});

// The rule sweep: every scrollbar declaration of every stylesheet sits in its documented tier, the
// webkit pseudo rules paint from the tokens, and no raw hex hides in a scrollbar rule except the one
// documented mockup thumb. Rules inside an @media or @container block carry its condition in their
// key, so the same selector under two conditions cannot silently absorb a drift in the other block.
// A
// declaration off the table is a drift, even one that renders fine.
const CSS_FILES = ['archived.css', 'base.css', 'blocks.css', 'columns.css', 'composer.css', 'connections.css', 'dialog.css', 'dlgkit.css', 'empty.css', 'graph.css', 'jobs.css', 'menu.css', 'mdview.css', 'metric-collectors.css', 'metrics.css', 'panel.css', 'pins.css', 'pipeline.css', 'pipelines-dialog.css', 'runners.css', 'squads.css', 'status.css', 'tabs.css', 'tokens.css', 'workspace-dialogs.css', 'wssetup.css'];
test('the rule sweep: every scrollbar rule sits in its documented tier', async ({ page }) => {
  const OK = new Set([
    'base.css * scrollbar-width thin',
    'base.css * scrollbar-color var(--line-strong) var(--raised)',
    'tabs.css #tabs::-webkit-scrollbar display none',
    'status.css #tabs scrollbar-width none',
    'dlgkit.css .dlg-body > .dlg-list scrollbar-width none',
    'dlgkit.css .dlg-scroll scrollbar-width none',
    'dlgkit.css .md-list scrollbar-width none',
    'dlgkit.css @container dlg(max-width:900px) .md-list scrollbar-width thin', // the narrow strip: a cut edge with no bar reads as a bug
    'blocks.css .pn-body scrollbar-gutter stable', // the appearing bar never shifts the columns
    'squads.css #squadEdit .se-result .se-names scrollbar-width auto',
    'squads.css #squadEdit .se-result .se-names scrollbar-color auto',
    'squads.css #squadEdit .se-result .se-names::-webkit-scrollbar width 8px',
    'squads.css #squadEdit .se-result .se-names::-webkit-scrollbar-track background var(--raised)',
    'squads.css #squadEdit .se-result .se-names::-webkit-scrollbar-thumb background #2f8fb3', // the mockup thumb (F10 .sl), brighter than --cyan-dim
    'composer.css #askPanes scrollbar-width none', // the ask pane column: the dialog frame stays the only chrome
    'composer.css #askRail scrollbar-width none', // the ask rail: many tabs scroll, the rail shows no bar
    'mdview.css #mdStrip scrollbar-width none', // the docs strip: many tabs scroll, the strip shows no bar
    'mdview.css #mdPanes scrollbar-width auto',
    'mdview.css #mdPanes scrollbar-color auto',
    'mdview.css #mdPanes::-webkit-scrollbar width 8px',
    'mdview.css #mdPanes::-webkit-scrollbar-track background var(--raised)',
    'mdview.css #mdPanes::-webkit-scrollbar-thumb background #2f8fb3', // the squads F10 thumb, one look for every visible bar
  ]);
  // the one documented raw hex of the scrollbar rules: the F10 mockup thumb (and its mdview twin)
  const HEX_OK = new Set(['squads.css #squadEdit .se-result .se-names::-webkit-scrollbar-thumb #2f8fb3', 'mdview.css #mdPanes::-webkit-scrollbar-thumb #2f8fb3']);
  // One pass over a stylesheet: the flat walk skips the @media blocks (their inner rules are keyed
  // with the condition instead), the media walk reads only inside them.
  const walk = (css: string, key: (sel: string) => string, where: string) => {
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim().split('\n').at(-1)!.trim();
      if (sel.startsWith('@media')) continue;
      const webkit = sel.includes('::-webkit-scrollbar');
      for (const d of m[2].split(';')) {
        const s = d.trim();
        const sm = s.match(/^(scrollbar-width|scrollbar-color|scrollbar-gutter)\s*:\s*(.+)$/);
        if (sm && !OK.has(`${key(sel)} ${sm[1]} ${sm[2].trim()}`))
          off('css-sweep', 'every scrollbar declaration sits in its tier', `${key(sel)} ${sm[1]} ${sm[2].trim()}`, `a scrollbar rule off the documented table (${where})`);
        if (webkit || /scrollbar/.test(s)) {
          const bm = s.match(/^background(?:-color)?\s*:\s*(.+)$/);
          if (bm && !OK.has(`${key(sel)} background ${bm[1].trim()}`))
            off('css-sweep', 'the webkit track and thumb paint from the tokens', `${key(sel)} background ${bm[1].trim()}`, `a scrollbar surface off the documented table (${where})`);
          for (const h of s.matchAll(/#[0-9a-fA-F]{3,8}\b/g))
            if (!HEX_OK.has(`${key(sel)} ${h[0]}`))
              off('css-sweep', 'no raw hex in a scrollbar rule but the mockup thumb', `${key(sel)}`, `raw ${h[0]} (${where})`);
        }
      }
    }
  };
  for (const f of CSS_FILES) {
    const raw = (await (await page.request.get(`/css/${f}`)).text()).replace(/\/\*[\s\S]*?\*\//g, ''); // comments carry no rules
    // lift every @media and @container block out; the braces are balanced one level deep (a block
    // holds only rules). The spans are collected on the raw text first, then cut back to front so
    // the indices hold.
    const blocks: { start: number; end: number; cond: string; inner: string }[] = [];
    for (const m of raw.matchAll(/@(media|container)([^{]+)\{/g)) {
      const cond = `${m[1]} ${m[2].trim().replace(/\s+/g, '')}`;
      const open = m.index! + m[0].length;
      let depth = 1, i = open;
      while (i < raw.length && depth > 0) { if (raw[i] === '{') depth++; else if (raw[i] === '}') depth--; i++; }
      blocks.push({ start: m.index, end: i, cond, inner: raw.slice(open, i - 1) });
    }
    let flat = raw;
    for (const b of [...blocks].reverse()) flat = flat.slice(0, b.start) + flat.slice(b.end);
    for (const b of blocks) walk(b.inner, (sel) => `${f} @${b.cond} ${sel}`, 'inside a query block');
    walk(flat, (sel) => `${f} ${sel}`, 'top level');
  }
});

// The report: the sweep is clean and the gallery is complete.
const SHOTS = ['scroll-log-1', 'scroll-jobs-2', 'scroll-code-3', 'scroll-tabs-4', 'scroll-archived-5', 'scroll-names-6', 'scroll-runs-7'];
test('the report: every shot exists and the sweep is clean', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
  expect(offences, `scroll sweep offences:\n${JSON.stringify(offences, null, 2)}`).toEqual([]);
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
  writeFileSync(join(dir, 'manifest-scroll.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'scroll-report.json'), `${JSON.stringify({ shots: SHOTS, offenceCount: offences.length, offences }, null, 2)}\n`);
});
