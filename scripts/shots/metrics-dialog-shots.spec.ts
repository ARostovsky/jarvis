// Screenshots of every visual state of the Metric collectors dialog (and the Metrics panel around it)
// for a human to look at before the dialog's UX refactor. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:metrics-dialog
//   or scripts/shots/metrics-dialog-shots.sh, which also pins the run to two idle cores (nice -n 5 taskset)
//   and prints the state -> png mapping (the spec writes manifest.json into SHOTS_DIR).
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run
// unless every png exists and is non-trivially sized.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, uniq, tmp, callTool, fakeMetricCollector, metricsCleanup, metricsWorkspace, metricCard, metricsBlock, metricsUiOn, COLLECTOR_SOURCES_DIR, DATA, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:metrics-dialog');
// The whole file shares one server, so its tests run one after another and every test cleans up its
// collectors and workspaces (the shared-server pattern of scripts/shots/states-shots.spec.ts).
test.describe.configure({ mode: 'serial' });

const madeWs: string[] = [];
test.afterEach(async ({ page }) => {
  await metricsCleanup(page);
  for (const ws of madeWs.splice(0)) await post(page, '/api/workspaces/archive', { ws });
});

// The copyable prompt of the empty state: NEW_COLLECTOR_PROMPT of public/js/metric-collectors.js
// (the New collector builder composes its own prompt from its fields, on the same clause tail).
const PROMPT = 'Create a metric collector for the top 5 processes by memory via ps, with a verdict (ok, hold, bad) and a reason metric, a small always-on set, explicit warn and bad thresholds, null for missing tools, read-only, one scrape per poll';
const dlg = (page: Page) => page.locator('#collectors');
const row = (page: Page, name: string) => dlg(page).locator(`.md-list .md-row[data-name="${name}"]`);
// A proposal row keys on name and hash, so an update proposal can sit next to the installed row of the
// same name: the draft's row is matched by prefix (propRows of e2e/metric-collectors/collectors-dialog.spec.ts).
const propRow = (page: Page, name: string) => dlg(page).locator(`.md-list .md-row[data-name^="${name}:"]`).first();
const cap = (page: Page, text: string) => dlg(page).locator('.md-list .md-cap', { hasText: text });
const detail = (page: Page) => dlg(page).locator('.md-detail');
const foot = (page: Page) => dlg(page).locator('.dlg-foot');
const shoot = (page: Page, name: string) => dlg(page).screenshot({ path: join(dir!, `${name}.png`) });
const openGlobal = async (page: Page) => {
  const name = uniq('shotdlg'), ws = await createWs(page, name, { notes: tmp('notes') });
  madeWs.push(ws);
  await open(page, name); // the page must be on a workspace: the event stream is what makes the app live
  await page.evaluate(() => (window as any).openMetricCollectors());
  return { name, ws };
};
const openWs = async (page: Page, ws: string) => {
  await page.evaluate(async (id) => {
    const W = window as any;
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    W.openMetricCollectors(w);
  }, ws);
};
// The dialog rebuilds its list on every data change, which briefly detaches the rows: position checks
// poll until both boxes exist and keep their distance (the helper of e2e/metric-collectors/collectors-dialog.spec.ts).
const rowBelow = (page: Page, name: string, capText: string) => expect.poll(async () => {
  const r = await row(page, name).boundingBox(), c = await cap(page, capText).boundingBox();
  return r && c ? r.y - c.y : NaN;
}).toBeGreaterThan(0);
// The dialog caches GET /api/metric-collectors/metrics for 30 s, and that endpoint answers from the
// hub's first good poll of the collector: wait for the panel card before opening the dialog, or the
// cache holds an empty list for half a minute (empty facts, an empty Show mode tab).
const cardUp = (page: Page, src: { name: string }, label: string) => expect(metricCard(page, src.name).locator('.mt', { hasText: label })).toBeVisible({ timeout: 15_000 });

