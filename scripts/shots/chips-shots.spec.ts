// The chips / state badges / pills corpus gallery: every surface that renders a state chip, shot side
// by side, plus the corpus invariants (the shared .chip class family, state colours from the tokens,
// one tier of padding and height per surface, the standard chip gap), so future regressions get caught
// by this spec instead of by hand. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7811 npm run shots:chips
// Writes the shots, manifest-chips.json and chips-report.json into SHOTS_DIR.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type Locator } from '@playwright/test';
import { test, expect, createWs, open, patch, fakeRunnerSource, fakeMetricCollector, metricsUiOn, metricsBlock, jobsBlock, jobRow, watchRunners, openSetup, say, DATA, type Page } from '../../e2e/helpers.ts';
import { caller, agentOf, specFile, block, line } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7811 npm run shots:chips');
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // chips are small strips: every shot of this spec, dialogs included, is 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
async function shot(page: Page, name: string, loc?: Locator) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(`${name}.png`);
}
const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];

// The corpus invariants, ux-shots audit style: one pass in the page over every .chip element of the
// audited root. Rules: (1) every chip carries the shared class and at most one state class of the
// family (ok, warn, crit, n, more; the narrow panel-head "N issues" chip adds the pn-sum-1 modifier);
// (2) a state chip's text colour is its state token's colour (the grey of a disabled row is the one
// accepted exception); (3) chips of one container share their padding and total height; (4) the gap
// between sibling chips is the standard: the accepted 6px panel-head tier inside .pn-sum, var(--gap)
// everywhere else; (5) each surface keeps its accepted tier: panel-head chips 22px high with 8px side
// padding, dialog chips 22px with 9px, the jobs filter popover's compact tier 20px with 9px, the ask
// chip 22px with 6px, the metric tile chip 22px with 9px (the base height with its scoped padding).
// An audit root with no chip in it is itself an offence: a vacuous pass is a
// skipped check. The audit never throws in the page; the collected offences fail the report test.
async function audit(page: Page, screen: string, rootSel: string) {
  for (let i = 0; i < 2; i++) {
    try {
      const found = await page.locator(rootSel).evaluate(CHIP_AUDIT);
      for (const o of found) offences.push({ screen, ...o });
      return;
    } catch { await page.waitForTimeout(300); } // a rebuild detached the root: one retry
  }
  offences.push({ screen, rule: 'the chip audit ran', path: rootSel, detail: 'the root was detached on both tries, no rule could run' });
}
const CHIP_AUDIT = (el: Element) => {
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
  const chips = all.filter((n) => n.classList.contains('chip') && visible(n));
  if (!chips.length) return [{ rule: 'the root shows chips', path: pathOf(el), detail: 'no visible .chip element: the audit never ran vacuously' }];
  const STATES = ['ok', 'warn', 'crit', 'n', 'more', 'dep'];
  const TOKEN = { ok: '--ok', warn: '--warn', crit: '--crit-fg', n: '--chip-n-fg', more: '--muted', dep: '--cyan' } as const;
  const probeColor = (v: string) => {
    const p = el.ownerDocument.createElement('span');
    p.style.color = `var(${v})`;
    el.ownerDocument.body.append(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  };
  const GAP = (() => { // var(--gap), the standard chip gap, resolved
    const p = el.ownerDocument.createElement('div');
    p.style.cssText = 'display: flex; gap: var(--gap); position: absolute; visibility: hidden;';
    el.ownerDocument.body.append(p);
    const g = parseFloat(getComputedStyle(p).columnGap);
    p.remove();
    return g;
  })();
  for (const c of chips) {
    // pn-sum-1 (the narrow "N issues" head chip) and coll-verdict (the collectors strip's test hook) are
    // modifiers, not state classes: a chip may carry one of them next to its one state class
    const extra = [...c.classList].filter((x) => x !== 'chip' && x !== 'pn-sum-1' && x !== 'coll-verdict');
    if (extra.length > 1) out.push({ rule: 'one state class per chip', path: pathOf(c), detail: [...c.classList].join(' ') });
    if (extra.length && !STATES.includes(extra[0])) out.push({ rule: 'chip state class from the shared family', path: pathOf(c), detail: `"${extra[0]}" is not one of ${STATES.join(', ')}` });
    // the one accepted exception: the grey chips of a disabled master-detail row
    if (extra.length === 1 && !c.closest('.md-row.dis') && cs(c).color !== probeColor(TOKEN[extra[0] as keyof typeof TOKEN]))
      out.push({ rule: 'state colour from its token', path: pathOf(c), detail: `"${(c.textContent || '').trim()}" is ${extra[0]} but its colour is not var(${TOKEN[extra[0] as keyof typeof TOKEN]})` });
  }
  // padding, height and gap: chips of one container move as one tier; mixed values are drift
  const PN_GAP = 6; // the accepted panel-head tier: summary chips sit on the uniform 6px control gap
  const TIER = (c: Element): [number, number] | null => {
    const h = Math.round(c.getBoundingClientRect().height), px = parseFloat(cs(c).paddingLeft);
    if (c.closest('.pn-sum')) return [22, 8]; // the accepted 22px panel-head tier, 8px side padding
    if (c.closest('.jf-pop')) return [20, 9]; // the compact popover tier
    if (c.closest('.q')) return [22, 6]; // the amber ask chip
    if (c.closest('.ms')) return [22, 9]; // the tile chip: the base 22px height with its scoped 1px vertical padding, border and mono font
    return [22, 9]; // the base dialog tier
  };
  const byParent = new Map<Element, Element[]>();
  for (const c of chips) {
    const p = c.parentElement!;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p)!.push(c);
  }
  for (const [p, cs2] of byParent) {
    if (cs2.length < 2) continue;
    const pxs = cs2.map((c) => parseFloat(cs(c).paddingLeft)), pys = cs2.map((c) => parseFloat(cs(c).paddingTop));
    if (Math.max(...pxs) - Math.min(...pxs) > 0.1 || Math.max(...pys) - Math.min(...pys) > 0.1)
      out.push({ rule: 'one padding per chip container', path: pathOf(p), detail: `side ${pxs.join('/')}, top ${pys.join('/')}` });
    const hs = cs2.map((c) => Math.round(c.getBoundingClientRect().height));
    if (Math.max(...hs) - Math.min(...hs) > 1)
      out.push({ rule: 'equal chip heights per container', path: pathOf(p), detail: hs.join(', ') });
    // a chip strip rides the rhythm of its container: the 10px detail-head rhythm is shared by every
    // detail head (.rd-title, .coll-head, .pl-head), the accepted 6px tier governs panel heads, and
    // var(--gap) is the standard everywhere else
    const want = p.closest('.rd-title, .coll-head, .pl-head') ? 10 : p.closest('.pn-sum') ? PN_GAP : GAP;
    for (let i = 1; i < cs2.length; i++) {
      const a = cs2[i - 1].getBoundingClientRect(), b = cs2[i].getBoundingClientRect();
      if (Math.abs(a.top - b.top) > 2) continue; // a wrapped pair: the row gap is a layout question, not chip drift
      const gap = b.left - a.right;
      if (Math.abs(gap - want) > 0.6) out.push({ rule: 'the standard chip gap', path: pathOf(p), detail: `${gap.toFixed(1)}px between "${(cs2[i - 1].textContent || '').trim()}" and "${(cs2[i].textContent || '').trim()}", expected ${want}` });
    }
  }
  for (const c of chips) {
    const tier = TIER(c);
    if (!tier) continue;
    const h = Math.round(c.getBoundingClientRect().height), px = parseFloat(cs(c).paddingLeft);
    if (h !== tier[0] || Math.abs(px - tier[1]) > 0.1)
      out.push({ rule: 'the chip tier of its surface', path: pathOf(c), detail: `"${(c.textContent || '').trim()}" is ${h}px high with ${px}px side padding, expected ${tier[0]}px / ${tier[1]}px` });
  }
  return out;
};

