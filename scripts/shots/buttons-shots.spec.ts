// The buttons corpus gallery: one close-up per button group of every surface (panel heads and rows,
// the composer, every dialog footer, the popovers, the overlays), plus the automated DOM invariants
// that keep the frames (.btn + variants, the 24px .pn-btn tier of the panels, the one --pl-row-h
// family of the two pipeline dialogs, the small .sbtn actions) from drifting. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7811 npm run shots:buttons
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, patch, say, writeConnections, fakeRunnerSource, fakeMetricCollector, metricsUiOn, jobsBlock, watchRunners, openSetup, type Page } from '../../e2e/helpers.ts';
import { DATA_HOME } from '../../playwright.config.ts';
import { writeSquadsFile, testSquad } from '../../e2e/write-squads-file.ts';
import { caller, agentOf, specFile, block, line } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7811 npm run shots:buttons');
test.describe.configure({ mode: 'serial' }); // one server for the whole file: order-safe, the scene test seeds what the later tests shoot
test.use({ deviceScaleFactor: 4 }); // every shot is a close-up of a button strip
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { shot: string; rule: string; path: string; detail: string }[] = [];

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
async function shot(page: Page, file: string, loc?: Locator, clip?: { x: number; y: number; width: number; height: number }) {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  const opts = clip && !loc ? { path: join(dir!, file), clip } : { path: join(dir!, file) }; // a clip is a page screenshot: the dock corner, not one element
  for (let i = 0; i < 3; i++) {
    try {
      await (loc ?? page).screenshot(opts as Parameters<Page['screenshot']>[0]); // a redraw between resolve and capture detaches the node: one fresh retry
      taken.push(file);
      return;
    } catch { await page.waitForTimeout(300); }
  }
  await (loc ?? page).screenshot(opts as Parameters<Page['screenshot']>[0]);
  taken.push(file);
}

// The corpus invariants, one pass in the page per visited root. Every rule must hold: the audit
// asserts its findings empty, so a stray bare button, a broken variant colour or mixed padding
// among same-variant buttons of one container fails the run.
async function audit(page: Page, shotName: string, rootSel: string) {
  const root = page.locator(rootSel).first(); // one root per call: a selector that matches twice (both switch rows) audits its first match
  let found: { rule: string; path: string; detail: string }[] = [];
  for (let i = 0; i < 2; i++) {
    try {
      found = await root.evaluate(AUDIT_FN);
      break;
    } catch { await page.waitForTimeout(300); } // a redraw detached the root: one retry, like the ux-shots audit
  }
  offences.push(...found.map((o) => ({ shot: shotName, ...o }))); // collect first: expect throws on findings, the report file still lists them
  expect(found, `${shotName}: ${JSON.stringify(found, null, 2)}`).toEqual([]);
}

