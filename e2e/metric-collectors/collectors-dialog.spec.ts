// The Metric collectors dialog as a master-detail, in the global scope (Settings menu) and the workspace scope (tab menu):
// list rows with state chips, the sublists per C9 and C10, the detail pane with facts and the code viewer, the failure
// box of a failed collector, the live strip of the fixed head, the Show mode override list (eye + effective-state
// label), the dirty guard and the proposals. Mirrors e2e/runners/runners-dialog.spec.ts.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, tmp, uniq, post, patch, events, callTool, fakeMetricCollector, metricsCleanup, metricsWorkspace, metricCard, panelsOf, COLLECTOR_SOURCES_DIR, DATA, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const row = (page: Page, name: string) => page.locator(`#collectors .md-list .md-row[data-name="${name}"]`);
// A proposal row keys on name and hash, so an update proposal can sit next to the installed row of the same name.
const propRow = async (page: Page, name: string) => {
  const p = (await (await page.request.get('/api/metric-collectors')).json()).proposals.find((x: any) => x.name === name);
  return page.locator(`#collectors .md-list .md-row[data-name="${name}:${p?.hash}"]`);
};
const propRows = (page: Page, name: string) => page.locator(`#collectors .md-list .md-row[data-name^="${name}:"]`);
const cap = (page: Page, text: string) => page.locator('#collectors .md-list .md-cap', { hasText: text });
const detail = (page: Page) => page.locator('#collectors .md-detail');
const info = async (page: Page, name: string) => (await (await page.request.get('/api/metric-collectors')).json()).metricCollectors.find((p: any) => p.name === name);
const wsSummary = async (page: Page, ws: string) => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws);
const decided = (ws: string, text: string) => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.includes(text));

const openGlobal = async (page: Page) => {
  const name = uniq('dlg');
  await createWs(page, name);
  await open(page, name); // the page must be on a workspace: the event stream is what makes the app live
  await page.evaluate(() => (window as any).openMetricCollectors());
};
const openWs = async (page: Page, ws: string) => {
  await page.evaluate(async (id) => {
    const W = window as any;
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    W.openMetricCollectors(w);
  }, ws);
};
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
// One row sits above another in the same sublist, whatever other rows a shared server adds between them.
const rowBefore = (page: Page, above: string, below: string) => expect.poll(async () => {
  const a = await row(page, above).boundingBox(), b = await row(page, below).boundingBox();
  return a && b ? b.y - a.y : NaN;
}).toBeGreaterThan(0);