// ---- the Metrics panel around the dialog ----
// panel-stub: no collector anywhere, so the panel shows its "No collectors yet." stub (Q5).
// panel-cards: one collector with values, a warning metric, a sparkline, a hidden metric (the "1 hidden" link).
// panel-failed: the collector's card is gone, the header carries the "1 failed" chip that opens the dialog, the body names the error.
test('Metrics panel: the stub of no collectors, cards with values, a failed collector', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const name = uniq('shotpn'), plain = await createWs(page, name);
  madeWs.push(plain);
  await metricsUiOn(page, plain); // the panel switch is off by default: on, so the stub is the state under test, not a hidden panel
  await open(page, name);
  await expect(metricCard(page, 'x')).toHaveCount(0);
  // the feature is on and no collector exists: the panel is published with an empty list and shows the stub
  const stub = metricsBlock(page).locator('.ms-empty');
  await expect(stub).toBeVisible({ timeout: 15_000 });
  await expect(stub).toContainText('No collectors yet.');
  await expect(stub.getByRole('button', { name: 'Open collectors dialog' })).toBeVisible();
  await metricsBlock(page).screenshot({ path: join(dir!, 'panel-stub.png') });

  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  src.set([
    { id: 'disk', label: 'Disk used', value: 82, unit: '%' },
    { id: 'lat', label: 'P95 latency', value: 340, state: 'warn' },
    { id: 'hid', label: 'Hidden helper', value: 1, default: false },
  ]);
  const card = metricCard(page, src.name);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.mt')).toHaveCount(2, { timeout: 15_000 }); // the default:false metric starts hidden
  await expect(card.locator('.mt', { hasText: 'Disk used' })).toContainText('%');
  await expect(card.locator('.sp svg').first()).toHaveCount(1, { timeout: 15_000 });
  // the warn tint carries its own padding past the text on both sides: the row reads as a highlighted band
  const wrow = card.locator('.mt.lv-warn', { hasText: 'P95 latency' });
  await expect(wrow).toBeVisible();
  const wr = (await wrow.boundingBox())!, lb = (await wrow.locator('.lb').boundingBox())!, vl = (await wrow.locator('.vl').boundingBox())!;
  expect(lb!.x - wr.x).toBeGreaterThanOrEqual(8);
  expect(wr.x + wr.width - (vl!.x + vl!.width)).toBeGreaterThanOrEqual(8);
  await expect(metricsBlock(page).locator('.ms-hide')).toHaveCount(0); // the hidden-count link is gone in the combined tree: the Panel metrics tab owns visibility
  await metricsBlock(page).screenshot({ path: join(dir!, 'panel-cards.png') });

  await src.mode('exit');
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  await expect(metricsBlock(page).locator('.pn-sum-w .chip.crit')).toHaveText('1 failed');
  await expect(metricsBlock(page).locator('.ms-fail')).toContainText('Last poll failed: fake metric collector: backend refused the request');
  await metricsBlock(page).screenshot({ path: join(dir!, 'panel-failed.png') });
});

// dialog-empty: no collectors and no proposals: the numbered steps, the copyable prompt chip, the folder
// footnote and the Close-only footer (Q5).
test('the empty state of the dialog', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.route('**/api/metric-collectors', (r) => r.fulfill({ json: { metricCollectors: [], proposals: [], sourcesDir: COLLECTOR_SOURCES_DIR } }));
  await openGlobal(page);
  await page.evaluate(() => (window as any).loadMetricCollectors());
  const box = dlg(page).locator('.empty-state');
  await expect(box).toBeVisible();
  await expect(box.locator('.es-title')).toHaveText('No metric collectors yet');
  await expect(box).toContainText('A collector is a small script that Jarvis runs on a timer. Its values appear in the Metrics panel.');
  const steps = box.locator('.es-steps li');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText('Ask Jarvis in the chat');
  await expect(steps.nth(1)).toContainText('Jarvis writes the collector files');
  await expect(steps.nth(2)).toContainText('Review the code here and approve');
  await expect(box.locator('.es-chip')).toContainText(PROMPT);
  await expect(box.locator('.es-path-t')).toHaveText(COLLECTOR_SOURCES_DIR);
  await expect(foot(page).getByRole('button', { name: 'Close' })).toBeVisible(); // the empty state keeps a Close-only footer
  await expect(foot(page).getByRole('button', { name: 'Save & Close' })).toHaveCount(0);
  await shoot(page, 'dialog-empty');
});

