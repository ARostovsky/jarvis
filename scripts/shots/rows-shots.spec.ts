// The panel list rows corpus gallery: every surface that renders a run row (the Jobs panel wide and
// narrow, the pipeline panel with a failed watched run, the Jobs tab of the Runners dialog, the queue
// rows of the Pipelines dialog) shot side
// by side, plus the row invariants of the one-line-per-run rule: one visual line per row at every
// tested width, uniform row heights per panel, long text clipped with an ellipsis and carried whole
// in a title, a clipped cell always cuts at a glyph edge (its own ellipsis, never a bare box cut),
// one duration tier per list (zero-padded minutes through fmtRunning), equal cell air per
// column, and the 24px control tier of the in-row buttons. Extends the jobs-rows target of the chips
// spec and the pipeline panel spec, never duplicating their chip and dialog assertions. Not part of
// `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7812 npm run shots:rows
// Writes the shots, manifest-rows.json and rows-report.json into SHOTS_DIR.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type Locator } from '@playwright/test';
import { test, expect, createWs, open, patch, fakeRunnerSource, jobsBlock, jobRow, watchRunners, showAllColumns, type Page } from '../../e2e/helpers.ts';
import { caller, agentOf, specFile, block, line } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7812 npm run shots:rows');
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // rows are thin strips: every shot of this spec is 4x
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