test('global scope: the list rows, the detail facts and code tabs, Approve of a not-approved folder with a note', async ({ page }) => {
  const src = fakeMetricCollector({ description: 'Deterministic test metric collector' });
  // Hold the files response until the "Loading files..." state has been asserted: a fixed delay loses to a
  // loaded host (the assertions before it can already outlast it), so the barrier is released by hand.
  let releaseFiles = () => {};
  const filesHeld = new Promise<void>((res) => (releaseFiles = res));
  await page.route('**/api/metric-collectors/files*', async (r) => { await filesHeld; await r.continue(); });
  await openGlobal(page);
  await expect(page.locator('#collectors')).toHaveClass('dlg wide');
  const r = row(page, src.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await expect(r.locator('.md-sub')).toContainText('Deterministic test metric collector');
  // C13: a not approved collector never runs anywhere, so the global scope groups it apart from Running
  const gcap = (g: string) => page.locator(`#collectors .md-list .md-cap[data-group="${g}"]`);
  await expect(gcap('running').locator('.chip.n')).toHaveText('0');
  await expect(gcap('na').locator('.chip.n')).toHaveText('1');
  await rowBelow(page, src.name, 'Not approved');
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(ap).toBeVisible();
  await expect(ap).toBeDisabled(); // the files load with the row, Approve waits for them
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Loading files…'); // the reason sits next to the button (Q4)
  await expect(detail(page).locator('.coll-name')).toHaveText(src.name); // the fixed pane head
  await expect(detail(page).locator('.dtabs')).toHaveCount(0); // a not-approved collector flips to the code-first review: no tab row
  await expect(detail(page).locator('.coll-facts')).toContainText('Poll every'); // the compact facts line of the review
  releaseFiles(); // let the files load from here on
  // the opened-files rule (Q4): the load shows one file, Approve waits for the other one and says so next to it
  await expect(detail(page).locator('.code .code-tab').first()).toBeVisible();
  await expect(ap).toBeDisabled();
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Both files opened (1 of 2)');
  await expect(detail(page).locator('.code-tab.seen')).toHaveCount(1); // the green viewed dot of the shown file
  await detail(page).locator('.code-tab[aria-selected="false"]').first().click();
  await expect(detail(page).locator('.code-tab.seen')).toHaveCount(2);
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Both files opened');
  await expect(ap).toBeEnabled();
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${src.name}`);
  await expect(r.locator('.chip')).toHaveCount(0); // Q6: an approved healthy row carries no chip
  await expect(gcap('na').locator('.chip.n')).toHaveText('0'); // the approval moved the row under Running
  await expect(gcap('running').locator('.chip.n')).toHaveText('1');
  await rowBelow(page, src.name, 'Running');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // no second dialog anywhere
  await expect.poll(async () => (await info(page, src.name))?.status).toBe('approved');

  // the approved detail: the four peer tabs and the three sections of the Settings tab
  for (const t of ['Settings', 'Manifests', 'Show Mode', 'Code']) await expect(detail(page).getByRole('tab', { name: t })).toBeVisible();
  const secOf = (title: string) => detail(page).locator('.se-sec', { hasText: title });
  await expect(secOf('Status and scope').locator('.se-sec-c')).toHaveText('machine settings, not in manifest.json');
  await expect(secOf('Run settings').locator('.se-sec-c')).toHaveText('Saved into manifest.json; poll runs, timeout kills.');
  await expect(secOf('About').locator('.se-sec-c')).toHaveText('saved into manifest.json');
  // each caption sits under its section title, the same pattern in every section
  const zhead = secOf('Status and scope');
  expect((await zhead.locator('.se-sec-c').boundingBox())!.y).toBeGreaterThan((await zhead.locator('.se-sec-t').boundingBox())!.y);
  // the About section: the description as read-mostly text, the Command row, the Commit and Approved rows
  await expect(detail(page).locator('.coll-desc')).toHaveText('Deterministic test metric collector');
  await expect(detail(page).getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(secOf('About').locator('.se-row', { hasText: 'Command' }).locator('.coll-kv-v')).toHaveText('node fake.ts');
  await expect(secOf('About').locator('.se-row', { hasText: 'Commit' }).locator('.se-v')).toHaveText(/^[0-9a-f]{8}$/);
  await expect(secOf('About').locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);
  // the Runs control of the scope zone: Per workspace is the normal state
  await expect(detail(page).locator('.runs-seg .runs-b[data-val="perws"]')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.runs-hint')).toHaveText('Per workspace: each workspace decides with its own Enabled setting.');
  await expect(detail(page).getByLabel('Poll every')).toBeVisible(); // the manifest fields are inputs in the Run settings section
  await expect(detail(page).getByLabel('Timeout')).toBeVisible();
  // the Manifests tab: the read-only manifest.json in the viewer chrome, its keys dimmed
  await detail(page).getByRole('tab', { name: 'Manifests' }).click();
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible();
  await expect(detail(page).locator('.code .code-key', { hasText: '"pollS"' })).toBeVisible();
  await expect(detail(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
  // the Code tab lists only the code files: the manifest has its own tab, it must not appear twice
  await detail(page).getByRole('tab', { name: 'Code' }).click();
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toHaveCount(0);
  await expect(detail(page).locator('.code .code-tab', { hasText: 'fake.ts' })).toBeVisible();
});

// The user report: on open with no prior selection the dialog picked the alphabetically-first folder, a
// disabled collector, because the fallback took the first server row before grouping. The fallback now
// follows the sidebar group order: running rows win over not-approved, which win over disabled ones.
test('open with no prior selection picks the first row of the first group, not the first folder', async ({ page }) => {
  const down = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, uniq('aa')); // sorts first of the three
  const na = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, uniq('aab'));
  const on = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, uniq('aac'));
  await down.approve(page);
  await on.approve(page);
  expect((await patch(page, '/api/metric-collectors/settings', { name: down.name, globalEnabled: false })).ok()).toBe(true);
  await openGlobal(page);
  const sel = page.locator('#collectors .md-list .md-row.sel');
  await expect(sel).toHaveAttribute('data-name', on.name); // running wins, though its folder sorts last
  await rowBelow(page, down.name, 'Disabled everywhere'); // the first folder sits in the last group
  await rowBelow(page, na.name, 'Not approved');
  // an explicit selection still wins over the fallback: the Metrics panel chip names the collector
  await page.evaluate((name) => (window as any).openMetricCollectors(null, name), down.name);
  await expect(sel).toHaveAttribute('data-name', down.name);
});

// Q29 A: every sidebar group sorts alphabetically by the display name (the label, the folder name as
// the fallback), the name the row itself shows, not by the raw folder name.
test('the sidebar groups sort by the display name, not the folder name', async ({ page }) => {
  test.setTimeout(90_000); // two arbiter proposals on a fresh workspace: each starts its session
  const z = fakeMetricCollector({ label: 'Aaa labeled' }, COLLECTOR_SOURCES_DIR, uniq('zz')); // folder sorts last, label first
  const a = fakeMetricCollector({ label: 'Bbb labeled' }, COLLECTOR_SOURCES_DIR, uniq('aa'));
  const plain = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, uniq('mmm')); // no label: the folder name shows
  await z.approve(page); await a.approve(page); await plain.approve(page);
  await openGlobal(page);
  await rowBefore(page, z.name, a.name); // Aaa labeled < Bbb labeled, whatever the folders say
  await rowBefore(page, a.name, plain.name); // Bbb labeled < mmm-..., the plain row sorts by its folder name
  // the proposal rows sort by the display name too (the manifest label, the name as the fallback);
  // the two approval cards cover the tab row, so the dialog stays open and only reloads its list
  const name = uniq('qlbl');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draftA = fakeMetricCollector({ label: 'Aaa prop' }, tmp('drafts'), uniq('zz-prop')); // folder sorts last
  const draftB = fakeMetricCollector({ label: 'Bbb prop' }, tmp('drafts'), uniq('aa-prop'));
  await callTool(page, ws, 'propose_metric_collector', { name: draftA.name, dir: draftA.dir, report: 'ok' });
  await callTool(page, ws, 'propose_metric_collector', { name: draftB.name, dir: draftB.dir, report: 'ok' });
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await expect(propRows(page, draftA.name)).toHaveCount(1);
  await expect(propRows(page, draftB.name)).toHaveCount(1);
  // the proposal rows key on name:hash, so the order check matches their key prefix
  await expect.poll(async () => {
    const x = await propRows(page, draftA.name).first().boundingBox(), y = await propRows(page, draftB.name).first().boundingBox();
    return x && y ? y.y - x.y : NaN;
  }).toBeGreaterThan(0); // Aaa prop < Bbb prop inside Not approved, whatever the folders say
});

test('the code viewer: the wrap toggle, the green viewed dots, the amber totals notice of a truncated file', async ({ page }) => {
  const src = fakeMetricCollector();
  // one file past the 400-line cap, with one unbreakable wide line
  writeFileSync(join(src.dir, 'long.ts'), `const wide = '${'x'.repeat(400)}';\n${Array.from({ length: 449 }, (_, i) => `// line ${i} of the long file`).join('\n')}`);
  await openGlobal(page);
  await row(page, src.name).click();
  const d = detail(page);
  await expect(d.locator('.code .code-tab').first()).toBeVisible();
  // the viewer fills the pane's remaining height (no nested double scroll): the code is the only scroller
  await expect.poll(async () => {
    const code = await d.locator('.coll-body.code-host > .code').boundingBox(), pane = await d.boundingBox();
    return code && pane ? code.height - (pane.height - 220) : NaN;
  }).toBeGreaterThan(0);
  const pre = d.locator('.code-pre');
  // Wrap is on by default: the wide line folds, the viewer never scrolls sideways (Q4)
  const wrap = d.locator('.code-wrap');
  await expect(wrap).toBeVisible();
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await expect(pre).toHaveCSS('white-space', 'pre-wrap');
  await expect.poll(() => pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  // Wrap off: the same line scrolls sideways again, the choice survives the rebuilds of the pane
  await wrap.click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'false');
  await expect(pre).toHaveCSS('white-space', 'pre');
  await expect.poll(() => pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0);
  await d.locator('.code-tab', { hasText: 'long.ts' }).click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'false'); // kept through the tab switch
  // the amber totals notice of the truncated file, with the exact counts of the M1 payload
  const trunc = d.locator('.code-trunc');
  await expect(trunc).toBeVisible();
  await expect(trunc).toHaveText('Showing 400 of 450 lines. The last 50 lines of this file are not shown.');
  await expect(trunc).toHaveCSS('color', 'rgb(240, 180, 90)'); // var(--warn), amber
  await d.locator('.code-tab', { hasText: 'manifest.json' }).click();
  await expect(trunc).toBeHidden(); // a full file shows no notice
  // the green viewed dot of every opened file (Q4), kept across the rebuilds
  await expect(d.locator('.code-tab.seen')).toHaveCount(3);
});

test('a proposal shows in the dialog, Approve installs it and the arbiter is told', async ({ page }) => {
  const name = uniq('prop');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'metric-collector-check OK' });
  const card = page.locator(`#asks [data-metric-collector="${draft.name}"]`);
  await expect(card).toBeVisible(); // the proposal shows an approval card above the chat
  await expect(card.getByRole('button', { name: 'Approve' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Reject' })).toBeVisible();
  await openGlobal(page);
  const r = await propRow(page, draft.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible(); // the files must be on screen before Approve works
  await expect(ap).toBeDisabled(); // one file shows with the load, the other one waits for its click
  await detail(page).locator('.code-tab[aria-selected="false"]').first().click();
  await expect(ap).toBeEnabled();
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${draft.name}`);
  await expect(card).toHaveCount(0); // the decision removes the card
  await expect.poll(async () => (await info(page, draft.name))?.status).toBe('approved');
  await expect.poll(() => decided(ws, `[metric collectors] The user approved metric collector ${draft.name}`)).toBe(true);
  await expect(row(page, draft.name).locator('.chip')).toHaveCount(0); // Q6: approval removes the chip
});

test('Reject sends the reason to the arbiter and installs nothing', async ({ page }) => {
  const name = uniq('rej');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'ok' });
  await openGlobal(page);
  const r = await propRow(page, draft.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await r.click();
  const reason = detail(page).getByPlaceholder('Reason (optional)');
  // N6O-2: the reject reason keeps the look the composer draft rule used to give every input
  await expect(reason).toHaveCSS('padding', '14px 16px');
  await expect(reason).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(reason).toHaveCSS('border-top-width', '0px');
  await expect(reason).toHaveCSS('font-family', 'Rajdhani, sans-serif');
  await reason.fill('polls too often');
  await detail(page).getByRole('button', { name: 'Reject' }).click();
  await expect(propRows(page, draft.name)).toHaveCount(0); // the proposal is gone from the list
  await expect.poll(() => decided(ws, `rejected metric collector ${draft.name}`) && decided(ws, 'polls too often')).toBe(true);
  expect(await info(page, draft.name)).toBeUndefined();
});

test('an update proposal of an approved collector shows next to the installed row and approves', async ({ page }) => {
  const name = uniq('upd');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const inst = fakeMetricCollector(); // straight into the sources folder, approved without a proposal
  await inst.approve(page);
  const upd = fakeMetricCollector({}, tmp('drafts'), inst.name); // same name, different files: an update proposal
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: upd.name, dir: upd.dir, report: 'update' });
  await openGlobal(page);
  await expect(row(page, inst.name).locator('.chip')).toHaveCount(0); // the approved row keeps its place
  const r = await propRow(page, upd.name);
  await expect(r.locator('.chip')).toHaveText('Not approved'); // the update proposal shows next to it
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible(); // the files must be on screen before Approve works
  await expect(ap).toBeDisabled();
  await detail(page).locator('.code-tab[aria-selected="false"]').first().click();
  await expect(ap).toBeEnabled();
  const p = (await (await page.request.get('/api/metric-collectors')).json()).proposals.find((x: any) => x.name === upd.name);
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${upd.name}`);
  await expect.poll(async () => (await info(page, upd.name))?.approvedHash).toBe(p?.hash); // the update replaced the approved files
  await expect(propRows(page, upd.name)).toHaveCount(0); // the proposal row is gone, the installed row stays
  await expect(row(page, inst.name).locator('.chip')).toHaveCount(0);
  await expect.poll(() => decided(ws, `[metric collectors] The user approved metric collector ${upd.name}`)).toBe(true);
});

test('workspace scope: the Enabled switch, the Not running here sublist and the save', async ({ page }) => {
  const name = uniq('wsdlg');
  const [a, b] = [fakeMetricCollector(), fakeMetricCollector()], c = fakeMetricCollector();
  await a.approve(page); await b.approve(page);
  const ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true); // only these two run here
  await open(page, name);
  await openWs(page, ws);

  // the unapproved row: grey chip under "Not running here"; the pane flips to the code-first review, no zone switch
  await expect(row(page, c.name).locator('.chip')).toHaveText('Not approved');
  await expect(row(page, c.name).locator('.chip')).toHaveCSS('color', 'rgb(143, 165, 182)'); // var(--dis-sub), no amber
  await rowBelow(page, c.name, 'Not running here');
  // Q6: the group headers are always present, each with its count chip
  const gcap = (g: string) => page.locator(`#collectors .md-list .md-cap[data-group="${g}"]`);
  await expect(gcap('running')).toHaveText(/Running here2?/); // header plus its count
  await expect(gcap('running').locator('.chip.n')).toHaveText('2');
  await expect(gcap('down').locator('.chip.n')).toHaveText('1');
  await row(page, c.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveCount(0);
  await expect(detail(page).getByRole('button', { name: 'Approve' })).toBeVisible();
  // Q6: the selected row never dims: a selected grey row reads like a normal one. One polled read over both
  // names: the list rebuilds on every data change and briefly detaches a row, so two separate reads can straddle it.
  await expect.poll(async () => {
    return await page.locator('#collectors .md-list').evaluate((l, [sel, plain]) => {
      const color = (name: string) => { const e = l.querySelector(`.md-row[data-name="${name}"] .md-name`); return e ? getComputedStyle(e).color : ''; };
      return color(sel) === color(plain) && color(sel) !== '';
    }, [c.name, a.name]);
  }, { message: 'the selected grey row reads like a normal one' }).toBe(true);

  // the approved row: the switch is on, a change fills the row and counts in the footer, and moves only after SAVE
  await row(page, a.name).click();
  const sw = detail(page).locator('[role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.sw-hint')).toContainText(`Runs in ${name} only`);
  // the clean footer: one active Close, no Cancel, no Save & Close, no save line, no env note (Q10)
  const save = page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' });
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Close' })).toBeEnabled();
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(save).toHaveCount(0);
  await expect(page.locator('#collectors .dlg-saveline')).toHaveCount(0);
  await expect(page.locator('#collectors .dlg-envnote')).toHaveCount(0);
  await sw.click();
  await expect(row(page, a.name)).toHaveClass(/chg/);
  await expect(page.locator('#collectors .dlg-foot .dlg-count')).toHaveText('1 unsaved change');
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Cancel' })).toBeEnabled(); // dirty: both footer buttons are active
  await expect(save).toBeEnabled();
  await expect(detail(page).locator('.sw-row')).toHaveClass(/chg/); // the amber dot of the edited field row
  await expect(page.locator('#collectors .dlg-saveline')).toHaveCount(0); // a machine setting does not touch manifest.json
  await rowAbove(page, a.name, 'Not running here'); // still in the upper list
  await save.click();
  await expect(page.locator('#collectors')).not.toBeVisible(); // the save closes the dialog
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([b.name]);
  await openWs(page, ws);
  await rowBelow(page, a.name, 'Not running here'); // C9: it moves after the save
});

test('the live strip of the fixed head: healthy, failed, stale, never polled, and the global scope reads a workspace', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  const other = fakeMetricCollector(); // approved, but not enabled in this workspace: never polled here
  await other.approve(page);
  await src.set([{ id: 'up', label: 'Up', value: 7, unit: 'x' }]);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Up' })).toBeVisible(); // a good poll with the value: the strip can be healthy

  // healthy: green verdict chip, the age of the last poll with its full-timestamp tooltip, the headline value, the sparkline
  await openWs(page, ws);
  await row(page, src.name).click();
  const strip = detail(page).locator('.coll-live');
  await expect(strip.locator('.coll-verdict')).toHaveText('healthy');
  await expect(strip.locator('.coll-verdict')).toHaveClass(/chip ok/);
  const lp = strip.locator('.coll-lastpoll');
  await expect(lp).toHaveText(/^(just now|1 min ago)$/);
  await expect(lp).toHaveAttribute('data-at', /^\d+$/);
  await expect(lp).toHaveAttribute('title', /\d/); // the full timestamp in the tooltip
  await expect(strip.locator('.coll-value')).toHaveText('7 x'); // the first shown numeric metric
  await expect(strip.locator('.coll-spark svg')).toBeVisible({ timeout: 15_000 }); // after the hist fetch
  await expect(strip.locator('.coll-verdict')).toHaveText('healthy'); // the fetch-triggered rebuilds keep the strip

  // failed: red verdict chip, the error text in its tooltip
  await src.mode('exit');
  await expect.poll(async () => {
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return detail(page).locator('.coll-verdict').textContent() ?? '';
  }).toBe('failed');
  await expect(detail(page).locator('.coll-verdict')).toHaveClass(/chip crit/);
  await expect(detail(page).locator('.coll-verdict')).toHaveAttribute('title', /backend refused the request/);

  // never polled: a collector that does not run in this workspace
  await row(page, other.name).click();
  await expect(detail(page).locator('.coll-verdict')).toHaveText('never polled');
  await expect(detail(page).locator('.coll-lastpoll')).toHaveCount(0);

  // stale: the manifest breaks after approval, so the poll cannot run at all
  writeFileSync(join(src.dir, 'manifest.json'), '{ broken');
  await row(page, src.name).click();
  await expect.poll(async () => {
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return detail(page).locator('.coll-verdict').textContent() ?? '';
  }).toBe('stale');
  await expect(detail(page).locator('.coll-verdict')).toHaveClass(/chip warn/);

  // the global scope: the strip reads the first workspace that runs the collector
  await page.locator('#collectors .dlg-x').click();
  await openGlobal(page);
  await row(page, src.name).click();
  await expect.poll(async () => {
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return detail(page).locator('.coll-verdict').textContent() ?? '';
  }, { timeout: 20_000 }).toMatch(/^(healthy|stale|failed)$/); // the global list carries no live block: the strip fetched a workspace's list itself
});

// The headline metric field: a row marked "headline": true wins the strip's value and sparkline over the
// first shown numeric metric, whatever the emission order; the numeric check still applies, so a marked
// text row loses and the plain first-numeric rule covers a collector that marks nothing.
test('the live strip shows the metric marked headline, with the first shown numeric metric as the fallback', async ({ page }) => {
  const marked = fakeMetricCollector();
  await marked.set([{ id: 'up', label: 'Up', value: 7, unit: 'x' }, { id: 'gen_tps', label: 'Gen tps', value: 12, unit: 'y', headline: true }]);
  const { ws } = await metricsWorkspace(page, marked);
  await expect(metricCard(page, marked.name).locator('.mt', { hasText: 'Gen tps' })).toBeVisible();
  await openWs(page, ws);
  await row(page, marked.name).click();
  await expect(detail(page).locator('.coll-verdict')).toHaveText('healthy');
  await expect(detail(page).locator('.coll-value')).toHaveText('12 y'); // the marked row wins, not the first one
  await expect(detail(page).locator('.coll-spark svg')).toBeVisible({ timeout: 15_000 }); // the sparkline follows the headline metric
  await page.locator('#collectors .dlg-x').click();
  // a marked text metric loses: only a numeric shown row can headline
  const textMarked = fakeMetricCollector();
  await textMarked.set([{ id: 'verdict', label: 'Verdict', value: 'ok', headline: true }, { id: 'up', label: 'Up', value: 7, unit: 'x' }]);
  const { ws: ws2 } = await metricsWorkspace(page, textMarked);
  await expect(metricCard(page, textMarked.name).locator('.mt', { hasText: 'Verdict' })).toBeVisible();
  await openWs(page, ws2);
  await row(page, textMarked.name).click();
  await expect(detail(page).locator('.coll-value')).toHaveText('7 x');
  await page.locator('#collectors .dlg-x').click();
  // a collector that marks nothing keeps the plain rule: the first shown numeric metric
  const plain = fakeMetricCollector();
  await plain.set([{ id: 'queue', label: 'Queue', value: 3, unit: 'q' }, { id: 'up', label: 'Up', value: 7, unit: 'x' }]);
  const { ws: ws3 } = await metricsWorkspace(page, plain);
  await expect(metricCard(page, plain.name).locator('.mt', { hasText: 'Queue' })).toBeVisible();
  await openWs(page, ws3);
  await row(page, plain.name).click();
  await expect(detail(page).locator('.coll-value')).toHaveText('3 q');
});

// Q32 B: the Sync now glyph button at the end of the strip forces one poll out of schedule; while it
// runs the button spins (busyClick) and the strip's last-poll slot reads "polling..."; after it the
// last-poll age and the headline value refresh on their own.
test('Sync now: one forced poll out of schedule, the polling slot mid-poll, the strip refreshes after', async ({ page }) => {
  const src = fakeMetricCollector({ pollS: 300 }); // far off schedule: a landing value can only be a forced poll
  const { ws } = await metricsWorkspace(page, src); // the first poll runs at once, with no metrics yet
  await openWs(page, ws);
  await row(page, src.name).click();
  const strip = detail(page).locator('.coll-live');
  const sync = strip.locator('.coll-sync');
  await expect(sync).toBeVisible(); // the glyph button rides at the end of the strip
  const box = (await sync.boundingBox())!;
  expect([Math.round(box.width), Math.round(box.height)]).toEqual([24, 24]); // the square 24px control tier
  await expect(sync).toHaveAttribute('aria-label', 'Sync now');
  await expect(sync).toHaveText('↻'); // static when idle, the word only in the label

  // hold the POST: the mid-poll state is assertable, then the forced poll runs
  let release = () => {};
  const held = new Promise<void>((res) => (release = res));
  await page.route('**/api/metric-collectors/poll', async (r) => { await held; await r.continue(); });
  await sync.click();
  await expect(sync).toBeDisabled(); // busyClick: the button locks, the glyph alone turns
  await expect(sync.locator('.spinning')).toHaveText('↻');
  await expect(strip.locator('.coll-lastpoll')).toHaveText('polling...'); // the mid-poll slot
  // a value written while held can only arrive through the forced poll, 300 s before the tick
  await src.set([{ id: 'up', label: 'Up', value: 9 }]);
  release();
  await expect(strip.locator('.coll-value')).toHaveText('9', { timeout: 15_000 }); // the forced poll landed out of schedule
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Up' })).toBeVisible(); // the panel card carries it too
  await expect(sync).toBeEnabled(); // idle again
  await expect(strip.locator('.coll-lastpoll')).not.toHaveText('polling...');

  // the route validates: 400 a bad name, 404 an unknown collector, 409 one no workspace runs
  const call = (name: unknown) => post(page, '/api/metric-collectors/poll', { name });
  expect((await call('BAD')).status()).toBe(400);
  expect((await call(uniq('nope'))).status()).toBe(404);
  const off = fakeMetricCollector();
  await off.approve(page);
  expect((await patch(page, '/api/metric-collectors/settings', { name: off.name, globalEnabled: false })).ok()).toBe(true);
  expect((await call(off.name)).status()).toBe(409);
  // back to the normal state for the specs after this on the shared server: Runs Nowhere would put both
  // rows into every other scope's lower sublist, and a pollS 300 collector leaves the panel only at its
  // next tick, which would outlast the cleanup wait
  expect((await patch(page, '/api/metric-collectors/config', { name: src.name, pollS: 1 })).ok()).toBe(true);
  for (const n of [src.name, off.name]) expect((await patch(page, '/api/metric-collectors/settings', { name: n, globalEnabled: 'per-workspace' })).ok()).toBe(true);
});

test('a failed but enabled collector: its own Failing group, the grey row with the Failed chip, the failure box in the detail pane', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await expect(page.locator('.ms')).toBeVisible(); // a good poll put the card on the panel
  await src.mode('exit');
  await openWs(page, ws);
  const r = row(page, src.name);
  await expect.poll(async () => { // the fail reaches the dialog through the next list fetch
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return r.locator('.chip', { hasText: 'Failed' }).count();
  }).toBeGreaterThan(0);
  // fix-regardless 5: an enabled but failing collector never sits in Not running here, it has its own group
  await rowBelow(page, src.name, 'Failing');
  const gcap = (g: string) => page.locator(`#collectors .md-list .md-cap[data-group="${g}"]`);
  await expect(gcap('failing').locator('.chip.n')).toHaveText('1');
  await expect(gcap('down').locator('.chip.n')).toHaveText('0');
  await expect(r.locator('.chip', { hasText: 'Failed' })).toHaveCSS('color', 'rgb(143, 165, 182)'); // grey in a grey row (C9)
  await expect(r.locator('.md-sub')).toHaveText(/^Last poll failed: fake metric collector: backend refused the request/);
  await expect(r.locator('.md-sub')).toHaveCSS('color', 'rgb(143, 165, 182)');
  await r.click();
  const box = detail(page).locator('.fail-box');
  await expect(box).toBeVisible();
  await expect(box.locator('.fail-at')).toHaveText(/^Failed \d\d:\d\d$/);
  await expect(box.locator('.fail-err')).toHaveText('fake metric collector: backend refused the request');
  await expect(box.locator('.fail-err')).toHaveCSS('color', 'rgb(255, 157, 157)'); // var(--fail-text)
});

test('Runs: the three states store the tri-state; the per-workspace switch is held under Nowhere and Everywhere', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src); // approved, and its workspace enables it
  await openGlobal(page);
  await row(page, src.name).click();
  const seg = (val: string) => detail(page).locator(`.runs-seg .runs-b[data-val="${val}"]`);
  const save = page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' });

  // the normal state: Per workspace, each workspace decides with its own Enabled setting
  await expect(seg('perws')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.runs-hint')).toHaveText('Per workspace: each workspace decides with its own Enabled setting.');

  // Nowhere replaces the old "Disabled everywhere" switch: one click, one save, the flag is stored
  await seg('nowhere').click();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await expect(detail(page).locator('.runs-hint')).toHaveText('Nowhere: no workspace runs it. The workspace settings are kept and take effect again when Runs changes.');
  await save.click();
  await expect(page.locator('#collectors')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await info(page, src.name))?.globalEnabled).toBe(false);
  await openGlobal(page);
  await expect(row(page, src.name).locator('.md-sub')).toHaveText(/^Disabled everywhere/);
  await rowBelow(page, src.name, 'Disabled everywhere');
  await row(page, src.name).click();
  await expect(seg('nowhere')).toHaveAttribute('aria-checked', 'true');

  // the workspace that enables it keeps its list and shows the row as not running here, the switch is held and says why
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]);
  await openWs(page, ws);
  await rowBelow(page, src.name, 'Not running here');
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeDisabled();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true'); // the stored value is kept
  await expect(detail(page).locator('.sw-hint')).toHaveText('Runs Nowhere: no workspace runs it, whatever this switch says. Change Runs in Metric collectors (Settings menu) to use this setting.');
  await page.locator('#collectors .dlg-x').click();

  // Everywhere: set through the settings route, the workspace switch is held with its own wording
  expect((await patch(page, '/api/metric-collectors/settings', { name: src.name, globalEnabled: true })).ok()).toBe(true);
  await expect.poll(async () => (await info(page, src.name))?.runs).toBe('everywhere');
  await openGlobal(page);
  await row(page, src.name).click();
  await expect(seg('everywhere')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.runs-hint')).toContainText('Everywhere: runs in every workspace');
  await seg('perws').click(); // one click back to the normal state is an unsaved edit again
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await expect(detail(page).locator('.runs-ctl')).toHaveClass(/chg/); // the amber dot of the edited Runs row
  await page.locator('#collectors .dlg-x').click(); // the guard holds the dirty dialog
  await expect(page.locator('#collectors .dlg-dirty-t')).toHaveText('Unsaved changes in Runs.');
  await expect(page.locator('#collectors .dlg-dim')).toBeVisible(); // the body dims under the guard
  await expect(page.locator('#collectors .dlg-foot.guard')).toBeVisible(); // the bar itself stays amber and active
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Discard' }).click();
  await openWs(page, ws);
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeDisabled();
  await expect(detail(page).locator('.sw-hint')).toHaveText('Runs Everywhere: every workspace runs it, whatever this switch says. Change Runs in Metric collectors (Settings menu) to use this setting.');

  // back to Per workspace: the workspace value takes effect again, the list untouched all along
  expect((await patch(page, '/api/metric-collectors/settings', { name: src.name, globalEnabled: 'per-workspace' })).ok()).toBe(true);
  await openWs(page, ws);
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeEnabled();
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]); // untouched all along
});

