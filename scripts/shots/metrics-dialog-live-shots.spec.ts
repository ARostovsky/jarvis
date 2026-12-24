// Screenshots of the Metric collectors dialog and the Metrics panel of a RUNNING Jarvis instance
// (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at before the dialog's UX
// refactor. The sibling metrics-dialog-shots.spec.ts manufactures every state on a throwaway server;
// this one captures only the states the real data already holds, and is strictly read-only: it opens
// the dialog, selects collector rows, switches view tabs and opens the collectors tab of Workspace
// setup. No switch is toggled, no field is edited, nothing is saved, approved, rejected or deleted.
// Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npm run shots:metrics-dialog
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run
// unless every png written exists and is non-trivially sized. The state -> png mapping lands in
// manifest-live.json (the isolated run writes manifest.json next to its own pngs).
// Standalone on purpose: importing e2e/helpers.ts would pull in playwright.config.ts, which strips
// JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a live instance, whose env and data
// are the user's real ones. Only '@playwright/test' and node builtins are imported.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npm run shots:metrics-dialog');
// One running instance, one browser: the tests never race each other's dialogs.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
const getJson = async (page: Page, path: string): Promise<any> => (await (await page.request.get(path)).json());
type Coll = { name: string; label?: string; description?: string; status: string; pollS?: number; runs?: string; globalEnabled?: boolean; envSet?: Record<string, string | null>; fail?: { at?: number; error?: string } | null };
const list = (page: Page) => getJson(page, '/api/metric-collectors') as Promise<{ metricCollectors: Coll[]; proposals: { name: string }[] }>;
const runsIn = (w: any, name: string) => !w?.metricCollectors?.length || w.metricCollectors.includes(name);

const dlg = (page: Page) => page.locator('#collectors');
const row = (page: Page, name: string) => dlg(page).locator(`.md-list .md-row[data-name="${name}"]`);
const detail = (page: Page) => dlg(page).locator('.md-detail');
const block = (page: Page) => page.locator('#panels section.pn[data-panel="metrics"]');

const shots: string[] = [];
const shoot = async (page: Page, state: string, target?: Locator) => {
  shots.push(`live-${state}`);
  await (target ?? dlg(page)).screenshot({ path: join(dir!, `live-${state}.png`) });
};

// Opens the page on a real workspace and waits for its event log to replay: the event stream is what
// makes the app live (the helper of e2e/helpers.ts, with the longer timeout a big real log needs).
// Returns the workspace object, which openMetricCollectors(w) and openWsSetup(w) take.
const openLive = async (page: Page, wsId: string) => {
  const w = (await getJson(page, '/api/workspaces')).workspaces.find((x: any) => x.id === wsId);
  await page.goto('/');
  const t = page.locator('#tabs button').filter({ has: page.locator('.tn', { hasText: new RegExp(`^${w.name}$`) }) });
  await t.click();
  await expect(t).toHaveClass('active');
  await page.waitForFunction('es.readyState === 1 && !replaying', undefined, { timeout: 120_000 });
  return w;
};
const withMetrics = (wss: any[]) => wss.filter((w) => w.panels?.some((p: any) => p.panelId === 'metrics'));

// ---- the Metrics panel: only the states the real data holds (cards, a failed collector) ----
test('the Metrics panel of a live workspace', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  const wss = withMetrics((await getJson(page, '/api/workspaces')).workspaces);
  const running = j.metricCollectors.filter((c) => c.status === 'approved' && c.globalEnabled !== false);
  const ws = wss.find((w) => running.some((c) => runsIn(w, c.name)));
  test.skip(!ws, 'no workspace runs a collector: the real data holds no Metrics panel state');
  await openLive(page, ws.id);
  await expect(block(page)).toBeVisible({ timeout: 30_000 }); // the hub polls on its own timer
  // a collector whose metrics are all hidden shows no card, so whatever card is up names a running one
  const cards = block(page).locator('.ms[data-src]');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  const src = await cards.first().getAttribute('data-src');
  expect(running.some((c) => c.name === src), `the first card is ${src}`).toBe(true);
  await expect(cards.first().locator('.mt').first()).toBeVisible();
  await shoot(page, 'panel', block(page));
  // the failed state, only when a collector of this workspace really fails
  const inWs = (await getJson(page, `/api/metric-collectors?ws=${encodeURIComponent(ws.id)}`)).metricCollectors as Coll[];
  if (inWs.some((x) => x.fail)) {
    await expect(block(page).locator('.pn-sum-w .chip.crit')).toHaveText(/\d+ failed/, { timeout: 30_000 });
    await shoot(page, 'panel-failed', block(page));
  }
});

