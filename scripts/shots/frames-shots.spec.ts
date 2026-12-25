// The dialog frames corpus gallery: the frame chrome of every <dialog> of the web UI (the head strip,
// the footer strip, the close cross, the dim guard, the width rule) shot side by side, plus the
// automated DOM invariants that keep the one dlgkit frame from drifting. The content inside a dialog
// is other corpora's business (connstyle pins the settings forms, chips the chips, buttons the footer
// buttons themselves); this spec pins the frame kit only. Not part of `npm run e2e`; the pngs are
// never referenced by docs prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4763 npm run shots:frames
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, patch, writeConnections, fakeRunnerSource, fakeMetricCollector, openSetup, type Page } from '../../e2e/helpers.ts';
import { DATA_HOME } from '../../playwright.config.ts';
import { writeSquadsFile, testSquad } from '../../e2e/write-squads-file.ts';
import { caller, agentOf, specFile, block, line } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4763 npm run shots:frames');

// One server for the whole file: the tests run one after another and the scene test seeds what the
// later ones open (the shared-server pattern of scripts/shots/buttons-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // every shot is a strip close-up: shoot at 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};

// The frame table, one row per dialog. The kit has two documented head conventions: the flex head
// (62px, one line, the cross in flow) and the block head (the subtitle under the title, the cross
// absolute) of the squad-family dialogs; the head and foot share the body's 14px edge there and in
// the New workspace dialog, the rest keep the kit's 20px. `w` picks the width rule: the px cap of a
// min(Npx, Nvw) rule, or 'wide' for the clamp() of dialog.dlg.wide.
type Head = 'flex' | 'block';
const FRAMES: Record<string, { head: Head; padX: number; foot: boolean; footPadX?: number; w: [number, number] | 'wide'; overflowVisible?: boolean }> = {
  newws: { head: 'flex', padX: 14, foot: true, footPadX: 14, w: [560, 94], overflowVisible: true }, // the head, fields and foot share the body's 14px edge (F7); overflow visible so the folder dropdown escapes the box
  pinDlg: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: [560, 94] },
  choice: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: [560, 94] }, // the confirm bar moved into the standard footer (Q1-A)
  archived: { head: 'flex', padX: 20, foot: false, w: [560, 94] },
  squadPick: { head: 'block', padX: 20, foot: true, footPadX: 20, w: [560, 94] },
  squads: { head: 'block', padX: 14, foot: true, footPadX: 14, w: [800, 94] },
  squadEdit: { head: 'block', padX: 14, foot: true, footPadX: 14, w: [1100, 94] },
  connections: { head: 'block', padX: 20, foot: true, footPadX: 20, w: [1320, 96] },
  runners: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: 'wide' },
  collectors: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: 'wide' },
  wsSetup: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: 'wide' },
  pipelinesDlg: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: 'wide' },
  escalateDlg: { head: 'flex', padX: 20, foot: true, footPadX: 20, w: [720, 94] },
};

