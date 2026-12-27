// Screenshots of the refactored Runners dialog (master-detail, global and workspace scope) of a
// RUNNING Jarvis instance (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at the
// UX refactor in the real data. Like the sibling metrics-dialog-live-shots.spec.ts it captures only
// the states the real data already holds, and is strictly read-only: it opens the dialog, selects
// runner rows, switches the Settings, Jobs, Logs and Files tabs, opens a run log and scrolls. No switch is
// toggled, no field is edited, nothing is saved, approved, rejected or cancelled, and the inline
// Cancel job confirm is never opened. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts runners-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the
// run unless every png written exists and is non-trivially sized. The state -> png mapping is merged
// into manifest-live.json. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for
// a live instance, whose env and data are the user's real ones. Only '@playwright/test', node
// builtins and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { getJson, makeShots, needShotsDir, openLive } from './live-shots-lib.js'; // .js of the .ts: node16 resolution

const bk = makeShots('runners');
needShotsDir();
// One running instance, one browser: the tests never race each other's dialogs.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
type Src = { name: string; label?: string; status: string; mode?: string; globalEnabled?: boolean; canCancel?: boolean };
const list = async (page: Page) => {
  const j = (await getJson(page, '/api/runner-sources')) as { runnerSources: Src[]; proposals: { name: string }[] };
  return { sources: j.runnerSources ?? [], proposals: j.proposals ?? [] };
};

const dlg = (page: Page) => page.locator('#runners');
const row = (page: Page, name: string) => dlg(page).locator(`.md-list .md-row[data-name="${name}"]`);
const detail = (page: Page) => dlg(page).locator('.md-detail');