test('the show mode override model: eye + labels, amber overrides, search, groups, Reset all, persistence (Q2)', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  await src.set([
    { id: 'up', label: 'Up', value: 1 },
    { id: 'hid', label: 'Hid', value: 2, default: false },
    { id: 'gpu', label: 'Gpu load', value: 3, group: 'Hardware', hint: 'how busy the gpu is' },
  ]);
  await expect(page.locator('.ms .mt', { hasText: 'Up' })).toBeVisible();
  await expect(page.locator('.ms .mt', { hasText: 'Hid' })).toHaveCount(0); // off by default

  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).getByRole('tab', { name: 'Show Mode' }).click();
  const d = detail(page);
  const upRow = d.locator('.sm-row[data-metric="up"]');
  const hidRow = d.locator('.sm-row[data-metric="hid"]');
  const gpuRow = d.locator('.sm-row[data-metric="gpu"]');
  await expect(d.locator('.sm-row')).toHaveCount(3);
  // the eye glyph sits in its own row: base.css makes every bare svg the fixed full-window canvas, the
  // static reset keeps the icon at its button instead of the viewport corner
  await expect(upRow.locator('.sm-eye svg')).toHaveCSS('position', 'static');
  const eye = (await upRow.locator('.sm-eye').boundingBox())!, eyeSvg = (await upRow.locator('.sm-eye svg').boundingBox())!;
  expect(eyeSvg!.x).toBeGreaterThanOrEqual(eye.x);
  expect(eyeSvg!.x).toBeLessThanOrEqual(eye.x + eye.width);
  // the label states the effective state; untouched rows are quiet, with the live value next to the name
  await expect(upRow.locator('.sm-state')).toHaveText('Default: shown');
  await expect(hidRow.locator('.sm-state')).toHaveText('Default: hidden');
  await expect(upRow).not.toHaveClass(/ovr/);
  await expect(upRow.locator('.sm-val')).toHaveText('1');
  // the group header folds and unfolds its rows
  const grp = d.locator('.sm-grp', { hasText: 'Hardware' });
  await expect(grp).toBeVisible();
  await grp.click();
  await expect(gpuRow).toBeHidden();
  await grp.click();
  await expect(gpuRow).toBeVisible();
  // the one-line explanation expands on click
  const gpuDesc = gpuRow.locator('.sm-desc');
  await expect(gpuDesc).toHaveText('how busy the gpu is');
  await gpuDesc.click();
  await expect(gpuDesc).toHaveClass(/open/);

  // the eye on a default-hidden row forces it Shown: an amber override, dirty through the footer
  await hidRow.locator('.sm-eye').click();
  await expect(hidRow.locator('.sm-state')).toHaveText('Shown');
  await expect(hidRow).toHaveClass(/ovr/);
  await expect(hidRow).toHaveClass(/chg/); // the amber dot of the edited Show mode row
  await expect(d.locator('.sm-sum')).toHaveText('1 override');
  await expect(d.locator('.sm-reset')).toBeVisible();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  // the search filters the rows by metric name and unfolds folded groups
  await d.locator('.sm-search').fill('gpu');
  await expect(upRow).toBeHidden();
  await expect(gpuRow).toBeVisible();
  await d.locator('.sm-search').fill('zzz');
  await expect(d.locator('.sm-none')).toBeVisible();
  await d.locator('.sm-search').fill('');
  await expect(upRow).toBeVisible();

  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  const metrics = await (await page.request.get(`/api/metric-collectors/metrics?name=${src.name}`)).json();
  expect(metrics.find((m: any) => m.id === 'hid')?.showMode).toBe('always');
  await expect(page.locator('.ms .mt', { hasText: 'Hid' })).toBeVisible(); // the forced override beats the default

  // the saved override reads amber but clean; Reset all returns it to the manifest default through the same Save
  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).getByRole('tab', { name: 'Show Mode' }).click();
  const hid2 = page.locator('.sm-row[data-metric="hid"]');
  await expect(hid2.locator('.sm-state')).toHaveText('Shown');
  await expect(hid2).toHaveClass(/ovr/);
  await expect(hid2).not.toHaveClass(/chg/);
  await detail(page).locator('.sm-reset').click();
  await expect(hid2.locator('.sm-state')).toHaveText('Default: hidden');
  await expect(hid2).not.toHaveClass(/ovr/);
  await expect(hid2).toHaveClass(/chg/); // the pending reset rides the same Save
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  const metrics2 = await (await page.request.get(`/api/metric-collectors/metrics?name=${src.name}`)).json();
  expect(metrics2.find((m: any) => m.id === 'hid')?.showMode).toBe('default');
});