// The frame invariants, one pass in the page per open dialog. Geometry is the corpus: the head
// height and padding, the footer height and padding, the close cross box, its offset from the
// dialog edge, the width rule and the body layout. Any mixed value inside one convention fails the
// run (padding and width were the most frequent past mistakes).
const AUDIT_FN = (dlg: Element, spec: (typeof FRAMES)[string]) => {
  const out: { rule: string; detail: string }[] = [];
  const cs = (n: Element) => getComputedStyle(n);
  const off = (rule: string, detail: string) => out.push({ rule, detail });
  const px = (n: Element) => { const r = n.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)} @${Math.round(r.x)},${Math.round(r.y)}`; };
  // a throwaway div styled with the var resolves to the same computed string the frame carries
  const probe = (prop: string, val: string) => { const d = document.createElement('div'); d.style.setProperty(prop, val); dlg.appendChild(d); const v = String(getComputedStyle(d)[prop as never]); d.remove(); return v; };
  const LINE = probe('border-top-color', 'var(--line)');
  const FRAME = probe('border-top-color', 'var(--frame)');
  const RAISED = probe('background-color', 'var(--raised)');
  const SURFACE = probe('background-color', 'var(--surface)');
  const TEXT = probe('color', 'var(--text)');
  const wantW = spec.w === 'wide'
    ? Math.max(Math.min(900, 0.96 * innerWidth), Math.min(0.86 * innerWidth, 1600)) // clamp(min(900px, 96vw), 86vw, 1600px)
    : Math.min(spec.w[0], (spec.w[1] / 100) * innerWidth);

  // the dialog shell: the kit box, one border, no padding (the head and body carry their own)
  const s = cs(dlg);
  if (s.padding !== '0px') off('dialog padding', `"${s.padding}", not 0`);
  const AMBER = probe('border-top-color', 'var(--amber)');
  const wantBorder = dlg.classList.contains('warn') ? AMBER : FRAME; // the amber frame of a danger ask (dialog.warn)
  if (s.borderTopWidth !== '1px' || s.borderTopColor !== wantBorder) off('dialog border', `${s.borderTopWidth} ${s.borderTopColor}, not 1px ${dlg.classList.contains('warn') ? 'var(--amber)' : 'var(--frame)'}`);
  if (s.borderRadius !== '2px') off('dialog radius', `"${s.borderRadius}", not 2px`);
  if (s.backgroundColor !== SURFACE) off('dialog fill', `${s.backgroundColor}, not var(--surface)`);
  if (s.color !== TEXT) off('dialog text color', `${s.color}, not var(--text)`);
  if (s.display !== 'flex') off('an open dialog is a flex column', s.display);
  if (s.overflow !== (spec.overflowVisible ? 'visible' : 'hidden')) off('dialog overflow', `${s.overflow}, not ${spec.overflowVisible ? 'visible' : 'hidden'}`);
  const w = Math.round(dlg.getBoundingClientRect().width);
  if (w !== Math.round(wantW)) off('width rule', `${w}px, want ${Math.round(wantW)}px (${spec.w === 'wide' ? 'the wide clamp' : `min(${spec.w[0]}px, ${spec.w[1]}vw)`})`);

  // the head: one per dialog, its convention's height and padding, one title, one cross
  const heads = dlg.querySelectorAll(':scope > .dlg-head');
  if (heads.length !== 1) return [{ rule: 'one head per dialog', detail: `${heads.length} heads` }, ...out];
  const head = heads[0], h = cs(head);
  if (spec.head === 'flex') {
    if (h.display !== 'flex') off('the flex head', h.display);
    if (h.height !== '62px') off('flex head height', `${h.height}, not 62px`);
    if (h.padding !== `0px ${spec.padX}px`) off('flex head padding', `"${h.padding}", not 0 ${spec.padX}`);
  } else {
    if (h.display !== 'block') off('the block head', h.display);
    if (h.padding !== `14px ${spec.padX}px 10px`) off('block head padding', `"${h.padding}", not 14 ${spec.padX} 10`);
    const sub = head.querySelector(':scope > .dlg-sub');
    if (sub) {
      if (cs(sub).display !== 'block' || cs(sub).marginTop !== '1px') off('the subtitle on its own line', `${cs(sub).display}, margin-top ${cs(sub).marginTop}`);
      const t = head.querySelector(':scope > .dlg-title')!.getBoundingClientRect(), sr = sub.getBoundingClientRect(); // the block head wraps: the subtitle sits under the title, not beside it
      if (sr.top < t.bottom - 1) off('the block head wraps', `the subtitle starts at ${Math.round(sr.top)}, the title ends at ${Math.round(t.bottom)}`);
    }
  }
  if (h.borderBottomWidth !== '1px' || h.borderBottomColor !== LINE) off('head bottom rule', `${h.borderBottomWidth} ${h.borderBottomColor}, not 1px var(--line)`);
  const title = head.querySelector(':scope > .dlg-title');
  if (!title) off('the head title', 'missing');
  else {
    if (cs(title).color !== TEXT) off('title color', `${cs(title).color}, not var(--text)`);
    if (cs(title).fontWeight !== '600') off('title weight', cs(title).fontWeight);
  }

  // the close cross: the same 32px box at the same offset in every dialog of its convention
  const xs = head.querySelectorAll(':scope > .dlg-x');
  if (xs.length !== 1) off('one close cross per head', `${xs.length}`);
  else {
    const x = xs[0], xs_ = cs(x), r = x.getBoundingClientRect(), dr = dlg.getBoundingClientRect();
    if (Math.round(r.width) !== 32 || Math.round(r.height) !== 32) off('cross box', px(x));
    if (xs_.borderTopWidth !== '1px' || xs_.borderTopColor !== LINE) off('cross border', `${xs_.borderTopWidth} ${xs_.borderTopColor}, not 1px var(--line)`);
    if (xs_.borderRadius !== '2px') off('cross radius', `"${xs_.borderRadius}", not 2px`);
    if (xs_.backgroundColor !== 'rgba(0, 0, 0, 0)') off('cross fill', `${xs_.backgroundColor}, not transparent`);
    const svg = x.querySelector('svg');
    if (!svg) off('cross glyph', 'missing');
    else {
      const g = cs(svg);
      if (g.width !== '18px' || g.height !== '18px') off('cross glyph box', `${g.width} ${g.height}, not 18`);
      if (parseFloat(g.strokeWidth) !== 1.8) off('cross stroke', g.strokeWidth);
    }
    if (spec.head === 'flex') {
      if (xs_.position !== 'static') off('the in-flow cross', xs_.position);
      const want = spec.padX + parseFloat(s.borderRightWidth); // the cross sits inside the dialog border and the head padding
      if (Math.abs(r.right - (dr.right - want)) > 0.6) off('cross right offset', `${Math.round(dr.right - r.right)}px inside the right edge, want ${Math.round(want)}`);
    } else {
      if (xs_.position !== 'absolute') off('the absolute cross', xs_.position);
      if (xs_.top !== '15px' || xs_.right !== `${spec.padX}px`) off('cross offset', `top ${xs_.top}, right ${xs_.right}, want 15 / ${spec.padX}`);
    }
  }

  // the footer: 72px, its convention's padding, the raised fill above the dim guard
  const feet = dlg.querySelectorAll(':scope > .dlg-foot');
  if (feet.length !== (spec.foot ? 1 : 0)) off('the footer count', `${feet.length}, want ${spec.foot ? 1 : 0}`);
  if (spec.foot && feet.length === 1) {
    const f = feet[0], fs = cs(f);
    if (fs.height !== '72px') off('footer height', `${fs.height}, not 72px`);
    if (fs.padding !== `0px ${spec.footPadX}px`) off('footer padding', `"${fs.padding}", not 0 ${spec.footPadX}`);
    if (fs.borderTopWidth !== '1px' || fs.borderTopColor !== LINE) off('footer top rule', `${fs.borderTopWidth} ${fs.borderTopColor}, not 1px var(--line)`);
    if (fs.backgroundColor !== RAISED) off('footer fill', `${fs.backgroundColor}, not var(--raised)`);
    if (fs.display !== 'flex') off('footer is a flex row', fs.display);
    if (fs.position !== 'relative' || fs.zIndex !== '6') off('the footer sits above the dim guard', `${fs.position}, z-index ${fs.zIndex}`);
  }

  // the body: the one flexible middle of the column
  const bodies = dlg.querySelectorAll(':scope > .dlg-body');
  if (bodies.length < 1) off('the body', 'missing');
  else {
    const b = cs(bodies[0]);
    if (b.flexGrow !== '1') off('the body fills the middle', `flex-grow ${b.flexGrow}`);
    if (b.minHeight !== '0px') off('the body can shrink', `min-height ${b.minHeight}`);
  }
  return out;
};
const audit = async (dlg: Locator, name: string) => expect(await dlg.evaluate(AUDIT_FN, FRAMES[name]), name).toEqual([]);

// The scene: a connection, two squads, an approved runner, an approved collector, a workspace with
// an escalated pipeline (two items awaiting a decision) and an archived workspace, so every dialog
// opens with real content.
const WS_NAME = 'frames-shots';
const R = { ci: 'frames-ci' };
const C = { ch: 'frames-health' };
const KEY = 'sk-shots-frames-0123456789abcd';
const GATEWAY = { id: 'frames-gw', name: 'Frames gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: [
  { id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 } },
  { id: 'open-pro', capabilities: { vision: false }, contextWindow: 1000000 },
] };
const TICKETS = `pipeline: frames-tickets
version: 2
escalate: {to: user}
source: {kind: list, items: [{id: F-101, title: Fix the login flow on the mobile layout}, {id: F-102, title: Prepare the release notes for 1.4}]}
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
const scene: { ws: string; runner: ReturnType<typeof fakeRunnerSource>; col: ReturnType<typeof fakeMetricCollector>; call: null | ReturnType<typeof caller> } = { ws: '', runner: null as never, col: null as never, call: null };