// The global scope (gear menu): a not-approved collector while its files load (Approve off, "Loading
// files…") and once they are shown (Approve ready, the code viewer with its warning), a proposal with
// the Approve/Reject row and the reason input, the detail of an approved collector (the edit form with
// its facts), a long name with a long description, and a collector with a display label.
test('global scope: not-approved, a proposal, an approved detail, long content', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const a = fakeMetricCollector({ needs: ['read-only Grafana login to the EU cluster', 'VPN access'] });
  await a.approve(page);
  const b = fakeMetricCollector();
  const lbl = fakeMetricCollector({ label: 'Disk usage' });
  await lbl.approve(page);
  const LONG_DESC = 'A deliberately long description that wraps inside the detail pane of the Metric collectors dialog and shows how the layout handles long text values';
  const long = fakeMetricCollector({ description: LONG_DESC }, COLLECTOR_SOURCES_DIR, 'long-named-test-collector-with-labels');
  await long.approve(page);
  const draft = fakeMetricCollector({}, tmp('drafts'));

  let slowFiles = true; // hold the files back, so the disabled state of Approve is observable
  await page.route('**/api/metric-collectors/files*', async (r) => { if (slowFiles) await new Promise((res) => setTimeout(res, 2000)); await r.continue(); });
  const { ws } = await openGlobal(page);
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('All workspaces');

  await row(page, b.name).click();
  const ap = detail(page).getByRole('button', { name: 'Approve' });
  await expect(ap).toBeDisabled(); // Approve is enabled only once the files were shown
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Loading files…'); // the reason next to the button (Q4)
  await expect(detail(page).locator('.dtabs')).toHaveCount(0); // the review flip: no tab row
  await expect(detail(page).locator('.code-empty')).toHaveText('Loading files…');
  await shoot(page, 'dialog-files-loading');
  slowFiles = false;
  // the opened-files rule: one file shows with the load, the other one waits for its click (Q4)
  await expect(detail(page).locator('.code .code-tab', { hasText: 'manifest.json' })).toBeVisible();
  await expect(ap).toBeDisabled();
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Both files opened (1 of 2)');
  await expect(detail(page).locator('.code-tab.seen')).toHaveCount(1); // the green viewed dot of the shown file
  await expect(detail(page).locator('.code-wrap')).toHaveAttribute('aria-pressed', 'true'); // Wrap is on by default
  // the Wrap button keeps clear of the bar's borders, with the bar's own side inset
  const bar = (await detail(page).locator('.code-tabs').boundingBox())!, wrb = (await detail(page).locator('.code-wrap').boundingBox())!;
  expect(wrb!.y - bar.y).toBeGreaterThanOrEqual(4);
  expect(bar.y + bar.height - (wrb!.y + wrb!.height)).toBeGreaterThanOrEqual(4);
  expect(bar.x + bar.width - (wrb!.x + wrb!.width)).toBeLessThanOrEqual(16);
  // the code starts clear of the gutter's border, not flush against it
  const g = detail(page).locator('.code-pre');
  const gutter = (await g.locator('.code-nums').boundingBox())!;
  const textX = await g.locator('.code-text').evaluate((e: HTMLElement) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return r.getBoundingClientRect().left;
  });
  expect(textX - (gutter.x + gutter.width)).toBeGreaterThanOrEqual(8);
  await detail(page).locator('.code-tab[aria-selected="false"]').first().click();
  await expect(detail(page).locator('.code-tab.seen')).toHaveCount(2);
  await expect(detail(page).locator('.rd-apwhy')).toHaveText('Both files opened');
  await expect(ap).toBeEnabled();
  await expect(detail(page).locator('.code-warn')).toHaveText('Read both files before you approve');
  await expect(detail(page).getByPlaceholder('Reason (optional)')).toHaveCount(0); // not a proposal: no reason input
  await shoot(page, 'dialog-not-approved');

  // a proposal from the chat: its own row and the Approve/Reject detail
  await callTool(page, ws, 'propose_metric_collector', { name: draft.name, dir: draft.dir, report: 'ok' });
  await page.evaluate(() => (window as any).loadMetricCollectors());
  await expect(propRow(page, draft.name)).toBeVisible();
  await expect(propRow(page, draft.name).locator('.chip').first()).toHaveText('Not approved');
  await propRow(page, draft.name).click();
  await expect(detail(page).locator('.code .code-tab').first()).toBeVisible();
  await detail(page).locator('.code-tab[aria-selected="false"]').first().click(); // both files opened (Q4)
  await expect(detail(page).getByRole('button', { name: 'Approve' })).toBeEnabled();
  await expect(detail(page).getByPlaceholder('Reason (optional)')).toBeVisible();
  await expect(detail(page).getByRole('button', { name: 'Reject' })).toBeVisible();
  await shoot(page, 'dialog-proposal');

  // the detail of an approved collector: the fixed head, the four peer tabs, the sections with their captions
  await row(page, a.name).click();
  await expect(detail(page).locator('.chip').first()).toHaveText('Approved');
  for (const t of ['Settings', 'Manifests', 'Show Mode', 'Code']) await expect(detail(page).getByRole('tab', { name: t })).toBeVisible();
  await expect(detail(page).locator('.se-sec', { hasText: 'Status and scope' }).locator('.se-sec-c')).toHaveText('machine settings, not in manifest.json');
  await expect(detail(page).locator('.se-sec', { hasText: 'Run settings' }).locator('.se-sec-c')).toHaveText('Saved into manifest.json; poll runs, timeout kills.');
  await expect(detail(page).locator('.se-sec', { hasText: 'About' }).locator('.se-sec-c')).toHaveText('saved into manifest.json');
  await expect(detail(page).locator('.coll-desc')).toHaveText('Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json');
  await expect(detail(page).getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(detail(page).getByLabel('Poll every')).toHaveValue('1');
  await expect(detail(page).getByLabel('Timeout')).toHaveValue('5');
  // Q31 B: one plain row per need, the label only on the first, the continuation under an empty label
  const about = detail(page).locator('.se-sec', { hasText: 'About' });
  await expect(about.locator('.se-row', { hasText: 'read-only Grafana login to the EU cluster' }).locator('.se-l')).toHaveText('Needs');
  await expect(about.locator('.se-row', { hasText: 'VPN access' }).locator('.se-l')).toHaveText('');
  await expect(detail(page).locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);
  await expect(detail(page).locator('.runs-seg .runs-b[data-val="perws"]')).toHaveAttribute('aria-checked', 'true'); // the clean Settings, Runs per workspace
  // Q32 B: the Sync now glyph button rides at the end of the live strip, once the strip's live fetch lands
  const sync = detail(page).locator('.coll-head .coll-sync');
  await expect(sync).toBeVisible({ timeout: 15_000 });
  const sb = (await sync.boundingBox())!;
  expect([Math.round(sb.width), Math.round(sb.height)]).toEqual([24, 24]); // the square 24px control tier
  await expect(sync).toHaveAttribute('aria-label', 'Sync now');
  await shoot(page, 'dialog-global-approved');

  // long content: a 37-char name and a long description in the row and the wrapped read-mostly text
  await row(page, long.name).click();
  await expect(detail(page).locator('.coll-name')).toHaveText(long.name);
  await expect(detail(page).locator('.coll-desc')).toHaveText(LONG_DESC);
  await expect(row(page, long.name).locator('.md-sub')).toContainText('A deliberately long description');
  await shoot(page, 'dialog-long-content');

  // the display label: the row and the fixed head show it, the raw name sits in the tooltips, Run settings edits it
  await expect(row(page, lbl.name).locator('.md-name')).toHaveText('Disk usage');
  await row(page, lbl.name).click();
  await expect(detail(page).locator('.coll-name')).toHaveText('Disk usage');
  await expect(detail(page).locator('.coll-name')).toHaveAttribute('title', lbl.name);
  await expect(detail(page).getByLabel('Label')).toHaveValue('Disk usage');
  await expect(detail(page).locator('.se-sec', { hasText: 'Run settings' }).locator('.se-row[data-field="label"]')).toBeVisible();
  await shoot(page, 'dialog-label');
});