test('the manifest config fields render from manifest.json; SAVE writes the file, re-pins the approval, polling continues', async ({ page }) => {
  const src = fakeMetricCollector();
  const file = join(src.dir, 'manifest.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.needs = ['vpn', 'a corporate login']; // a read-only field of the detail pane
  raw.env.set.EXTRA = 'one'; // env.set keys the fake script ignores, so the edits cannot break its polling
  raw.env.set.EXTRA2 = 'one';
  writeFileSync(file, JSON.stringify(raw, null, 2));
  const { ws } = await metricsWorkspace(page, src);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await openWs(page, ws);
  await row(page, src.name).click();
  const d = detail(page);

  // the fields render from the real manifest; the About section carries the read-only rows
  await expect(d.locator('.coll-desc')).toHaveText('Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json');
  await expect(d.getByLabel('Poll every')).toHaveValue('1');
  await expect(d.getByLabel('Poll every')).toHaveAttribute('min', '1'); // the client-side minimum is 1, not 0
  await expect(d.getByLabel('Timeout')).toHaveValue('5');
  // the env values are shared secret/token fields: password type, the stored key never prefilled, the
  // dim placeholder is the only hint (no Copy button, no hint line under the field)
  await expect(d.getByLabel('env FAKE_METRICS_DIR', { exact: true })).toHaveValue('');
  await expect(d.getByLabel('env FAKE_METRICS_DIR', { exact: true })).toHaveAttribute('type', 'password');
  await expect(d.getByLabel('env FAKE_METRICS_DIR', { exact: true })).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  await expect(d.getByLabel('env EXTRA', { exact: true })).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  await expect(d.getByRole('button', { name: 'Copy EXTRA', exact: true })).toHaveCount(0); // the env rows carry no Copy button anymore
  await expect(d.locator('.coll-kv-v').first()).toHaveText('node fake.ts'); // command + args joined
  // Q31 B: one plain connstyle row per need, the label only on the first, the continuation under an empty label
  const about = d.locator('.se-sec', { hasText: 'About' });
  const need1 = about.locator('.se-row', { hasText: 'vpn' });
  const need2 = about.locator('.se-row', { hasText: 'a corporate login' });
  await expect(need1.locator('.se-l')).toHaveText('Needs');
  await expect(need1.locator('.coll-kv-v')).toHaveText('vpn');
  await expect(need2.locator('.se-l')).toHaveText('');
  await expect(need2.locator('.coll-kv-v')).toHaveText('a corporate login');
  await expect(d.locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);

  // the Connections-style rows of the Run settings section: one row per field with thin dividers, the
  // seconds fields carry the in-box unit and their preset chips
  const runSec = d.locator('.se-sec', { hasText: 'Run settings' });
  await expect(runSec.locator('.se-row')).toHaveCount(6); // Label, Poll every, Timeout and the three env keys
  const pollRow = runSec.locator('.se-row[data-field="pollS"]');
  const toRow = runSec.locator('.se-row[data-field="timeoutS"]');
  await expect(pollRow.locator('.inp-num')).toHaveCSS('width', '84px');
  await expect(pollRow.locator('.numwrap .unit')).toHaveText('s');
  await expect(pollRow.locator('.pchip')).toHaveText(['15', '30', '60', '120']);
  await expect(toRow.locator('.pchip')).toHaveText(['30', '60', '120', '300']);
  // the label column fits the env keys together with the reserved dot slot: no key spills into its input
  const envRow = runSec.locator('.se-row[data-field="env:FAKE_METRICS_DIR"]');
  await expect(envRow.locator('.se-l')).toHaveCSS('width', '140px');
  expect(await envRow.locator('.se-l').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  // one chip click sets the field value and lights the matching chip
  await pollRow.locator('.pchip', { hasText: '30' }).click();
  await expect(d.getByLabel('Poll every')).toHaveValue('30');
  await expect(pollRow.locator('.pchip.on')).toHaveText('30');
  // an invalid value: the plain-word rule in the row's second line, no server round trip, SAVE stays off
  const t0 = (await d.getByLabel('Timeout').boundingBox())!.x; // the dot of the edited field must not push this column
  const nm0 = (await row(page, src.name).locator('.md-name').boundingBox())!.x; // nor the sidebar name
  await d.getByLabel('Poll every').fill('0');
  await expect(pollRow.locator('.f-rule.err')).toHaveText('Poll every must be a number of seconds from 1 to 3600.');
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' })).toBeDisabled();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change'); // the invalid value is still an edit
  await expect(pollRow).toHaveClass(/chg/); // the amber dot of the edited number field
  const rb = (await pollRow.locator('.f-rule.err').boundingBox())!, ib = (await pollRow.locator('.inp-num').boundingBox())!;
  expect(rb.y).toBeGreaterThanOrEqual(ib.y + ib.height); // the rule line starts under the input
  const ruleTextY = await pollRow.locator('.f-rule.err').evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().y; });
  expect(ruleTextY).toBeGreaterThanOrEqual(ib.y + ib.height + 5); // it breathes 6px below the input
  expect((await toRow.boundingBox())!.y).toBeGreaterThan(ruleTextY); // and stays above the row's divider
  expect((await d.getByLabel('Timeout').boundingBox())!.x).toBe(t0); // the dot's slot is reserved: no reflow (Q10)
  expect((await row(page, src.name).locator('.md-name').boundingBox())!.x).toBe(nm0);

  // the good save: description, pollS and the env value reach manifest.json on disk
  await d.getByLabel('Poll every').fill('2');
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' })).toBeEnabled();
  // the S1 save line under the counter, and no env note while no env value changed
  await expect(page.locator('#collectors .dlg-saveline')).toHaveText('Saving rewrites manifest.json and keeps the collector approved. Code files are not touched.');
  await expect(page.locator('#collectors .dlg-envnote')).toHaveCount(0);
  await d.getByRole('button', { name: 'Edit', exact: true }).click(); // the description is read-mostly text until Edit
  const desc = d.getByLabel('Description');
  await expect(desc).toHaveValue('Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json');
  await desc.fill('Edited in the dialog');
  await d.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(d.locator('.coll-desc')).toHaveText('Edited in the dialog'); // the read view shows the unsaved edit
  const envX = (await d.getByLabel('env EXTRA', { exact: true }).boundingBox())!.x;
  await d.getByLabel('env EXTRA', { exact: true }).fill('two');
  // the Q8-A amber note next to Save says what the script will read, and the collector stays approved
  await expect(page.locator('#collectors .dlg-envnote')).toHaveText('EXTRA is changing: the script will read the new value. The collector stays approved.');
  await expect(d.locator('.se-row[data-field="description"]')).toHaveClass(/chg/); // the dot of the edited description
  await expect(d.locator('.se-row[data-field="env:EXTRA"]')).toHaveClass(/chg/); // the dot of the edited env row
  expect((await d.getByLabel('env EXTRA', { exact: true }).boundingBox())!.x).toBe(envX); // its slot is reserved too
  await d.getByLabel('env EXTRA2', { exact: true }).fill('three'); // a second env edit must not drop the first one
  await d.getByLabel('env EXTRA2', { exact: true }).fill('one'); // a reverted env key leaves the edit, the other keys stay
  await expect(page.locator('#collectors .dlg-count')).toHaveText('3 unsaved changes'); // Description, Poll every and EXTRA
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  expect(onDisk.description).toBe('Edited in the dialog');
  expect(onDisk.pollS).toBe(2);
  expect(onDisk.env.set.EXTRA).toBe('two');
  expect(onDisk.env.set.EXTRA2).toBe('one'); // the reverted key was not sent
  expect(onDisk.env.set.FAKE_METRICS_DIR).toBe(src.data); // untouched
  const p = await info(page, src.name);
  expect(p.status, p.error).toBe('approved'); // the approval was re-pinned, not lost
  expect(p.approvedHash).toBe(p.hash);
  expect(readdirSync(src.dir).some((f) => f.endsWith('.tmp'))).toBe(false); // atomic: no temp left

  // the hub rescans and keeps polling: a new value reaches the card on the panel
  await src.set([{ id: 'up', label: 'Up', value: 7 }]);
  await expect.poll(() => metricCard(page, src.name).textContent()).toContain('7');
});