// ---- the global scope (gear menu): the auto-selected row, one shot per approval state the real
// data holds beyond it, the Settings tab with its facts and controls, the code viewer, a runner
// saved as Disabled everywhere, or the empty state when the instance has no runner at all.
test('the global scope of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  const wss = (await getJson(page, '/api/workspaces')).workspaces;
  await openLive(page, wss[0].id);
  await page.evaluate(() => (window as any).openRunnerSources());
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('All workspaces');
  if (!j.sources.length && !j.proposals.length) {
    const box = dlg(page).locator('.empty-state');
    await expect(box).toBeVisible();
    await expect(box.locator('.es-title')).toHaveText('No runners yet');
    await bk.shoot(page, 'runners-empty', dlg(page));
    return;
  }
  // the row the dialog selects on open is the one runners-global already shows: every detail shot
  // below picks a different row when the real data has one, else it is skipped (no duplicate png)
  const sel = dlg(page).locator('.md-row.sel');
  await expect(sel).toHaveCount(1);
  const auto = (await sel.getAttribute('data-name')) ?? '';
  // the detail shows the runner the list marks selected on open: the auto-selected row must render
  // like a click selected it (the user-reported open bug this pins)
  await expect(detail(page).locator('h4 .rd-name')).toHaveAttribute('title', auto);
  await expect(detail(page).locator('.rd-name')).not.toBeEmpty();
  await bk.shoot(page, 'runners-global', dlg(page));
  // one shot per approval state that exists beyond the auto-selected row (the chip map of dlgkit.js)
  const LABEL: Record<string, string> = { approved: 'Approved', 'not-approved': 'Not approved', changed: 'Changed', invalid: 'Invalid' };
  for (const status of ['not-approved', 'changed', 'invalid']) {
    const p = j.sources.find((c) => c.status === status && c.name !== auto);
    if (!p) continue; // the real data holds no row of this state: no shot
    await row(page, p.name).click();
    await expect(detail(page).locator('.rd-name')).toHaveText(p.name);
    await expect(detail(page).locator('.chip').first()).toHaveText(LABEL[status]);
    if (status === 'not-approved' || status === 'changed') {
      await expect(detail(page).getByRole('button', { name: 'Approve' })).toBeVisible(); // never clicked
      const wb = detail(page).locator('.warnbar');
      await expect(wb).toContainText('Read both files');
      await bk.shoot(page, `runners-${status}`, dlg(page));
      await bk.shoot(page, 'runners-warnbar', wb);
      continue;
    }
    // invalid keeps the normal detail: the facts load in the background, so wait for one label
    await expect(detail(page).locator('.se-l', { hasText: 'Mode' })).toBeVisible({ timeout: 30_000 });
    await bk.shoot(page, `runners-${status}`, dlg(page));
  }
  // the Settings tab of an approved runner: the Facts rows, Poll every, Queue tick (global scope only)
  // and Keep logs; the tab is the default, but its data arrives with the details fetch. The row is
  // re-selected when the approval-state shots above left another one selected: the shot must show
  // the approved runner, not the draft the loop clicked last.
  const app = j.sources.find((c) => c.status === 'approved' && c.name === auto) ?? j.sources.find((c) => c.status === 'approved');
  if (app) {
    if ((await dlg(page).locator('.md-row.sel').getAttribute('data-name')) !== app.name) {
      await row(page, app.name).click();
      await expect(detail(page).locator('.rd-name')).toHaveText(app.label ?? app.name);
    }
    const d = detail(page);
    await expect(d.locator('.chip').first()).toHaveText('Approved');
    await expect(d.locator('.dtab[data-tab="settings"]')).toHaveAttribute('aria-selected', 'true');
    await expect(d.locator('.se-l', { hasText: 'Mode' })).toBeVisible({ timeout: 30_000 });
    await expect(d.getByLabel('Poll every')).toBeVisible();
    await expect(d.getByLabel('Queue tick')).toBeVisible();
    await expect(d.getByLabel('Keep logs')).toBeVisible();
    // the seconds boxes: a field holding a value shows the in-box unit "s", one showing its
    // placeholder (the Queue tick of a runner with no override) hides it, so the placeholder digits
    // never smear into the unit (the user report this shot pins)
    const qt = d.locator('.se-row[data-field="queueTickS"]');
    if ((await qt.locator('.inp-num').inputValue()) === '') await expect(qt.locator('.numwrap .unit')).toBeHidden();
    else await expect(qt.locator('.numwrap .unit')).toBeVisible();
    // the detail pane alone: the whole-dialog view of this state is the runners-label-row shot below
    await bk.shoot(page, 'runners-settings', d);
    // the Files tab: the code viewer on its own tab, filling every remaining pixel of the pane
    // height (a tab switch is a view change only, nothing is edited)
    await d.getByRole('tab', { name: 'Files' }).click();
    await expect(d.locator('.dtab[data-tab="files"]')).toHaveAttribute('aria-selected', 'true');
    const tabs = d.locator('.code .code-tab');
    await expect(tabs.filter({ hasText: 'manifest.json' })).toBeVisible({ timeout: 30_000 });
    const tab = tabs.filter({ hasNotText: 'manifest.json' }).first();
    if (await tab.count()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(d.locator('.code-text')).toContainText(/\S/);
    }
    await expect.poll(async () => { // the code bottom sits at the pane bottom minus its padding
      const c = await d.locator('.code').boundingBox(), p2 = await dlg(page).locator('.md-detail').boundingBox();
      return c && p2 ? p2.y + p2.height - (c.y + c.height) : NaN;
    }).toBeLessThanOrEqual(21);
    await bk.shoot(page, 'runners-files', dlg(page));
    await bk.shoot(page, 'runners-code', d.locator('.code'));
    // a runner whose manifest carries a display label: the row shows it, the id sits in the tooltip
    const labelled = j.sources.find((c: any) => c.label);
    if (labelled?.label) {
      await d.getByRole('tab', { name: 'Settings' }).click();
      await row(page, labelled.name).click();
      await expect(detail(page).locator('.rd-name')).toHaveText(labelled.label);
      await expect(detail(page).locator('h4 .rd-name')).toHaveAttribute('title', labelled.name);
      await bk.shoot(page, 'runners-label-row', dlg(page));
    }
  }
  // a runner saved as Disabled everywhere: its sublist heading and the switch in the detail; the
  // switch is only looked at, never switched
  const off = j.sources.find((c) => c.globalEnabled === false);
  if (off) {
    await expect(dlg(page).locator('.md-cap', { hasText: 'Disabled everywhere' })).toBeVisible();
    await row(page, off.name).click();
    await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
    await bk.shoot(page, 'runners-disabled-everywhere', dlg(page));
  }
});