// The panel at a given width: set on every try and let a beat pass before measuring (the ux-shots pattern).
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The scene: fixed names, fixed startedAt values, so no text shifts between shots. One workspace holds
// every chip state: jobs in all six states, an ok/warn/crit text metric trio, a failed and an unapproved
// collector, an approved / disabled / unapproved runner source, and a pipeline with one escalated item.
const WS_NAME = 'chipshots';
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const R = { ci: 'chips-ci', off: 'chips-off', fresh: 'chips-fresh', run2: 'chips-run2' };
const C = { m: 'chips-metrics', broken: 'chips-broken', draft: 'chips-draft' };
let ws = '';
// What the scene made on the server: archived and deleted at the end, because a bare run without the
// area filter shares one server across every shots spec, and an approved chips-* collector would put a
// Metrics panel into every later spec's workspaces. afterAll, not afterEach: the whole file is one
// serial scene on one workspace, and afterAll also runs when a test failed mid-scene.
const made: string[] = []; // the runner source and collector folders, removed so the hub drops them at its next poll
const PIPE = `pipeline: chips-pipe
version: 2
source: {kind: list, items: [{id: c1, title: Check the release notes}, {id: c2, title: Verify the migration}]}
goal: {done: all}
pool: 2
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
// Two valid specs whose pool_autoscale ticks on the chips-metrics collector: the dependents guard's
// cyan counter chip and names line on its card head.
const DEP_SPEC = (n: string) => `pipeline: ${n}
version: 2
source: {kind: list, items: [{id: d1, title: One}]}
goal: {done: all}
pool: 1
pool_autoscale: {metrics: [{name: ${C.m}, actionRow: svc}], every: 60, min: 1, max: 3}
start: a
steps:
  a:
    agent: {name: x, role: coder}
    workdir: none
    prompt: p
    on: {verified: done}
