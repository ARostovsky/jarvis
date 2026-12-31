// The Runners dialog as a master-detail, in the global scope (Settings menu) and the workspace scope (tab menu):
// list rows with state chips, sublists per C9 and C10, the detail pane with facts, code viewer and switches, the dirty
// guard, Poll every and the empty state.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUNNER_SOURCES_DIR } from '../../playwright.config.ts';
import { test, expect, createWs, open, uniq, patch, fakeRunnerSource, jobsWorkspace, archivePolling, type Page } from '../helpers.ts';
import { expectNoHOverflow } from '../ux-support.ts';

test.afterEach(({ page }) => archivePolling(page));

const row = (page: Page, name: string) => page.locator(`#runners .md-list .md-row[data-name="${name}"]`);
const cap = (page: Page, text: string) => page.locator('#runners .md-list .md-cap', { hasText: text });
const detail = (page: Page) => page.locator('#runners .md-detail');
const sources = async (page: Page) => (await (await page.request.get('/api/runner-sources')).json()).runnerSources;
const src = async (page: Page, name: string) => (await sources(page)).find((p: any) => p.name === name);

const openGlobal = async (page: Page) => {
  const name = uniq('dlg');
  await createWs(page, name);
  await open(page, name); // the page must be on a workspace: the event stream is what makes the app live
  await page.evaluate(() => (window as any).openRunnerSources());
};
const openWs = async (page: Page, ws: string) => {
  await page.evaluate(async (id) => {
    const W = window as any;
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    W.openRunnerSources(w);
  }, ws);
};
const wsSummary = async (page: Page, ws: string) => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws);
// The dialog rebuilds its list on every data change, which briefly detaches the rows: a one-shot boundingBox can hit
// that moment, so position checks poll until both boxes exist and keep their distance.
const rowBelow = (page: Page, name: string, capText: string) => expect.poll(async () => {
  const r = await row(page, name).boundingBox(), c = await cap(page, capText).boundingBox();
  return r && c ? r.y - c.y : NaN;
}).toBeGreaterThan(0);
const rowAbove = (page: Page, name: string, capText: string) => expect.poll(async () => {
  const r = await row(page, name).boundingBox(), c = await cap(page, capText).boundingBox();
  return r && c ? r.y - c.y : NaN;
}).toBeLessThan(0);

// The auto-opened first runner: the list renders it selected like a click would (the sel class), and
// the detail shows that same runner. The shared server holds sources of other specs, so the invariant
// is the sel row and the detail agreeing, not which runner is first.
test('open: the auto-opened first runner renders selected in the list, the detail shows it', async ({ page }) => {
  const p = fakeRunnerSource();
  await p.approve(page);
  await openGlobal(page);
  const sel = page.locator('#runners .md-list .md-row.sel');
  await expect(sel).toHaveCount(1); // no click: the auto-opened selection paints on the row
  const name = (await sel.getAttribute('data-name'))!;
  expect(name).toBeTruthy();
  await expect(detail(page).locator('h4 .rd-name')).toHaveAttribute('title', name);
  await expect(detail(page).locator('h4 .rd-name')).not.toBeEmpty();
});