// ---- the workspace scope (a workspace that runs runners): the Enabled switch of a running runner,
// the Not running here sublist, the Jobs tab with its live rows and the Logs tab with the run
// history and one open log. The Cancel job button is only ever looked at, never clicked.
test('the workspace scope of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  const approved = j.sources.filter((c) => c.status === 'approved' && c.globalEnabled !== false);
  test.skip(!approved.length, 'no approved runner: the real data holds no workspace-scope state');
  const wss = (await getJson(page, '/api/workspaces')).workspaces;
  // prefer a workspace whose jobs panel really holds rows of an approved runner (the Jobs tab reads
  // them), else the first workspace: with no allow-list every approved runner runs everywhere
  let ws: any = null, pick: Src | undefined, rowsOf = (_wsId: string, _name: string) => [] as any[];
  for (const w of wss) {
    if (!w.panels?.some((p: any) => p.panelId === 'jobs')) continue;
    const panels = await getJson(page, `/api/panels?ws=${encodeURIComponent(w.id)}`);
    const jobs = (panels.find((p: any) => p.panelId === 'jobs')?.data?.rows ?? []).filter((r: any) => !r?.check);
    const runsHere = approved.filter((c) => (!w.runnerSources?.length || w.runnerSources.includes(c.name)) && jobs.some((r: any) => r.source === c.name && (r.state === 'running' || r.state === 'queued')));
    if (runsHere.length) { ws = w; pick = runsHere[0]; rowsOf = (_wsId, name) => jobs.filter((r: any) => r.source === name); break; }
  }
  if (!ws) ws = wss[0];
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openRunnerSources(x), w);
  await expect(dlg(page).locator('.dlg-sub')).toHaveText(`Workspace ${w.name}`);
  // the Enabled switch of a runner that runs here (never toggled, only read); without live rows the
  // open dialog with its auto-selected row is the state
  if (pick) {
    // the chip counts the live rows only (running or queued), so n must too: a waiting or finished
    // watched row sits in the Jobs tab without feeding the row count
    const n = rowsOf(w.id, pick.name).filter((r: any) => r.state === 'running' || r.state === 'queued').length;
    await row(page, pick.name).click();
    await expect(detail(page).locator('.rd-name')).toHaveText(pick.label ?? pick.name);
    await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
    await expect(detail(page).locator('.sw-hint')).toContainText(`Runs in ${w.name} only`);
    await expect(row(page, pick.name).locator('.chip', { hasText: 'running' })).toHaveText(new RegExp(`^${n} running$`));
  }
  await expect(detail(page).locator('.rd-name')).not.toBeEmpty();
  await bk.shoot(page, 'runners-ws-scope', dlg(page));
  // the Not running here sublist: disabled, failed or not approved rows, only when one sits there
  const notRunning = dlg(page).locator('.md-cap', { hasText: 'Not running here' });
  if (await notRunning.count()) { // the heading only renders when a row sits under it
    await expect(notRunning).toBeVisible();
    await expect(dlg(page).locator('.md-row.dis').first()).toBeVisible();
    await bk.shoot(page, 'runners-ws-notrunning', dlg(page).locator('.md-list'));
  }
  if (!pick) return; // no live job rows: the real data holds no Jobs or Logs state of this dialog
  // the Jobs tab (workspace scope only): the live rows of this runner source
  await detail(page).getByRole('tab', { name: 'Jobs' }).click();
  await expect(detail(page).locator('.dtab[data-tab="jobs"]')).toHaveAttribute('aria-selected', 'true');
  await expect(detail(page).locator('.jr-tab').first()).toBeVisible({ timeout: 30_000 });
  await expect(detail(page).locator('.rd-h5', { hasText: 'Running now' })).toBeVisible();
  await bk.shoot(page, 'runners-jobs', detail(page));
  // a Cancel job button, only when the runner can cancel: the row is captured, the button never
  // clicked and the inline confirm never opened
  const cancelRow = detail(page).locator('.jr-tab').filter({ has: page.getByRole('button', { name: 'Cancel job' }) });
  if (await cancelRow.count()) {
    await expect(cancelRow.first()).toBeVisible();
    await bk.shoot(page, 'runners-jobs-cancel', cancelRow.first());
  }
  // the Logs tab: the run history, only when a run of this runner is logged in this workspace
  const runs = ((await getJson(page, `/api/runner-sources/runs?name=${encodeURIComponent(pick.name)}&ws=${encodeURIComponent(w.id)}`)).runs ?? []) as any[];
  if (runs.length) {
    await detail(page).getByRole('tab', { name: 'Logs' }).click();
    await expect(detail(page).locator('.dtab[data-tab="logs"]')).toHaveAttribute('aria-selected', 'true');
    await expect(detail(page).locator('.rd-h5', { hasText: 'Run history' })).toBeVisible();
    await expect(detail(page).locator('.runs-row').first()).toBeVisible({ timeout: 30_000 });
    await bk.shoot(page, 'runners-logs', detail(page));
    // one open log (a run row is a view switch, allowed): Back to runs, the log text and its status
    await detail(page).locator('.runs-row').first().click();
    await expect(detail(page).locator('.log-back')).toHaveText('Back to runs');
    await expect(detail(page).locator('.log-view')).toBeVisible();
    await expect(detail(page).locator('.log-status')).toContainText(/lines/, { timeout: 30_000 });
    await expect(detail(page).locator('.log-pre')).toContainText(/\S/, { timeout: 30_000 });
    await bk.shoot(page, 'runners-run-log', detail(page));
  }
});

// The self-check: every png written exists and is non-trivially sized; the mapping is merged into manifest-live.json.
test.afterAll(() => bk.done());