`;

test('scene: every chip state in one workspace', async ({ page }) => {
  test.setTimeout(240_000);
  const ci = fakeRunnerSource({ description: 'Runs of the release pipeline' }, undefined, R.ci);
  const off = fakeRunnerSource({ description: 'The old nightly sync, off everywhere' }, undefined, R.off);
  const fresh = fakeRunnerSource({ description: 'A proposal, not approved yet' }, undefined, R.fresh);
  const run2 = fakeRunnerSource({ description: 'The second busy runner, for the filter' }, undefined, R.run2);
  made.push(ci.dir, off.dir, fresh.dir, run2.dir);
  await ci.approve(page);
  await off.approve(page);
  await run2.approve(page);
  expect((await patch(page, '/api/runner-sources/settings', { name: R.off, globalEnabled: false })).ok()).toBe(true);
  ws = await createWs(page, WS_NAME);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [R.ci, R.run2] })).ok()).toBe(true);

  const cm = fakeMetricCollector({}, undefined, C.m);
  const cb = fakeMetricCollector({}, undefined, C.broken);
  const cd = fakeMetricCollector({}, undefined, C.draft); // stays not-approved: the warn chip of a proposal row
  made.push(cm.dir, cb.dir, cd.dir);
  cm.set([
    { id: 'svc', label: 'Service', value: 'up', state: 'ok' },
    { id: 'dep', label: 'Deployment', value: 'degraded', state: 'warn' },
    { id: 'err', label: 'Error budget', value: 'exhausted', state: 'bad' }, // the collector's 'bad' is the chip family's crit
    { id: 'rps', label: 'Requests per second', value: 128 },
  ]);
  await cm.approve(page);
  await cb.approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [C.m, C.broken] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
  await open(page, WS_NAME);
  await expect(metricsBlock(page).locator(`.ms[data-src="${C.m}"]`)).toBeVisible();
  // the broken collector has no metrics, so its empty card keeps zero height (the variant B tag costs no
  // layout space) and can never pass a visibility check: wait for its first good poll instead, the .tm
  // time span the card renders only once the poll has delivered (live = a finite at)
  await expect(metricsBlock(page).locator(`.ms[data-src="${C.broken}"] .ms-tag .tm`)).toHaveCount(1);
  cb.mode('exit'); // a good poll first, so the failure has a time

  ci.set('rel-1', { state: 'running', label: 'Release build', startedAt: at(20), progress: { done: 1, total: 3 } });
  ci.set('rel-2', { state: 'waiting', label: 'Deploy to staging', startedAt: at(15), detail: 'waiting for the build slot' });
  ci.set('rel-3', { state: 'queued', label: 'Smoke tests', startedAt: at(5) });
  ci.set('rel-4', { state: 'done', label: 'Unit tests', startedAt: at(90), finishedAt: at(80) });
  ci.set('rel-5', { state: 'failed', label: 'Integration tests', startedAt: at(60), finishedAt: at(50), error: 'tests failed: exit code 1' });
  ci.set('rel-6', { state: 'stopped', label: 'Load test', startedAt: at(120), finishedAt: at(100) });
  await watchRunners(page, ws, R.ci, ['rel-1', 'rel-2', 'rel-3', 'rel-4', 'rel-5', 'rel-6']);
  run2.set('aux-1', { state: 'running', label: 'Second runner job', startedAt: at(10), progress: { done: 1, total: 2 } });
  await watchRunners(page, ws, R.run2, ['aux-1']); // a second occupied runner: the filter button exists
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(7);
  // the jobs head folds its summary at three chips: crit, warn, ok show, the neutral tail folds into "+1"
  const J = jobsBlock(page);
  await expect(J.locator('.pn-sum .chip.crit')).toHaveText('1 failed');
  await expect(J.locator('.pn-sum .chip.warn')).toHaveText('1 waiting');
  await expect(J.locator('.pn-sum .chip.ok')).toHaveText('3 running');
  await expect(J.locator('.pn-sum .chip.more')).toHaveText('+1');
  await expect(J.locator('.jr.st-failed .jx .chip')).toHaveText('Failed');
  // the failed collector: no block, one crit chip on the head
  await expect(metricsBlock(page).locator(`.ms[data-src="${C.broken}"]`)).toHaveCount(0);
  await expect(metricsBlock(page).locator('.pn-sum .chip.crit').first()).toHaveText('1 failed', { timeout: 15_000 });
  const M = metricsBlock(page);
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.ok`)).toHaveText('up');
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.warn`)).toHaveText('degraded');
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.crit`)).toHaveText('exhausted');

  // the pipeline: one item escalated (the needs-you warn chip), the next one running
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('chips-pipe', PIPE) })).toContain('started chips-pipe');
  await expect(line(page, 'chips-pipe', 'c1')).toHaveAttribute('data-state', 'running');
  await call('pipeline_advance', { pipeline: 'chips-pipe', item: 'c1', verdict: 'failed', agent: agentOf(ws, 'c1') });
  await expect(line(page, 'chips-pipe', 'c1')).toHaveAttribute('data-state', 'escalated');
  await expect(line(page, 'chips-pipe', 'c2')).toHaveAttribute('data-state', 'running');
  // an invalid catalog spec: the crit chip of a broken row in the Pipelines dialog
  const catDir = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(catDir, { recursive: true });
  writeFileSync(join(catDir, 'broken-spec.yaml'), BROKEN);
  for (const n of ['chips-eval', 'chips-eval-2']) writeFileSync(join(catDir, `${n}.yaml`), DEP_SPEC(n));
});