test('scene: a connection, two squads, a runner, a collector, an escalated pipeline, an archived workspace', async ({ page }) => {
  test.setTimeout(240_000);
  writeConnections([GATEWAY]);
  writeSquadsFile(DATA_HOME, { squads: [testSquad(), testSquad({ id: 'frames-alt', name: 'Frames alt squad' })] });
  scene.runner = fakeRunnerSource({ description: 'Runs of the CI: builds, tests and deploys' }, undefined, R.ci);
  await scene.runner.approve(page);
  scene.col = fakeMetricCollector({}, undefined, C.ch);
  scene.col.set([{ id: 'up', label: 'Up', value: 99.9, unit: '%' }]);
  await scene.col.approve(page);
  scene.ws = await createWs(page, WS_NAME);
  expect((await post(page, '/api/pins/add', { ws: scene.ws, label: 'Deploy', text: 'say Deploy the green build', side: 'right' })).ok()).toBe(true); // one pin tag: the pin dialog opens through its real menu path
  expect((await patch(page, '/api/runner-sources/enabled', { ws: scene.ws, runnerSources: [R.ci] })).ok()).toBe(true);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: scene.ws, metricCollectors: [C.ch] })).ok()).toBe(true);
  await open(page, WS_NAME); // the panels render only on the open workspace page
  scene.call = caller(page, scene.ws);
  expect(await scene.call('pipeline_start', { spec: specFile('frames-tickets', TICKETS) })).toContain('started frames-tickets');
  const esc = (item: string) => scene.call!('pipeline_advance', { pipeline: 'frames-tickets', item, verdict: 'failed', agent: agentOf(scene.ws, item) });
  await esc('F-101');
  await esc('F-102');
  await expect(line(page, 'frames-tickets', 'F-101').locator('.pdecide')).toBeVisible();
  const arch = await createWs(page, 'frames-archived-src');
  await post(page, '/api/workspaces/archive', { ws: arch });
});

