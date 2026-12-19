// The Metric collectors dialog as a master-detail, in the global scope (gear menu) and the workspace scope (tab menu):
// list rows with state chips, the sublists per C9 and C10, the detail pane with facts and the code viewer, the failure
// box of a failed collector, the show mode segments (C12), the dirty guard and the proposals. Mirrors
// e2e/runners/runners-dialog.spec.ts.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, tmp, uniq, patch, events, callTool, fakeMetricCollector, metricsCleanup, metricsWorkspace, metricCard, COLLECTOR_SOURCES_DIR, type Page } from '../helpers.ts';

test.afterEach(({ page }) => metricsCleanup(page));

const row = (page: Page, name: string) => page.locator(`#collectors .md-list .md-row[data-name="${name}"]`);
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

test('global scope: the list rows, the detail facts and code tabs, Approve of a not-approved folder with a note', async ({ page }) => {
  const src = fakeMetricCollector({ description: 'Deterministic test metric collector' });
  let slowFiles = true; // hold the files back, so the disabled state of Approve is observable
  await page.route('**/api/metric-collectors/files*', async (r) => { if (slowFiles) await new Promise((res) => setTimeout(res, 600)); await r.continue(); });
  await openGlobal(page);
  await expect(page.locator('#collectors')).toHaveClass('dlg wide');
  const r = row(page, src.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await expect(r.locator('.md-sub')).toContainText('Deterministic test metric collector');
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(ap).toBeVisible();
  await expect(ap).toBeDisabled(); // the files load with the row, Approve waits for them
  for (const f of ['Metrics', 'Approved', 'Approval hash', 'Command']) await expect(detail(page).locator('.fact-l', { hasText: f })).toBeVisible();
  await expect(detail(page).getByLabel('Poll every')).toBeVisible(); // the manifest fields are inputs now, not facts
  await expect(detail(page).getByLabel('Timeout')).toBeVisible();
  await expect(detail(page).getByRole('tab', { name: 'Settings' })).toBeVisible();
  await expect(detail(page).getByRole('tab', { name: 'Show mode' })).toBeVisible();
  slowFiles = false;
  await expect(ap).toBeEnabled(); // the files load with the row
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${src.name}`);
  await expect(r.locator('.chip')).toHaveText('Approved');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // no second dialog anywhere
  await expect.poll(async () => (await info(page, src.name))?.status).toBe('approved');
});

test('a proposal shows in the dialog, Approve installs it and the arbiter is told', async ({ page }) => {
  const name = uniq('prop');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'metric-collector-check OK' });
  await openGlobal(page);
  const r = row(page, draft.name);
  await expect(r.locator('.chip')).toHaveText('Not approved');
  await r.click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible(); // the files must be on screen before Approve works
  await expect(ap).toBeEnabled();
  await ap.click();
  await expect(page.locator('#note')).toHaveText(`Approved ${draft.name}`);
  await expect.poll(async () => (await info(page, draft.name))?.status).toBe('approved');
  await expect.poll(() => decided(ws, `[metric collectors] The user approved metric collector ${draft.name}`)).toBe(true);
  await expect(row(page, draft.name).locator('.chip')).toHaveText('Approved');
});

test('Reject sends the reason to the arbiter and installs nothing', async ({ page }) => {
  const name = uniq('rej');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeMetricCollector({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'ok' });
  await openGlobal(page);
  const r = row(page, draft.name);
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
  await expect(row(page, draft.name)).toHaveCount(0); // the proposal is gone from the list
  await expect.poll(() => decided(ws, `rejected metric collector ${draft.name}`) && decided(ws, 'polls too often')).toBe(true);
  expect(await info(page, draft.name)).toBeUndefined();
});

test('workspace scope: the Enabled switch, the Not running here sublist and the save', async ({ page }) => {
  const name = uniq('wsdlg');
  const [a, b] = [fakeMetricCollector(), fakeMetricCollector()], c = fakeMetricCollector();
  await a.approve(page); await b.approve(page);
  const ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [a.name, b.name] })).ok()).toBe(true); // only these two run here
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
  await expect(page.locator('#collectors .dlg-foot .dlg-count')).toHaveText('1 unsaved change');
  await rowAbove(page, a.name, 'Not running here'); // still in the upper list
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible(); // the save closes the dialog
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([b.name]);
  await openWs(page, ws);
  await rowBelow(page, a.name, 'Not running here'); // C9: it moves after the save
});

test('a failed collector: grey row and chip under "Not running here", the failure box in the detail pane', async ({ page }) => {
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
  await rowBelow(page, src.name, 'Not running here');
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

test('Disabled everywhere: the global switch stores the flag, the workspace keeps its own value (C10)', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src); // approved, and its workspace enables it
  await openGlobal(page);
  await row(page, src.name).click();
  const sw = detail(page).locator('[role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'false'); // off: each workspace decides
  await expect(detail(page).locator('.sw-hint')).toHaveText('Off: each workspace decides with its own Enabled setting.');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible(); // the save closes the dialog
  await expect.poll(async () => (await info(page, src.name))?.globalEnabled).toBe(false);
  await openGlobal(page);
  await expect(row(page, src.name).locator('.md-sub')).toHaveText(/^Disabled everywhere/);
  await rowBelow(page, src.name, 'Disabled everywhere');

  // the workspace that enables it keeps its list and shows the row as not running here, the switch is held (C10)
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]);
  await openWs(page, ws);
  await rowBelow(page, src.name, 'Not running here');
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toBeDisabled();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true'); // the stored value is kept
  await expect(detail(page).locator('.sw-hint')).toHaveText('Disabled everywhere. Turn it off in Metric collectors (gear menu) to use this setting.');
  await page.locator('#collectors .dlg-x').click();

  // back on: the workspace value takes effect again
  await openGlobal(page);
  await row(page, src.name).click();
  await detail(page).locator('[role=switch]').click();
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  await expect.poll(async () => (await info(page, src.name))?.globalEnabled).toBe(true);
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]); // untouched all along
});

test('the show mode: Always shown saves through the footer and beats the hidden override of metrics-ui.json (C12)', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws, wsName } = await metricsWorkspace(page, src);
  await src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'hid', label: 'Hid', value: 2, default: false }]);
  await expect(page.locator('.ms .mt', { hasText: 'Up' })).toBeVisible();
  const ui = await (await page.request.get(`/api/metric-collectors/ui?ws=${ws}`)).json();
  expect((await patch(page, '/api/metric-collectors/ui', { ws, ui: { ...ui, over: { ...ui.over, [`${src.name}/up`]: false } } })).ok()).toBe(true); // hidden in metrics-ui.json
  await open(page, wsName); // reload the panel with the hidden override
  await expect(page.locator('.ms')).toBeVisible();
  await expect(page.locator('.ms .mt', { hasText: 'Up' })).toHaveCount(0);
  await expect(page.locator('.ms .mt', { hasText: 'Hid' })).toHaveCount(0); // off by default

  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).getByRole('tab', { name: 'Show mode' }).click();
  const upRow = detail(page).locator('.sm-row', { hasText: 'Up' });
  await expect(upRow).toBeVisible();
  await expect(upRow.getByRole('radio', { name: 'Default', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(upRow.getByRole('radio', { name: 'Default', exact: true })).toHaveAttribute('title', 'Follows the collector: on');
  await expect(detail(page).locator('.sm-row', { hasText: 'Hid' }).getByRole('radio', { name: 'Default', exact: true })).toHaveAttribute('title', 'Follows the collector: off');
  await upRow.getByRole('radio', { name: 'Always shown' }).click();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  const metrics = await (await page.request.get(`/api/metric-collectors/metrics?name=${src.name}`)).json();
  expect(metrics.find((m: any) => m.id === 'up')?.showMode).toBe('always');
  await expect(page.locator('.ms .mt', { hasText: 'Up' })).toBeVisible(); // always wins over the hidden override
});

test('the manifest config fields render from manifest.json; SAVE writes the file, re-pins the approval, polling continues', async ({ page }) => {
  const src = fakeMetricCollector();
  const file = join(src.dir, 'manifest.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.needs = ['vpn']; // a read-only field of the detail pane
  raw.env.set.EXTRA = 'one'; // env.set keys the fake script ignores, so the edits cannot break its polling
  raw.env.set.EXTRA2 = 'one';
  writeFileSync(file, JSON.stringify(raw, null, 2));
  const { ws } = await metricsWorkspace(page, src);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await openWs(page, ws);
  await row(page, src.name).click();
  const d = detail(page);

  // the fields render from the real manifest; the read-only facts sit under them
  const desc = d.getByLabel('Description');
  await expect(desc).toHaveValue('Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json');
  await expect(d.getByLabel('Poll every')).toHaveValue('1');
  await expect(d.getByLabel('Timeout')).toHaveValue('5');
  await expect(d.getByLabel('env FAKE_METRICS_DIR', { exact: true })).toHaveValue(src.data);
  await expect(d.getByLabel('env EXTRA', { exact: true })).toHaveValue('one');
  await expect(d.locator('.fact-v', { hasText: 'node fake.ts' })).toBeVisible(); // command + args joined
  await expect(d.locator('.fact-l', { hasText: 'Needs' })).toBeVisible();
  await expect(d.locator('.fact-v', { hasText: 'vpn' })).toBeVisible();

  // a value the server refuses shows inline, the dialog stays open and keeps the edits
  await d.getByLabel('Poll every').fill('0');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
  await expect(d.locator('.cfg-err')).toContainText('pollS is 0. Allowed: a number of seconds from');
  await expect(page.locator('#collectors')).toBeVisible();

  // the good save: description, pollS and the env value reach manifest.json on disk
  await d.getByLabel('Poll every').fill('2');
  await desc.fill('Edited in the dialog');
  await d.getByLabel('env EXTRA', { exact: true }).fill('two');
  await d.getByLabel('env EXTRA2', { exact: true }).fill('three'); // a second env edit must not drop the first one
  await d.getByLabel('env EXTRA2', { exact: true }).fill('one'); // a reverted env key leaves the edit, the other keys stay
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Save' }).click();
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

test('Escape on a dirty dialog asks once; Discard closes and saves nothing', async ({ page }) => {
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  await openWs(page, ws);
  await row(page, src.name).click();
  await detail(page).locator('[role=switch]').click();
  await expect(page.locator('#collectors .dlg-count')).toHaveText('1 unsaved change');
  await page.keyboard.press('Escape');
  await expect(page.locator('#collectors')).toBeVisible(); // held open
  await expect(page.locator('#collectors .dlg-dirty-t')).toHaveText('Unsaved changes.');
  await expect(page.locator('#collectors .dlg-dirty-n')).toContainText('1 change will be lost if you close now');
  await page.locator('#collectors .dlg-foot').getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  expect((await wsSummary(page, ws)).metricCollectors).toEqual([src.name]); // nothing was saved
  await openWs(page, ws);
  await row(page, src.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
});

test('the empty state: no collectors yet, the folder, and Ask Jarvis fills the composer', async ({ page }) => {
  await openGlobal(page);
  await page.route('**/api/metric-collectors', (r) => r.fulfill({ json: { metricCollectors: [], proposals: [], sourcesDir: COLLECTOR_SOURCES_DIR } }));
  await page.evaluate(() => (window as any).loadMetricCollectors());
  const box = page.locator('#collectors .empty-state');
  await expect(box).toBeVisible();
  await expect(box.locator('.es-title')).toHaveText('No metric collectors yet');
  await expect(box).toContainText('A collector is a small script that Jarvis runs on a timer. Its values appear in the Metrics panel.');
  await expect(box).toContainText('Ask Jarvis in the chat:');
  await expect(box).toContainText('"Create a metric collector for the disk usage of this machine"');
  await expect(box).toContainText('Jarvis writes the collector into this folder:');
  await expect(box.locator('.es-path')).toHaveText(COLLECTOR_SOURCES_DIR);
  await expect(box).toContainText('Open it here, read the code, click Approve.');
  await box.getByRole('button', { name: 'Ask Jarvis to create one' }).click();
  await expect(page.locator('#collectors')).not.toBeVisible();
  await expect(page.locator('#dinput')).toHaveValue('Create a metric collector for the disk usage of this machine and show it in the Metrics panel.');
  await expect(page.locator('#dinput')).toBeFocused();
});