test.describe('chip close-ups', () => {
  test('panel head summary chips: jobs, metrics, the pipeline', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1400, height: 900 });
    await open(page, WS_NAME);
    await panelWidth(page, 700);
    const J = jobsBlock(page), M = metricsBlock(page);
    await expect(J.locator('.pn-sum .chip.crit')).toHaveText('1 failed');
    await shot(page, 'chips-jobs-head-1', J.locator('.pn-h'));
    await audit(page, 'chips-jobs-head-1', '#panels section.pn[data-panel="jobs"]');
    await expect(M.locator('.pn-sum-w .chip.crit')).toHaveCount(2); // the failed collector and the critical metric (.pn-sum-w: the hidden narrow chip does not count)
    await expect(M.locator('.pn-sum-w .chip.crit').first()).toHaveText('1 failed');
    await expect(M.locator('.pn-sum-w .chip.warn')).toHaveText('1 warning');
    await shot(page, 'chips-metrics-head-1', M.locator('.pn-h'));
    await audit(page, 'chips-metrics-head-1', '#panels section.pn[data-panel="metrics"]');
    // below the 520px container the count chips collapse into one "N issues" chip (C5)
    await panelWidth(page, 440);
    await expect(M.locator('.pn-sum-1')).toHaveText('3 issues');
    await shot(page, 'chips-metrics-head-2', M.locator('.pn-h'));
    await audit(page, 'chips-metrics-head-2', '#panels section.pn[data-panel="metrics"]');
    await panelWidth(page, 700);
    const P = block(page, 'chips-pipe');
    await expect(P.locator('.pn-sum .chip.warn')).toHaveText('1 needs you');
    await expect(P.locator('.pn-sum .chip.ok')).toHaveText('1 running');
    await shot(page, 'chips-pipeline-head-1', P.locator('.pn-h'));
    await audit(page, 'chips-pipeline-head-1', 'section.pn[data-panel="pipeline:chips-pipe"]');
  });

  test('jobs rows and the runner filter popover', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1900, height: 1300 });
    await open(page, WS_NAME);
    await panelWidth(page, 1500); // wide enough that the columns fit: no horizontal scrollbar in the shot
    const J = jobsBlock(page);
    const failed = jobRow(page, R.ci, 'rel-5');
    await expect(failed).toHaveClass(/st-failed/);
    await expect(failed.locator('.jx .chip')).toHaveText('Failed');
    // one line per run, everywhere: the failed row's error rides the same single line as every
    // other cell and clips with an ellipsis (the full text in the title), never a second line -
    // the row-height tier is what the shot pins
    expect(await failed.locator('.err').evaluate((e) => getComputedStyle(e).whiteSpace)).toBe('nowrap');
    expect(await failed.locator('.err').evaluate((e) => getComputedStyle(e).textOverflow)).toBe('ellipsis');
    const hs = await J.locator('li.jr').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
    expect(hs, 'seven rows in the shot list').toHaveLength(7);
    expect(Math.max(...hs), 'every row stays the single-row tier').toBeLessThan(34);
    expect(Math.max(...hs) - Math.min(...hs), 'the error and the failed chip add no line').toBeLessThanOrEqual(3);
    // the shot must read as a list: give the jobs zone the whole dock height (fold the metrics and
    // pipeline sections for the moment), then require whole rows - the body box cuts at the zone
    // edge, and a strip of half rows says nothing about the corpus
    for (const s of [metricsBlock(page), block(page, 'chips-pipe')]) await s.locator('.pn-tog').evaluate((e) => (e as HTMLElement).click());
    await expect(metricsBlock(page)).toHaveClass(/collapsed/);
    const body = J.locator('.pn-body');
    expect(await body.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true); // the columns fit, no horizontal scrollbar
    const fullRows = await body.evaluate((e) => {
      const b = e.getBoundingClientRect();
      let n = 0;
      for (const r of e.querySelectorAll('li.jr')) {
        const x = r.getBoundingClientRect();
        if (x.top >= b.top - 1 && x.bottom <= b.bottom + 1) n++;
      }
      return n;
    });
    expect(fullRows, 'the shot must show whole rows, not a strip cut by the zone edge').toBeGreaterThanOrEqual(3);
    console.log(`chips-jobs-rows-1: ${fullRows} full rows, columns fit (no horizontal scrollbar)`);
    await shot(page, 'chips-jobs-rows-1', body);
    await audit(page, 'chips-jobs-rows-1', '#panels section.pn[data-panel="jobs"]');
    for (const s of [metricsBlock(page), block(page, 'chips-pipe')]) await s.locator('.pn-tog').evaluate((e) => (e as HTMLElement).click()); // back open for the later tests
    await J.locator('button.jf').click();
    await expect(page.locator('.jf-pop')).toBeVisible();
    await expect(page.locator('.jf-pop .jf-it', { hasText: R.ci }).locator('.chip.crit')).toHaveText('1 failed');
    await shot(page, 'chips-jobs-filter-1', page.locator('.jf-pop'));
    await audit(page, 'chips-jobs-filter-1', '.jf-pop');
    await page.keyboard.press('Escape');
    await expect(page.locator('.jf-pop')).toBeHidden();
  });

  test('the ask pane chip', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1400, height: 900 });
    await open(page, WS_NAME);
    await say(page, ws, `perm AskUserQuestion ${JSON.stringify({ questions: [{ question: 'Ship the release now?', header: 'Release', multiSelect: false, options: [{ label: 'Ship it' }, { label: 'Hold' }] }] })}`);
    const pane = page.locator('#askPanes .ask-pane:not([hidden])'); // the first live ask opens the dialog
    await expect(pane).toContainText('arbiter asks');
    await expect(pane.locator('.q .chip')).toHaveText('Release');
    // the ask-box margin rule is scoped to the ask pane, so the ask chip keeps its breathing room
    // here while the bare q state class of the pipeline queued rows picks up nothing; the Q15 FIT
    // density keeps the 8/10 rhythm of the compact card
    await expect(pane.locator('.q')).toHaveCSS('margin-top', '8px');
    await expect(pane.locator('.q')).toHaveCSS('margin-bottom', '10px');
    await shot(page, 'chips-ask-1', pane);
    await audit(page, 'chips-ask-1', '#askPanes');
    await pane.getByRole('button', { name: /^Ship it/ }).click();
    await pane.getByRole('button', { name: 'ANSWER' }).click();
    await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
  });

  test('the Built in chip of the Anthropic login', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto('/');
    await page.locator('#gear').click();
    await page.getByRole('menuitem', { name: 'Connections…' }).click();
    const dlg = page.locator('#connections');
    await expect(dlg).toBeVisible();
    await dlg.locator('.cd-row.login').click(); // the Built in chip lives on the login's own pane (Q52 B)
    const head = dlg.locator('.lg-head');
    await expect(head.locator('.chip')).toHaveText('Built in');
    await shot(page, 'chips-connections-1', head);
    await audit(page, 'chips-connections-1', '#connections');
    await page.keyboard.press('Escape');
    await expect(dlg).not.toBeVisible();
  });
});