// 1 frame: every button carries a shared frame class (.btn, .pn-btn, .sw, .dtab, .code-tab), a known
//   button-role class (rows, tabs, chips, steppers, crosses, icon slots) or sits in a documented
//   bare-restyle context (the stylesheets' own frames: menus, the tab bar, the side-panel header,
//   the ask panes and choice overlays, the empty page, the composer, archived rows, the view menu).
//   Anything else is a stray button the corpus does not know.
// 2 equal heights per container (the ux-shots rule 3): buttons of one parent share their height.
//   Not counted: the fold toggle of a panel head (the title line), a menu item that repeats its hint
//   as a second line, the ask panes (an unfolded option preview makes its own button taller) and
//   the view menu (its action button and its checkbox rows are not one row group).
// 3 variant colours come from the tokens: pri fills with --cyan over --ink text, quiet is transparent,
//   warn reads --fail-text, disabled dims to the one --op-disabled token (a blocked pri Save in a footer
//   keeps the --raised fill and --muted text at full opacity), pressed fills with the cyan .18 step.
// 4 tier heights come from the tokens: .btn is --btn-h (--btn-h-lg in a footer, --btn-h-sm as .sm),
//   .pn-btn is exactly the 24px --ctl-min border-box tier.
// 5 equal padding per variant per container: same-frame same-variant buttons of one parent share
//   their computed padding; mixed padding among them is a failure even when the heights still match.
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
  const buttons = all.filter((n) => n.tagName === 'BUTTON' && visible(n));

  // 1: frame
  const FRAMES = ['btn', 'pn-btn', 'sw', 'dtab', 'code-tab', 'sbtn'];
  const ROLES = ['pn-tog', 'pn-step-b', 'dlg-x', 'xg', 'jf', 'jf-it', 'cb', 'xb', 'chev', 'pchip', 'cf-chip', 'cf-xp', 'cf-mdel', 'cf-urlsnap', 'cd-add', 'cd-row', 'md-row', 'sq-add', 'pl-tab', 'pl-fold', 'pl-showall', 'mt-clear', 'log-back', 'rs', 'pa', 'runs-row', 'se-toolbtn', 'se-pop-tpl', 'se-efflink', 'jr-tab', 'agh', 'sm-grp', 'sm-eye', 'dlg-next', 'seg-b'];
  const CTX = ['#menu', '#tabs', '#panel header', '.ask-pane', '#empty', '#direct', '#choiceButtons', '#viewMenu', '#archivedList', '.pn-note', '#toast', '.codeblock'];
  for (const b of buttons) {
    const cls = [...b.classList];
    if (FRAMES.some((c) => cls.includes(c)) || ROLES.some((c) => cls.includes(c)) || CTX.some((s) => b.closest(s)) || b.id === 'health') continue;
    out.push({ rule: 'button frame', path: pathOf(b), detail: `bare button outside every frame and documented context: ${((b.textContent || '').trim().slice(0, 30)) || '(icon)'}` });
  }

  // 2: equal heights per container
  const groups = new Map<Element, Element[]>();
  for (const b of buttons) {
    if (b.classList.contains('pn-tog') || b.classList.contains('pl-fold') || b.closest('.ask-pane') || b.closest('#viewMenu') || b.querySelector(':scope > .sub')) continue; // the accordion fold is a text row beside the framed controls, not one of them
    const parent = b.parentElement!;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent)!.push(b);
  }
  for (const [p, bs] of groups) {
    if (bs.length < 2) continue;
    const hs = bs.map((b) => Math.round(b.getBoundingClientRect().height));
    if (Math.max(...hs) - Math.min(...hs) > 1)
      out.push({ rule: 'equal button heights per container', path: pathOf(p), detail: bs.map((b, i) => `${((b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 20)) || '(icon)'}: ${hs[i]}`).join(', ') });
  }

  // helpers for colours and tiers
  const tok = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const num = (v: string) => { const m = v.match(/^#([0-9a-f]{6})$/i); return m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : null; };
  const parse = (str: string) => { const m = str.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
  const near = (c: { r: number; g: number; b: number; a: number } | null, r: number, g: number, b: number, a = 1, tol = 2) => !!c && Math.abs(c.r - r) <= tol && Math.abs(c.g - g) <= tol && Math.abs(c.b - b) <= tol && Math.abs(c.a - a) <= 0.02;
  const cy = num(tok('--cyan')) ?? [79, 216, 255];
  const ink = num(tok('--ink')) ?? [3, 20, 28];
  const raised = num(tok('--raised')) ?? [19, 30, 42];
  const muted = num(tok('--muted')) ?? [147, 169, 185];
  const failText = num(tok('--fail-text')) ?? [255, 157, 157];

  // 3: variant colours, 4: tier heights
  const btnH = parseFloat(tok('--btn-h')) || 30, btnHsm = parseFloat(tok('--btn-h-sm')) || 26, btnHlg = parseFloat(tok('--btn-h-lg')) || 38, ctlMin = parseFloat(tok('--ctl-min')) || 24;
  const dim = parseFloat(tok('--op-disabled')) || .45;
  for (const b of buttons) {
    const s = cs(b);
    const dis = (b as HTMLButtonElement).disabled;
    const foot = !!b.closest('.dlg-foot');
    const label = ((b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 20)) || '(icon)';
    if (b.classList.contains('pn-btn')) {
      // the two pipeline dialogs size the whole family to --pl-row-h (= --btn-h); the head SETTINGS
      // button rides the #tabs button height (32px, status.css); the panels keep the 24px tier
      const want = b.closest('#pipelinesDlg, #escalateDlg') ? btnH : b.id === 'gear' ? 32 : ctlMin;
      const h = b.getBoundingClientRect().height;
      if (Math.abs(h - want) > 0.6) out.push({ rule: 'pn-btn tier height', path: pathOf(b), detail: `${label}: ${h}px, want ${want}px` });
      if (b.getAttribute('aria-pressed') === 'true' && !near(parse(s.backgroundColor), cy[0], cy[1], cy[2], .18)) out.push({ rule: 'pressed fills with the cyan .18 step', path: pathOf(b), detail: `${label}: ${s.backgroundColor}` });
      if (b.classList.contains('pri') && !dis) {
        if (!near(parse(s.backgroundColor), cy[0], cy[1], cy[2], .1)) out.push({ rule: 'pn-btn pri fill', path: pathOf(b), detail: `${label}: ${s.backgroundColor}` });
        if (!near(parse(s.color), cy[0], cy[1], cy[2])) out.push({ rule: 'pn-btn pri text', path: pathOf(b), detail: `${label}: ${s.color}` });
      }
      if (dis && Math.abs(parseFloat(s.opacity) - dim) > .01) out.push({ rule: 'disabled dims to the --op-disabled tier', path: pathOf(b), detail: `${label}: opacity ${s.opacity}` });
    } else if (b.classList.contains('btn')) {
      const want = b.classList.contains('sm') ? btnHsm : foot ? btnHlg : btnH; // .btn.sm wins over the footer tier (the quiet Close of the escalation dialog)
      const h = b.getBoundingClientRect().height;
      // two approved .btn size overrides keep their own height: ADD MODEL (the mockup-approved compact
      // cyan outline) and the ask option rows (content-shaped: a description or image grows them).
      // The escalation answers ride the unified --btn-h family height of the dialogs.
      const bespoke = b.classList.contains('cf-add') || b.classList.contains('ask-opt');
      if (!bespoke && Math.abs(h - want) > 1) out.push({ rule: 'btn tier height', path: pathOf(b), detail: `${label}: ${h}px, want ${want}px` });
      if (b.classList.contains('pri') && foot && dis) {
        if (!near(parse(s.backgroundColor), raised[0], raised[1], raised[2]) || !near(parse(s.color), muted[0], muted[1], muted[2]) || Math.abs(parseFloat(s.opacity) - 1) > .01)
          out.push({ rule: 'a blocked pri Save keeps the raised fill', path: pathOf(b), detail: `${label}: ${s.backgroundColor} / ${s.color} / opacity ${s.opacity}` });
      } else if (b.classList.contains('pri') && !dis) {
        if (!near(parse(s.backgroundColor), cy[0], cy[1], cy[2])) out.push({ rule: 'pri fills with --cyan', path: pathOf(b), detail: `${label}: ${s.backgroundColor}` });
        if (!near(parse(s.color), ink[0], ink[1], ink[2])) out.push({ rule: 'pri text is --ink', path: pathOf(b), detail: `${label}: ${s.color}` });
      }
      if (b.classList.contains('quiet') && !dis && (parse(s.backgroundColor)?.a ?? 0) > 0) out.push({ rule: 'quiet stays transparent', path: pathOf(b), detail: `${label}: ${s.backgroundColor}` });
      if (b.classList.contains('warn') && !near(parse(s.color), failText[0], failText[1], failText[2])) out.push({ rule: 'warn reads --fail-text', path: pathOf(b), detail: `${label}: ${s.color}` });
      if (b.getAttribute('aria-pressed') === 'true' && !near(parse(s.backgroundColor), cy[0], cy[1], cy[2], .18)) out.push({ rule: 'pressed fills with the cyan .18 step', path: pathOf(b), detail: `${label}: ${s.backgroundColor}` });
      if (dis && !(b.classList.contains('pri') && foot) && Math.abs(parseFloat(s.opacity) - dim) > .01) out.push({ rule: 'disabled dims to the --op-disabled tier', path: pathOf(b), detail: `${label}: opacity ${s.opacity}` });
    } else if (dis && !b.classList.contains('sq-add') && Math.abs(parseFloat(s.opacity) - dim) > .01) {
      // every other disabled control dims to the same token: the ask ANSWER, the view menu's sbtn, the
      // switch. The squad add keeps its muted-colour override at full opacity.
      out.push({ rule: 'disabled dims to the --op-disabled tier', path: pathOf(b), detail: `${label}: opacity ${s.opacity}` });
    }
  }

  // 5: equal padding per variant per container (the two frames only: the bare contexts keep their own)
  const VARIANTS = ['pri', 'quiet', 'sm', 'warn', 'danger'];
  const keyOf = (b: Element) => `${FRAMES.slice(0, 2).find((c) => b.classList.contains(c))}|${VARIANTS.filter((v) => b.classList.contains(v)).sort().join('+')}`;
  const padGroups = new Map<Element, Map<string, Element[]>>();
  for (const b of buttons) {
    if (!FRAMES.slice(0, 2).some((c) => b.classList.contains(c))) continue;
    const parent = b.parentElement!;
    if (!padGroups.has(parent)) padGroups.set(parent, new Map());
    const key = keyOf(b);
    if (!padGroups.get(parent)!.has(key)) padGroups.get(parent)!.set(key, []);
    padGroups.get(parent)!.get(key)!.push(b);
  }
  for (const [p, byKey] of padGroups) {
    for (const [key, bs] of byKey) {
      if (bs.length < 2) continue;
      const s0 = cs(bs[0]);
      for (const b of bs.slice(1)) {
        const s = cs(b);
        const label = ((b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 20)) || '(icon)';
        if (s.paddingTop !== s0.paddingTop || s.paddingBottom !== s0.paddingBottom)
          out.push({ rule: 'equal padding per variant per container', path: pathOf(p), detail: `${key}: ${label} pads ${s.paddingTop}/${s.paddingBottom}, first pads ${s0.paddingTop}/${s0.paddingBottom}` });
        if (s.paddingLeft !== s0.paddingLeft || s.paddingRight !== s0.paddingRight)
          out.push({ rule: 'equal padding per variant per container', path: pathOf(p), detail: `${key}: ${label} pads ${s.paddingLeft}/${s.paddingRight}, first pads ${s0.paddingLeft}/${s0.paddingRight}` });
      }
    }
  }
  return out;
};

// The panel at a given width: set on every try and let a beat pass before measuring (a pending
// window-resize lands in between, its handler rewrites --panel-w from the stored geometry).
const panelWidth = async (page: Page, w: number) => {
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), w);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - w);
  }).toBeLessThan(5);
};