// The corpus invariants, ux-shots audit style: one pass in the page over every row of the audited
// root. Rules: (1) every row keeps one visual line: its height stays under the single-row tier (an
// escalated pipeline row keeps it too: its .pwhy reason rides the Title cell's one line); (2) rows
// of one panel share their height, the escalated row too: its compact Decide control stays under the text line (a row that grows
// is a wrapped row); (3) every clipping cell keeps nowrap and its ellipsis, so long text never wraps
// the row; (3b) a clipped cell cuts at a glyph edge: the element whose glyphs cross the edge of its
// clip box (itself, or the nearest ancestor that hides overflow) either keeps the full
// overflow+ellipsis chain or its box stays inside the clip box, so text is never cut bare
// mid-character (a flex child like the pipeline row's Agent button inherits no ellipsis from its
// container, its box must not cross the cell's edge); (4) an error cell carries its full text in the title; (5) the in-row controls (the remove
// cross at 24px, the Decide button at its compact 18px) keep their border-box tier and never push a row past the one-line tier;
// (6) the one-line strips of the Runners Jobs tab (.jr-line) share their height. An audit root with
// no row in it is itself an offence: a vacuous pass is a skipped check. The audit never throws in the
// page; the collected offences fail the report test.
type RowAudit = { rows: string; clips: string[]; errSel?: string; controls?: string; ctlH?: number; maxH: number; lineSel?: string };
async function audit(page: Page, screen: string, rootSel: string, o: RowAudit) {
  for (let i = 0; i < 2; i++) {
    try {
      const found = await page.locator(rootSel).evaluate(ROW_AUDIT, o);
      for (const f of found) offences.push({ screen, ...f });
      return;
    } catch { await page.waitForTimeout(300); } // a rebuild detached the root: one retry
  }
  offences.push({ screen, rule: 'the row audit ran', path: rootSel, detail: 'the root was detached on both tries, no rule could run' });
}
const ROW_AUDIT = (el: Element, o: RowAudit) => {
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
  const rows = [...el.querySelectorAll(o.rows)].filter(visible);
  if (!rows.length) return [{ rule: 'the root shows rows', path: pathOf(el), detail: 'no visible row: the audit never ran vacuously' }];
  // (1) one visual line: the shared tier, (2) uniform heights across all rows
  const hs: number[] = [];
  for (const r of rows) {
    const h = Math.round(r.getBoundingClientRect().height);
    hs.push(h);
    if (h > o.maxH) out.push({ rule: 'one visual line per row', path: pathOf(r), detail: `${h}px high, the tier ends at ${o.maxH}px` });
  }
  if (hs.length >= 2 && Math.max(...hs) - Math.min(...hs) > 3)
    out.push({ rule: 'uniform row heights per panel', path: pathOf(el), detail: `the rows are ${hs.join(', ')} high: a row that grows is a wrapped row` });
  // (6) the tab's one-line strips share their height (hoisted out of the row loop: the strips sit
  // one per row, so a per-row query always saw a single line and never ran the check)
  if (o.lineSel) {
    const lines = [...el.querySelectorAll(o.lineSel)].filter(visible);
    if (lines.length > 1) {
      const lh = lines.map((l) => Math.round(l.getBoundingClientRect().height));
      if (Math.max(...lh) - Math.min(...lh) > 2)
        out.push({ rule: 'one line per run, equal line heights', path: pathOf(lines[0]), detail: `the lines are ${lh.join(', ')} high` });
    }
  }
  for (const r of rows) {
    // (3) a clipping cell never wraps: nowrap plus the ellipsis
    for (const sel of o.clips) {
      for (const c of r.querySelectorAll(sel)) {
        if (!visible(c)) continue;
        if (cs(c).whiteSpace !== 'nowrap' || cs(c).textOverflow !== 'ellipsis')
          out.push({ rule: 'clipped text, never wrapped', path: pathOf(c), detail: `white-space ${cs(c).whiteSpace}, text-overflow ${cs(c).textOverflow}` });
      }
    }
    // (3b) a clipped cell cuts at a glyph edge, never mid-character: every element that itself
    // holds text either keeps its box inside the box that clips it, or carries the full
    // overflow+ellipsis chain on its own box (a container's ellipsis never paints over a child
    // block, so a child that crosses the clip edge is cut bare at the glyph it lands on)
    for (const t of r.querySelectorAll('*')) {
      if (!(t instanceof HTMLElement)) continue;
      if (![...t.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())) continue; // only an element that itself holds glyphs
      const b = t.getBoundingClientRect();
      if (b.width <= 1 || b.height <= 1) continue;
      let clip: HTMLElement = t; // the nearest box that clips it: itself, or the closest hiding ancestor
      for (let c: HTMLElement | null = t; c && c !== el; c = c.parentElement) { if (getComputedStyle(c).overflowX !== 'visible') { clip = c; break; } }
      if (clip === t) {
        if (t.scrollWidth > t.clientWidth + 1 && (cs(t).textOverflow !== 'ellipsis' || cs(t).whiteSpace !== 'nowrap'))
          out.push({ rule: 'a cut cell keeps its ellipsis', path: pathOf(t), detail: `its text spills ${t.scrollWidth - t.clientWidth}px past its own box with text-overflow ${cs(t).textOverflow}` });
        continue;
      }
      const cr = clip.getBoundingClientRect();
      if (b.right > cr.right + 1 && !(cs(t).display === 'inline' && cs(clip).textOverflow === 'ellipsis')) // an inline run rides its clipper's own ellipsis
        out.push({ rule: 'a cut cell cuts at a glyph edge', path: pathOf(t), detail: `its box ends ${Math.round(b.right - cr.right)}px past its clip box with display ${cs(t).display}, text-overflow ${cs(t).textOverflow}` });
    }
    // (4) the whole error text travels in the title
    if (o.errSel) for (const e of r.querySelectorAll(o.errSel)) {
      const t = e.getAttribute('title') ?? '';
      if (!t || t !== (e.textContent ?? '').trim())
        out.push({ rule: 'the full error text in the title', path: pathOf(e), detail: `"${(e.textContent ?? '').trim().slice(0, 40)}…" has ${t ? 'a different' : 'no'} title` });
    }
    // (5) the control tier of the in-row buttons: 24px everywhere, except the pipeline's compact
    // 18px Decide button, which keeps its row on the plain text line
    if (o.controls) for (const c of r.querySelectorAll(o.controls)) {
      if (!visible(c)) continue;
      const b = c.getBoundingClientRect();
      const ctlH = o.ctlH ?? 24;
      if (Math.round(b.height) !== ctlH) // the tier is the height: a labelled button is as wide as its word
        out.push({ rule: 'the control tier in rows', path: pathOf(c), detail: `${Math.round(b.height)}px high, expected ${ctlH}px` });
    }
  }
  return out;
};

// The audit parameters of each surface: which cells clip, which controls ride a row, what the tiers are.
const JOBS_AUDIT: RowAudit = { rows: 'li.jr', clips: ['.lab', '.runner-source', '.id', '.step', '.det', '.err', '.dur'], errSel: '.err', controls: '.xb', maxH: 34 };
const PIPE_AUDIT: RowAudit = { rows: 'li.pi', clips: ['.ptk', '.pt', '.pst', '.pck', '.prt', '.pwho', '.dur', '.err'], errSel: '.err', controls: '.pdecide', ctlH: 18, maxH: 34 }; // the escalated row rides the same one-line tier as the plain rows: its Decide control keeps the compact 18px under the text line, the reason itself rides the Title cell's one line
const TAB_AUDIT: RowAudit = { rows: '.jr-tab', clips: ['.jr-id', '.jr-sub', '.jr-err'], errSel: '.jr-err', maxH: 120, lineSel: '.jr-line' };