// The workspace scope (the tab menu): the Enabled switch of a running collector with its hint, a
// not-approved one in the "Not running here" sublist with the disabled switch and its hint, and a
// failed collector: the grey row, the Failed chip, the failure text and the fail box in the detail.
test('workspace scope: enabled and unapproved rows, a failed collector', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await cardUp(page, src, 'Up');
  const other = fakeMetricCollector(); // never approved: it cannot run here
  await openWs(page, ws);
  await expect(row(page, src.name).locator('.chip')).toHaveCount(0); // Q6: an approved healthy row carries no chip
  await rowBelow(page, other.name, 'Not running here');

  await row(page, src.name).click();
  const sw = detail(page).locator('[role=switch]');
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.sw-hint')).toContainText('Runs in ');
  // the healthy strip of the fixed head: green verdict, the age, the headline value, the sparkline
  await expect(detail(page).locator('.coll-verdict')).toHaveText('healthy');
  await expect(detail(page).locator('.coll-lastpoll')).toHaveAttribute('data-at', /^\d+$/);
  await expect(detail(page).locator('.coll-value')).toHaveText('1');
  await expect(detail(page).locator('.coll-spark svg')).toBeVisible({ timeout: 15_000 });
  await shoot(page, 'dialog-ws-scope');

  await row(page, other.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveCount(0); // the review flip: no zone switch
  await expect(detail(page).getByRole('button', { name: 'Approve' })).toBeVisible();
  await shoot(page, 'dialog-ws-unapproved');

  await src.mode('exit');
  await expect.poll(async () => { // the fail reaches the dialog through the next list fetch
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return row(page, src.name).locator('.chip', { hasText: 'Failed' }).count();
  }).toBeGreaterThan(0);
  await rowBelow(page, src.name, 'Failing'); // its own group, not Not running here (fix-regardless 5)
  await expect(row(page, src.name).locator('.md-sub')).toContainText('Last poll failed:');
  await row(page, src.name).click();
  const box = detail(page).locator('.fail-box');
  await expect(box).toBeVisible();
  await expect(box.locator('.fail-at')).toHaveText(/^Failed \d\d:\d\d$/);
  await expect(box.locator('.fail-err')).toHaveText('fake metric collector: backend refused the request');
  // the failed strip: red verdict, the error text in its tooltip
  await expect(detail(page).locator('.coll-verdict')).toHaveText('failed');
  await expect(detail(page).locator('.coll-verdict')).toHaveAttribute('title', /backend refused the request/);
  await shoot(page, 'dialog-failed');
});