// The scene: fixed names, fixed startedAt values, so no text shifts between shots.
const WS_NAME = 'buttons-shots';
const BASE = Date.now();
const at = (minAgo: number) => new Date(BASE - minAgo * 60_000).toISOString();
const R = { ci: 'buttons-ci', li: 'buttons-importer', ls: 'buttons-legacy', run2: 'buttons-run2' };
const C = { ch: 'buttons-health', fp: 'buttons-probe' };
const scene: { runners: Record<string, ReturnType<typeof fakeRunnerSource>>; cols: Record<string, ReturnType<typeof fakeMetricCollector>>; ws: string; call: null | ReturnType<typeof caller> } = { runners: {}, cols: {}, ws: '', call: null };
const GATEWAY = { id: 'buttons-gw', name: 'Buttons gateway', baseUrl: 'https://llm.example.com', apiKey: 'sk-shots-buttons-0123456789', harness: 'claude-code', models: [
  { id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 } },
  { id: 'open-pro', capabilities: { vision: false }, contextWindow: 1000000 },
] };
const TICKETS = `pipeline: buttons-tickets
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: B-101, title: Fix the login flow on the mobile layout}, {id: B-102, title: Prepare the release notes for 1.4}]}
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
// TICKETS pool 2: an escalated item holds its slot, so the second seat keeps B-102 running while B-101 waits for a decision.
// A pipeline whose items stay running (the fake sdk waits for a verdict), so the pool holds a queue
// and the dialog's Running section head shows its Add next from queue button.
const QUEUED = `pipeline: buttons-queued
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: Q-1, title: Queued one}, {id: Q-2, title: Queued two}, {id: Q-3, title: Queued three}]}
goal: {done: all}
pool: 1
start: work
steps:
  work:
    agent: {name: queuer, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;

// The empty page first: it only shows while no workspace exists, before the scene test seeds any.
test('buttons-empty-page-1.png: the empty page buttons before any workspace exists', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#emptyNew')).toHaveText('NEW WORKSPACE');
  await expect(page.locator('#emptyArchive')).toBeHidden(); // no archived workspaces on the fresh server
  await shot(page, 'buttons-empty-page-1.png', page.locator('#empty > div'));
  await audit(page, 'buttons-empty-page-1.png', '#empty');
  await shot(page, 'buttons-settings-2.png', page.locator('#gear')); // the SETTINGS head button: a .pn-btn sized to the #tabs button height
  await audit(page, 'buttons-settings-2.png', '#gear');
});

