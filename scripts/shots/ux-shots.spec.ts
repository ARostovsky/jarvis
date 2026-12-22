// Screenshots of every screen the UX polish changed, plus the automated layout self-check. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7810 npm run shots:ux   (starts its own fake-SDK server, see scripts/shots/shots.config.ts)
// Writes the 42 shots of the plan, layout-report.md and layout-report.json into SHOTS_DIR.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, patch, fakeRunnerSource, fakeMetricCollector, metricsUiOn, metricsBlock, jobsBlock, jobsWorkspace, watchRunners, openSetup, tab, DATA, COLLECTOR_SOURCES_DIR, type Page } from '../../e2e/helpers.ts';
import { RUNNER_SOURCES_DIR } from '../../playwright.config.ts';
import { caller, agentOf, specFile, block, line } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7810 npm run shots:ux');
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
async function shot(page: Page, file: string, loc?: Locator) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, file) });
  taken.push(file);
}

// The layout self-check: one pass in the page collects every offence (overflow, clipped text without a title,
// unequal button heights in one container, text contrast under AA). It never throws; the report lists what it found.
async function audit(page: Page, screen: string, rootSel: string) {
  for (let i = 0; i < 2; i++) {
    try {
      const found = await page.locator(rootSel).evaluate(AUDIT_FN);
      for (const o of found) offences.push({ screen, ...o });
      return;
    } catch { await page.waitForTimeout(300); } // a rebuild detached the root: one retry
  }
  offences.push({ screen, rule: 'the layout check ran', path: rootSel, detail: 'the root was detached on both tries, no rule could run' }); // a skipped screen shows as a failure, never as OK
}
const AUDIT_FN = (el: Element) => {
  const out: { rule: string; path: string; detail: string }[] = [];
  const cs = (n: Element) => getComputedStyle(n);
  const pathOf = (n: Element) => {
    const parts: string[] = [];
    let cur: Element | null = n;
    for (let i = 0; i < 4 && cur && cur !== el; i++, cur = cur.parentElement) {
      let p = cur.tagName.toLowerCase();
      if (cur.id) p += `#${cur.id}`;
      const cls = (cur.className || '').toString().trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.');
      if (cls) p += `.${cls}`;
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const visible = (n: Element) => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1 && cs(n).visibility !== 'hidden' && cs(n).display !== 'none'; };
  const all: Element[] = [];
  const walk = (n: Element) => { all.push(n); for (const c of n.children) walk(c); };
  walk(el);
  const leafText = (n: Element) => [...n.childNodes].some((c) => c.nodeType === 3 && (c.textContent || '').trim());
  // 1: no horizontal overflow. Skipped by design only: scrollers (a zone body with a wide table and everything
  // inside it) and ellipsis cutters (rule 2 checks their titles). An overflow hidden box is not skipped either:
  // when a descendant extends past its edge its content is cut, and rule 2 demands a title for leaf text.
  const inScroller = (n: Element) => { for (let a = n.parentElement; a && a !== el; a = a.parentElement) { const x = cs(a).overflowX; if (x === 'auto' || x === 'scroll') return true; } return false; };
  for (const n of all) {
    if (n === el || !visible(n)) continue;
    const s = cs(n);
    if (['auto', 'scroll'].includes(s.overflowX) || s.textOverflow === 'ellipsis' || inScroller(n)) continue;
    if (n.scrollWidth > n.clientWidth + 1) {
      // a sticky column header of a zone's sideways scroller still counts towards the scrollWidth of the
      // zone's outer boxes (its static position spans the wide grid) although the scroller clips it: an
      // element whose every wide descendant sits inside a scroller does not overflow visually
      const edge = n.getBoundingClientRect().left + n.clientWidth + 1;
      // same for the column resize strips: they sit along the wide grid, past the scroller's clip, but they
      // are a transparent hit area at rest and extend no visible content
      if (![...n.querySelectorAll('*')].some((c) => !inScroller(c) && !c.classList.contains('pn-cr') && c.getBoundingClientRect().right > edge)) continue;
      out.push({ rule: 'no horizontal overflow', path: pathOf(n), detail: `scrollWidth ${n.scrollWidth} > clientWidth ${n.clientWidth}` });
    }
  }
  // 2: text that is really clipped (an ellipsis, a line clamp or a plain hidden overflow) carries a title on itself or its row
  for (const n of all) {
    if (!visible(n) || !leafText(n)) continue;
    const s = cs(n);
    const cuts = s.textOverflow === 'ellipsis' || (s as unknown as { webkitLineClamp: string }).webkitLineClamp !== 'none' || s.overflowX === 'hidden' || s.overflowY === 'hidden';
    if (!cuts) continue;
    if (!(n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1)) continue;
    let titled = false, cur: Element | null = n;
    for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) if (cur.getAttribute?.('title')) { titled = true; break; }
    if (!titled) out.push({ rule: 'clipped text carries a title', path: pathOf(n), detail: `"${(n.textContent || '').trim().slice(0, 40)}" is cut with no title` });
  }
  // 3: buttons of one container share their height. Not counted: the fold toggle of a panel head (the title
  // line itself, not an action button) and a menu item that repeats its hint as a second line (taller by design).
  const groups = new Map<Element, Element[]>();
  for (const n of all) {
    if (n.tagName !== 'BUTTON' || !visible(n) || n.classList.contains('pn-tog') || n.querySelector(':scope > .sub')) continue;
    const parent = n.parentElement!;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent)!.push(n);
  }
  for (const [p, bs] of groups) {
    if (bs.length < 2) continue;
    const hs = bs.map((b) => Math.round(b.getBoundingClientRect().height));
    if (Math.max(...hs) - Math.min(...hs) > 1)
      out.push({ rule: 'equal button heights per container', path: pathOf(p), detail: bs.map((b, i) => `${((b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 20)) || '(icon)'}: ${hs[i]}`).join(', ') });
  }
  // 4: text contrast AA (4.5, or 3 for large text); disabled controls and placeholders are exempt
  const parse = (str: string) => { const m = str.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
  const over = (fg: { r: number; g: number; b: number; a: number }, bg: { r: number; g: number; b: number; a: number }) => {
    const a = fg.a + bg.a * (1 - fg.a);
    const mix = (f: number, b: number) => (a ? (f * fg.a + b * bg.a * (1 - fg.a)) / a : b);
    return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
  };
  const lum = (c: { r: number; g: number; b: number }) => { const ch = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b); };
  const bgOf = (n: Element) => {
    let acc = parse(getComputedStyle(document.documentElement).backgroundColor) || { r: 10, g: 17, b: 24, a: 1 };
    const chain: Element[] = [];
    for (let c: Element | null = n; c; c = c.parentElement) chain.unshift(c);
    for (const c of chain) { const col = parse(cs(c).backgroundColor); if (col && col.a > 0) acc = over(col, acc); } // the element's own fill counts: a filled button is measured against its fill
    return acc;
  };
  const off = (n: Element) => { for (let c: Element | null = n; c; c = c.parentElement) if ((c as unknown as { disabled?: boolean }).disabled || c.getAttribute?.('aria-disabled') === 'true') return true; return false; };
  for (const n of all) {
    if (!visible(n) || !leafText(n) || off(n)) continue;
    const s = cs(n);
    const fg = parse(s.color);
    if (!fg) continue;
    const bg = bgOf(n);
    const l1 = lum(over(fg, bg)), l2 = lum(bg.a >= 1 ? bg : over(bg, { r: 0, g: 0, b: 0, a: 1 }));
    const [mx, mn] = l1 >= l2 ? [l1, l2] : [l2, l1];
    const ratio = (mx + 0.05) / (mn + 0.05);
    const fs = parseFloat(s.fontSize), bold = parseInt(s.fontWeight, 10) >= 700;
    const need = fs >= 24 || (fs >= 18.66 && bold) ? 3 : 4.5;
    if (ratio < need - 0.01) out.push({ rule: `text contrast at least ${need}`, path: pathOf(n), detail: `ratio ${ratio.toFixed(2)}, "${(n.textContent || '').trim().slice(0, 30)}"` });
  }
  return out;
};