// The two quiet strip states: a collector that does not run in this workspace shows never polled, one whose
// manifest broke after approval (the poll cannot run at all) shows stale.
test('workspace scope: the never-polled and stale strip states', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  const other = fakeMetricCollector(); // approved, but not enabled in this workspace
  await other.approve(page);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await cardUp(page, src, 'Up');
  await openWs(page, ws);

  await row(page, other.name).click();
  await expect(detail(page).locator('.coll-verdict')).toHaveText('never polled');
  await expect(detail(page).locator('.coll-verdict')).toHaveClass(/chip n/);
  await shoot(page, 'dialog-never-polled');

  writeFileSync(join(src.dir, 'manifest.json'), '{ broken'); // the manifest breaks after approval: the poll cannot run
  await row(page, src.name).click();
  await expect.poll(async () => {
    await page.evaluate(() => (window as any).loadMetricCollectors());
    return detail(page).locator('.coll-verdict').textContent() ?? '';
  }).toBe('stale');
  await expect(detail(page).locator('.coll-verdict')).toHaveClass(/chip warn/);
  await shoot(page, 'dialog-stale');
});

// The edit states of the config block: a filled-in form with the changed row, its Undo link and the
// unsaved-count footer; the dirty-close ask (Escape); an invalid value with its plain-word rule under
// the field and SAVE held off; and the Show mode tab with its override list (eye + effective-state label).
test('config edits: the dirty form, the dirty guard, an invalid value, the show mode', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  await src.set([{ id: 'up', label: 'Up', value: 1 }, { id: 'down', label: 'Down', value: 2, default: false }]);
  await cardUp(page, src, 'Up');
  await openWs(page, ws);
  await row(page, src.name).click();
  const d = detail(page);
  await expect(d.locator('.coll-desc')).toBeVisible(); // the strip and the zones are up: the hub has polled

  // a filled-in form, ready to submit
  await d.getByRole('button', { name: 'Edit', exact: true }).click();
  await d.getByLabel('Description').fill('Renamed in the dialog but not saved yet');
  await d.getByRole('button', { name: 'Done', exact: true }).click();
  await d.getByLabel('Poll every').fill('2');
  await expect(row(page, src.name)).toHaveClass(/chg/);
  await expect(row(page, src.name).locator('.md-undo')).toHaveText('Undo');
  await expect(row(page, src.name).locator('.md-undo')).toHaveAttribute('title', /manifest fields and Show mode/); // the Undo scope label
  await expect(dlg(page).locator('.dlg-count')).toHaveText('2 unsaved changes');
  await expect(d.locator('.se-row[data-field="description"]')).toHaveClass(/chg/); // the amber dots of the edited field rows
  await expect(d.locator('.se-row[data-field="pollS"]')).toHaveClass(/chg/);
  await expect(dlg(page).locator('.dlg-saveline')).toHaveText('Saving rewrites manifest.json and keeps the collector approved. Code files are not touched.');
  await expect(foot(page).getByRole('button', { name: 'Save & Close' })).toBeEnabled();
  await shoot(page, 'dialog-dirty-form');

  // the dirty guard: Escape asks before the edits are lost, names them, dims the body under an overlay
  await page.keyboard.press('Escape');
  await expect(dlg(page).locator('.dlg-dirty-t')).toHaveText('Unsaved changes in Description and Poll every.');
  await expect(dlg(page).locator('.dlg-dirty-n')).toContainText('2 changes will be lost if you close now');
  await expect(dlg(page).locator('.dlg-dim')).toBeVisible();
  await expect(dlg(page).locator('.dlg-foot.guard')).toBeVisible();
  await expect(foot(page).getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(foot(page).getByRole('button', { name: 'Keep editing' })).toBeVisible();
  await shoot(page, 'dialog-dirty-guard');
  await foot(page).getByRole('button', { name: 'Keep editing' }).click();

  // an invalid value: the plain-word rule in the row's second line, SAVE held off, the edits kept
  await d.getByLabel('Poll every').fill('0');
  await expect(d.locator('.se-row[data-field="pollS"] .f-rule.err')).toHaveText('Poll every must be a number of seconds from 1 to 3600.');
  await expect(foot(page).getByRole('button', { name: 'Save & Close' })).toBeDisabled();
  await expect(dlg(page)).toBeVisible();
  await expect(d.locator('.coll-desc')).toHaveText('Renamed in the dialog but not saved yet');
  await shoot(page, 'dialog-invalid');

  // the Show mode tab: the override list, one eye moved to Hidden
  await d.getByRole('tab', { name: 'Show Mode' }).click();
  const up = d.locator('.sm-row', { hasText: 'Up' });
  await expect(up).toBeVisible();
  await expect(d.locator('.sm-row')).toHaveCount(2);
  await expect(d.locator('.sm-search')).toBeVisible(); // the search of the fixed list head
  await expect(up.locator('.sm-state')).toHaveText('Default: shown');
  await expect(d.locator('.sm-row', { hasText: 'Down' }).locator('.sm-state')).toHaveText('Default: hidden');
  // the eye glyph paints inside its row: base.css fixes every bare svg to the viewport corner without the static reset
  await expect(up.locator('.sm-eye svg')).toHaveCSS('position', 'static');
  const eb = (await up.locator('.sm-eye').boundingBox())!, es = (await up.locator('.sm-eye svg').boundingBox())!;
  expect(es!.x).toBeGreaterThanOrEqual(eb.x);
  expect(es!.x).toBeLessThanOrEqual(eb.x + eb.width);
  await up.locator('.sm-eye').click();
  await expect(up.locator('.sm-state')).toHaveText('Hidden');
  await expect(up).toHaveClass(/ovr/); // the amber left bar of the override
  await expect(up).toHaveClass(/chg/); // the amber dot of the edited Show mode row
  await expect(d.locator('.sm-sum')).toHaveText('1 override');
  // Description, Poll every and the show mode: three fields of the one collector
  await expect(dlg(page).locator('.dlg-count')).toHaveText('3 unsaved changes');
  await shoot(page, 'dialog-show-mode');
});