test('the display label: the list row, the head and the panel card show it, SAVE edits it and keeps the approval', async ({ page }) => {
  const src = fakeMetricCollector({ label: 'Disk usage' });
  const file = join(src.dir, 'manifest.json');
  const { ws } = await metricsWorkspace(page, src);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await openWs(page, ws);

  // the label replaces the name everywhere; the raw name stays in the tooltips
  const r = row(page, src.name);
  await expect(r.locator('.md-name')).toHaveText('Disk usage');
  await expect(r.locator('.md-sub')).toHaveAttribute('title', `${src.name}\nDeterministic test metric collector: prints FAKE_METRICS_DIR/out.json`);
  await r.click();
  const d = detail(page);
  await expect(d.locator('.coll-name')).toHaveText('Disk usage');
  await expect(d.locator('.coll-name')).toHaveAttribute('title', src.name);
  await expect(d.locator('.sm-cname')).toHaveCount(0); // the Show mode tab is one tab away
  await expect(metricCard(page, src.name).locator('.ms-tag')).toContainText('Disk usage');
  await expect(metricCard(page, src.name).locator('.ms-tag')).toHaveAttribute('title', `${src.name} · fake.ts`);

  // the Label field of Run settings renders the manifest value; an edit rides the same SAVE as the other manifest fields
  const lb = d.getByLabel('Label');
  await expect(lb).toHaveValue('Disk usage');
  await lb.fill('Disk space');
  await expect(d.locator('[data-field="label"]')).toHaveClass(/chg/); // the amber dot of the edited field
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  expect(JSON.parse(readFileSync(file, 'utf8')).label).toBe('Disk space');
  const p = await info(page, src.name);
  expect(p.status, p.error).toBe('approved'); // a label-only edit re-pins the approval, it does not lose it
  expect(p.approvedHash).toBe(p.hash);

  // the new label reaches the panel data (what the Workspace setup Metrics tab shows) and the card
  await expect.poll(async () => (await panelsOf(page, ws)).find((x: any) => x.panelId === 'metrics')?.data?.sources?.find((s: any) => s.name === src.name)?.label).toBe('Disk space');
  await expect(metricCard(page, src.name).locator('.ms-tag')).toContainText('Disk space');

  // an empty label removes the field: the UI shows the name again
  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).getByLabel('Label').fill('');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  expect('label' in JSON.parse(readFileSync(file, 'utf8'))).toBe(false);
  await openWs(page, ws);
  await expect(row(page, src.name).locator('.md-name')).toHaveText(src.name);
  await expect(metricCard(page, src.name).locator('.ms-tag')).toContainText(src.name);
});