test('global scope: frame and list rows, detail facts and code tabs, dialog geometry, no horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = fakeRunnerSource();
  writeFileSync(join(p.dir, 'longline.ts'), `const long = '${'x'.repeat(400)}';\n`); // an unbreakable wide line, before the approval so it is part of the hash
  await p.approve(page);
  await openGlobal(page);
  await expect(page.locator('#runners')).toHaveClass('dlg wide');
  const r = row(page, p.name);
  await expect(r).toBeVisible();
  await expect(r.locator('.chip')).toHaveText('Approved');
  await expect(r.locator('.md-sub')).toContainText('Deterministic test runner source');
  await r.click();
  await expect(detail(page).locator('h4 .rd-name')).toHaveText(p.name);
  await expect(detail(page).locator('.chip').first()).toHaveText('Approved');
  await expect(detail(page).getByRole('tab', { name: 'Settings' })).toBeVisible();
  await expect(detail(page).getByRole('tab', { name: 'Logs' })).toBeVisible();
  await expect(detail(page).getByRole('tab', { name: 'Files' })).toBeVisible();
  await expect(detail(page).getByRole('tab', { name: 'Jobs' })).toHaveCount(0); // C14: jobs belong to a workspace
  const facts = detail(page).locator('.se-sec', { hasText: 'Facts' });
  for (const f of ['Mode', 'Timeout', 'Restart', 'Can cancel', 'Approved', 'Folder']) await expect(facts.locator('.se-row', { hasText: f })).toBeVisible();
  await expect(detail(page).locator('.code')).toHaveCount(0); // the code lives on its own Files tab now
  await detail(page).getByRole('tab', { name: 'Files' }).click();
  await expect(detail(page).locator('.dtab[data-tab="files"]')).toHaveAttribute('aria-selected', 'true');
  await expect(detail(page).locator('.code .code-tab', { hasText: 'fake.ts' })).toBeVisible();
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible();
  await detail(page).locator('.code .code-tab', { hasText: 'longline.ts' }).click();
  const pre = detail(page).locator('.code-pre');
  await expect.poll(() => pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0); // a wide line scrolls sideways
  await expect(pre).toHaveCSS('overflow', 'auto');
  // the code view fills the remaining pane height: its bottom sits at the pane bottom minus the pane padding
  await expect.poll(async () => {
    const c = await detail(page).locator('.code').boundingBox(), d = await page.locator('#runners .md-detail').boundingBox();
    return c && d ? d.y + d.height - (c.y + c.height) : NaN;
  }).toBeLessThanOrEqual(21); // 20 px pane padding, 1 px slack
  await expect.poll(async () => detail(page).locator('.code').boundingBox().then((b) => b?.height ?? NaN)).toBeGreaterThan(300);
  // the text area fills the box too: the generic "dialog pre" cap must not hold it at 200 px with a blank box below
  await expect.poll(async () => {
    const p = await pre.boundingBox(), c = await detail(page).locator('.code').boundingBox();
    return p && c ? c.y + c.height - (p.y + p.height) : NaN;
  }).toBeLessThanOrEqual(8); // the 36 px tabs sit above, the pre bottom meets the box bottom
  // W20: the wide dialog and the list column
  expect((await page.locator('#runners').boundingBox())!.width).toBeCloseTo(1204, -1); // 1204 +-4
  await expect.poll(async () => (await page.locator('#runners .md-list').boundingBox())?.width ?? NaN).toBeGreaterThanOrEqual(300);
  await expect.poll(async () => (await page.locator('#runners .md-list').boundingBox())?.width ?? NaN).toBeLessThanOrEqual(400);
  await expectNoHOverflow(page.locator('#runners'));
});