// The Runs control of the global scope in its two non-default states: Nowhere (saved, the row under
// the sublist caption, the hint under the control) and Everywhere (unsaved, one click from Per workspace).
test('global scope: the Runs control in its Nowhere and Everywhere states', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  await openGlobal(page);
  await row(page, src.name).click();
  const seg = (val: string) => detail(page).locator(`.runs-seg .runs-b[data-val="${val}"]`);

  // Nowhere, saved: the row sits under the sublist caption, the control holds the choice with its hint
  await seg('nowhere').click();
  await expect(dlg(page).locator('.dlg-count')).toHaveText('1 unsaved change');
  await foot(page).getByRole('button', { name: 'Save & Close' }).click();
  await expect(dlg(page)).not.toBeVisible(); // the save closes the dialog
  await openGlobal(page);
  await rowBelow(page, src.name, 'Disabled everywhere');
  await expect(row(page, src.name).locator('.md-sub')).toContainText('Disabled everywhere');
  await row(page, src.name).click();
  await expect(seg('nowhere')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.runs-hint')).toHaveText('Nowhere: no workspace runs it. The workspace settings are kept and take effect again when Runs changes.');
  await shoot(page, 'dialog-runs-nowhere');

  // Everywhere, unsaved: the third segment lit, its hint, the footer count
  await seg('everywhere').click();
  await expect(seg('everywhere')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.runs-hint')).toHaveText('Everywhere: runs in every workspace, whatever their own Enabled setting says. The workspace settings are kept and take effect again when Runs changes.');
  await expect(dlg(page).locator('.dlg-count')).toHaveText('1 unsaved change');
  await shoot(page, 'dialog-runs-everywhere');
});

// dialog-new-collector-rest / -builder: the Q51 foot at rest, then the Q30 C prompt builder it opens:
// the pinned draft row above every group, the five type chips, the Target / Details / Poll every fields
// and the read-only preview, Send to chat with Copy as the fallback.
test('the New collector foot and the prompt builder it opens (Q51, Q30 C)', async ({ page, context }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const src = fakeMetricCollector();
  await src.approve(page);
  await openGlobal(page);
  await expect(row(page, src.name)).toBeVisible();
  const footEl = dlg(page).locator('.coll-foot');
  const btn = footEl.getByRole('button', { name: 'New collector' });
  await expect(btn).toBeVisible(); // always in reach, also with collectors present
  await expect.poll(async () => { // pinned under the scrolling list, never scrolled away
    const r = await row(page, src.name).boundingBox(), f = await footEl.boundingBox();
    return r && f ? f.y - r.y : NaN;
  }).toBeGreaterThan(0);
  await shoot(page, 'dialog-new-collector-rest');
  await btn.click();
  // the pinned draft row above every group, selected; the pane is the builder
  const draft = dlg(page).locator('.md-list .md-row', { hasText: 'New collector' }).first();
  await expect(draft).toHaveClass(/sel/);
  await expect(draft.locator('.chip')).toHaveText('draft');
  const d = detail(page);
  await expect(d.locator('.coll-name')).toHaveText('New collector');
  await expect(d.locator('.coll-lastpoll')).toHaveText('prompt builder');
  await expect(d.locator('.bld-chips .bld-type')).toHaveCount(5);
  await expect(d.locator('.bld-chips .bld-type').first()).toHaveClass(/on/); // Process stats starts active
  // the word labels size to content, so no chip paints over a neighbor
  const chipFit = await d.locator('.bld-chips .bld-type').evaluateAll((els) =>
    els.map((e) => e.scrollWidth <= e.clientWidth));
  for (const f of chipFit) expect(f).toBe(true);
  // the action pair: Copy left, the primary Send rightmost, the row right-aligned
  const acts = d.locator('.bld-acts');
  await expect(acts.locator('button').first()).toHaveText('Copy');
  await expect(acts.locator('button').last()).toHaveText('Send to chat');
  const preview = d.locator('.bld-prev');
  await expect(preview).toContainText('Create a metric collector for top 5 processes by memory via ps'); // the old clause tail, field-composed
  await expect(preview).toContainText('poll every 60 s');
  await expect(d.getByRole('button', { name: 'Send to chat' })).toBeEnabled();
  await expect(d.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
  await shoot(page, 'dialog-new-collector-builder');
  // Copy keeps the old clipboard path as the fallback
  await d.getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Create a metric collector for top 5 processes by memory via ps');
});

// The same master-detail view embedded as the Metric collectors tab of Workspace setup (its own
// footer), the view the "1 failed" chip of the Metrics panel opens on the failed collector.
test('the Metric collectors tab of Workspace setup', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  await src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await page.evaluate(async ([id, sel]) => {
    const W = window as any;
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    W.openWsSetup(w, 'collectors', sel);
  }, [ws, src.name]);
  const setup = page.locator('#wsSetup');
  await expect(setup).toBeVisible();
  const tb = setup.locator('.dtab[data-tab="collectors"]');
  await expect(tb).toHaveAttribute('aria-selected', 'true');
  await expect(tb).toHaveText('Metric collectors');
  // The preselect reaches the page only after its collector list poll; on a shared server the list
  // first shows earlier specs' collectors and the view falls back to the first row, so select ours.
  // The hidden Runners tab of the same dialog carries its own (auto-selected) md-row, so every row
  // and detail assertion is scoped to the visible tab's host.
  const own = setup.locator(`.ws-host:not(.off) .md-row[data-name="${src.name}"]`);
  await expect(own).toBeVisible();
  await own.click();
  const tabScope = (sel: string) => setup.locator(`.ws-host:not(.off) ${sel}`);
  await expect(tabScope('.md-row.sel')).toHaveAttribute('data-name', src.name);
  await expect(tabScope('.md-detail [role=switch]')).toBeVisible();
  await expect(setup.locator('.dlg-foot')).toBeVisible(); // the tab has its own footer
  await setup.screenshot({ path: join(dir!, 'wssetup-collectors-tab.png') });
});

// The dependents guard (Q2 A2+A3, Q3 B1): two pipeline specs tick on the collector, so its card head
// carries the cyan counter chip next to the name and the muted names line under the head, and the
// proposal's ask card and dialog pane carry the amber block above the buttons.
test('the dependents guard: the counter chip, the names line and the proposal blocks', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  await src.approve(page);
  src.set([{ id: 'pool', label: 'Pool', value: 'grow' }]); // the row the specs' actionRow names
  const name = uniq('shotdep'), ws = await createWs(page, name, { notes: tmp('notes') });
  madeWs.push(ws);
  const cat = join(DATA, 'workspaces', ws, 'pipelines');
  mkdirSync(cat, { recursive: true });
  for (const n of ['shot-eval', 'shot-eval-2']) writeFileSync(join(cat, `${n}.yaml`), `pipeline: ${n}\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: {metrics: [{name: ${src.name}, actionRow: pool}], every: 60, min: 1, max: 3}\nstart: a\nsteps:\n  a:\n    agent: {name: x, role: coder}\n    workdir: none\n    prompt: p\n    on: {verified: done}\n`);
  await open(page, name);
  // an update proposal of the same name: the arbiter proposes, the dependents ride on the card data
  const upd = fakeMetricCollector({}, tmp('drafts'), src.name);
  await callTool(page, ws, 'propose_metric_collector', { name: upd.name, dir: upd.dir, report: 'update' });
  const card = page.locator(`#asks [data-metric-collector="${src.name}"]`);
  await expect(card).toBeVisible();
  await expect(card.locator('.warnbar')).toHaveText(`Changing this collector affects 2 pipelines: shot-eval-2, shot-eval`);
  await card.locator('.warnbar').screenshot({ path: join(dir!, 'card-dependents.png') });
  // the global dialog: the proposal pane and the installed card
  await page.evaluate(() => (window as any).openMetricCollectors());
  await expect(propRow(page, src.name)).toBeVisible();
  await propRow(page, src.name).click();
  await expect(detail(page).locator('.warnbar')).toHaveText(`Changing this collector affects 2 pipelines: shot-eval-2, shot-eval`);
  await expect(detail(page).locator('.coll-head .chip.dep')).toBeVisible(); // the proposal head carries the guard too
  await shoot(page, 'dialog-proposal-dependents');
  await row(page, src.name).click();
  await expect(detail(page).locator('.coll-head .chip.dep')).toHaveText('2 pipelines');
  await expect(detail(page).locator('.coll-head .chip.dep')).toHaveCSS('color', 'rgb(79, 216, 255)'); // var(--cyan)
  await expect(detail(page).locator('.coll-deps')).toHaveText('pipelines: shot-eval-2, shot-eval');
  await shoot(page, 'dialog-dependents');
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json.
const SHOTS = [
  'panel-stub', 'panel-cards', 'panel-failed',
  'dialog-empty', 'dialog-files-loading', 'dialog-not-approved', 'dialog-proposal', 'dialog-global-approved', 'dialog-long-content', 'dialog-label',
  'dialog-dependents', 'dialog-proposal-dependents', 'card-dependents',
  'dialog-ws-scope', 'dialog-ws-unapproved', 'dialog-failed', 'dialog-never-polled', 'dialog-stale',
  'dialog-dirty-form', 'dialog-dirty-guard', 'dialog-invalid', 'dialog-show-mode',
  'dialog-runs-nowhere', 'dialog-runs-everywhere', 'dialog-new-collector-rest', 'dialog-new-collector-builder', 'wssetup-collectors-tab',
];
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
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(map, null, 2)}\n`);
});