test('Escape and Cancel on a dirty dialog ask once; Discard closes and saves nothing', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).locator('[role=switch]').click();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  const foot = page.locator('#collectors .dlg-foot');
  // Cancel holds a dirty dialog too: the guard bar names the edited field, the body dims under it
  await foot.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#collectors')).toBeVisible();
  await expect(page.locator('#collectors .dlg-dirty-t')).toHaveText('Unsaved changes in Enabled in this workspace.');
  await expect(page.locator('#collectors .dlg-dirty-n')).toContainText('1 change will be lost if you close now');
  await expect(page.locator('#collectors .dlg-dim')).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Discard' })).toHaveClass(/warn/); // the red outline
  await foot.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.locator('#collectors .dlg-dim')).toHaveCount(0); // back to the normal footer, the overlay is gone
  await page.keyboard.press('Escape');
  await expect(page.locator('#collectors')).toBeVisible(); // held open
  await expect(page.locator('#collectors .dlg-dirty-t')).toHaveText('Unsaved changes in Enabled in this workspace.');
  await expect(page.locator('#collectors .dlg-dirty-n')).toContainText('1 change will be lost if you close now');
  await foot.getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]); // nothing was saved
  await openWs(page, ws);
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
});

test('the empty state: numbered steps, the copyable prompt chip, the folder footnote, a Close-only footer (Q5)', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openGlobal(page);
  await page.route('**/api/metric-collectors', (r) => r.fulfill({ json: { metricCollectors: [], proposals: [], sourcesDir: COLLECTOR_SOURCES_DIR } }));
  await page.evaluate(() => (window as any).loadMetricCollectors());
  const box = page.locator('#collectors .empty-state');
  await expect(box).toBeVisible();
  await expect(box.locator('.es-title')).toHaveText('No metric collectors yet');
  await expect(box).toContainText('A collector is a small script that Jarvis runs on a timer. Its values appear in the Metrics panel.');
  const steps = box.locator('.es-steps li');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText('Ask Jarvis in the chat');
  await expect(steps.nth(1)).toContainText('Jarvis writes the collector files');
  await expect(steps.nth(2)).toContainText('Review the code here and approve');
  await expect(box.locator('.es-chip')).toContainText('Create a metric collector for the top 5 processes by memory via ps, with a verdict (ok, hold, bad) and a reason metric, a small always-on set, explicit warn and bad thresholds, null for missing tools, read-only, one scrape per poll');
  await expect(box.locator('.es-path-t')).toHaveText(COLLECTOR_SOURCES_DIR);
  // the empty state keeps a Close-only footer: no Cancel, no Save (Q10)
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Close' })).toBeVisible();
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save & Close' })).toHaveCount(0);
  // the prompt chip and the folder footnote each carry a Copy button that copies their text
  await box.getByRole('button', { name: 'Copy the prompt' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Create a metric collector for the top 5 processes by memory via ps, with a verdict (ok, hold, bad) and a reason metric, a small always-on set, explicit warn and bad thresholds, null for missing tools, read-only, one scrape per poll');
  await box.getByRole('button', { name: 'Copy the folder path' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(COLLECTOR_SOURCES_DIR);
});

// Q30 C: the foot click opens the in-dialog prompt builder: the pinned draft row, the five type chips,
// the Target / Details / Poll every fields that compose the read-only preview, and the action pair:
// Copy as the fallback and Send to chat (the primary, rightmost, the row right-aligned), which posts
// the composed prompt to the arbiter of the workspace.
test('the New collector builder: fields compose the preview, Send posts to the chat, Copy stays (Q30 C)', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const src = fakeMetricCollector();
  await src.approve(page);
  const name = uniq('bld');
  const ws = await createWs(page, name);
  await open(page, name);
  await page.evaluate(() => (window as any).openMetricCollectors());
  await expect(row(page, src.name)).toBeVisible();
  const foot = page.locator('#collectors .coll-foot');
  const btn = foot.getByRole('button', { name: 'New collector' });
  await expect(btn).toBeVisible(); // always in reach, also with collectors present
  // the foot is pinned under the scrolling list, never scrolled away
  await expect.poll(async () => {
    const r = await row(page, src.name).boundingBox(), f = await foot.boundingBox();
    return r && f ? f.y - r.y : NaN;
  }).toBeGreaterThan(0);
  await btn.click();
  // the pinned draft row sits above every group, selected; the pane is the builder
  const draft = page.locator('#collectors .md-list .md-row', { hasText: 'New collector' }).first();
  await expect(draft).toHaveClass(/sel/);
  await expect(draft.locator('.chip')).toHaveText('draft');
  const d = detail(page);
  await expect(d.locator('.coll-name')).toHaveText('New collector');
  await expect(d.locator('.coll-lastpoll')).toHaveText('prompt builder'); // the head strip
  // the five type chips, the first active; the fields carry the starter values, the preview the composition
  const chips = d.locator('.bld-chips .bld-type');
  await expect(chips).toHaveCount(5);
  await expect(chips.first()).toHaveClass(/on/);
  // the word labels size to content (the shared preset chip's fixed width would paint them over a
  // neighbor): every label fits its chip and no two chips overlap
  const rects = await chips.evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, fits: e.scrollWidth <= e.clientWidth };
  }));
  for (const r of rects) expect(r.fits).toBe(true);
  for (let i = 1; i < rects.length; i++) {
    if (Math.abs(rects[i].top - rects[i - 1].top) < 1) expect(rects[i].left).toBeGreaterThanOrEqual(rects[i - 1].right);
    else expect(rects[i].top).toBeGreaterThan(rects[i - 1].top); // wrapped to the next row, below the last
  }
  const preview = d.locator('.bld-prev');
  await expect(preview).toContainText('Create a metric collector for top 5 processes by memory via ps');
  await expect(preview).toContainText('poll every 60 s');
  // a type switch loads that type's starter target and details into the fields and the preview
  await chips.nth(3).click(); // API endpoint
  await expect(d.getByLabel('Target')).toHaveValue(/HTTP endpoint/);
  await expect(preview).toContainText('HTTP endpoint');
  // the fields compose the preview live, read-only; an edit shows at once
  await d.getByLabel('Target').fill('the EU cluster queue depth');
  await expect(preview).toContainText('the EU cluster queue depth');
  // the poll presets compose too
  await d.locator('.se-row', { hasText: 'Poll every' }).locator('.pchip', { hasText: '30' }).click();
  await expect(preview).toContainText('poll every 30 s');
  // the action pair: Copy left, the primary Send rightmost, the row right-aligned, and 10px of air
  // between the preview's bottom edge and the row (the .rd-acts base carries no margin of its own)
  const acts = d.locator('.bld-acts');
  await expect(acts.locator('button').first()).toHaveText('Copy');
  const prevBox = (await preview.boundingBox())!, actsBox = (await acts.boundingBox())!;
  expect(actsBox.y - (prevBox.y + prevBox.height)).toBeGreaterThanOrEqual(10);
  expect(actsBox.y - (prevBox.y + prevBox.height)).toBeLessThanOrEqual(12);
  const sendBox = await d.getByRole('button', { name: 'Send to chat' }).boundingBox();
  expect(sendBox!.x + sendBox!.width).toBeCloseTo(actsBox.x + actsBox.width, 0);
  // Copy stays as the clipboard fallback
  await d.getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Create a metric collector for the EU cluster queue depth');
  // an empty field keeps Send off; the preview names the gap instead of drifting from the fields
  await d.getByLabel('Target').fill('');
  await expect(d.getByRole('button', { name: 'Send to chat' })).toBeDisabled();
  await d.getByLabel('Target').fill('the EU cluster queue depth');
  await expect(d.getByRole('button', { name: 'Send to chat' })).toBeEnabled();
  // Send posts the composed prompt to the arbiter chat of the active workspace
  await d.getByRole('button', { name: 'Send to chat' }).click();
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'user' && e.text.includes('Create a metric collector for the EU cluster queue depth'))).toBe(true);
  // closing the dialog drops the draft: a reopen shows the plain list again
  await page.locator('#collectors .dlg-x').click();
  await page.evaluate(() => (window as any).openMetricCollectors());
  await expect(page.locator('#collectors .md-list .md-row', { hasText: 'New collector' })).toHaveCount(0);
});