// ---- the global scope (gear menu): one shot per approval state the real data holds, a proposal, a
// collector saved as Disabled everywhere, or the empty state when the instance has no collector.
test('the global scope of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  const wss = withMetrics((await getJson(page, '/api/workspaces')).workspaces);
  await openLive(page, (wss[0] ?? (await getJson(page, '/api/workspaces')).workspaces[0]).id);
  await page.evaluate(() => (window as any).openMetricCollectors());
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('All workspaces');
  if (!j.metricCollectors.length && !j.proposals.length) {
    const box = dlg(page).locator('.empty-state');
    await expect(box).toBeVisible();
    await expect(box.locator('.es-title')).toHaveText('No metric collectors yet');
    await shoot(page, 'dialog-empty');
    return;
  }
  await shoot(page, 'dialog-global');
  // the row the dialog selects on open is the one live-dialog-global already shows: every detail shot
  // below picks a different row when the real data has one, else it is skipped (no duplicate png)
  const auto = (j.metricCollectors.find((c) => c.globalEnabled !== false) ?? j.metricCollectors[0] ?? { name: j.proposals[0]?.name }).name;
  // one shot per approval state that exists (the chip map of public/js/dlgkit.js)
  const LABEL: Record<string, string> = { approved: 'Approved', 'not-approved': 'Not approved', changed: 'Changed', invalid: 'Invalid' };
  for (const status of ['not-approved', 'changed', 'invalid', 'approved']) {
    const p = j.metricCollectors.find((c) => c.status === status && c.name !== auto);
    if (!p) continue;
    await row(page, p.name).click();
    // the fixed head shows the display label; a label that replaces the name keeps the raw name in its tooltip
    await expect(detail(page).locator('.coll-name')).toHaveText(p.label ?? p.name);
    if (p.label && p.label !== p.name) await expect(detail(page).locator('.coll-name')).toHaveAttribute('title', p.name);
    await expect(detail(page).locator('.chip').first()).toHaveText(LABEL[status]);
    const d = detail(page);
    if (status === 'not-approved' || status === 'changed') {
      await expect(d.getByRole('button', { name: 'Approve' })).toBeVisible(); // never clicked
      await shoot(page, `dialog-${status}`);
      continue;
    }
    await expect(d.locator('.coll-desc')).toBeVisible(); // the read-mostly description of the About section
    await expect(d.locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toBeVisible(); // the exact-stamp approval row (the Commit row holds the hash)
    await shoot(page, `dialog-${status}`);
    if (status !== 'approved') continue;
    // the code viewer on the real script file (a tab switch is a view change only, nothing is edited).
    // manifest.json has its own Manifests tab: the Code tab lists only the code files (the script)
    await d.getByRole('tab', { name: 'Code' }).click();
    const tab = d.locator('.code .code-tab').first();
    await expect(tab).toBeVisible({ timeout: 15_000 });
    if (await tab.count()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(d.locator('.code-text')).toContainText(/\S/);
      await d.locator('.code').scrollIntoViewIfNeeded();
      await expect(d.locator('.code')).toBeInViewport();
      await shoot(page, 'code-viewer', d.locator('.code'));
    }
  }
  // a proposal, when one waits in the real data
  const prop = j.proposals.find((e) => e.name !== auto);
  if (prop) {
    await row(page, prop.name).click();
    await expect(detail(page).getByPlaceholder('Reason (optional)')).toBeVisible();
    await expect(detail(page).getByRole('button', { name: 'Reject' })).toBeVisible();
    await shoot(page, 'dialog-proposal');
  }
  // a collector saved as Runs Nowhere, and one saved as Everywhere, when the real data holds them.
  // The detail keeps the tab of the last view (the Code shot above): the Runs segment and the Run
  // settings live in the Settings pane, so switch back before asserting them.
  const off = j.metricCollectors.find((c) => c.runs === 'nowhere');
  if (off) {
    await row(page, off.name).click();
    await detail(page).getByRole('tab', { name: 'Settings' }).click();
    await expect(detail(page).locator('.runs-seg .runs-b[data-val="nowhere"]')).toHaveAttribute('aria-checked', 'true');
    await expect(detail(page).locator('.runs-hint')).toContainText('Nowhere: no workspace runs it');
    await shoot(page, 'dialog-runs-nowhere');
  }
  const all = j.metricCollectors.find((c) => c.runs === 'everywhere');
  if (all) {
    await row(page, all.name).click();
    await detail(page).getByRole('tab', { name: 'Settings' }).click();
    await expect(detail(page).locator('.runs-seg .runs-b[data-val="everywhere"]')).toHaveAttribute('aria-checked', 'true');
    await shoot(page, 'dialog-runs-everywhere');
  }
  // the Run settings section of an approved collector with env keys (the user report: a long key like
  // EU_KUBE_NAMESPACE spilled into its input): the 140 px label column fits the key, the field starts
  // clear of it; strictly read-only, the env values are never typed into
  const envColl = j.metricCollectors.find((c) => c.status === 'approved' && Object.keys(c.envSet ?? {}).length);
  if (envColl) {
    const key = Object.keys(envColl.envSet!)[0];
    await row(page, envColl.name).click();
    await detail(page).getByRole('tab', { name: 'Settings' }).click();
    const d = detail(page);
    const envRow = d.locator('.se-row').filter({ hasText: key }).first();
    await expect(envRow.locator('.se-l')).toHaveText(key);
    await expect(envRow.locator('.se-l')).toHaveCSS('width', '140px');
    expect(await envRow.locator('.se-l').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0); // no spill
    await shoot(page, 'dialog-env-rows', d);
  }
});