// The panel at a given width: set on every try and let a beat pass before measuring (the ux-shots pattern).
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The scene: fixed names, fixed startedAt values, so no text shifts between shots. One workspace holds
// every row shape: eight jobs in all six states (three of them running at 2m, 44m and 65m, so the
// jobs list shows one hour tier with zero-padded minutes, and one failed run whose 168-char error
// must clip), plus a counter pipeline with one item waiting on a running run (its own minutes tier),
// one on a failed run (the error inline in the Title cell), one escalated item (the accepted second
// line and the Decide button) and one plain running item.
const WS_NAME = 'rowshots';
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const R = { ci: 'rows-ci' };
const LONG_ERR = 'the deploy failed because the artifact checksum did not match after the upload retry loop exhausted all five attempts at the registry edge node in eu-west-1 (exit code 137)';
const RID1 = 'rows-watched-running-20261221-111900-0001', RID2 = 'rows-watched-failed-20261221-111900-0002';
const JOBS: [string, object][] = [
  ['run-44', { state: 'running', label: 'Release build', startedAt: at(44), step: 'build', progress: { done: 1, total: 3 } }],
  ['run-02', { state: 'running', label: 'Deploy to staging', startedAt: at(2) }],
  ['run-65', { state: 'running', label: 'Rolling restart of the api fleet', startedAt: at(65) }],
  ['wait-1', { state: 'waiting', label: 'Smoke tests', startedAt: at(15), detail: 'waiting for the build slot' }],
  ['queue-1', { state: 'queued', label: 'Nightly sweep', startedAt: at(5) }],
  ['done-1', { state: 'done', label: 'Unit tests', startedAt: at(90), finishedAt: at(80) }],
  ['fail-1', { state: 'failed', label: 'Integration tests', startedAt: at(60), finishedAt: at(50), error: LONG_ERR }],
  ['stop-1', { state: 'stopped', label: 'Load test', startedAt: at(120), finishedAt: at(100) }],
];
let ws = '';
// What the scene made on the server: archived and deleted at the end, because a bare run without the
// area filter shares one server across every shots spec. afterAll, not afterEach: the whole file is
// one serial scene on one workspace, and afterAll also runs when a test failed mid-scene.
const made: string[] = []; // the runner source folder, removed so the hub drops it at its next poll
const CANCEL = { cancel: { args: ['--cancel', '{id}'] } }; // the Jobs tab shows Cancel job only for a source that can
const PIPE = `pipeline: cnt
version: 2
source: {kind: counter, title: "Build {{n}}"}
goal: {done: 4}
pool: 4
start: go
escalate: {to: user}
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started {{item.id}}
    on: {verified: wait, failed: escalate}
  wait:
    kind: watch
    status_source: ${R.ci}
    max_attempts: 3
    on: {verified: done, failed: go}
`;