test('not approved: the row sits below the cap, Approve is off until the files load, one click approves with a note', async ({ page }) => {
  const p = fakeRunnerSource();
  let slowFiles = true; // hold the files back, so the disabled state of Approve is observable
  await page.route('**/api/runner-sources/files*', async (r) => { if (slowFiles) await new Promise((res) => setTimeout(res, 600)); await r.continue(); });
  await openGlobal(page);
  const r = row(page, p.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(ap).toBeVisible();
  await expect(ap).toBeDisabled();
  await expect(detail(page).locator('.warnbar')).toHaveText('This runner stays off until you approve it. Read both files, then approve.');
  slowFiles = false;
  await expect(ap).toBeEnabled(); // the files load with the row
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${p.name}`);
  await expect(r.locator('.chip')).toHaveText('Approved');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // no second dialog anywhere
  await expect.poll(async () => (await src(page, p.name))?.status).toBe('approved');
});

// The honest-pending Approve, the Check now pattern: while the approve POST is in flight the button
// is disabled with aria-busy and its label swapped for the one turning glyph, and a stray second click
// during the flight never sends a second POST (the duplicate would land as a 409).
test('Approve is spinner-only and disabled while in flight; a second click during the flight is a no-op', async ({ page }) => {
  const p = fakeRunnerSource();
  let approvePosts = 0, release = () => {}, holdList = false, releaseList = () => {};
  await page.route('**/api/runner-sources/approve', async (r) => { approvePosts++; await new Promise<void>((res) => (release = res)); await r.continue(); });
  // a runnerSrcSoon reload rebuilds the dialog and would replace the pending button: hold the list
  // fetch from the click on, so the flight sees one and the same button
  await page.route('**/api/runner-sources', async (r) => { if (holdList) await new Promise<void>((res) => (releaseList = res)); await r.continue(); });
  await openGlobal(page);
  await row(page, p.name).click();
  const ap = detail(page).locator('.rd-title .btn'); // stable while the label is the spinning glyph
  await expect(ap).toBeEnabled(); // the files load with the row
  let seat = 0; // the label-width seat at rest, polled: a dialog rebuild detaches the button and boundingBox() reads null
  await expect.poll(async () => { const b = await ap.boundingBox(); if (b) seat = Math.round(b.width); return seat; }).toBeGreaterThan(0);
  holdList = true;
  await ap.click();
  await expect(ap).toBeDisabled();
  await expect(ap).toHaveAttribute('aria-busy', 'true');
  await expect(ap).toHaveText('↻'); // spinner-only pending, no words
  await expect(ap.locator('.spinning')).toHaveCSS('animation-name', 'spin');
  await expect.poll(async () => { const b = await ap.boundingBox(); return b ? Math.abs(b.width - seat) : 1; }, { message: 'the spinner rides inside the label-width seat, no glyph-square jump' }).toBeLessThanOrEqual(1);
  await ap.dispatchEvent('click'); // a stray click during the flight
  holdList = false;
  releaseList(); // let a held list fetch (if any) through before the approve resolves
  await release();
  await expect(page.locator('#note')).toHaveText(`Approved ${p.name}`);
  await expect(row(page, p.name).locator('.chip')).toHaveText('Approved');
  expect(approvePosts).toBe(1); // one POST, not two
});

test('workspace scope: the Enabled switch, the Not running here sublist and the save', async ({ page }) => {
  const name = uniq('dlg');
  const [a, b] = [fakeRunnerSource(), fakeRunnerSource()], c = fakeRunnerSource();
  await a.approve(page); await b.approve(page);
  const ws = await createWs(page, name);
  await open(page, name);
  await openWs(page, ws);

  // the unapproved row: grey chip under "Not running here", the switch refuses with the hint (C9, M5)
  await expect(row(page, c.name).locator('.chip')).toHaveText('Not approved');
  await expect(row(page, c.name).locator('.chip')).toHaveCSS('color', 'rgb(143, 165, 182)'); // var(--dis-sub), no amber
  await rowBelow(page, c.name, 'Not running here');
  await row(page, c.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeDisabled();
  await expect(detail(page).locator('.sw-hint')).toHaveText('Approve it first');

  // the approved row: the switch is on, a change fills the row and counts in the footer, and moves only after SAVE
  await row(page, a.name).click();
  const sw = detail(page).locator('[role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.sw-hint')).toContainText(`Runs in ${name} only`);
  await sw.click();
  await expect(row(page, a.name)).toHaveClass(/chg/);
  await expect(page.locator('#runners .dlg-foot .dlg-count')).toHaveText('1 unsaved change');
  await rowAbove(page, a.name, 'Not running here'); // still in the upper list
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  const list = (await wsSummary(page, ws)).runnerSources ?? []; // other specs leave approved sources on this server, so only membership is stable
  expect(list).toContain(b.name);
  expect(list).not.toContain(a.name); // a went off, the empty-list meaning is kept for the rest
  await openWs(page, ws);
  await expect(row(page, a.name)).toBeVisible();
  await rowBelow(page, a.name, 'Not running here'); // C9: it moves after the save
});

test('Disabled everywhere: the global switch stores the flag, the workspace keeps its own value (C10)', async ({ page }) => {
  const name = uniq('c10');
  const p = await jobsWorkspace(page); // approved, and its workspace enables it
  expect((await patch(page, '/api/runner-sources/enabled', { ws: p.ws, runnerSources: [p.name] })).status()).toBe(204);
  await openGlobal(page);
  await row(page, p.name).click();
  const sw = detail(page).locator('[role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'false'); // off: each workspace decides
  await expect(detail(page).locator('.sw-hint')).toHaveText('Off: each workspace decides with its own Enabled setting.');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await src(page, p.name))?.globalEnabled).toBe(false);
  await openGlobal(page);
  await expect(row(page, p.name).locator('.md-sub')).toHaveText(new RegExp(`^Disabled everywhere`));
  await rowBelow(page, p.name, 'Disabled everywhere');

  // the workspace that enables it keeps its list and shows the row as not running here, the switch is held (C10)
  expect((await wsSummary(page, p.ws)).runnerSources).toEqual([p.name]);
  await openWs(page, p.ws);
  await rowBelow(page, p.name, 'Not running here');
  await row(page, p.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeDisabled();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true'); // the stored value is kept
  await expect(detail(page).locator('.sw-hint')).toHaveText('Disabled everywhere. Turn it off in Runners (Settings menu) to use this setting.');
  await page.locator('#runners .dlg-x').click();

  // back on: the workspace value takes effect again
  await openGlobal(page);
  await row(page, p.name).click();
  await detail(page).locator('[role=switch]').click();
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await src(page, p.name))?.globalEnabled).toBe(true);
  await expect((await wsSummary(page, p.ws)).runnerSources).toEqual([p.name]); // untouched all along
});

test('the dirty close bar: Escape keeps the dialog open, Discard closes, the old value is back', async ({ page }) => {
  const p = await jobsWorkspace(page);
  await openWs(page, p.ws);
  await row(page, p.name).click();
  await detail(page).locator('[role=switch]').click();
  await expect(page.locator('#runners .dlg-count')).toHaveText('1 unsaved change');
  await page.keyboard.press('Escape');
  await expect(page.locator('#runners')).toBeVisible(); // held open
  await expect(page.locator('#runners .dlg-dirty-t')).toHaveText('Unsaved changes.');
  await expect(page.locator('#runners .dlg-dirty-n')).toContainText('1 change will be lost if you close now');
  // while the dialog is open every ask card of the shared server's event stream re-renders its rows
  // and footer (runners.js), detaching the button faster than a stable click can land on a starved
  // parallel run, so the click is dispatched directly (the pins spec does the same for its rebuilt
  // orbit); the dirty bar's behavior is asserted after, the click's actionability is not the point
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Discard' }).dispatchEvent('click');
  await expect(page.locator('#runners')).not.toBeVisible();
  expect((await wsSummary(page, p.ws)).runnerSources ?? []).toEqual([]); // nothing was saved
  await openWs(page, p.ws);
  await row(page, p.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
});

test('Poll every saves through the footer save and shows in the list', async ({ page }) => {
  const p = await jobsWorkspace(page);
  await openWs(page, p.ws);
  await row(page, p.name).click();
  const inp = detail(page).getByLabel('Poll every');
  await expect(inp).toHaveValue('1'); // the manifest value
  await inp.fill('60');
  await expect(page.locator('#runners .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await src(page, p.name))?.pollSOverride).toBe(60);
  await openWs(page, p.ws);
  await row(page, p.name).click();
  await expect(detail(page).getByLabel('Poll every')).toHaveValue('60');
});

test('Queue tick lives in the global scope only: the field edits, saves through the footer save and reads back', async ({ page }) => {
  const p = await jobsWorkspace(page);
  await openGlobal(page);
  await row(page, p.name).click();
  const inp = detail(page).getByLabel('Queue tick');
  await expect(inp).toHaveValue(''); // no override yet
  await inp.fill('30');
  await expect(page.locator('#runners .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await src(page, p.name))?.queueTickOverride).toBe(30);
  await openGlobal(page);
  await row(page, p.name).click();
  await expect(detail(page).getByLabel('Queue tick')).toHaveValue('30');
  // the workspace scope has no Queue tick field: the tick is per runner type, not per workspace
  await openWs(page, p.ws);
  await row(page, p.name).click();
  await expect(detail(page).getByLabel('Queue tick')).toHaveCount(0);
  await expect(detail(page).getByLabel('Poll every')).toBeVisible();
});

// The Connections-style Settings form (the connstyle restyle): the rows share one grid with the 140 px
// label column, the seconds fields carry the in-box unit and their preset chips, the red rule rides the
// row's second grid line only while a value is invalid, the Facts render as rows with the exact
// Approved stamp, and an invalid value keeps the footer Save off.
test('number fields: the row grid, the in-box unit, the preset chips, an invalid value blocks Save', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page, { queueTickS: 5 }); // the Queue tick box opens empty with the manifest tick as its placeholder
  await openGlobal(page);
  await row(page, p.name).click();
  const d = detail(page);
  // the section layout: the caption sits under the title, Label, Poll every, Queue tick and Keep logs
  // are one row each in the Runner settings section
  const sec = d.locator('.se-sec', { hasText: 'Runner settings' });
  // the dialog rebuilds its list on every data change, which briefly detaches the rows: the geometry
  // checks poll until the boxes exist (the rowBelow helper of this spec does the same)
  await expect.poll(async () => {
    const c = await sec.locator('.se-sec-c').boundingBox(), t = await sec.locator('.se-sec-t').boundingBox();
    return c && t ? c.y - t.y : NaN;
  }).toBeGreaterThan(0);
  await expect(sec.locator('.se-row')).toHaveCount(4);
  // the label and the field share one horizon, the label column is the 140 px one, all fields start at one x
  const pollRow = sec.locator('.se-row[data-field="pollS"]');
  const qtRow = sec.locator('.se-row[data-field="queueTickS"]');
  await expect.poll(async () => {
    const l = await pollRow.locator('.se-l').boundingBox(), f = await pollRow.locator('.inp-num').boundingBox();
    return l && f ? Math.abs((l.y + l.height / 2) - (f.y + f.height / 2)) : NaN;
  }).toBeLessThanOrEqual(1);
  await expect(pollRow.locator('.se-l')).toHaveText('Poll every'); // plain label, no "(seconds)" suffix
  const fldBox = (await pollRow.locator('.inp-num').boundingBox())!;
  await expect.poll(async () => {
    const q = await qtRow.locator('.inp-num').boundingBox();
    return q && fldBox ? q.x - fldBox.x : NaN;
  }).toBe(0);
  await expect(pollRow.locator('.inp-num')).toHaveCSS('width', '84px');
  await expect(pollRow.locator('.inp-num')).toHaveCSS('text-align', 'right');
  await expect(pollRow.locator('.se-l')).toHaveCSS('width', '140px'); // the wide label column the long env keys of the sibling forms need
  // the muted unit "s" sits INSIDE the box at its left, dimmer than the right-aligned mono value
  const unit = pollRow.locator('.numwrap .unit');
  await expect(unit).toHaveText('s');
  await expect.poll(async () => {
    const u = await unit.boundingBox();
    return u && fldBox ? u.x - fldBox.x : NaN;
  }).toBeGreaterThanOrEqual(8); // the same left inset as the text values' padding
  const uBox = (await unit.boundingBox())!;
  expect(uBox.x).toBeLessThan(fldBox.x + fldBox.width / 2); // inside the box, at its left half
  // a seconds box that shows its placeholder (no override yet) hides the unit: at the same left
  // inset it would smear the placeholder digits (the user's Queue tick report)
  await expect(qtRow.locator('.inp-num')).toHaveValue('');
  await expect(qtRow.locator('.inp-num')).toHaveAttribute('placeholder', '5');
  await expect(qtRow.locator('.numwrap .unit')).toBeHidden();
  // a typed value brings the unit back
  await d.getByLabel('Queue tick').fill('3');
  await expect(qtRow.locator('.numwrap .unit')).toBeVisible();
  await d.getByLabel('Queue tick').fill('');
  // the preset chips: bare numbers right of the field, one click sets the value and lights the match
  await expect(pollRow.locator('.pchip')).toHaveText(['15', '30', '60', '120']);
  await expect(qtRow.locator('.pchip')).toHaveText(['15', '30', '45']);
  const save = page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' });
  await pollRow.locator('.pchip', { hasText: '30' }).click();
  await expect(pollRow.locator('.inp-num')).toHaveValue('30');
  await expect(pollRow.locator('.pchip.on')).toHaveText('30');
  await expect(page.locator('#runners .dlg-count')).toHaveText('1 unsaved change');
  await expect(save).toBeEnabled();
  // a typed value matching no preset leaves every chip unlit
  await d.getByLabel('Poll every').fill('0.5');
  await expect(pollRow.locator('.pchip.on')).toHaveCount(0);
  // an invalid poll value shows the plain-word rule in the row's second line and keeps Save off
  await d.getByLabel('Poll every').fill('-1');
  const rule = pollRow.locator('.f-rule.err');
  await expect(rule).toHaveText('Poll every must be a number of seconds from 1 to 3600.'); // the rule quotes limits.minPollS of the test runners.json, the bounds the server enforces
  await expect(save).toBeDisabled();
  await expect(save).toHaveCSS('background-color', 'rgb(19, 30, 42)'); // var(--raised): a blocked SAVE reads blocked (D5), not the teal primary fill
  const ruleBox = (await rule.boundingBox())!;
  expect(ruleBox.y).toBeGreaterThanOrEqual(fldBox.y + fldBox.height); // the rule line starts under the input
  const ruleTextY = await rule.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().y; });
  expect(ruleTextY).toBeGreaterThanOrEqual(fldBox.y + fldBox.height + 5); // it breathes 6px below the input, never clings
  expect((await qtRow.boundingBox())!.y).toBeGreaterThan(ruleTextY); // and stays above the row's divider
  // a fixed value hides the rule and brings Save back
  await d.getByLabel('Poll every').fill('60');
  await expect(pollRow.locator('.f-rule:empty')).toBeAttached(); // nothing shows under a valid field
  await expect(pollRow.locator('.pchip.on')).toHaveText('60');
  await expect(save).toBeEnabled();
  // the queue tick's own floor is the manifest schema's 0.1; empty means no override, a valid state
  await d.getByLabel('Queue tick').fill('0');
  await expect(qtRow.locator('.numwrap .unit')).toBeVisible(); // a value typed over the placeholder keeps the unit
  await expect(qtRow.locator('.f-rule.err')).toHaveText('Queue tick must be a number of seconds from 0.1 to 3600.');
  await expect(save).toBeDisabled();
  await d.getByLabel('Queue tick').fill('');
  await expect(qtRow.locator('.numwrap .unit')).toBeHidden(); // back to the placeholder, the unit hides again
  await expect(save).toBeEnabled();
  // the Facts section renders the same rows, the Approved row carries the exact stamp; the detail
  // pane waits on the server's details roundtrip, which a starved shared host can stretch past the
  // 5 s expect default
  const facts = d.locator('.se-sec', { hasText: 'Facts' });
  await expect(facts.locator('.se-row')).toHaveCount(6, { timeout: 20_000 }); // Mode, Timeout, Restart, Can cancel, Approved, Folder
  await expect(facts.locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);
});

test('the display label: rows and headers show it, the id sits in the tooltip, Save edits the manifest', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = fakeRunnerSource({ label: 'Cloud Build' });
  await p.approve(page);
  await openGlobal(page);
  const r = row(page, p.name);
  await expect(r.locator('.md-name')).toHaveText('Cloud Build'); // the label replaces the id on the row
  await expect(r.locator('.md-name')).toHaveAttribute('title', p.name); // the id sits in the tooltip
  await r.click();
  await expect(detail(page).locator('h4 .rd-name')).toHaveText('Cloud Build');
  await expect(detail(page).locator('h4 .rd-name')).toHaveAttribute('title', p.name);
  // the Label field edits the manifest through the footer save; the id keys never change
  const inp = detail(page).getByLabel('Label');
  await expect(inp).toHaveValue('Cloud Build');
  await inp.fill('GCB builds');
  await expect(page.locator('#runners .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await src(page, p.name))?.label).toBe('GCB builds');
  await expect.poll(async () => (await src(page, p.name))?.status).toBe('approved'); // the edit re-pins the approval
  await openGlobal(page);
  await row(page, p.name).click();
  await expect(detail(page).getByLabel('Label')).toHaveValue('GCB builds');
  // an empty label removes the field again
  await detail(page).getByLabel('Label').fill('');
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#runners')).not.toBeVisible();
  await expect.poll(async () => (await src(page, p.name))?.label).toBeUndefined();
  await openGlobal(page);
  await expect(row(page, p.name).locator('.md-name')).toHaveText(p.name); // back to the id, the row key never moved
  await expect(row(page, p.name)).toHaveAttribute('data-name', p.name);
});

test('900 x 700: the list is a horizontal strip above the detail', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  const p = await jobsWorkspace(page);
  await openWs(page, p.ws);
  await expect(page.locator('#runners .md-list .md-row').first()).toBeVisible();
  await expect.poll(async () => { // a rebuild can detach the list for a moment, so poll until both boxes exist
    const l = await page.locator('#runners .md-list').boundingBox();
    const d = await page.locator('#runners .md-detail').boundingBox();
    return l && d ? [l.y < d.y, l.height < 80] : null;
  }).toEqual([true, true]);
});

test('the empty state: no runners yet, the folder, and Ask Jarvis fills the composer', async ({ page }) => {
  const name = uniq('empty');
  const ws = await createWs(page, name);
  await open(page, name);
  await page.route('**/api/runner-sources', (r) => r.fulfill({ json: { runnerSources: [], proposals: [], sourcesDir: RUNNER_SOURCES_DIR } }));
  await openWs(page, ws);
  const box = page.locator('#runners .empty-state');
  await expect(box).toBeVisible();
  await expect(box.locator('.es-title')).toHaveText('No runners yet');
  await expect(box).toContainText('A runner is a small script that Jarvis polls. Its rows appear in the Jobs panel: CI runs, deploys, pull requests.');
  await expect(box).toContainText('Ask Jarvis in the chat:');
  await expect(box).toContainText('"Create a runner that lists my open pull requests"');
  await expect(box).toContainText('Jarvis writes the runner into this folder:');
  await expect(box.locator('.es-path')).toHaveText(RUNNER_SOURCES_DIR);
  await expect(box).toContainText('Open it here, read the code, click Approve.');
  await box.getByRole('button', { name: 'Ask Jarvis to create one' }).click();
  await expect(page.locator('#runners')).not.toBeVisible();
  await expect(page.locator('#dinput')).toHaveValue('Create a runner that lists my open pull requests and shows them in the Jobs panel.');
  await expect(page.locator('#dinput')).toBeFocused();
});