test('the Metric collectors global dialog: group counts, the proposal chip, the detail head', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row[data-name="chips-draft"] .chip.warn')).toHaveText('Not approved');
  await expect(dlg.locator('.md-cap', { hasText: 'Running' }).locator('.chip.n')).toHaveText('2'); // the global list carries no failure data: the failing collector counts as running here
  // a plain label starts at the row's standard left edge: the dirty-dot slot rides only an edited row,
  // no row here reserves one (the indent the gallery caught)
  await expect(dlg.locator('.md-dot')).toHaveCount(0);
  const indent = await dlg.evaluate(() => {
    const name = document.querySelector('#collectors .md-list .md-row .md-name')!;
    const row = name.closest('.md-row')!;
    return name.getBoundingClientRect().left - row.getBoundingClientRect().left - parseFloat(getComputedStyle(row).paddingLeft);
  });
  expect(Math.abs(indent)).toBeLessThan(0.5);
  await expect(dlg.locator('.md-cap', { hasText: 'Not approved' }).locator('.chip.n')).toHaveText('1');
  // the list re-renders on every poll, so a row click can be lost: select until the detail follows
  const detail = () => dlg.locator('.md-detail');
  for (let i = 0; i < 5 && (await detail().locator('.coll-name').textContent().catch(() => '')) !== C.m; i++) {
    await dlg.locator('.md-row[data-name="chips-metrics"]').click().catch(() => {});
    await page.waitForTimeout(200);
  }
  await expect(detail().locator('.coll-name')).toHaveText(C.m);
  await expect(detail().locator('.chip.ok').first()).toHaveText('Approved'); // first: the strip's verdict chip is ok too (a healthy poll)
  // the dependents guard: the cyan counter chip next to the name and the names line under the head
  await expect(detail().locator('.coll-head .chip.dep')).toHaveText('2 pipelines');
  await expect(detail().locator('.coll-head .chip.dep')).toHaveAttribute('title', 'chips-eval-2, chips-eval');
  await expect(detail().locator('.coll-deps')).toHaveText(`pipelines: chips-eval-2, chips-eval`);
  await shot(page, 'chips-collectors-dialog-1', dlg);
  await audit(page, 'chips-collectors-dialog-1', '#collectors');
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('the Runners global dialog: status chips, the proposal, the disabled row, the detail head', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row[data-name="chips-ci"] .chip.ok')).toHaveText('Approved');
  await expect(dlg.locator('.md-row[data-name="chips-fresh"] .chip.warn')).toHaveText('Not approved');
  await expect(dlg.locator('.md-row[data-name="chips-off"]')).toHaveClass(/dis/); // the grey chips of a disabled row
  await expect(dlg.locator('.md-cap', { hasText: 'Disabled everywhere' }).locator('.chip.n')).toHaveText('1'); // the proposal row stays in the main list in the global scope
  await dlg.locator('.md-row[data-name="chips-ci"]').click();
  await expect(dlg.locator('.rd-title .chip.ok')).toHaveText('Approved');
  await expect(dlg.locator('.rd-title .chip.n')).toHaveText('oneshot');
  await shot(page, 'chips-runners-dialog-1', dlg);
  await audit(page, 'chips-runners-dialog-1', '#runners');
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('the Pipelines dialog: running, needs-you, invalid', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const dlg = page.locator('#pipelinesDlg');
  await block(page, 'chips-pipe').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.md-row[data-name="chips-pipe"] .chip.ok')).toHaveText('Running');
  await expect(dlg.locator('.md-row[data-name="chips-pipe"] .chip.warn')).toHaveText('1 need you');
  await expect(dlg.locator('.md-row[data-name="broken-spec"] .chip.crit')).toHaveText('Invalid');
  await dlg.locator('.md-row[data-name="chips-pipe"]').click();
  await expect(dlg.locator('.pl-head .chip.ok')).toHaveText('Running');
  await expect(dlg.locator('.pl-lbl .chip.warn')).toHaveText('1');
  await shot(page, 'chips-pipelines-dialog-1', dlg);
  await audit(page, 'chips-pipelines-dialog-1', '#pipelinesDlg');
  await dlg.locator('.dlg-x').click();
  await expect(dlg).toBeHidden();
});

test('Workspace setup: rows, the Jobs tab with every state chip, the collectors tab', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await openSetup(page, ws, 'runners');
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  const host = () => dlg.locator('.ws-host:not(.off)'); // the dialog keeps hidden hosts of other tabs
  await expect(host().locator('.md-row[data-name="chips-ci"] .chip.ok')).toHaveText('Approved');
  await expect(host().locator('.md-row[data-name="chips-ci"] .chip.n')).toHaveText('2 running');
  await expect(host().locator('.md-row[data-name="chips-fresh"] .chip.warn')).toHaveText('Not approved');
  await expect(host().locator('.md-cap', { hasText: 'Not running here' }).locator('.chip.n')).toBeVisible();
  await shot(page, 'chips-wssetup-1', dlg);
  await audit(page, 'chips-wssetup-1', '#wsSetup');
  // the Jobs tab: the only surface that renders a state chip for every job state
  const detail = () => dlg.locator('.ws-host:not(.off)').locator('.rd-detail, .md-detail').first();
  for (let i = 0; i < 5 && (await detail().locator('h4 .rd-name').textContent().catch(() => '')) !== R.ci; i++) {
    await dlg.locator('.md-row[data-name="chips-ci"]').click().catch(() => {});
    await page.waitForTimeout(200);
  }
  await expect(detail().locator('h4 .rd-name')).toHaveText(R.ci);
  for (let i = 0; i < 5; i++) {
    await detail().getByRole('tab', { name: 'Jobs' }).click().catch(() => {});
    if ((await detail().getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
  }
  await expect(detail().locator('.jr-tab .chip')).toHaveCount(6);
  for (const [state, cls] of [['running', 'ok'], ['waiting', 'warn'], ['queued', 'n'], ['done', 'n'], ['failed', 'crit'], ['stopped', 'n']] as const)
    await expect(detail().locator('.jr-tab .chip', { hasText: state[0].toUpperCase() + state.slice(1) })).toHaveClass(new RegExp(`\\b${cls}\\b`));
  await shot(page, 'chips-wssetup-2', dlg);
  await audit(page, 'chips-wssetup-2', '#wsSetup');
  // the collectors tab: the failing collector's crit chip and its own group
  await openSetup(page, ws, 'collectors');
  await expect(host().locator('.md-row[data-name="chips-broken"] .chip.crit')).toHaveText('Failed', { timeout: 15_000 });
  await expect(host().locator('.md-cap', { hasText: 'Failing' }).locator('.chip.n')).toHaveText('1');
  await expect(host().locator('.md-row[data-name="chips-draft"] .chip.warn')).toHaveText('Not approved');
  // the fail box must not shove the "Enabled in this workspace" toggle: both sit inside the section
  // body, and the toggle keeps its x whatever the status content (the push the gallery caught)
  const selColl = async (name: string) => {
    for (let i = 0; i < 5 && (await host().locator('.md-detail .coll-name').textContent().catch(() => '')) !== name; i++) {
      await host().locator(`.md-row[data-name="${name}"]`).click().catch(() => {});
      await page.waitForTimeout(200);
    }
    await expect(host().locator('.md-detail .coll-name')).toHaveText(name);
  };
  const toggleGeo = () => host().locator('.md-detail .sw-row').evaluate((e) => {
    const b = (e.closest('.se-sec-b') ?? e.parentElement)!.getBoundingClientRect(); // measured against the section body: a scrollbar gutter shifts the pane, not the row's place in it
    const r = e.getBoundingClientRect();
    return [Math.round(r.left - b.left), Math.round(b.right - r.right)];
  });
  await selColl(C.broken);
  await expect(host().locator('.se-sec-b .fail-box')).toBeVisible(); // in the section body, never a flex sibling of its header
  const withFail = await toggleGeo();
  expect(withFail[0]).toBe(0); // the switch row starts at the section body's left edge: no status block in front of it
  expect(withFail[1]).toBe(0); // and fills the body column to its right edge
  await selColl(C.m);
  await expect(host().locator('.md-detail .fail-box')).toHaveCount(0);
  expect(await toggleGeo()).toEqual(withFail); // the switch row's place does not depend on the status content
  await shot(page, 'chips-wssetup-3', dlg);
  await audit(page, 'chips-wssetup-3', '#wsSetup');
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('the metric tiles: the scoped tile chips of the text metrics', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await panelWidth(page, 700);
  const M = metricsBlock(page);
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.ok`)).toHaveText('up');
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.warn`)).toHaveText('degraded');
  await expect(M.locator(`.ms[data-src="${C.m}"] .chip.crit`)).toHaveText('exhausted');
  await shot(page, 'chips-metrics-tiles-1', M);
  await audit(page, 'chips-metrics-tiles-1', '#panels section.pn[data-panel="metrics"]');
});

// The CSS-side invariant: chip rules take their colours from the tokens. Every rule of every stylesheet
// whose selector mentions .chip must declare its colours through var(--...): a raw hex or rgba/hsl
// literal in a chip rule is drift by definition (the metrics tile chips carried three before this spec).
test('chip rules take their colours from the tokens', async () => {
  const cssDir = join(import.meta.dirname, '..', '..', 'public', 'css');
  const raw: string[] = [];
  for (const f of readdirSync(cssDir).sort()) {
    if (f === 'tokens.css') continue; // the tokens are the one place the literals live
    const text = readFileSync(join(cssDir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const [sel, body] = [m[1], m[2]];
      if (!/\.chip\b/.test(sel)) continue;
      if (/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(body)) raw.push(`${f}: ${sel.trim().replace(/\s+/g, ' ')} { ${body.trim().replace(/\s+/g, ' ')} }`);
    }
  }
  expect(raw, `raw colour literals in chip rules:\n${raw.join('\n')}`).toEqual([]);
});

// The report: the audit found no offence and the gallery covers both sides of the corpus.
test('the report: the audit is clean and the gallery is complete', async () => {
  expect(taken.length, 'the gallery lost shots along the way').toBeGreaterThanOrEqual(15);
  expect(offences, `chip audit offences:\n${JSON.stringify(offences, null, 2)}`).toEqual([]);
});

test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const f of [...new Set(taken)].sort()) {
    const p = join(dir, f);
    const size = statSync(p).size; // a missing png fails the run here
    expect(size, `${f} is only ${size} bytes`).toBeGreaterThan(2048);
    map[f.replace(/\.png$/, '')] = p;
    console.log(`${f} -> ${p} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-chips.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'chips-report.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), offenceCount: offences.length, offences }, null, 2)}\n`);
});

// The scene leaves the shared server as it booted: the workspace archived, the source folders gone.
test.afterAll(async () => {
  if (!ws) return; // the tests skipped: nothing was made
  const origin = `http://127.0.0.1:${process.env.E2E_PORT || 7798}`; // shots.config runs one worker, so the server sits on the base port
  const ctx = await request.newContext({ baseURL: origin });
  const r = await ctx.post('/api/workspaces/archive', { headers: { origin }, data: { ws } });
  const why = `${r.status()} ${await r.text()}`; // read before the context goes away
  await ctx.dispose();
  expect(r.ok(), `archiving ${ws}: ${why}`).toBe(true);
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); // the hub drops a removed folder at its next poll
});