test('scene: runners, collectors, squads, a connection, jobs and an escalated pipeline', async ({ page }) => {
  test.setTimeout(240_000);
  writeConnections([GATEWAY]);
  writeSquadsFile(DATA_HOME, { squads: [testSquad(), testSquad({ id: 'buttons-alt', name: 'Buttons alt squad' })] });
  const r = scene.runners;
  r.ci = fakeRunnerSource({ description: 'Runs of the CI: builds, tests and deploys' }, undefined, R.ci);
  r.li = fakeRunnerSource({ description: 'One-off import of the legacy tickets' }, undefined, R.li);
  r.ls = fakeRunnerSource({ description: 'Old nightly sync of the legacy database' }, undefined, R.ls);
  r.run2 = fakeRunnerSource({ description: 'The second busy runner, for the filter' }, undefined, R.run2);
  for (const k of ['ci', 'ls', 'run2'] as const) await r[k].approve(page);
  expect((await patch(page, '/api/runner-sources/settings', { name: R.ls, globalEnabled: false })).ok()).toBe(true);
  scene.ws = await createWs(page, WS_NAME);
  expect((await patch(page, '/api/runner-sources/enabled', { ws: scene.ws, runnerSources: [R.ci, R.run2] })).ok()).toBe(true);

  const c = scene.cols;
  c.ch = fakeMetricCollector({}, undefined, C.ch);
  c.fp = fakeMetricCollector({}, undefined, C.fp);
  c.ch.set([{ id: 'up', label: 'Up', value: 99.9, unit: '%' }, { id: 'err', label: 'Error rate', value: 3.1, unit: '%', state: 'warn' }]);
  c.fp.set([{ id: 'probe', label: 'Probe latency', value: 12, unit: 'ms' }]);
  for (const k of ['ch', 'fp'] as const) await c[k].approve(page);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: scene.ws, metricCollectors: [C.ch, C.fp] })).ok()).toBe(true);
  await metricsUiOn(page, scene.ws);
  await open(page, WS_NAME); // the panels render only on the open workspace page

  r.ci.set('build-88', { state: 'failed', label: 'Nightly backend build', step: 'test', error: 'tests failed: exit code 2', startedAt: at(180), finishedAt: at(120), progress: { done: 5, total: 7 } });
  r.ci.set('lint-12', { state: 'running', label: 'Lint and format check', step: 'lint', startedAt: at(44), progress: { done: 1, total: 4 } });
  await watchRunners(page, scene.ws, R.ci, ['build-88', 'lint-12']);
  r.run2.set('aux-1', { state: 'running', label: 'Second runner job', startedAt: at(30), progress: { done: 1, total: 2 } });
  await watchRunners(page, scene.ws, R.run2, ['aux-1']); // a second occupied runner: the filter button exists

  scene.call = caller(page, scene.ws);
  expect(await scene.call('pipeline_start', { spec: specFile('buttons-tickets', TICKETS) })).toContain('started buttons-tickets');
  const esc = (item: string) => scene.call!('pipeline_advance', { pipeline: 'buttons-tickets', item, verdict: 'failed', agent: agentOf(scene.ws, item) });
  await esc('B-101');
  await expect(line(page, 'buttons-tickets', 'B-102')).toHaveAttribute('data-state', 'running');
  await esc('B-102');
  await expect(line(page, 'buttons-tickets', 'B-101').locator('.pdecide')).toBeVisible();

  // an archived workspace, so the archived dialog shows its rows
  const arch = await createWs(page, 'buttons-archived-src');
  await post(page, '/api/workspaces/archive', { ws: arch });
});

test('the dock panel heads and rows: jobs and pipeline', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const J = jobsBlock(page);
  const P = block(page, 'buttons-tickets');
  await panelWidth(page, 700);
  // the jobs head: the columns icon-slot and the runner filter
  await expect(J.locator('button.cb')).toBeVisible();
  await expect(J.locator('button.jf')).toBeVisible();
  await shot(page, 'buttons-panel-head-jobs-3.png', J.locator('.pn-h'));
  await audit(page, 'buttons-panel-head-jobs-3.png', 'section.pn[data-panel="jobs"] .pn-h');
  // the pipeline head: Pause, the pool stepper, the dialog opener
  await expect(P.locator('.pn-btn', { hasText: 'Pause' })).toBeVisible();
  await expect(P.locator('.pn-step-b').first()).toBeVisible();
  await shot(page, 'buttons-panel-head-pipeline-4.png', P.locator('.pn-h'));
  await audit(page, 'buttons-panel-head-pipeline-4.png', 'section.pn[data-panel="pipeline:buttons-tickets"] .pn-h');
  // the escalated pipeline row: its DECIDE button
  const done = line(page, 'buttons-tickets', 'B-101');
  await expect(done.locator('.pdecide')).toBeVisible();
  await shot(page, 'buttons-panel-rows-pipeline-6.png', done);
  await audit(page, 'buttons-panel-rows-pipeline-6.png', 'li.pi[data-item="B-101"]');
  // the job row: the remove cross of an ended row. Wide enough that every jobs column fits: the failed
  // run's error keeps its Detail column up (the auto-hide counts the whole extras box), so the error and
  // the failed chip paint inside their own track, never over the title or the finished time, no scrollbar cut
  await page.setViewportSize({ width: 1900, height: 900 });
  await panelWidth(page, 1500);
  const build = J.locator(`li.jr[data-key="${R.ci}:build-88"]`);
  await expect(build.locator('button.xb')).toBeVisible();
  expect(await J.locator('.pn-body').evaluate((b) => b.scrollWidth <= b.clientWidth)).toBe(true); // every column fits: no scrollbar cut in the shot
  const noOverlap = await build.evaluate((el) => {
    const box = (s: string) => el.querySelector<HTMLElement>(s)!.getBoundingClientRect();
    const hits = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const jx = el.querySelector<HTMLElement>('.jx')!;
    return { vis: !!jx.offsetParent, lab: hits(box('.lab'), box('.jx')), dur: hits(box('.dur'), box('.jx .chip')) };
  });
  expect(noOverlap).toEqual({ vis: true, lab: false, dur: false });
  await shot(page, 'buttons-panel-rows-jobs-5.png', build);
  await audit(page, 'buttons-panel-rows-jobs-5.png', `li.jr[data-key="${R.ci}:build-88"]`);
});