// ---- the workspace scope (tab menu): a running collector, one disabled here, a not-approved one and
// a failed poll, each only when the real data holds it.
test('the workspace scope of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  const wss = withMetrics((await getJson(page, '/api/workspaces')).workspaces);
  const approved = j.metricCollectors.filter((c) => c.status === 'approved');
  // a collector saved as Runs Everywhere or Nowhere holds the per-workspace switch, so it shows no running-here state
  const held = (c: Coll) => c.runs === 'everywhere' || c.runs === 'nowhere';
  const ws = wss.find((w) => approved.some((c) => !held(c) && c.globalEnabled !== false && runsIn(w, c.name)));
  test.skip(!ws, 'no workspace runs a collector: the real data holds no workspace-scope state');
  const w = await openLive(page, ws.id);
  await page.evaluate((x) => (window as any).openMetricCollectors(x), w);
  await expect(dlg(page).locator('.dlg-sub')).toHaveText(`Workspace ${w.name}`);
  const on = approved.find((c) => !held(c) && c.globalEnabled !== false && runsIn(ws, c.name))!;
  await row(page, on.name).click();
  await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'true');
  await expect(detail(page).locator('.sw-hint')).toContainText(`Runs in ${w.name}`);
  await shoot(page, 'dialog-ws-scope');
  // approved but off in this workspace (an allow-list that misses it)
  const offHere = approved.find((c) => !held(c) && c.globalEnabled !== false && !runsIn(ws, c.name));
  if (offHere) {
    await row(page, offHere.name).click();
    await expect(detail(page).locator('[role=switch]')).toHaveAttribute('aria-checked', 'false');
    await expect(detail(page).locator('.sw-hint')).toContainText(`Off: does not run in ${w.name}`);
    await shoot(page, 'dialog-ws-disabled-here');
  }
  // a not-approved collector: the code-first review flip, no zone switch
  const un = j.metricCollectors.find((c) => c.status !== 'approved');
  if (un) {
    await row(page, un.name).click();
    await expect(detail(page).locator('[role=switch]')).toHaveCount(0);
    await expect(detail(page).getByRole('button', { name: 'Approve' })).toBeVisible();
    await shoot(page, 'dialog-ws-unapproved');
  }
  // a failed poll of this workspace: the Failed chip, the row text and the fail box
  const inWs = (await getJson(page, `/api/metric-collectors?ws=${encodeURIComponent(w.id)}`)).metricCollectors as Coll[];
  const bad = inWs.find((c) => c.fail);
  if (bad) {
    await expect.poll(async () => { // the fail reaches the dialog through the next list refresh
      await page.evaluate(() => (window as any).loadMetricCollectors());
      return row(page, bad.name).locator('.chip', { hasText: 'Failed' }).count();
    }).toBeGreaterThan(0);
    await row(page, bad.name).click();
    const box = detail(page).locator('.fail-box');
    await expect(box).toBeVisible();
    await expect(box.locator('.fail-at')).toHaveText(/^Failed \d\d:\d\d$/);
    await expect(box.locator('.fail-err')).toContainText((bad.fail!.error ?? '').split('\n')[0]);
    await shoot(page, 'dialog-failed');
  }
});