test('sidebar names with a long shared prefix truncate in the middle, the tooltip keeps the full name (Q6)', async ({ page }) => {
  const pfx = 'qwen-preemptible-pool-verifier-source'; // 38 chars: two 40-cap names that differ only at the tail
  const a = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, `${pfx}-a`);
  const b = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, `${pfx}-b`);
  await a.approve(page);
  await b.approve(page);
  await openGlobal(page);
  // the 40-char name cap meets a 400px list column: Rajdhani fits even the longest name, so the test
  // widens the glyphs the way a fallback font would, and the row has more name than room
  await page.addStyleTag({ content: '.md-name { letter-spacing: 2.5px; }' });
  await row(page, b.name).click(); // any rebuild runs the fit pass on the now-wider names
  await expect(row(page, a.name)).toBeVisible();
  await expect(row(page, b.name)).toBeVisible();
  for (const name of [a.name, b.name]) {
    const t = await row(page, name).locator('.md-name').evaluate((e) => ({ text: e.textContent ?? '', full: (e as HTMLElement).title }));
    expect(t.full).toBe(name); // the tooltip carries the full name
    expect(t.text).not.toBe(name); // the long name does not fit the row
    expect(t.text).toContain('…'); // so it truncates in the middle
    expect(t.text.startsWith(pfx.slice(0, 10))).toBe(true); // the start stays visible
    expect(t.text.endsWith(name.slice(-10))).toBe(true); // and so does the end
  }
});