test('scene: every row shape in one workspace', async ({ page }) => {
  test.setTimeout(240_000);
  const ci = fakeRunnerSource({ description: 'Runs of the release pipeline' , ...CANCEL }, undefined, R.ci);
  made.push(ci.dir);
  await ci.approve(page);
  ws = await createWs(page, WS_NAME);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [R.ci] })).ok()).toBe(true);
  for (const [id, row] of JOBS) ci.set(id, row);
  await watchRunners(page, ws, R.ci, JOBS.map(([id]) => id));
  await open(page, WS_NAME);
  const J = jobsBlock(page);
  await expect(J.locator('li.jr')).toHaveCount(8, { timeout: 30_000 });
  // one duration tier per list: the 65m run puts every jobs row on the hour tier, and the single-digit
  // minutes pad with a zero the way the tier's own minutes do ("running 0h 08m", fmtRunning)
  await expect(jobRow(page, R.ci, 'run-44').locator('.dur')).toHaveText(/^running 0h 4[456]m$/);
  await expect(jobRow(page, R.ci, 'run-02').locator('.dur')).toHaveText(/^running 0h 0[2-9]m$/);
  await expect(jobRow(page, R.ci, 'run-65').locator('.dur')).toHaveText(/^running 1h 0[567]m$/);
  await expect(jobRow(page, R.ci, 'done-1').locator('.dur')).toHaveText(/^finished (?:\d{1,2} \w{3} )?\d{2}:\d{2}$/); // fmtMoment prepends the day after midnight

  // the pipeline: two items on watched runs (one running, one failed with the long error), one escalated, one plain
  ci.set(RID1, { state: 'running', label: 'build 1 x Model 1', startedAt: at(3), step: 'generate_examples', progress: { done: 2, total: 8 } });
  ci.set(RID2, { state: 'running', label: 'build 2 x Model 1', startedAt: at(10) });
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('cnt', PIPE) })).toContain('started cnt');
  await expect(line(page, 'cnt', 'cnt-1')).toHaveAttribute('data-state', 'running');
  expect(await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: RID1, agent: agentOf(ws, 'cnt-1') })).toContain('cnt-1 go -> wait');
  expect(await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-2', verdict: 'verified', ref: RID2, agent: agentOf(ws, 'cnt-2') })).toContain('cnt-2 go -> wait');
  // the pool freed both slots: the last two items get their agents
  await expect(line(page, 'cnt', 'cnt-3')).toHaveAttribute('data-state', 'running');
  await expect(line(page, 'cnt', 'cnt-4')).toHaveAttribute('data-state', 'running');
  expect(await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-3', verdict: 'failed', agent: agentOf(ws, 'cnt-3') })).toContain('cnt-3 escalated');
  ci.set(RID2, { state: 'failed', label: 'build 2 x Model 1', startedAt: at(10), error: LONG_ERR }); // the watch step waits for the arbiter: the item stays on its failed run
  const f = line(page, 'cnt', 'cnt-2');
  await expect(f.locator('.pt .err')).toHaveText(LONG_ERR);
  await expect(f.locator('.pt')).toHaveAttribute('title', `Build 2 · ${LONG_ERR}`); // the cell carries title and error whole
  await expect(f).toHaveClass(/st-failed/);
  await expect(line(page, 'cnt', 'cnt-3')).toHaveAttribute('data-state', 'escalated');
  await expect(line(page, 'cnt', 'cnt-3').locator('.pwhy')).toContainText('verdict failed'); // the reason on the Title cell's one line
  await expect(line(page, 'cnt', 'cnt-3').locator('.pdecide')).toBeVisible();
  await expect(line(page, 'cnt', 'cnt-1').locator('.dur')).toHaveText(/^running \d{1,2}m$/); // this list's own tier: minutes, hours live next door
  // the watched runs are no jobs: the Jobs panel keeps its eight rows
  await expect(J.locator('li.jr')).toHaveCount(8);
});