const gear = (page: Page, item: string) => page.getByRole('menuitem', { name: item });
const dlgOf = (page: Page, id: string) => page.locator(`#${id}`);

// One frame pass per dialog: open it, audit the frame, shoot the head strip, the footer strip (when
// the dialog has one) and, once per width family, the whole frame.
const pass = async (page: Page, id: string, name: string, whole = false) => {
  const dlg = dlgOf(page, id);
  await expect(dlg).toBeVisible();
  await page.mouse.move(0, 0); // a parked pointer keeps its hover fill on the cross or a footer button
  await audit(dlg, id);
  await shot(page, `frames-${name}-head`, dlg.locator('.dlg-head'));
  if (FRAMES[id].foot) await shot(page, `frames-${name}-foot`, dlg.locator('.dlg-foot'));
  if (whole) await shot(page, `frames-${name}-frame`, dlg);
  return dlg;
};

test('frames-newws-head.png / -foot.png / -frame.png: the New workspace dialog (the 560px family, the 14px foot edge)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await open(page, WS_NAME);
  await page.locator('#tabs button[title="New workspace"]').click();
  const dlg = await pass(page, 'newws', 'newws', true);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-archived-head.png / -reopen.png: the Archived workspaces dialog (no footer by design, none appears across a close/reopen cycle)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Archived workspaces…').click();
  const dlg = await pass(page, 'archived', 'archived');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(dlg.locator('.dlg-foot')).toHaveCount(0); // the close pass must not leave a stray footer behind
  await page.locator('#gear').click();
  await gear(page, 'Archived workspaces…').click();
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.dlg-foot')).toHaveCount(0); // an unguarded dialog stays footer-free after a reopen too
  await audit(dlg, 'archived');
  await shot(page, 'frames-archived-reopen', dlg);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-pin-head.png / -foot.png: the pin dialog (its SAVE and CANCEL ride the frame footer like every other dialog; the real tag-menu path)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await open(page, WS_NAME); // the orbit with the pin tags renders only on the open workspace page
  const openPin = async () => {
    await page.locator('#orbit .sat:not(.add)').first().click({ button: 'right' });
    const menu = page.locator('#menu');
    await expect(menu).toHaveClass(/open/);
    await menu.getByRole('menuitem', { name: 'Edit…' }).click();
    await expect(page.locator('#pinDlg')).toBeVisible();
    return page.locator('#pinDlg');
  };
  const dlg = await openPin();
  await expect(dlg.locator('#pinTitle')).toHaveText('Edit pin');
  await pass(page, 'pinDlg', 'pin');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(dlg.locator('.dlg-foot')).toHaveCount(1); // the unguarded close pass leaves the static footer intact, no stray second one
  const again = await openPin();
  await expect(again.locator('.dlg-foot')).toHaveCount(1); // one footer across a close/reopen cycle
  await expect(again.locator('.dlg-foot button', { hasText: 'SAVE' })).toBeVisible();
  await audit(again, 'pinDlg');
  await page.keyboard.press('Escape');
  await expect(again).toBeHidden();
});