test('the composer and the ask dialog', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await expect(page.locator('#send')).toBeVisible();
  await shot(page, 'buttons-composer-send-7.png', page.locator('#direct'));
  await audit(page, 'buttons-composer-send-7.png', '#direct');
  // the composer's own disabled pair: while a lead agent holds the input readonly (select.js sets the
  // same state), send and mic dim to the one --op-disabled token
  await page.evaluate(() => { (document.getElementById('dinput') as HTMLInputElement).readOnly = true; });
  const dim = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--op-disabled')));
  await expect(page.locator('#send')).toHaveCSS('opacity', String(dim));
  await page.evaluate(() => { (document.getElementById('dinput') as HTMLInputElement).readOnly = false; });
  // the permission asks: the spawned asker's ask is a live one, it opens the dialog by itself; the own
  // perm that follows arrives while the dialog is open, so it docks behind it unopened, the amber dot
  await say(page, scene.ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'asker', task: 'perm Write {"file_path":"/tmp/a","content":"b"}' })}`);
  const pane = page.locator('#askPanes .ask-pane:not([hidden])');
  await expect(page.locator('#askDlg')).toBeVisible();
  await expect(pane).toContainText(/wants Write/); // the spawned agent's id carries its suffix
  await say(page, scene.ws, 'perm Bash {"command":"rm -rf build"}');
  await expect(page.locator('#askPillN')).toHaveText('2'); // the own perm docked behind the open dialog
  await expect(page.locator('#askPill')).toHaveClass(/unopened/); // docked, never opened yet: the amber dot
  await page.keyboard.press('Escape'); // collapse: the dock pill holds both asks, the dot stays lit
  expect((await page.evaluate(() => (window as unknown as { askInfo: () => { unopened: number } }).askInfo())).unopened).toBeGreaterThan(0); // the dot's state, straight from the source
  await shot(page, 'buttons-ask-pill-38.png', undefined, { x: 0, y: 660, width: 360, height: 240 }); // the dock pill in the bottom-left corner: a body crop, the corner itself in frame
  await page.locator('#askPill').click();
  await expect(pane).toContainText('arbiter wants Bash'); // the pill opens the dialog on the first unopened tab: the own perm
  await expect(pane.getByRole('button', { name: 'ALLOW' })).toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('2');
  await shot(page, 'buttons-ask-perm-8.png', page.locator('#askDlg'));
  await audit(page, 'buttons-ask-perm-8.png', '#askPanes');
  await pane.getByRole('button', { name: 'DENY' }).click(); // the answer frees the session for the question ask
  await expect(pane).toContainText(/wants Write/); // the removal selects the asker's pane again
  // the question ask: it arrives while the dialog is open, so it docks behind it; its own tab opens the pane
  const questions = [{ question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Sidebar', description: 'agents listed on the left' }, { label: 'Tabs', description: 'one tab per agent' }] }];
  await say(page, scene.ws, 'perm AskUserQuestion ' + JSON.stringify({ questions }));
  await expect(page.locator('#askPillN')).toHaveText('2');
  await page.locator('#askRail .ask-tab').nth(2).click();
  await expect(pane).toContainText('arbiter asks');
  await expect(pane.getByRole('button', { name: 'ANSWER' })).toBeDisabled();
  await shot(page, 'buttons-ask-question-9.png', page.locator('#askDlg'));
  await audit(page, 'buttons-ask-question-9.png', '#askPanes');
  await pane.getByRole('button', { name: 'SKIP' }).click();
  await expect(pane).toContainText(/wants Write/); // the removal selects the asker's pane again
  await pane.getByRole('button', { name: 'DENY' }).click(); // clean the corner: nothing waits, the pill hides
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
  await expect(page.locator('#askPill')).toBeHidden();
});

test('the new workspace dialog and its head cross', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await page.locator('#tabs button[title="New workspace"]').click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.dlg-foot .btn', { hasText: 'CANCEL' })).toBeVisible();
  await shot(page, 'buttons-newws-foot-10.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-newws-foot-10.png', '#newws .dlg-foot');
  await shot(page, 'buttons-dlg-head-11.png', dlg.locator('.dlg-head')); // the close cross of the one frame every dialog shares
  await audit(page, 'buttons-dlg-head-11.png', '#newws .dlg-head');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('workspace setup: the switch, the footer clean and dirty', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await openSetup(page, scene.ws, 'runners');
  const dlg = page.locator('#wsSetup');
  const foot = () => dlg.locator('.dlg-foot');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator(`.md-row[data-name="${R.ci}"]`)).toBeVisible({ timeout: 15_000 }); // the list fills from the poll, not the open
  const sw = dlg.locator('.ws-host:not(.off) [role=switch]').first();
  await expect(sw).toBeVisible();
  await shot(page, 'buttons-switch-12.png', sw.locator('xpath=..')); // the switch row, knob right, of the 24px tier
  await audit(page, 'buttons-switch-12.png', '#wsSetup .sw-row');
  await sw.click(); // a change: Save turns pri and enabled, the count appears
  await expect(foot().locator('.btn', { hasText: 'Save' })).toBeEnabled();
  await shot(page, 'buttons-wssetup-foot-13.png', foot());
  await audit(page, 'buttons-wssetup-foot-13.png', '#wsSetup .dlg-foot');
  await page.keyboard.press('Escape'); // the dirty close bar: Discard (warn) and Keep editing (pri)
  await expect(dlg.locator('.dlg-dirty-t')).toBeVisible();
  await shot(page, 'buttons-wssetup-dirty-14.png', foot());
  await audit(page, 'buttons-wssetup-dirty-14.png', '#wsSetup .dlg-foot');
  await foot().getByRole('button', { name: 'Discard' }).click();
  await expect(dlg).toBeHidden();
});

test('the Runners dialog: footer, Approve, tabs, code tabs, the empty state', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  const dlg = page.locator('#runners');
  const detail = () => dlg.locator('.md-detail');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.dlg-foot .btn', { hasText: 'Close' })).toBeEnabled(); // the clean footer: one active Close, no Save
  await shot(page, 'buttons-runners-foot-15.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-runners-foot-15.png', '#runners .dlg-foot');
  // the unapproved runner: the Approve pri button under the warning bar
  await dlg.locator(`.md-row[data-name="${R.li}"]`).click();
  await expect(detail().locator('.warnbar')).toBeVisible();
  const approve = detail().getByRole('button', { name: 'Approve' });
  await expect(approve).toBeEnabled();
  // the shot must carry the button: the Approve box sits inside the detail pane's box (the head row
  // .rd-title holds it, the warnbar is a sibling strip: shoot the whole detail, not the strip). The
  // files arriving for the unapproved runner rebuild the pane, so poll until one read is coherent.
  await expect.poll(async () => {
    const [ab, db] = await Promise.all([approve.boundingBox(), detail().boundingBox()]); // boxes carry x/y/width/height only
    return !!ab && !!db && ab.y >= db.y && ab.y + ab.height <= db.y + db.height + 1 && ab.x + ab.width <= db.x + db.width + 1;
  }).toBe(true);
  await shot(page, 'buttons-runners-approve-16.png', detail());
  await audit(page, 'buttons-runners-approve-16.png', '#runners .md-detail');
  // the detail tabs (dtab) and the code tabs (code-tab)
  await expect(detail().locator('.dtabs .dtab').first()).toBeVisible();
  await shot(page, 'buttons-runners-tabs-17.png', detail().locator('.dtabs'));
  await audit(page, 'buttons-runners-tabs-17.png', '#runners .dtabs');
  await detail().getByRole('tab', { name: 'Files' }).click();
  await expect(detail().locator('.code .code-tab').first()).toBeVisible();
  await shot(page, 'buttons-code-tabs-18.png', detail().locator('.code-tabs'));
  await audit(page, 'buttons-code-tabs-18.png', '#runners .code-tabs');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  // the empty state: the pri ask button of its action row
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  await expect(dlg).toBeVisible();
  await page.route('**/api/runner-sources', (r) => r.fulfill({ json: { runnerSources: [], proposals: [] } }));
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(dlg.locator('.empty-state')).toBeVisible();
  await shot(page, 'buttons-empty-state-19.png', dlg.locator('.empty-state'));
  await audit(page, 'buttons-empty-state-19.png', '#runners .empty-state');
  await page.unroute('**/api/runner-sources');
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(dlg.locator(`.md-row[data-name="${R.ci}"]`)).toBeVisible({ timeout: 15_000 }); // the list fills from the poll, not the open
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the Metric collectors dialog: footer and the Runs segmented control', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator(`.md-row[data-name="${C.ch}"]`)).toBeVisible({ timeout: 15_000 }); // the list fills from the poll, not the open
  await shot(page, 'buttons-collectors-foot-20.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-collectors-foot-20.png', '#collectors .dlg-foot');
  // the Runs segmented control of the detail (the tri-state of the global scope)
  await dlg.locator(`.md-row[data-name="${C.ch}"]`).click();
  await expect(dlg.locator('.runs-seg .seg-b').first()).toBeVisible();
  // every segment's fill must run edge to edge: no margin may sit between a segment and its
  // separators (the bare dialog-button base pads a 6px right margin onto every button)
  const gaps = await dlg.locator('.runs-seg .seg-b').evaluateAll((bs) => bs.map((b) => getComputedStyle(b).marginRight));
  expect(gaps, 'a segment carries a margin').toEqual(gaps.map(() => '0px'));
  await shot(page, 'buttons-segments-21.png', dlg.locator('.runs-seg'));
  await audit(page, 'buttons-segments-21.png', '#collectors .runs-seg');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the Connections dialog: footer, the form buttons, the choice overlay', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.cd-row', { hasText: 'Buttons gateway' })).toBeVisible();
  // the footer holds its buttons only while a connection is selected: with none picked it is a
  // legitimately empty strip, so select one first or the shot shows no buttons at all
  await dlg.locator('.cd-row', { hasText: 'Buttons gateway' }).click();
  await expect(dlg.getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible();
  // the form is open, and the add strip stays active beside it (the disabled-dim audit below now walks
  // the other disabled controls only)
  await expect(dlg.locator('.cd-add')).toBeEnabled();
  await expect(dlg.locator('.dlg-foot .btn', { hasText: 'SAVE' })).toBeVisible();
  await shot(page, 'buttons-connections-foot-22.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-connections-foot-22.png', '#connections .dlg-foot');
  // the form: TEST CONNECTION, the context-limits chip buttons, the preset chips of a reset row
  await dlg.locator('.cf-xp').first().click(); // the expander unfolds the reset rows the preset chips live in
  await expect(dlg.locator('.cf-chip').first()).toBeVisible();
  await shot(page, 'buttons-connections-form-23.png', dlg.locator('#connDetail'));
  await audit(page, 'buttons-connections-form-23.png', '#connDetail');
  // the choice overlay: the DELETE danger button and CANCEL
  await dlg.getByRole('button', { name: 'DELETE CONNECTION' }).click();
  const choice = page.locator('#choice');
  await expect(choice).toBeVisible();
  await expect(choice.getByRole('button', { name: 'DELETE' })).toBeVisible();
  await shot(page, 'buttons-choice-24.png', choice);
  await audit(page, 'buttons-choice-24.png', '#choice');
  await choice.getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the squad dialogs: the list footer, the edit footer, the pick footer', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const dlg = page.locator('#squads');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('button.sq-add')).toBeVisible(); // ADD SQUAD, the list's own header action
  await shot(page, 'buttons-squads-foot-25.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-squads-foot-25.png', '#squads');
  // the edit dialog: DELETE SQUAD (danger), CANCEL, SAVE (pri)
  await dlg.locator('button.sq-add').click();
  const edit = page.locator('#squadEdit');
  await expect(edit).toBeVisible();
  await expect(edit.locator('.dlg-foot .btn', { hasText: 'SAVE' })).toBeVisible();
  await shot(page, 'buttons-squad-edit-26.png', edit.locator('.dlg-foot'));
  await audit(page, 'buttons-squad-edit-26.png', '#squadEdit .dlg-foot');
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  // the via entry of the same dialog (pick mode): CANCEL and the disabled APPLY
  await page.locator('#via').click();
  const pick = page.locator('#squads');
  await expect(pick).toBeVisible();
  await expect(pick.locator('.dlg-foot #squadSave')).toBeDisabled();
  await expect(pick.locator('.dlg-foot #squadSave')).toHaveText('APPLY');
  await shot(page, 'buttons-squad-pick-27.png', pick.locator('.dlg-foot'));
  await audit(page, 'buttons-squad-pick-27.png', '#squads .dlg-foot');
  // the pick rows hover with the one row-hover wash of every row list (--cyan-a08), not the old --raised
  const row = pick.locator('.sq-row.pick').nth(1);
  if (await row.count()) {
    await row.hover();
    const wash = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.backgroundColor = 'var(--cyan-a08)';
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(row).toHaveCSS('background-color', wash);
  }
  await page.keyboard.press('Escape');
  await expect(pick).toBeHidden();
});

test('the Pipelines dialog, the escalation dialog and the pin dialog footers', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  await panelWidth(page, 700);
  const P = block(page, 'buttons-tickets');
  await expect(P.locator('.pdecide').first()).toBeVisible();
  // the Pipelines dialog: the escalation answers (five .btn) and the footer
  await P.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const dlg = page.locator('#pipelinesDlg');
  await expect(dlg).toBeVisible();
  await dlg.locator('.md-row', { hasText: 'buttons-tickets' }).first().click();
  // the pool line lives on the MANAGE tab: shoot it there (a view switch), then back to RUNS for the answers
  await dlg.locator('.pl-vtab').filter({ hasText: 'MANAGE' }).click();
  // the pool line: one mixed row, the stepper (its editable number and the compact +/- cells) sizes to --pl-row-h
  const pool = dlg.locator('.pl-pool');
  await expect(pool.locator('.pn-step')).toBeVisible();
  await shot(page, 'buttons-pipelines-pool-38.png', pool);
  await audit(page, 'buttons-pipelines-pool-38.png', '#pipelinesDlg .pl-pool');
  await dlg.locator('.pl-vtab').filter({ hasText: 'RUNS' }).click();
  const ans = dlg.locator('.esc-item .ans').first(); // both scene items escalated: shoot the first answers box
  await expect(ans.locator('.btn').first()).toBeVisible();
  await shot(page, 'buttons-pipelines-esc-28.png', ans);
  await audit(page, 'buttons-pipelines-esc-28.png', '#pipelinesDlg .esc-item .ans');
  await shot(page, 'buttons-pipelines-foot-29.png', dlg.locator('.dlg-foot'));
  await audit(page, 'buttons-pipelines-foot-29.png', '#pipelinesDlg .dlg-foot');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  // the escalation dialog: the same answers, plus the quiet Close of its footer
  await line(page, 'buttons-tickets', 'B-101').getByRole('button', { name: 'Decide on B-101 of buttons-tickets' }).click();
  const esc = page.locator('#escalateDlg');
  await expect(esc).toBeVisible();
  await expect(esc.locator('.ans .btn').first()).toBeVisible();
  await shot(page, 'buttons-escalate-30.png', esc);
  await audit(page, 'buttons-escalate-30.png', '#escalateDlg');
  await esc.locator('.dlg-x').click();
  await expect(esc).toBeHidden();
  // the pin dialog: its footer buttons ride the shared .btn frame
  await page.evaluate(() => (document.getElementById('pinDlg') as HTMLDialogElement).showModal());
  const pin = page.locator('#pinDlg');
  await expect(pin).toBeVisible();
  await expect(pin.locator('.dlg-foot .btn', { hasText: 'SAVE' })).toBeVisible();
  await shot(page, 'buttons-pins-31.png', pin.locator('.dlg-foot'));
  await audit(page, 'buttons-pins-31.png', '#pinDlg .dlg-foot');
  await page.evaluate(() => (document.getElementById('pinDlg') as HTMLDialogElement).close());
  // last, a queued pipeline: the Add next from queue button, the panel's .pn-btn in the dialog's one
  // family height. Last because a second pipeline folds every panel until opened, and the steps above
  // read the buttons-tickets rows. A fresh caller for this test's page (scene.call belongs to the scene
  // test's closed page); the hand-added item is what shows the button, queueIds holds only the hand queue.
  const call = caller(page, scene.ws);
  expect(await call('pipeline_start', { spec: specFile('buttons-queued', QUEUED) })).toContain('started buttons-queued');
  expect(await call('pipeline_advance', { pipeline: 'buttons-queued', item: '@add', new_item: { id: 'Q-4', title: 'Queued four' } })).toContain('item Q-4 queued');
  await P.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  await expect(dlg).toBeVisible();
  const qrow = dlg.locator('.md-row', { hasText: 'buttons-queued' }).first();
  await expect(qrow).toBeVisible();
  await qrow.click();
  const secHead = dlg.locator('.pl-sec').first();
  await expect(secHead.locator('.pn-btn')).toBeVisible();
  await shot(page, 'buttons-pipelines-addnext-39.png', secHead);
  await audit(page, 'buttons-pipelines-addnext-39.png', '#pipelinesDlg .pl-sec');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('the menus, the popovers and the archived rows', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, WS_NAME);
  const menu = page.locator('#menu.open');
  // the gear menu
  await page.locator('#gear').click();
  await expect(menu.getByRole('menuitem', { name: 'Runners…' })).toBeVisible();
  await shot(page, 'buttons-menu-gear-32.png', menu);
  await audit(page, 'buttons-menu-gear-32.png', '#menu.open');
  await page.keyboard.press('Escape');
  // the workspace tab menu
  const wsTab = page.locator('#tabs button').filter({ hasText: WS_NAME }).first();
  await wsTab.click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Workspace setup' })).toBeVisible();
  await shot(page, 'buttons-menu-tab-33.png', menu);
  await audit(page, 'buttons-menu-tab-33.png', '#menu.open');
  await page.keyboard.press('Escape');
  // the columns popover of the jobs head
  await panelWidth(page, 700);
  const J = jobsBlock(page);
  await J.locator('button.cb').click();
  const cpop = page.locator('.cpop');
  await expect(cpop.locator('label').first()).toBeVisible();
  await shot(page, 'buttons-popover-columns-34.png', cpop);
  await audit(page, 'buttons-popover-columns-34.png', '.cpop');
  await page.keyboard.press('Escape');
  // the runner filter popover of the jobs head
  await J.locator('button.jf').click();
  const jfPop = page.locator('.jf-pop');
  await expect(jfPop.locator('.jf-it').first()).toBeVisible();
  await shot(page, 'buttons-popover-jobs-filter-35.png', jfPop);
  await audit(page, 'buttons-popover-jobs-filter-35.png', '.jf-pop');
  await page.keyboard.press('Escape');
  // the view menu of the side panel (its action button keeps its own inline frame: a reported proposal)
  await page.locator('#pview').click();
  const vm = page.locator('#viewMenu.open');
  await expect(vm.locator('button').first()).toBeVisible();
  await expect(vm).toHaveCSS('background-color', 'rgb(19, 30, 42)'); // opaque --pop-bg, like every other popover: a translucent fill lets the panel show through
  await expect(vm).toHaveCSS('z-index', '10'); // the menu tier: above the dock's z-3 column handles, whose rest markers otherwise paint over the menu
  await shot(page, 'buttons-view-menu-36.png', vm);
  // the menu's own sbtn action: the app disables it the same way when the view equals the default;
  // disabled it dims to the one --op-disabled token like every other control
  const sbtn = vm.locator('button.sbtn').first();
  await sbtn.evaluate((b) => { (b as HTMLButtonElement).disabled = true; });
  const dim = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--op-disabled')));
  await expect(sbtn).toHaveCSS('opacity', String(dim));
  await audit(page, 'buttons-view-menu-36.png', '#viewMenu');
  await page.mouse.move(0, 0);
  // the archived dialog: its RESTORE / DELETE rows
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Archived workspaces…' }).click();
  const arch = page.locator('#archived');
  await arch.locator('#archSearch').fill('buttons-archived-src'); // the groups start collapsed: a search opens the matching one
  await expect(arch.locator('#archivedList button', { hasText: 'RESTORE' })).toBeVisible();
  await shot(page, 'buttons-archived-37.png', arch.locator('#archivedList'));
  await audit(page, 'buttons-archived-37.png', '#archivedList');
  await arch.locator('.dlg-x').click(); // the search field keeps the focus, so the Escape close of the kit does not fire
  await expect(arch).toBeHidden();
});

test('the report: every shot exists', async () => {
  const want = taken.map((f) => f);
  const missing = want.filter((f) => !existsSync(join(dir!, f)));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
});

test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const f of taken) {
    const size = statSync(join(dir, f)).size; // a missing png fails the run here
    expect(size, `${f} is only ${size} bytes`).toBeGreaterThan(2048);
    map[f.replace(/\.png$/, '')] = join(dir, f);
  }
  writeFileSync(join(dir, 'manifest-buttons.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'buttons-audit.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), offences }, null, 2)}\n`);
});