// The panel at a given width: set on every try and let a beat pass before measuring. A pending window-resize
// (setViewportSize just before) lands in between: its handler rewrites --panel-w from the stored geometry, so
// measuring at once can leave the shot and the audit at two different widths.
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The scene: fixed names, fixed startedAt values, so no text shifts between shots.
const WS_NAME = 'uxshots';
const BASE = Date.now();
const at = (minAgo: number) => new Date(BASE - minAgo * 60_000).toISOString();
const R = { ci: 'ci-runs', gh: 'github-prs', dw: 'deploy-watch', ls: 'legacy-sync', li: 'legacy-importer', td: 'train-daemon' };
const C = { ch: 'cluster-health', fp: 'flaky-probe', qd: 'queue-depth', ws: 'web-service' };
const scene: { runners: Record<string, ReturnType<typeof fakeRunnerSource>>; cols: Record<string, ReturnType<typeof fakeMetricCollector>>; ws: string; call: null | ReturnType<typeof caller> } = { runners: {}, cols: {}, ws: '', call: null };

const TICKETS = `pipeline: tickets-user
version: 2
escalate: {to: user}
source: {kind: list, items: [${[
  'T-101: Fix the login flow on the mobile layout',
  'T-102: Prepare the release notes for 1.4',
  'T-103: Rename the settings page so users find it',
  'T-104: Update the docs links after the move',
  'T-105: Drop the old cache entries on logout',
  'T-106: Add retry to the webhook sender',
  'T-107: Fix the flaky date parser test',
  'T-108: Migrate the build to Spring 7',
  'T-109: Keep the daemon alive between syncs',
  'T-110: Choose the active namespace from the editor',
].map((t) => { const [id, ...rest] = t.split(' '); return `{id: ${id.replace(/:$/, '')}, title: ${rest.join(' ')}}`; }).join(', ')}]}
goal: {done: all}
pool: 2
start: triage
steps:
  triage:
    agent: {name: triager, role: coder}
    workdir: none
    prompt: say triaging {{item.id}}
    on: {verified: done, failed: escalate}
`;
const REVIEWS = `pipeline: reviews-arbiter
version: 2
escalate: {to: arbiter}
source: {kind: list, items: [{id: R-9, title: Review the signature routing change}]}
goal: {done: all}
pool: 1
start: review
steps:
  review:
    agent: {name: reviewer, role: reviewer}
    workdir: none
    prompt: say reviewing {{item.id}}
    on: {verified: done, failed: escalate}
`;
const BROKEN = `pipeline: broken-spec
version: 2
source: {kind: list, items: [{id: d1, title: One}]}
goal: {done: all}
start: nope
steps:
  a:
    agent: {name: x, role: coder}
    prompt: p
    on: {verified: done}
`;