// ---- the Show mode tab of the collector with the most reported metrics (view tab only: no eye is
// touched), the fixed list head and the metric list, which scrolls on its own under it ----
test('the Show mode tab', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  let pick: Coll | undefined, rows: any[] = [];
  for (const c of j.metricCollectors) {
    const m = await getJson(page, `/api/metric-collectors/metrics?name=${encodeURIComponent(c.name)}`);
    if (Array.isArray(m) && m.length > rows.length) { pick = c; rows = m; }
  }
  test.skip(!pick, 'no collector has reported metrics: the real data holds no Show mode state');
  const wss = withMetrics((await getJson(page, '/api/workspaces')).workspaces);
  await openLive(page, (wss[0] ?? (await getJson(page, '/api/workspaces')).workspaces[0]).id);
  await page.evaluate(() => (window as any).openMetricCollectors());
  await row(page, pick!.name).click();
  await detail(page).getByRole('tab', { name: 'Show Mode' }).click();
  await expect(detail(page).locator('.sm-row')).toHaveCount(rows.length, { timeout: 15_000 });
  await expect(detail(page).locator('.sm-row .sm-state').first()).toBeVisible();
  await expect(detail(page).locator('.sm-head .sm-search')).toBeVisible();
  await shoot(page, 'dialog-show-mode');
  // the list body: it scrolls on its own under the fixed head (scrolling is read-only)
  const first = detail(page).locator('.sm-row').first();
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeInViewport();
  await shoot(page, 'show-mode-list', detail(page));
});

// ---- the same master-detail view embedded as the Metric collectors tab of Workspace setup ----
test('the Metric collectors tab of Workspace setup', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  const j = await list(page);
  test.skip(!j.metricCollectors.length && !j.proposals.length, 'no collector and no proposal: the tab would only repeat the empty state');
  const sel = (j.metricCollectors.find((c) => c.status === 'approved') ?? j.metricCollectors[0] ?? j.proposals[0]).name;
  const wss = withMetrics((await getJson(page, '/api/workspaces')).workspaces);
  const w = await openLive(page, (wss[0] ?? (await getJson(page, '/api/workspaces')).workspaces[0]).id);
  await page.evaluate(([x, name]) => (window as any).openWsSetup(x, 'collectors', name), [w, sel]);
  const setup = page.locator('#wsSetup');
  await expect(setup).toBeVisible();
  const tb = setup.locator('.dtab[data-tab="collectors"]');
  await expect(tb).toHaveAttribute('aria-selected', 'true');
  await expect(tb).toHaveText('Metric collectors');
  // another tab (Runners) renders its own selected .md-row, so the asserts scope to the active host
  const host = setup.locator('.ws-host:not(.off)');
  await expect(host.locator(`.md-row.sel[data-name="${sel}"]`)).toBeVisible();
  await expect(host.locator('.md-detail [role=switch]')).toBeVisible();
  await expect(setup.locator('.dlg-foot')).toBeVisible(); // the tab has its own footer
  await shoot(page, 'wssetup-collectors', setup);
});

// The self-check: every png written exists and is non-trivially sized; the mapping lands in manifest-live.json.
test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of shots) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  if (!shots.length) throw new Error('the real data held none of the states this spec captures');
  writeFileSync(join(dir, 'manifest-live.json'), `${JSON.stringify(map, null, 2)}\n`);
});