test.describe('the gallery', () => {
  test('rows-jobs-1: the jobs panel wide, one line per run in the column grid', async ({ page }) => {
    test.setTimeout(120_000);
    showAllColumns(page); // every column on screen, so the shot carries the column context
    await page.setViewportSize({ width: 1900, height: 1300 });
    await open(page, WS_NAME);
    await panelWidth(page, 1500); // wide enough that the columns fit: no horizontal scrollbar in the shot
    const J = jobsBlock(page);
    await expect(J.locator('li.jr')).toHaveCount(8);
    const failed = jobRow(page, R.ci, 'fail-1');
    await expect(failed.locator('.jx .chip')).toHaveText('Failed'); // the error rides the Detail cell's one line
    await expect(failed.locator('.err')).toHaveAttribute('title', LONG_ERR);
    // the remove cross of the ended rows: exactly the 24px tier, and the ended rows keep the band
    const xbs = J.locator('li.jr .xb');
    await expect(xbs).toHaveCount(3); // done, failed, stopped
    expect(await xbs.evaluateAll((bs) => bs.map((b) => [Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]))).toEqual([[24, 24], [24, 24], [24, 24]]);
    // the column grid: every text cell keeps its 10px air, the anchor columns (label, source, duration
    // exist in every row) start at one x and share one width in all rows
    const grid = await J.locator('.pn-list').evaluate((ul) => {
      const rows = [...ul.querySelectorAll('li.jr')];
      const bad: string[] = [];
      const anchors: Record<string, { left: number; width: number }[]> = { '.lab': [], '.runner-source': [], '.dur': [] };
      for (const r of rows) {
        for (const c of r.querySelectorAll('.l1 > *, .l2 > *')) {
          if (!c.textContent?.trim() || c.classList.contains('x')) continue; // the cross slot has no air by design
          const cs = getComputedStyle(c);
          if (parseFloat(cs.paddingLeft) !== 10 || parseFloat(cs.paddingRight) !== 10) bad.push(`${(c.className || c.tagName).toString()}: ${cs.paddingLeft}/${cs.paddingRight}`);
        }
        for (const [sel, list] of Object.entries(anchors)) {
          const c = r.querySelector(sel);
          if (!c) continue;
          const b = c.getBoundingClientRect();
          list.push({ left: b.left, width: b.width });
        }
      }
      const drift: string[] = [];
      for (const [sel, list] of Object.entries(anchors)) {
        if (list.length < 2) continue;
        const ls = list.map((x) => Math.round(x.left)), ws = list.map((x) => Math.round(x.width));
        if (Math.max(...ls) - Math.min(...ls) > 1) drift.push(`${sel} starts at ${ls.join('/')}`);
        if (Math.max(...ws) - Math.min(...ws) > 1) drift.push(`${sel} is ${ws.join('/')} wide`);
      }
      return { bad, drift };
    });
    expect(grid.bad, 'every text cell keeps its 10px of air').toEqual([]);
    expect(grid.drift, 'the anchor columns line up across rows').toEqual([]);
    const hs = await J.locator('li.jr').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
    expect(Math.max(...hs), 'every row stays the single-row tier').toBeLessThan(34);
    expect(Math.max(...hs) - Math.min(...hs), 'the remove cross and the error add no line').toBeLessThanOrEqual(3);
    // the shot must read as a list: fold the pipeline section, then require whole rows
    await block(page, 'cnt').locator('.pn-tog').evaluate((e) => (e as HTMLElement).click());
    await expect(block(page, 'cnt')).toHaveClass(/collapsed/);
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
    expect(fullRows, 'the shot must show whole rows, not a strip cut by the zone edge').toBeGreaterThanOrEqual(5);
    console.log(`rows-jobs-1: ${fullRows} full rows, columns fit (no horizontal scrollbar)`);
    await shot(page, 'rows-jobs-1', body);
    await audit(page, 'rows-jobs-1', 'section.pn[data-panel="jobs"]', JOBS_AUDIT);
    // the row hover: every row list takes the one --cyan-a08 wash, perceivable over the panel's own fill
    const hoverRow = jobRow(page, R.ci, 'run-02');
    await hoverRow.locator('.lab').hover(); // a cell, not the row's center: a column edge strip (the resize hit area) can sit there
    const wash = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.backgroundColor = 'var(--cyan-a08)';
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(hoverRow).toHaveCSS('background-color', wash);
    await page.mouse.move(1, 1); // park the pointer: no hover state leaks into the later shots
    await block(page, 'cnt').locator('.pn-tog').evaluate((e) => (e as HTMLElement).click()); // back open for the pipeline test
  });

  test('rows-jobs-2: the jobs panel narrow, the same one line per run', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 900, height: 1000 });
    await open(page, WS_NAME);
    await panelWidth(page, 440); // under the 640px container query: the flex line, no column grid
    const J = jobsBlock(page);
    await expect(J.locator('li.jr')).toHaveCount(8);
    const failed = jobRow(page, R.ci, 'fail-1');
    await expect(failed.locator('.err')).toHaveAttribute('title', LONG_ERR);
    const hs = await J.locator('li.jr').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
    // the title keeps a floor when the narrow flex line overflows: a basis-0 label next to the wide
    // detail text collapsed to zero, so rows with a detail or an error lost their title entirely
    const labs = await J.locator('li.jr .lab').evaluateAll((ls) => ls.map((l) => Math.round(l.getBoundingClientRect().width)));
    expect(labs, 'eight titles in the shot list').toHaveLength(8);
    expect(Math.min(...labs), 'the title never collapses to nothing at 440px').toBeGreaterThanOrEqual(40);
    expect(Math.max(...hs), 'narrow keeps the single-row tier').toBeLessThan(34);
    expect(Math.max(...hs) - Math.min(...hs), 'the narrow row wraps nothing').toBeLessThanOrEqual(3);
    await shot(page, 'rows-jobs-2', J.locator('.pn-body'));
    await audit(page, 'rows-jobs-2', 'section.pn[data-panel="jobs"]', JOBS_AUDIT);
  });

  test('rows-pipeline-1: the pipeline panel, the failed run inline and the escalated second line', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await open(page, WS_NAME);
    await panelWidth(page, 700);
    const P = block(page, 'cnt');
    // the counter source refills the pool slot the escalation freed, so a fifth item may join: the
    // four shaped rows are what the test names, any extra plain row just widens the band
    await expect(P.locator('li.pi').first()).toBeVisible();
    const esc = line(page, 'cnt', 'cnt-3'), failed = line(page, 'cnt', 'cnt-2');
    await expect(esc.locator('.pwhy')).toBeVisible();
    await expect(failed.locator('.pt .err')).toHaveText(LONG_ERR);
    // the compact 18px Decide button rides the escalated row's actions track under the text line,
    // it does not set the row's height (the tier is the height: a labelled button is as wide as its word)
    const b = await esc.locator('.pdecide').boundingBox();
    expect(Math.round(b!.height)).toBe(18);
    // one height band: the escalated row joins the plain rows' text line, its reason rides the
    // Title cell's one line; polled, because a row rebuilt between two reads mixes cell generations
    await expect.poll(async () => P.locator('li.pi').evaluateAll((rs) => {
      const hs = rs.map((r) => ({ esc: !!r.querySelector('.pwhy'), h: Math.round(r.getBoundingClientRect().height) }));
      const plain = hs.filter((x) => !x.esc).map((x) => x.h);
      if (plain.length < 3 || !hs.some((x) => x.esc)) return null;
      return { plain: Math.max(...plain), spread: Math.max(...plain) - Math.min(...plain), esc: hs.find((x) => x.esc)!.h };
    }).then((v) => v && v.plain < 34 && v.spread <= 3 && Math.abs(v.esc - v.plain) <= 1 ? v : null), { timeout: 10_000 }).toBeTruthy();
    // narrow keeps the same one line per item (the accepted reason line excepted)
    await panelWidth(page, 440);
    // polled: the list re-renders on every poll, and a row rebuilt between two reads mixes cell
    // generations (a detached cell keeps a stale rect and reads as a second line)
    await expect.poll(() => P.locator('li.pi:not(:has(.pwhy))').evaluateAll((rs) => Math.max(...rs.map((r) => {
      const cells = [...r.querySelectorAll('.ptk, .pt, .pst, .prt, .pwho, .dur')].filter((c) => (c as HTMLElement).offsetHeight > 0 && c.getBoundingClientRect().height > 0);
      if (!cells.length) return 99;
      const tops = cells.map((c) => c.getBoundingClientRect().top);
      return Math.max(...tops) - Math.min(...tops);
    }))), { timeout: 10_000 }).toBeLessThan(8);
    await panelWidth(page, 700);
    await expect(line(page, 'cnt', 'cnt-1').locator('.dur')).toHaveText(/^running \d{1,2}m$/);
    await shot(page, 'rows-pipeline-1', P.locator('.pn-body'));
    await audit(page, 'rows-pipeline-1', 'section.pn[data-panel="pipeline:cnt"]', PIPE_AUDIT);
  });

  test('rows-runners-1: the Jobs tab of the Runners dialog, the error on the id line', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await open(page, WS_NAME);
    await page.evaluate(async (id) => {
      const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
      (window as any).openRunnerSources(w);
    }, ws);
    const dlg = page.locator('#runners');
    await expect(dlg).toBeVisible();
    // the list re-renders on every poll, so a row click can be lost: select until the detail follows
    const detail = () => dlg.locator('.md-detail');
    for (let i = 0; i < 5 && (await detail().locator('h4 .rd-name').textContent().catch(() => '')) !== R.ci; i++) {
      await dlg.locator(`.md-row[data-name="${R.ci}"]`).click().catch(() => {});
      await page.waitForTimeout(200);
    }
    await expect(detail().locator('h4 .rd-name')).toHaveText(R.ci);
    for (let i = 0; i < 5; i++) {
      await detail().getByRole('tab', { name: 'Jobs' }).click().catch(() => {});
      if ((await detail().getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
    }
    const tab = detail().locator('.rd-tab');
    // the running rows carry Cancel job (the source can cancel), the failed ones the error on the id line.
    // The pipeline's own watched runs stay out: since the private-poller split the Jobs panel holds only
    // the user's rows, and the dialog reads that panel.
    await expect(tab.locator('.jr-tab')).toHaveCount(8, { timeout: 15_000 }); // the 8 watched jobs
    await expect(tab.locator('.jr-tab').filter({ has: page.getByRole('button', { name: 'Cancel job' }) })).toHaveCount(5); // 3 running, 1 waiting, 1 queued
    const failed = tab.locator('.jr-tab[data-job="fail-1"]');
    await expect(failed.locator('.jr-err')).toHaveText(LONG_ERR);
    await expect(failed.locator('.jr-err')).toHaveAttribute('title', LONG_ERR);
    // the error rides the id line: id, chip and error share one top
    const oneLine = await failed.locator('.jr-line').evaluate((l) => {
      const tops = [...l.children].map((c) => c.getBoundingClientRect().top);
      return Math.max(...tops) - Math.min(...tops);
    });
    expect(oneLine).toBeLessThan(4);
    await shot(page, 'rows-runners-1', tab);
    await audit(page, 'rows-runners-1', '#runners .rd-tab', TAB_AUDIT);
    await page.keyboard.press('Escape');
    await expect(dlg).not.toBeVisible();
  });

  test('rows-pipeline-2: the Pipelines dialog queue rows sit flush with the table rhythm', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1400, height: 1000 });
    await open(page, WS_NAME);
    // a list-source pipeline with pool 1: one item holds the slot, two wait in the queue section
    const QPAD = `pipeline: qpad
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: q1, title: One}, {id: q2, title: Two}, {id: q3, title: Three}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: qpada, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done}
`;
    const call = caller(page, ws);
    expect(await call('pipeline_start', { spec: specFile('qpad', QPAD) })).toContain('started qpad');
    await expect(line(page, 'qpad', 'q1')).toHaveAttribute('data-state', 'running');
    await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines('qpad')), '/js/pipelines-dialog.js');
    const d = page.locator('#pipelinesDlg');
    await expect(d).toBeVisible();
    // the accordion folds the Queued section on the first open: unfold it before the rows
    await d.getByRole('button', { name: 'Unfold the Queued section of pipeline qpad' }).click();
    await expect(d.locator('.pl-trow.q')).toHaveCount(2);
    // a queued row keeps the base .pl-trow box: no margin of its own (the composer's ask-box rule is
    // scoped to the ask card and never reaches the dialog), and the queued rows sit flush like the
    // running ones; polled because the list re-renders on every poll
    let v: { qm: string[]; runm: string; flush: number[] } | null = null;
    await expect.poll(() => d.locator('.pl-scroll').evaluate((el) => {
      const rows = [...el.querySelectorAll('.pl-trow')];
      const qs = rows.filter((r) => r.classList.contains('q'));
      const run = rows.find((r) => r.classList.contains('run'));
      if (qs.length < 2 || !run) return null;
      const m = (r: Element) => { const cs = getComputedStyle(r); return `${cs.marginTop} ${cs.marginBottom}`; };
      const flush = qs.slice(1).map((r, i) => Math.round(r.getBoundingClientRect().top - qs[i].getBoundingClientRect().bottom));
      return { qm: [...new Set(qs.map(m))], runm: m(run), flush: [...new Set(flush)] };
    }).then((x) => { v = x; return !!x; }), { timeout: 10_000 }).toBe(true);
    expect(v!.qm, 'a queued row carries no margin of its own').toEqual(['0px 0px']);
    expect(v!.runm, 'the running row keeps the same base box').toBe('0px 0px');
    expect(v!.flush, 'the queued rows sit flush, no gap between them').toEqual([0]);
    await shot(page, 'rows-pipeline-2', d.locator('.pl-scroll'));
    await page.keyboard.press('Escape');
    await expect(d).not.toBeVisible();
  });
});

// The report: the audit found no offence and the gallery covers both widths of the jobs rows.
test('the report: the audit is clean and the gallery is complete', async () => {
  expect(taken.length, 'the gallery lost shots along the way').toBeGreaterThanOrEqual(4);
  expect(offences, `row audit offences:\n${JSON.stringify(offences, null, 2)}`).toEqual([]);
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
  writeFileSync(join(dir, 'manifest-rows.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'rows-report.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), offenceCount: offences.length, offences }, null, 2)}\n`);
});

// The scene leaves the shared server as it booted: the workspace archived, the source folder gone.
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