test('frames-squadpick-head.png / -foot.png: the squad picker of the status strip (the block head, 20px edge)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#via').click();
  const dlg = await pass(page, 'squadPick', 'squadpick');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-squads-head.png / -foot.png / -frame.png: the Squads list dialog (the pinned 800px)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Squads…').click();
  const dlg = await pass(page, 'squads', 'squads', true);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-squadedit-head.png / -foot.png / -frame.png: the Edit squad dialog (the pinned min(1100px, 94vw), the 14px edge)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Squads…').click();
  const list = dlgOf(page, 'squads');
  await expect(list).toBeVisible();
  await list.locator('.sq-row', { hasText: 'Default' }).getByRole('button', { name: 'EDIT' }).click();
  const dlg = await pass(page, 'squadEdit', 'squadedit', true);
  await expect(dlgOf(page, 'squadEditSub')).toHaveText('Default');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
});

test('frames-connections-head.png / -foot.png / -frame.png and frames-choice-head.png: the Connections dialog (1320px) and the choice overlay it raises', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Connections…').click();
  const dlg = dlgOf(page, 'connections');
  await expect(dlg.locator('.cd-row', { hasText: 'Frames gateway' })).toBeVisible();
  await dlg.locator('.cd-row', { hasText: 'Frames gateway' }).click(); // the footer holds its buttons only while a connection is selected
  await expect(dlg.getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible();
  await pass(page, 'connections', 'connections', true);
  // the choice overlay: the amber warn frame of a danger ask, its confirm bar in the standard footer
  await dlg.getByRole('button', { name: 'DELETE CONNECTION' }).click();
  const choice = dlgOf(page, 'choice');
  await expect(choice).toBeVisible();
  await expect(choice).toHaveClass(/warn/);
  const amber = await choice.evaluate(() => { const d = document.createElement('div'); d.style.setProperty('border-top-color', 'var(--amber)'); document.body.appendChild(d); const v = getComputedStyle(d).borderTopColor; d.remove(); return v; });
  await expect(choice).toHaveCSS('border-top-color', amber);
  await audit(choice, 'choice');
  await shot(page, 'frames-choice-head', choice.locator('.dlg-head'));
  await choice.getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-runners-head.png / -foot.png: the Runners dialog (the wide clamp, the runtime guard footer)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Runners…').click();
  const dlg = dlgOf(page, 'runners');
  await expect(dlg.locator(`.md-row[data-name="${R.ci}"]`)).toBeVisible({ timeout: 15_000 }); // the list fills from the poll, not the open
  await expect(dlg.locator('.dlg-foot .btn', { hasText: 'Save' })).toBeVisible(); // the guard builds the footer at open
  await pass(page, 'runners', 'runners');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-collectors-head.png / -foot.png: the Metric collectors dialog (the wide clamp, the runtime guard footer)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Metric collectors…').click();
  const dlg = dlgOf(page, 'collectors');
  await expect(dlg.locator(`.md-row[data-name="${C.ch}"]`)).toBeVisible({ timeout: 15_000 });
  await expect(dlg.locator('.dlg-foot .btn', { hasText: 'Save' })).toBeVisible();
  await pass(page, 'collectors', 'collectors');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-wssetup-head.png / -foot.png / -frame.png / -guard.png: Workspace setup (the wide clamp) and its dirty dim guard', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await openSetup(page, scene.ws, 'runners');
  const dlg = dlgOf(page, 'wsSetup');
  await expect(dlg.locator(`.md-row[data-name="${R.ci}"]`)).toBeVisible({ timeout: 15_000 });
  await pass(page, 'wsSetup', 'wssetup', true);
  // the dirty close: the dim guard covers the head and the body up to the 72px footer, the footer
  // itself turns amber and stays active above it (Q10)
  const foot = () => dlg.locator('.dlg-foot');
  const sw = dlg.locator('.ws-host:not(.off) [role=switch]').first();
  await sw.click();
  await expect(foot().locator('.btn', { hasText: 'Save' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dlg.locator('.dlg-dirty-t')).toBeVisible();
  const dim = () => dlg.locator('.dlg-dim');
  await expect(dim()).toHaveCount(1);
  await expect(dim()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.5)');
  await expect(dim()).toHaveCSS('z-index', '5');
  const [dimR, footR] = await Promise.all([dim().boundingBox(), foot().boundingBox()]);
  expect(dimR!.y + dimR!.height).toBeCloseTo(footR!.y, 0); // the guard ends exactly at the footer
  await expect(foot()).toHaveClass(/guard/);
  const warnBg = await dlg.evaluate(() => { const d = document.createElement('div'); d.style.setProperty('background-color', 'var(--warn-bg)'); (document.querySelector('#wsSetup') as Element).appendChild(d); const v = getComputedStyle(d).backgroundColor; d.remove(); return v; });
  await expect(foot()).toHaveCSS('background-color', warnBg);
  await shot(page, 'frames-wssetup-guard', dlg);
  await foot().getByRole('button', { name: 'Discard' }).click();
  await expect(dlg).toBeHidden();
});

test('frames-pipelines-head.png / -foot.png: the Pipelines dialog (the wide clamp, the hint-only footer)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await open(page, WS_NAME);
  await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), 700);
  await page.waitForTimeout(200);
  const P = block(page, 'frames-tickets');
  await expect(P.locator('.pdecide').first()).toBeVisible();
  await P.getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const dlg = dlgOf(page, 'pipelinesDlg');
  await expect(dlg.locator('.md-row', { hasText: 'frames-tickets' }).first()).toBeVisible();
  await pass(page, 'pipelinesDlg', 'pipelines');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('frames-escalate-head.png / -foot.png / -frame.png: the escalation dialog (the pinned 720px)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await open(page, WS_NAME);
  await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), 700);
  await page.waitForTimeout(200);
  await line(page, 'frames-tickets', 'F-101').getByRole('button', { name: 'Decide on F-101 of frames-tickets' }).click();
  const dlg = await pass(page, 'escalateDlg', 'escalate', true);
  await dlg.locator('.dlg-x').click();
  await expect(dlg).toBeHidden();
});