// ---- the dependents guard: the pipelines whose pool_autoscale ticks on a collector ----
// One spec of the workspace catalog that names `collector` in its pool_autoscale.metrics; its actionRow is the `pool` row the collector prints.
const depSpec = (ws: string, n: string, collector: string) => {
  const cat = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(cat, { recursive: true });
  writeFileSync(join(cat, `${n}.yaml`), `pipeline: ${n}\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: {metrics: [{name: ${collector}, actionRow: pool}], every: 60, min: 1, max: 3}\nstart: a\nsteps:\n  a:\n    prompt: do a\n    on: {verified: done}\n`);
};

test('the collector card: a cyan counter chip and a names line while pipelines tick on it, none without', async ({ page }) => {
  const src = fakeMetricCollector();
  await src.approve(page);
  src.set([{ id: 'pool', label: 'Pool', value: 'grow' }]);
  const name = uniq('depcard');
  const ws = await createWs(page, name);
  depSpec(ws, 'eval', src.name);
  depSpec(ws, 'eval-2', src.name);
  await open(page, name);
  await openWs(page, ws);
  await row(page, src.name).click();
  const chipEl = detail(page).locator('.coll-head .chip.dep');
  await expect(chipEl).toHaveText('2 pipelines'); // A2: the counter chip next to the name
  await expect(chipEl).toHaveAttribute('title', 'eval-2, eval');
  await expect(chipEl).toHaveCSS('color', 'rgb(79, 216, 255)'); // var(--cyan)
  await expect(detail(page).locator('.coll-deps')).toHaveText('pipelines: eval-2, eval'); // A3: the names at rest
  // the line sits under the head and above the tabs
  const head = await detail(page).locator('.coll-head').boundingBox(), line = await detail(page).locator('.coll-deps').boundingBox(), tabs = await detail(page).locator('.dtabs').boundingBox();
  expect(line!.y).toBeGreaterThan(head!.y + head!.height - 1);
  expect(tabs!.y).toBeGreaterThan(line!.y + line!.height - 1);
  // a collector no pipeline names looks exactly like before: no chip, no line
  const other = fakeMetricCollector();
  await other.approve(page);
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await row(page, other.name).click();
  await expect(detail(page).locator('.coll-head .chip.dep')).toHaveCount(0);
  await expect(detail(page).locator('.coll-deps')).toHaveCount(0);
  await expect(detail(page).locator('.coll-head .coll-name')).toHaveText(other.name);
});

test('the approval card: an amber block names the pipelines above the buttons, none without dependents', async ({ page }) => {
  const name = uniq('apdep');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  const plain = fakeMetricCollector({}, tmp('drafts'));
  depSpec(ws, 'eval', draft.name);
  depSpec(ws, 'eval-2', draft.name);
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'ok' });
  const card = page.locator(`#asks [data-metric-collector="${draft.name}"]`);
  await expect(card).toBeVisible();
  const warn = card.locator('.warnbar');
  await expect(warn).toHaveText('Changing this collector affects 2 pipelines: eval-2, eval');
  await expect(warn).toHaveCSS('background-color', 'rgb(51, 41, 15)'); // var(--warn-bg)
  await expect(warn).toHaveCSS('border-left-color', 'rgb(240, 180, 90)'); // var(--warn), the amber left bar
  // the block sits between the file contents and the reason input, above the buttons
  const files = await card.locator('pre').last().boundingBox(), wb = await warn.boundingBox(), reason = await card.locator('input').first().boundingBox();
  expect(wb!.y).toBeGreaterThan(files!.y + files!.height - 1);
  expect(reason!.y).toBeGreaterThan(wb!.y + wb!.height - 1);
  // the dialog proposal pane shows the same block above its own buttons
  await openGlobal(page);
  const r = await propRow(page, draft.name);
  await r.click();
  await expect(detail(page).locator('.warnbar')).toHaveText('Changing this collector affects 2 pipelines: eval-2, eval');
  const acts = detail(page).locator('.rd-acts');
  expect((await detail(page).locator('.warnbar').boundingBox())!.y).toBeLessThan((await acts.boundingBox())!.y);
  // a proposal nothing depends on shows no block anywhere
  await callTool(page, ws, 'propose_metric_collector', { name: plain.name, dir: plain.dir, report: 'ok' });
  const card2 = page.locator(`#asks [data-metric-collector="${plain.name}"]`);
  await expect(card2.locator('.warnbar')).toHaveCount(0);
  const r2 = await propRow(page, plain.name);
  await r2.click();
  await expect(detail(page).locator('.warnbar')).toHaveCount(0);
});