test('scene: runners, collectors, a workspace, jobs and a pipeline', async ({ page }) => {
  test.setTimeout(240_000);
  const r = scene.runners;
  r.ci = fakeRunnerSource({ description: 'Runs of the CI: builds, tests and deploys' }, undefined, R.ci);
  r.gh = fakeRunnerSource({ description: 'Open pull requests of the main repository', cancel: { args: ['--cancel', '{id}'] } }, undefined, R.gh);
  r.dw = fakeRunnerSource({ description: 'Watches the production deploy pipeline' }, undefined, R.dw);
  r.ls = fakeRunnerSource({ description: 'Old nightly sync of the legacy database' }, undefined, R.ls);
  r.li = fakeRunnerSource({ description: 'One-off import of the legacy tickets' }, undefined, R.li);
  r.td = fakeRunnerSource({ mode: 'daemon', description: 'Watches the training jobs of the GPU cluster' }, undefined, R.td);
  for (const k of ['ci', 'gh', 'dw', 'ls', 'td'] as const) await r[k].approve(page);
  expect((await patch(page, '/api/runner-sources/settings', { name: R.ls, globalEnabled: false })).ok()).toBe(true);
  scene.ws = await createWs(page, WS_NAME);
  expect((await patch(page, '/api/runner-sources/enabled', { ws: scene.ws, runnerSources: [R.ci, R.gh, R.td] })).ok()).toBe(true);

  const c = scene.cols;
  c.ch = fakeMetricCollector({}, undefined, C.ch);
  c.fp = fakeMetricCollector({}, undefined, C.fp);
  c.qd = fakeMetricCollector({}, undefined, C.qd);
  c.wsv = fakeMetricCollector({}, undefined, C.ws);
  c.ch.set([
    { id: 'up', label: 'Up', value: 99.9, unit: '%' },
    { id: 'err', label: 'Error rate', value: 3.1, unit: '%', state: 'warn' },
    { id: 'lat', label: 'Latency p99', value: 840, unit: 'ms', state: 'crit' },
    { id: 'rps', label: 'Requests per second', value: 128 },
    { id: 'mem', label: 'Memory', value: 71, unit: '%' },
    { id: 'disk', label: 'Disk free', value: 214, unit: 'GB' },
  ]);
  c.fp.set([{ id: 'probe', label: 'Probe latency', value: 12, unit: 'ms' }]);
  c.qd.set([{ id: 'depth', label: 'Queue depth', value: 12 }]);
  c.wsv.set([{ id: 'uptime', label: 'Uptime', value: 99.98, unit: '%' }, { id: 'slow', label: 'Slow requests', value: 3, default: false }]);
  for (const k of ['ch', 'fp', 'qd', 'wsv'] as const) await c[k].approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: scene.ws, metricCollectors: [C.ch, C.fp, C.qd, C.ws] })).ok()).toBe(true);
  await metricsUiOn(page, scene.ws);
  await open(page, WS_NAME);

  r.ci.set('build-88', { state: 'failed', label: 'Nightly backend build', step: 'test', error: 'tests failed: exit code 2', startedAt: at(180), finishedAt: at(120), progress: { done: 5, total: 7 }, costUsd: 1.2, link: `https://ci.test/${R.ci}/build-88` });
  r.ci.set('lint-12', { state: 'running', label: 'Lint and format check', step: 'lint', startedAt: at(44), progress: { done: 1, total: 4 }, detail: 'waiting for a free runner slot' });
  r.gh.set('pr-409', { state: 'running', label: 'PR 409: fix the login flow', step: 'review', startedAt: at(50), progress: { done: 3, total: 7 }, costUsd: 0.4, link: 'https://github.test/pr-409', detail: 'waiting for the review, 3 comments left under the change' });
  r.gh.set('pr-412', { state: 'running', label: 'PR 412: prepare the release notes', step: 'docs', startedAt: at(20), progress: { done: 1, total: 4 }, link: 'https://github.test/pr-412', detail: 'the changelog needs the entries of the last two hotfixes before this can merge' });
  r.gh.set('pr-405', { state: 'done', label: 'PR 405: refactor the config loader', step: 'done', startedAt: at(300), finishedAt: at(240), link: 'https://github.test/pr-405' });
  r.gh.set('pr-401', { state: 'done', label: 'PR 401: update the docs links', step: 'done', startedAt: at(360), finishedAt: at(300), link: 'https://github.test/pr-401' });
  await watchRunners(page, scene.ws, R.ci, ['build-88', 'lint-12', 'fail-404']); // fail-404 has no row file: the runner goes stale
  await watchRunners(page, scene.ws, R.gh, ['pr-409', 'pr-412', 'pr-405', 'pr-401']);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(7); // fail-404 stays as an unknown row: the runner is stale
  await expect(metricsBlock(page).locator('.ms[data-src="flaky-probe"]')).toBeVisible(); // a good poll first, so the failure has a time
  c.fp.mode('exit');

  scene.call = caller(page, scene.ws);
  expect(await scene.call('pipeline_start', { spec: specFile('tickets-user', TICKETS) })).toContain('started tickets-user');
  const esc = (item: string) => scene.call!('pipeline_advance', { pipeline: 'tickets-user', item, verdict: 'failed', agent: agentOf(scene.ws, item) });
  await esc('T-101');
  await expect(line(page, 'tickets-user', 'T-102')).toHaveAttribute('data-state', 'running'); // the escalated item holds its own slot, the second one runs beside it
  await expect(line(page, 'tickets-user', 'T-101').locator('.pdecide')).toBeVisible();
  await esc('T-102');
  await scene.call('pipeline_advance', { pipeline: 'tickets-user', item: '@add', new_item: { id: 'hot-1', title: 'Hotfix: repair the broken link' } });
  await block(page, 'tickets-user').getByRole('button', { name: 'Open the Pipelines dialog' }).click(); // the queue belongs to the dialog now: the panel no longer narrates it
  await page.locator('#pipelinesDlg').getByRole('button', { name: 'Unfold the Queued section of pipeline tickets-user' }).click(); // the accordion folds the queue on the first open
  await expect(page.locator('#pipelinesDlg .pl-trow[data-item="hot-1"] .pl-tstep')).toHaveText('queued'); // the hand-added item waits in the queue table
  await page.locator('#pipelinesDlg .dlg-x').click();
});