// No raw hex in the frame rules outside tokens.css: every frame colour of every stylesheet must ride
// a token, so the kit cannot fork into one-off literals (the css scan is a plain node test, no page).
const FRAME_SEL = /(^|[\s,>+~[])dialog($|\s|[.,:[])|\.dlg-(head|title|sub|body|foot|x|dim|scroll)/;
const HEX = /#[0-9a-fA-F]{3,8}\b/;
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
      if (/^@(media|supports|container|layer)/.test(sel)) walk(body); // recurse: a rule inside an @media keeps its own selector
      else rules.push({ sel, decls: body.trim() }); // @keyframes and friends land whole: their inner blocks are no frame rules
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, '')); // a comment with a brace (the inline `input{flex:1}` note) must not corrupt the parse
  return rules;
};
test('the frame rules of every stylesheet ride the tokens: no raw hex outside tokens.css', () => {
  const cssDir = join(import.meta.dirname, '../../public/css');
  const offences: string[] = [];
  for (const f of readdirSync(cssDir)) {
    if (f === 'tokens.css') continue;
    for (const { sel, decls } of rulesOf(readFileSync(join(cssDir, f), 'utf8')))
      if (FRAME_SEL.test(sel) && HEX.test(decls.replace(/url\([^)]*\)/g, ''))) offences.push(`${f}: ${sel}`);
  }
  expect(offences).toEqual([]);
});

// The self-check: every gallery png exists and is non-trivially sized; the mapping lands in manifest-frames.json.
const SHOTS = [
  'frames-newws-head', 'frames-newws-foot', 'frames-newws-frame',
  'frames-archived-head', 'frames-archived-reopen',
  'frames-pin-head', 'frames-pin-foot',
  'frames-squadpick-head', 'frames-squadpick-foot',
  'frames-squads-head', 'frames-squads-foot', 'frames-squads-frame',
  'frames-squadedit-head', 'frames-squadedit-foot', 'frames-squadedit-frame',
  'frames-connections-head', 'frames-connections-foot', 'frames-connections-frame', 'frames-choice-head',
  'frames-runners-head', 'frames-runners-foot',
  'frames-collectors-head', 'frames-collectors-foot',
  'frames-wssetup-head', 'frames-wssetup-foot', 'frames-wssetup-frame', 'frames-wssetup-guard',
  'frames-pipelines-head', 'frames-pipelines-foot',
  'frames-escalate-head', 'frames-escalate-foot', 'frames-escalate-frame',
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
  writeFileSync(join(dir, 'manifest-frames.json'), `${JSON.stringify(map, null, 2)}\n`);
});