test('the Runners dialog: global scopes, the unapproved runner, Approve, Disabled everywhere, the empty state, the focus ring', async ({ page }) => {
  test.setTimeout(120_000);
  const dlg = page.locator('#runners');
  const detail = () => dlg.locator('.md-detail');
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  await expect(dlg).toBeVisible();
  const gh = dlg.locator(`.md-row[data-name="${R.gh}"]`);
  await gh.click();
  await expect(detail().locator('h4 .rd-name')).toHaveText(R.gh);
  await detail().getByRole('tab', { name: 'Files' }).click(); // the code lives on the Files tab
  await expect(detail().locator('.code .code-tab').first()).toBeVisible();
  await shot(page, '01-runners-global-1400.png', dlg);
  await audit(page, '01-runners-global-1400.png', '#runners');
  await page.setViewportSize({ width: 900, height: 700 });
  await shot(page, '02-runners-global-900.png', dlg);
  await audit(page, '02-runners-global-900.png', '#runners');
  await page.setViewportSize({ width: 1900, height: 1000 });
  await shot(page, '03-runners-global-1900.png', dlg);
  await audit(page, '03-runners-global-1900.png', '#runners');
  // the unapproved runner: warning bar, Approve, the code tabs
  await page.setViewportSize({ width: 1400, height: 900 });
  const li = dlg.locator(`.md-row[data-name="${R.li}"]`);
  await li.click();
  await expect(detail().locator('.warnbar')).toBeVisible();
  const approve = detail().getByRole('button', { name: 'Approve' });
  await expect(approve).toBeEnabled();
  await shot(page, '04-runners-unapproved-1400.png', dlg);
  await audit(page, '04-runners-unapproved-1400.png', '#runners');
  await approve.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${R.li}`);
  // the note lives outside the dialog: close it while the note still shows (2.5 s), so the shot
  // really captures the note, then open the dialog again for the later steps
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  await shot(page, '16-approve-note-1400.png'); // the note over the app: the whole viewport
  await audit(page, '16-approve-note-1400.png', '#note');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  await expect(dlg).toBeVisible();
  // Disabled everywhere: the lower sublist with the switch on in the detail pane
  const ls = dlg.locator(`.md-row[data-name="${R.ls}"]`);
  await ls.click();
  await expect(detail().locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
  await shot(page, '43-disabled-everywhere-1400.png', dlg);
  await audit(page, '43-disabled-everywhere-1400.png', '#runners');
  // the empty state (a routed empty list, the server has runners)
  await page.route('**/api/runner-sources', (r) => r.fulfill({ json: { runnerSources: [], proposals: [], sourcesDir: RUNNER_SOURCES_DIR } }));
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(dlg.locator('.empty-state')).toBeVisible();
  await shot(page, '05-runners-empty-1400.png', dlg);
  await audit(page, '05-runners-empty-1400.png', '#runners');
  await page.unroute('**/api/runner-sources');
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(dlg.locator(`.md-row[data-name="${R.gh}"]`)).toBeVisible();
  // the focus ring on a dialog button, reached with the keyboard
  await dlg.locator(`.md-row[data-name="${R.gh}"]`).click();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const on = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return !!a && a.tagName === 'BUTTON' && !!a.closest('#runners'); });
    if (on) break;
  }
  await shot(page, '42-focus-ring-1400.png', dlg);
  await audit(page, '42-focus-ring-1400.png', '#runners');
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('Workspace setup, Runners tab: sublists, a changed row, the Jobs tab, Cancel job, the Logs tab, the log view, the dirty close bar', async ({ page }) => {
  test.setTimeout(120_000);
  const dlg = page.locator('#wsSetup');
  const foot = () => dlg.locator('.dlg-foot');
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await openSetup(page, scene.ws, 'runners');
  await expect(dlg).toBeVisible();
  const detail = () => dlg.locator('.ws-host:not(.off)').locator('.rd-detail, .md-detail').first();
  // sublists and one changed row with Undo
  await dlg.locator(`.md-row[data-name="${R.ci}"]`).click();
  await expect(dlg.locator('.ws-host:not(.off) .md-cap', { hasText: 'Not running here' })).toBeVisible();
  const sw = dlg.locator('.ws-host:not(.off) [role=switch]'); // the dialog keeps hidden hosts of other tabs
  await sw.click();
  await expect(dlg.locator(`.md-row[data-name="${R.ci}"]`)).toHaveClass(/chg/);
  await expect(foot().locator('.dlg-count')).toHaveText('Runners: 1 unsaved change');
  await shot(page, '06-setup-runners-1400.png', dlg);
  await audit(page, '06-setup-runners-1400.png', '#wsSetup');
  await dlg.locator('.md-undo').first().click();
  await expect(foot().locator('.dlg-count')).toHaveCount(0);
  // the list re-renders on every data change, so a row click can be lost: select until the detail follows
  const select = async (name: string) => {
    for (let i = 0; i < 5 && (await detail().locator('h4 .rd-name').textContent().catch(() => '')) !== name; i++) {
      await dlg.locator(`.md-row[data-name="${name}"]`).click().catch(() => {});
      await page.waitForTimeout(200);
    }
    await expect(detail().locator('h4 .rd-name')).toHaveText(name);
  };
  // the Jobs tab of github-prs
  await select(R.gh);
  const tab = async (name: string) => {
    for (let i = 0; i < 5; i++) {
      await detail().getByRole('tab', { name }).click().catch(() => {});
      if ((await detail().getByRole('tab', { name }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); return; }
    }
    throw new Error(`the ${name} tab never stayed selected`);
  };
  await tab('Jobs');
  await expect(detail().locator('.jr-tab[data-job="pr-409"]')).toBeVisible();
  await expect(detail().locator('.jr-tab[data-job="pr-405"]')).toBeVisible();
  await shot(page, '07-setup-runners-jobs-1400.png', dlg);
  await audit(page, '07-setup-runners-jobs-1400.png', '#wsSetup');
  // the inline Cancel job confirmation
  await detail().locator('.jr-tab[data-job="pr-412"]').getByRole('button', { name: 'Cancel job' }).click();
  await expect(detail().locator('.jr-tab[data-job="pr-412"]')).toContainText('Stop pr-412 at the source?');
  await shot(page, '08-setup-runners-cancel-confirm-1400.png', dlg);
  await audit(page, '08-setup-runners-cancel-confirm-1400.png', '#wsSetup');
  await detail().locator('.jr-tab[data-job="pr-412"]').getByRole('button', { name: 'Keep' }).click();
  // the Logs tab
  await tab('Logs');
  await expect(detail().locator('.runs-row').first()).toBeVisible();
  await shot(page, '09-setup-runners-logs-1400.png', dlg);
  await audit(page, '09-setup-runners-logs-1400.png', '#wsSetup');
  // the log view of the failed run, the error line highlighted
  await select(R.ci);
  await tab('Jobs');
  await detail().locator('.jr-tab[data-job="build-88"]').getByRole('button', { name: 'Open log' }).click();
  await expect(detail().locator('.log-pre')).toContainText('tests failed: exit code 2');
  await expect(detail().locator('.log-line.e').first()).toBeVisible();
  await shot(page, '10-run-log-1400.png', dlg);
  await audit(page, '10-run-log-1400.png', '#wsSetup');
  // the dirty close bar
  await dlg.locator('.ws-tabs').getByRole('tab', { name: 'Metrics' }).click();
  await dlg.locator('.ws-tabs').getByRole('tab', { name: 'Runners' }).click();
  await select(R.ci);
  await tab('Settings'); // the log view of the failed run left the Logs tab open
  await dlg.locator('.ws-host:not(.off) input[aria-label="Poll every"]').fill('60');
  await page.keyboard.press('Escape');
  await expect(dlg.locator('.dlg-dirty-t')).toBeVisible();
  await shot(page, '11-setup-dirty-close-1400.png', dlg);
  await audit(page, '11-setup-dirty-close-1400.png', '#wsSetup');
  await foot().getByRole('button', { name: 'Discard' }).click();
  await expect(dlg).not.toBeVisible();
});

test('the Metric collectors dialog: facts, the failed box, the show mode segments, the empty state', async ({ page }) => {
  test.setTimeout(120_000);
  const selIn = (dlg: Locator, detail: () => Locator) => async (name: string) => {
    for (let i = 0; i < 5 && (await detail().locator('.coll-name').textContent().catch(() => '')) !== name; i++) {
      await dlg.locator(`.md-row[data-name="${name}"]`).click().catch(() => {});
      await page.waitForTimeout(200);
    }
    await expect(detail().locator('.coll-name')).toHaveText(name);
  };
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  // the global dialog: the detail facts and the code viewer
  const g = page.locator('#collectors');
  const gDetail = () => g.locator('.md-detail');
  const gSel = selIn(g, gDetail);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  await expect(g).toBeVisible();
  await gSel(C.ch);
  await gDetail().getByRole('tab', { name: 'Code' }).click(); // the new skeleton opens Settings; the code is its own peer tab
  await expect(gDetail().locator('.code .code-tab').first()).toBeVisible();
  await shot(page, '12-collectors-global-1400.png', g);
  await audit(page, '12-collectors-global-1400.png', '#collectors');
  await page.keyboard.press('Escape');
  await expect(g).not.toBeVisible();
  // the failed box and the show mode: the workspace scope (the global list carries no failures)
  const dlg = page.locator('#wsSetup');
  const detail = () => dlg.locator('.ws-host:not(.off) .md-detail');
  const sel = selIn(dlg, detail);
  await openSetup(page, scene.ws, 'collectors');
  await expect(dlg.locator(`.md-row[data-name="${C.fp}"] .chip`, { hasText: 'Failed' })).toBeVisible({ timeout: 15_000 });
  await sel(C.fp);
  await detail().getByRole('tab', { name: 'Settings' }).click(); // the Code click above left the shared tab state on Code
  await expect(detail().locator('.fail-box')).toBeVisible();
  await shot(page, '13-collectors-failed-1400.png', dlg);
  await audit(page, '13-collectors-failed-1400.png', '#wsSetup');
  await sel(C.ch);
  await detail().getByRole('tab', { name: 'Show Mode' }).click();
  await expect(detail().locator('.sm-row').first()).toBeVisible();
  await shot(page, '14-collectors-show-mode-1400.png', dlg);
  await audit(page, '14-collectors-show-mode-1400.png', '#wsSetup');
  await page.route('**/api/metric-collectors*', (r) => r.fulfill({ json: { metricCollectors: [], proposals: [], sourcesDir: COLLECTOR_SOURCES_DIR } }));
  await page.evaluate(() => (window as unknown as { loadMetricCollectors: () => void }).loadMetricCollectors());
  await expect(dlg.locator('.empty-state')).toBeVisible();
  await shot(page, '15-collectors-empty-1400.png', dlg);
  await audit(page, '15-collectors-empty-1400.png', '#wsSetup');
  await page.unroute('**/api/metric-collectors*');
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('Workspace setup: the Metrics tab', async ({ page }) => {
  test.setTimeout(120_000);
  const dlg = page.locator('#wsSetup');
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await openSetup(page, scene.ws, 'metrics');
  await expect(dlg).toBeVisible();
  await dlg.locator(`.mt-crow[data-name="${C.ch}"]`).click();
  const mrow = (l: string) => dlg.locator('.mt-rpane .mt-mrow', { hasText: l });
  await expect(mrow('Error rate')).toBeVisible();
  await mrow('Error rate').locator('input').uncheck();
  await expect(mrow('Error rate')).toHaveClass(/chg/);
  await shot(page, '17-setup-metrics-1400.png', dlg);
  await audit(page, '17-setup-metrics-1400.png', '#wsSetup');
  await dlg.locator('.mt-search').fill('rate');
  await expect(dlg.locator('.mt-rpane .mt-rname')).toContainText('match');
  await shot(page, '18-setup-metrics-search-1400.png', dlg);
  await audit(page, '18-setup-metrics-search-1400.png', '#wsSetup');
  await dlg.locator('.mt-clear').click();
  await dlg.getByRole('button', { name: 'Cancel' }).click(); // revert the Metrics tab, keep the dialog open
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('the menus: the workspace tab menu below the tab, the gear menu with its disabled item', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const menu = page.locator('#menu.open');
  await tab(page, WS_NAME).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Workspace setup…' })).toBeVisible();
  await shot(page, '20-tab-menu-1400.png');
  await audit(page, '20-tab-menu-1400.png', '#menu.open');
  await page.keyboard.press('Escape');
  // The item is disabled only with zero archived workspaces; earlier specs on a shared server
  // leave archived ones behind, so delete every one and let the 2 s poll re-disable the item.
  const list = await (await page.request.get('/api/workspaces')).json();
  for (const w of list.archived) await post(page, '/api/workspaces/archived/delete', { id: w.id, name: w.name });
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).archived.length).toBe(0);
  // The menu item reads the page's archivedCount, which only its 2 s refreshTabs poll updates: the
  // server being empty is not enough. The same refresh clears #emptyArchive's hidden flag, so wait
  // for that: by then archivedCount is 0 too and the menu builds the item disabled.
  await expect.poll(() => page.locator('#emptyArchive').evaluate((el) => (el as HTMLElement).hidden)).toBe(true);
  await page.locator('#gear').click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Archived workspaces…' }).first()).toHaveAttribute('aria-disabled', 'true');
  await shot(page, '21-settings-menu-1400.png');
  await audit(page, '21-settings-menu-1400.png', '#menu.open');
  await page.keyboard.press('Escape');
});

test('the panel zones: Jobs, Metrics, the pipeline and the log together, the divider, the fold, the runner filter', async ({ page }) => {
  test.setTimeout(120_000);
  const panels = page.locator('#panel');
  const J = jobsBlock(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await expect(block(page, 'tickets-user').locator('li.jr')).toHaveCount(2);
  await panelWidth(page, 700);
  await shot(page, '22-panel-zones-700.png', panels);
  await audit(page, '22-panel-zones-700.png', '#panel');
  await panelWidth(page, 440);
  await shot(page, '23-panel-zones-440.png', panels);
  await audit(page, '23-panel-zones-440.png', '#panel');
  await page.setViewportSize({ width: 1900, height: 1000 });
  await panelWidth(page, 1500);
  await shot(page, '24-panel-zones-1500.png', panels);
  await audit(page, '24-panel-zones-1500.png', '#panel');
  await page.setViewportSize({ width: 1400, height: 900 });
  await panelWidth(page, 700);
  const grip = J.locator('.pn-grip');
  await expect(grip).toBeVisible();
  await grip.hover();
  await shot(page, '25-panel-divider-hover-700.png', panels);
  await audit(page, '25-panel-divider-hover-700.png', '#panel');
  // the section re-renders every poll, which can eat a trusted click on the toggle: fold it with the handler itself
  await metricsBlock(page).locator('.pn-tog').evaluate((e) => (e as HTMLElement).click());
  await expect(metricsBlock(page)).toHaveClass(/collapsed/);
  await shot(page, '26-panel-folded-700.png', panels);
  await audit(page, '26-panel-folded-700.png', '#panel');
  await metricsBlock(page).locator('.pn-tog').evaluate((e) => (e as HTMLElement).click());
  // the runner filter: the stale runner selected (banner), then the dropdown open above the banner
  const jf = J.locator('button.jf');
  await jf.click();
  await page.locator('.jf-pop .jf-it', { hasText: R.ci }).click();
  await expect(J.locator('div.jb')).toBeVisible();
  await jf.click();
  await expect(page.locator('.jf-pop')).toBeVisible();
  await shot(page, '27-jobs-filter-700.png');
  await audit(page, '27-jobs-filter-700.png', '#panel');
  await audit(page, '27-jobs-filter-700.png', '.jf-pop');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1900, height: 1000 });
  await panelWidth(page, 1500);
  await expect(page.locator('.jf-pop')).toBeHidden();
  await jf.click();
  await expect(page.locator('.jf-pop')).toBeVisible();
  await shot(page, '28-jobs-filter-1500.png');
  await audit(page, '28-jobs-filter-1500.png', '#panel');
  await audit(page, '28-jobs-filter-1500.png', '.jf-pop');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1400, height: 900 });
  await panelWidth(page, 700);
  await jf.click();
  await page.locator('.jf-pop .jf-it').first().click(); // back to All runners
  // the click leaves the pointer over the column header row: its hover lights the header and every
  // resize strip, and the shot would read as a mid-drag state. Park it in the viewport corner.
  await page.mouse.move(0, 0);
  await J.locator('.pn-body').evaluate((e: HTMLElement) => { e.scrollLeft = 200; });
  await shot(page, '29-jobs-scrolled-700.png', panels);
  await audit(page, '29-jobs-scrolled-700.png', '#panel');
});

test('the Metrics panel: the list with warn and crit tints, the tile grid, the narrow header', async ({ page }) => {
  test.setTimeout(120_000);
  const M = metricsBlock(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await panelWidth(page, 700);
  await expect(M.locator('.ms[data-src="flaky-probe"]')).toHaveCount(0); // the failed collector is only a header chip
  await expect(M.locator('.chip', { hasText: '1 failed' })).toBeVisible();
  // the list layout needs a container under the 640px breakpoint, so the list shows at 620px panel width
  await panelWidth(page, 620);
  await expect(M.locator('.ms[data-src="cluster-health"] .mt', { hasText: 'Latency p99' })).toBeVisible();
  await shot(page, '30-metrics-list-620.png', M);
  await audit(page, '30-metrics-list-620.png', '#panels section.pn[data-panel="metrics"]');
  await page.setViewportSize({ width: 1900, height: 1000 });
  await panelWidth(page, 1500);
  await expect.poll(async () => (await M.boundingBox())!.width).toBeGreaterThan(1400);
  await shot(page, '31-metrics-tiles-1500.png', M);
  await audit(page, '31-metrics-tiles-1500.png', '#panels section.pn[data-panel="metrics"]');
  await page.setViewportSize({ width: 1400, height: 900 });
  await panelWidth(page, 440);
  await expect(M.locator('.pn-sum .pn-sum-1')).toBeVisible();
  await shot(page, '32-metrics-header-440.png', M);
  await audit(page, '32-metrics-header-440.png', '#panels section.pn[data-panel="metrics"]');
  await panelWidth(page, 700);
});

test('the pipeline panel: the table wide and narrow, the escalated row with Decide', async ({ page }) => {
  test.setTimeout(120_000);
  const P = block(page, 'tickets-user');
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await panelWidth(page, 700);
  await expect(P.locator('.pdecide').first()).toBeVisible();
  await shot(page, '33-pipeline-table-700.png', P);
  await audit(page, '33-pipeline-table-700.png', 'section.pn[data-panel="pipeline:tickets-user"]');
  await page.setViewportSize({ width: 1900, height: 1000 });
  await panelWidth(page, 1500);
  await shot(page, '34-pipeline-table-1500.png', P);
  await audit(page, '34-pipeline-table-1500.png', 'section.pn[data-panel="pipeline:tickets-user"]');
  await page.setViewportSize({ width: 1400, height: 900 });
  await panelWidth(page, 700);
  // a genuinely escalated state for the shot: answer one seeded escalation (Skip T-102, like the
  // Decide dialog; T-101 stays escalated, the next test shoots its escalation dialog), so the pool
  // starts the next queued item (the scene's hotfix @add jumps the list backlog), then escalate
  // the running one too (and the shot differs from 33)
  const call = caller(page, scene.ws);
  await post(page, '/api/pipelines/tickets-user/resolve', { ws: scene.ws, item: 'T-102', action: 'skip' });
  const run = P.locator('li.pi[data-state="running"]');
  await expect(run).toHaveCount(1);
  const rid = await run.getAttribute('data-item');
  await call('pipeline_advance', { pipeline: 'tickets-user', item: rid!, verdict: 'failed', agent: agentOf(scene.ws, rid!) });
  await expect(P.locator(`li.pi[data-item="${rid}"]`)).toHaveAttribute('data-state', 'escalated');
  await expect(P.locator(`li.pi[data-item="${rid}"] .pdecide`)).toBeVisible();
  await shot(page, '35-pipeline-escalated-700.png', P);
  await audit(page, '35-pipeline-escalated-700.png', 'section.pn[data-panel="pipeline:tickets-user"]');
});

test('the Pipelines dialog and the escalation dialog', async ({ page }) => {
  test.setTimeout(180_000);
  const dlg = page.locator('#pipelinesDlg');
  // a second pipeline with an arbiter-only escalation, and an invalid catalog spec
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const call = caller(page, scene.ws); // the scene caller holds the closed page of the first test
  expect(await call('pipeline_start', { spec: specFile('reviews-arbiter', REVIEWS) })).toContain('started reviews-arbiter');
  await expect(line(page, 'reviews-arbiter', 'R-9')).toHaveAttribute('data-state', 'running');
  await call('pipeline_advance', { pipeline: 'reviews-arbiter', item: 'R-9', verdict: 'failed', agent: agentOf(scene.ws, 'R-9') });
  const catDir = join(DATA, 'workspaces', scene.ws, 'pipelines');
  mkdirSync(catDir, { recursive: true });
  writeFileSync(join(catDir, 'broken-spec.yaml'), BROKEN);
  await page.setViewportSize({ width: 1400, height: 900 });
  await block(page, 'tickets-user').getByRole('button', { name: 'Open the Pipelines dialog' }).click(); // the head title folds now: the dialog has its own head button
  await expect(dlg).toBeVisible();
  await dlg.locator('.md-row', { hasText: 'tickets-user' }).first().click();
  await expect(dlg.locator('.esc-item').first()).toBeVisible();
  await expect(dlg.locator('.md-row[data-name="broken-spec"] .chip')).toHaveText('Invalid');
  await shot(page, '36-pipelines-dialog-1400.png', dlg);
  await audit(page, '36-pipelines-dialog-1400.png', '#pipelinesDlg');
  await page.setViewportSize({ width: 900, height: 700 });
  await shot(page, '37-pipelines-dialog-900.png', dlg);
  await audit(page, '37-pipelines-dialog-900.png', '#pipelinesDlg');
  await page.setViewportSize({ width: 1400, height: 900 });
  await dlg.locator('.md-row', { hasText: 'reviews-arbiter' }).first().click();
  await expect(dlg.locator('.esc-item .esc-who', { hasText: 'Waiting for Jarvis (arbiter)' })).toBeVisible();
  await shot(page, '38-pipelines-arbiter-1400.png', dlg);
  await audit(page, '38-pipelines-arbiter-1400.png', '#pipelinesDlg');
  await dlg.locator('.md-row', { hasText: 'tickets-user' }).first().click();
  await dlg.getByRole('button', { name: 'Move to a step item T-101 of pipeline tickets-user' }).click();
  await expect(dlg.locator('.ans-move')).toBeVisible();
  await shot(page, '39-pipelines-move-step-1400.png', dlg);
  await audit(page, '39-pipelines-move-step-1400.png', '#pipelinesDlg');
  await dlg.getByRole('button', { name: 'Cancel moving item T-101 of pipeline tickets-user to a step' }).click();
  await dlg.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click(); // the pool line lives on the MANAGE tab
  await expect(dlg.locator('.pl-pool-t')).toHaveText('Pool: manual');
  await expect(dlg.locator('.pl-pool .pn-step-n')).toHaveValue('2'); // the stepper is the single number carrier (the scene's spec needs both items in flight)
  await shot(page, '40-pipelines-invalid-pool-1400.png', dlg); // the invalid spec row in the list, the pool text in the detail
  await audit(page, '40-pipelines-invalid-pool-1400.png', '#pipelinesDlg');
  await dlg.locator('.dlg-x').click();
  await expect(dlg).toBeHidden();
  await block(page, 'tickets-user').locator('.pn-tog').click(); // the head title folds: with two pipelines the section starts folded
  await expect(block(page, 'tickets-user').locator('.pdecide').first()).toBeVisible({ timeout: 15_000 }); // unfolded, with the escalated row
  const esc = page.locator('#escalateDlg');
  await line(page, 'tickets-user', 'T-101').getByRole('button', { name: 'Decide on T-101 of tickets-user' }).click();
  await expect(esc).toBeVisible();
  await expect(esc.locator('#escTitle')).toHaveText('T-101 needs you');
  await shot(page, '41-escalation-dialog-1400.png', esc);
  await audit(page, '41-escalation-dialog-1400.png', '#escalateDlg');
  await esc.locator('.dlg-x').click();
});

test('doc shots: the serial queue and the checks columns for docs/PIPELINES.md', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  // the queue: the first item works, the two behind it wait in line
  const q = await createWs(page, 'docqueue');
  await open(page, 'docqueue');
  const queue = `pipeline: ultimate\nversion: 2\nsource: {kind: list, items: [{id: IDEA-380221, title: Rename a record component, link: "https://tracker.test/IDEA-380221"}, {id: IJPL-71002, title: Keep the Gradle daemon alive, link: "https://tracker.test/IJPL-71002"}, {id: IDEA-379106, title: Migrate the build to Spring 7, link: "https://tracker.test/IDEA-379106"}]}\ngoal: {done: all}\npool: 3\nstart: review\nsteps:\n  review:\n    agent: {name: reviewer, role: reviewer, reuse: true, serial: true}\n    workdir: none\n    prompt: say reviewing {{item.id}}\n    on: {verified: done, failed: escalate}\n`;
  await caller(page, q)('pipeline_start', { spec: specFile('ultimate', queue) });
  await expect(line(page, 'ultimate', 'IJPL-71002').locator('.pst')).toHaveText('In line for review');
  await panelWidth(page, 440);
  await shot(page, 'doc-pipeline-queue.png', page.locator('#panels'));
  await post(page, '/api/workspaces/archive', { ws: q });
  // the checks: generic cluster and rollout sources, the columns beside the items
  const a = await jobsWorkspace(page), b = fakeRunnerSource();
  await b.approve(page);
  const items = [['api-1', 'Roll out the API service'], ['web-2', 'Roll out the web frontend'], ['jobs-3', 'Roll out the batch workers']];
  a.set('api-1', { state: 'running', fields: { ready: '3/3', namespace: 'prod-eu' } });
  a.set('web-2', { state: 'running', fields: { ready: '1/4', namespace: 'prod-eu' } });
  b.set('api-1', { state: 'done', progress: { done: 4, total: 4 } });
  b.set('web-2', { state: 'running', progress: { done: 1, total: 4 } });
  const yaml = `pipeline: deploys\nversion: 2\nsource: {kind: list, items: [${items.map(([id, title]) => `{id: ${id}, title: ${title}}`).join(', ')}]}\ngoal: {done: all}\npool: 3\nstart: deploy\nsteps:\n  deploy:\n    agent: {name: deployer, role: coder}\n    workdir: none\n    prompt: say deploying {{item.id}}\n    on: {verified: done, failed: escalate}\nchecks:\n  pods:\n    source: ${a.name}\n    id: "{{item.id}}"\n    columns:\n      - {key: ready, label: Pods ready, field: fields.ready}\n      - {key: ns, label: Namespace, field: fields.namespace}\n  rollout:\n    source: ${b.name}\n    id: "{{item.id}}"\n    columns:\n      - {key: state, label: Rollout, field: state}\n      - {key: prog, label: Waves, field: progress}\n`;
  await caller(page, a.ws)('pipeline_start', { spec: specFile('deploys', yaml) });
  await expect(line(page, 'deploys', 'web-2').locator('[data-ck="c-pods-ready"]')).toHaveText('1/4');
  await panelWidth(page, 1100);
  await shot(page, 'doc-pipeline-checks.png', page.locator('#panels'));
});

test('the report: every shot exists', async () => {
  const want = ['01-runners-global-1400', '02-runners-global-900', '03-runners-global-1900', '04-runners-unapproved-1400', '05-runners-empty-1400', '06-setup-runners-1400', '07-setup-runners-jobs-1400', '08-setup-runners-cancel-confirm-1400', '09-setup-runners-logs-1400', '10-run-log-1400', '11-setup-dirty-close-1400', '12-collectors-global-1400', '13-collectors-failed-1400', '14-collectors-show-mode-1400', '15-collectors-empty-1400', '16-approve-note-1400', '17-setup-metrics-1400', '18-setup-metrics-search-1400', '20-tab-menu-1400', '21-settings-menu-1400', '22-panel-zones-700', '23-panel-zones-440', '24-panel-zones-1500', '25-panel-divider-hover-700', '26-panel-folded-700', '27-jobs-filter-700', '28-jobs-filter-1500', '29-jobs-scrolled-700', '30-metrics-list-620', '31-metrics-tiles-1500', '32-metrics-header-440', '33-pipeline-table-700', '34-pipeline-table-1500', '35-pipeline-escalated-700', '36-pipelines-dialog-1400', '37-pipelines-dialog-900', '38-pipelines-arbiter-1400', '39-pipelines-move-step-1400', '40-pipelines-invalid-pool-1400', '41-escalation-dialog-1400', '42-focus-ring-1400', '43-disabled-everywhere-1400'].map((n) => `${n}.png`);
  const missing = want.filter((f) => !existsSync(join(dir!, f)) || !taken.includes(f));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
});

test.afterAll(async () => {
  if (!dir) return;
  const byScreen = new Map<string, { rule: string; path: string; detail: string }[]>();
  for (const o of offences) {
    if (!byScreen.has(o.screen)) byScreen.set(o.screen, []);
    byScreen.get(o.screen)!.push({ rule: o.rule, path: o.path, detail: o.detail });
  }
  const shots = [...new Set(taken)].sort();
  const json = { shots, offenceCount: offences.length, offences };
  writeFileSync(join(dir, 'layout-report.json'), JSON.stringify(json, null, 2));
  const lines = ['# Layout self-check', '', 'One section per screen: OK, or the offences with the element, the measured values and the expected rule.', ''];
  for (const s of shots) {
    const os = byScreen.get(s) ?? [];
    lines.push(`## ${s}`, '');
    if (!os.length) lines.push('OK', '');
    else for (const o of os) lines.push(`- ${o.rule}: ${o.path} (${o.detail})`);
    lines.push('');
  }
  lines.push(`Total offences: ${offences.length}`, '');
  writeFileSync(join(dir, 'layout-report.md'), lines.join('\n'));
});
