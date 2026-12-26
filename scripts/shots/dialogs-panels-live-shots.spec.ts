// Live screenshots of the small refactored dialogs (new workspace, choice) and the refactored panels
// (the Jobs flat list with its runner filter, the Metrics tiles at crit and warn, the panel zones) of
// a RUNNING Jarvis instance (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at
// before the UX refactor. Strictly read-only like the sibling metrics-dialog-live-shots.spec.ts, whose
// Metrics panel test already takes the whole-panel shots (live-panel.png, live-panel-failed.png): this
// spec captures only single-card close-ups of the Metrics tiles. Only what a viewer does: navigate,
// open and close dialogs and menus (X or Escape), open a popover to look, scroll. No field is ever
// filled, no choice button is clicked (answering would be a user decision), no row is dismissed, no
// filter item is picked (it persists to localStorage), nothing is saved, approved, deleted, started
// or stopped. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts scripts/shots/dialogs-panels-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the real data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance, whose env and data are the user's real ones.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('dialogs-panels');
needShotsDir();
// One running instance, one browser: the tests never race each other's dialogs or popovers.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
const wssOf = (page: Page) => getJson(page, '/api/workspaces') as Promise<{ workspaces: any[] }>;
const panelsOf = (page: Page, ws: string) => getJson(page, `/api/panels?ws=${encodeURIComponent(ws)}`) as Promise<any[]>;
const jobsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="jobs"]');
const metricsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="metrics"]');

// ---- the new-workspace dialog: opened through its real opener (the '+' tab button), never filled ----
test('the new-workspace dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  await openLive(page, wss[0].id);
  await page.locator('#tabs button[title="New workspace"]').click(); // opening changes nothing until CREATE is clicked
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  await expect(page.locator('label[for="wsName"]')).toHaveText('Name');
  await expect(page.locator('#wsProject')).toBeVisible();
  await expect(page.locator('#wsNotes')).toBeVisible();
  await expect(page.locator('#wsSquads')).toBeVisible();
  await expect(page.locator('#wsSquads input[type=radio]').first()).toBeVisible(); // the squad radios of renderWsSquads
  await bk.shoot(page, 'dialogs-newws', dlg);
  await dlg.locator('.dlg-x').click();
  await expect(dlg).not.toBeVisible();
});

// ---- the choice dialog: only a choice the live instance really holds pending. #choice is shown by
// choose() from a user action inside a live tab (a delete, an archive, a settings change); a pending
// ask of an agent renders in the Questions dialog instead (its dock pill in the corner) and never
// opens the choice. Nothing read-only can put one up, so
// the state is checked, not manufactured - and when one is up it is never answered or closed.
test('the choice dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  await openLive(page, wss[0].id);
  const dlg = page.locator('#choice[open]');
  if (!(await dlg.count()))
    test.skip(true, 'no choice is pending on the live instance: choose() only opens from a user action in a live tab, and the state cannot be manufactured read-only');
  await expect(page.locator('#choiceTitle')).toHaveText(/\S/);
  await expect(page.locator('#choiceQuestion')).toBeVisible();
  await expect(page.locator('#choiceButtons button').first()).toBeVisible();
  await bk.shoot(page, 'dialogs-choice', dlg);
});

// ---- the gear menu: the settings menu behind the gear button, the real items with their real
// ellipsis (U+2026). An item without an action (live: no archived workspaces) renders aria-disabled
// with its hint as a muted second line. Escape closes; no item is ever clicked.
test('the gear menu', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  await openLive(page, wss[0].id);
  await page.locator('#gear').click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass('open');
  for (const label of ['Archived workspaces…', 'Runners…', 'Metric collectors…', 'Connections…'])
    await expect(menu.getByRole('menuitem', { name: label, exact: true })).toBeVisible();
  const dis = menu.locator('button[aria-disabled="true"]');
  if (await dis.count()) await expect(dis.first().locator('.sub')).toContainText(/\S/); // the hint line
  await bk.shoot(page, 'gear-menu', menu);
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass('open');
});

// ---- the Jobs panel: the flat list only when the live data holds rows for it. A row watched for a
// pipeline item carries a parent and lives in that pipeline's panel instead (jobRows of
// public/js/panels/jobrows.js), so the panel state is recon'd through the panels API first.
test('the Jobs panel', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces.filter((w: any) => w.panels?.some((p: any) => p.panelId === 'jobs'));
  let pick: any = null;
  // A row the panel would collapse on does not count: every ended row collapses it (jobs.js), so the
  // visible flat list needs a running, waiting, queued, unknown or failed row to exist at all.
  for (const w of wss) {
    const rows = ((await panelsOf(page, w.id)).find((p: any) => p.kind === 'jobs')?.data?.rows ?? []).filter((r: any) => !r?.parent);
    if (rows.some((r: any) => !['done', 'stopped'].includes(r?.state))) { pick = w; break; }
  }
  test.skip(!pick, 'no workspace holds a non-ended job row outside a pipeline: every flat list the live data holds is done-only and the panel collapses on it by design');
  await openLive(page, pick.id);
  const sec = jobsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  await expect(sec.locator('li.jr').first()).toBeVisible();
  await expect(sec.locator('li.jr .runner-source').first()).toBeVisible(); // the Runner column
  await expect(sec.locator('.pn-sum-w .chip').first()).toBeVisible(); // the header count chips (waits out the head's own poll)
  // The filter button exists only while two or more runners hold rows (jobs.js): assert it only when the live data holds it, like the sibling filter test's own guard
  if (await sec.locator('.jf').count()) await expect(sec.locator('.jf')).toHaveText(/^Runner:/);
  await bk.shoot(page, 'panels-jobs', sec); // the x of a row is never clicked: dismissing is forbidden
});

// ---- the runner filter popover, open for a look only: picking an item would persist to
// localStorage (setPanelUi), so it is opened, asserted and closed with Escape.
test('the runner filter of the Jobs panel', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces.filter((w: any) => w.panels?.some((p: any) => p.panelId === 'jobs'));
  test.skip(!wss.length, 'no workspace has a Jobs panel');
  await openLive(page, wss[0].id);
  const sec = jobsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  const jfBtn = sec.locator('button.jf');
  test.skip(!(await jfBtn.count()), 'no filter button: fewer than two runners have jobs');
  const pop = page.locator('.jf-pop');
  await jfBtn.click();
  await expect(pop).toBeVisible();
  const opts = pop.locator('button[role=option]');
  await expect(opts.first()).toContainText('All runners');
  await expect(pop.locator('button[role=option][aria-selected="true"]').first()).toBeVisible(); // the current pick
  await bk.shoot(page, 'jobs-filter-open', pop);
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
});

// ---- the banner line above the Jobs list: rendered only for a stale or failed selected runner
// filter, a failed check, or a restart without one. Selecting a filter item is forbidden, so the
// state is taken as the live data and the real localStorage hold it, never made.
test('the banner of the Jobs panel', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces.filter((w: any) => w.panels?.some((p: any) => p.panelId === 'jobs'));
  test.skip(!wss.length, 'no workspace has a Jobs panel');
  await openLive(page, wss[0].id);
  const sec = jobsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  const b = sec.locator('.jb');
  if (!(await b.count()))
    test.skip(true, 'the selected runner filter is neither stale nor failed and the check passes: the banner state is not held, and picking a filter item to force it is forbidden');
  await expect(b.first()).toContainText(/\S/);
  await bk.shoot(page, 'jobs-banner', sec);
});

// ---- the Metrics tiles: a single-card close-up per level, only when the real data holds it (the
// collectors live spec already owns the whole-panel shots). The API is recon'd for a workspace with a
// warn or bad metric, and the DOM has the final say: an overridden or hidden metric shows no tile.
test('the Metrics tiles at crit and warn', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces.filter((w: any) => w.panels?.some((p: any) => p.panelId === 'metrics'));
  let pick: any = null;
  for (const w of wss) {
    const srcs = (await panelsOf(page, w.id)).find((p: any) => p.kind === 'metrics')?.data?.sources ?? [];
    if (srcs.some((s: any) => (s.metrics ?? []).some((m: any) => m.state === 'bad' || m.state === 'warn'))) { pick = w; break; }
  }
  test.skip(!pick, 'every metric sits at ok: the crit and warn tile states are not held by the live data');
  await openLive(page, pick.id);
  const sec = metricsBlock(page);
  await expect(sec).toBeVisible({ timeout: 30_000 });
  await expect(sec.locator('.ms').first()).toBeVisible({ timeout: 30_000 });
  const crit = sec.locator('.ms .mt.lv-bad').first();
  if (await crit.count()) {
    await expect(crit).toHaveAttribute('role', 'group'); // the level is the colour, the label names it
    await expect(crit).toHaveAttribute('aria-label', /Critical/);
    const card = crit.locator('xpath=..'); // tiles are direct children of their card
    await expect(card).toHaveClass(/^ms st-/);
    await bk.shoot(page, 'panels-metrics-crit', card);
  }
  const warn = sec.locator('.ms .mt.lv-warn').first();
  if (await warn.count()) {
    await expect(warn).toHaveAttribute('role', 'group');
    await expect(warn).toHaveAttribute('aria-label', /Warning/);
    const card = warn.locator('xpath=..');
    await expect(card).toHaveClass(/^ms st-/);
    await bk.shoot(page, 'panels-metrics-warn', card);
  }
});

// ---- the panel zones: one viewport-sized shot of the full stack (Jobs, Metrics, the pipeline
// section, open items, the log under it) of the workspace with the most panels, as the user sees it.
test('the panel zones', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  const pick = [...wss].sort((a: any, b: any) => (b.panels?.length ?? 0) - (a.panels?.length ?? 0))[0];
  test.skip(!pick?.panels?.length, 'no workspace has a panel');
  await openLive(page, pick.id);
  const stack = page.locator('#panels');
  await expect(stack).toBeVisible({ timeout: 30_000 });
  const heads = stack.locator('.pn-tog');
  await expect(heads.first()).toBeVisible();
  expect(await heads.count(), 'the stack must show section headers').toBeGreaterThanOrEqual(2);
  await bk.shoot(page, 'panels-zones'); // no target: the whole viewport is the state
});

// ---- the md viewer: the first served .md link any workspace log carries, opened read-only by its
// plain click (the viewer replaces its own content, nothing is written). The user-reported bug: a
// relative image src inside the opened md must resolve against the md file own directory and paint -
// on an instance older than the fix the broken img has no src at all, so this case is red until landed.
test('the md viewer paints the relative images of the opened md', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  let hit: { id: string; n: number } | null = null;
  for (const w of wss) {
    await openLive(page, w.id);
    const links = page.locator('#log a[href^="/api/local-file?path="]');
    const count = await links.count();
    for (let i = 0; i < count && !hit; i++)
      if (decodeURIComponent((await links.nth(i).getAttribute('href')) ?? '').endsWith('.md')) hit = { id: w.id, n: i };
    if (hit) break;
  }
  test.skip(!hit, 'no workspace log carries a served .md link: the viewer state is not held by the live data');
  await openLive(page, hit!.id);
  await page.locator('#log a[href^="/api/local-file?path="]').nth(hit!.n).click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  const imgs = page.locator('#mdBody img');
  test.skip(!(await imgs.count()), 'the opened md holds no image: the relative-src state is not held by the live data');
  await expect.poll(() => imgs.evaluateAll((ns) => Math.min(...ns.map((n) => (n as HTMLImageElement).naturalWidth))), { timeout: 30_000 }).toBeGreaterThan(0); // a relative src the resolver missed never sets src, so the img paints 0x0
  await bk.shoot(page, 'dialogs-mdview', page.locator('#mdview'));
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
});

// ---- the docs viewer geometry (user-reported): the window box must persist globally and come back
// after a reload - before the fix the geometry was page-lifetime only and every reload recentered the
// dialog. Read-only for the instance: the drag is a viewer action, the box lives in the browser
// profile this test itself launched, nothing reaches the server.
test('the docs viewer restores its moved geometry after a reload', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  let hit: { id: string; n: number } | null = null;
  for (const w of wss) {
    await openLive(page, w.id);
    const links = page.locator('#log a[href^="/api/local-file?path="]');
    const count = await links.count();
    for (let i = 0; i < count && !hit; i++)
      if (decodeURIComponent((await links.nth(i).getAttribute('href')) ?? '').endsWith('.md')) hit = { id: w.id, n: i };
    if (hit) break;
  }
  test.skip(!hit, 'no workspace log carries a served .md link: the viewer state is not held by the live data');
  await openLive(page, hit!.id);
  const md = page.locator('#log a[href^="/api/local-file?path="]').nth(hit!.n);
  const href = (await md.getAttribute('href'))!; // the reload click re-finds the link by its href: a fresh non-md link can shift the index
  await md.click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  const view = page.locator('#mdview');
  const hb = (await view.locator('.dlg-head').boundingBox())!;
  await page.mouse.move(hb.x + 24, hb.y + 24); // on the title text: the head buttons live at the right end
  await page.mouse.down();
  await page.mouse.move(hb.x + 144, hb.y + 64, { steps: 4 }); // off the center, a move the reload must remember
  await page.mouse.up();
  const moved = (await view.boundingBox())!;
  expect(moved.x).toBeGreaterThan(0); // the drag really moved the window
  await page.locator('#mdview .dlg-x').click();
  await page.reload();
  await openLive(page, hit!.id); // the reload keeps the workspace; the wait inside rides out the replay
  await page.locator(`#log a[href="${href.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`).last().click(); // .last: the same href can name the file in more than one log line
  await expect(page.locator('#mdview[open]')).toBeVisible();
  expect(await view.boundingBox()).toEqual(moved); // the stored box came back, not the centered default
  await bk.shoot(page, 'dialogs-mdview-geometry', view);
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
});

// ---- the md viewer strip (W5): open documents and unread reports are the tabs of ONE
// workspace-style strip. Read-only like the md viewer tests above: the tabs come from the .md links
// the live logs carry, opened by their plain click. A queued report would dequeue on its click (a
// real user action), so an unread tab is only asserted and shot when the live queue already names
// one - the poll renders it as a dotted tab without any click.
test('the md viewer strip with several tabs', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const wss = (await wssOf(page)).workspaces;
  let hit: { id: string; links: string[] } | null = null;
  for (const w of wss) {
    await openLive(page, w.id);
    const links = page.locator('#log a[href^="/api/local-file?path="]');
    const count = await links.count();
    const md: string[] = [];
    for (let i = 0; i < count && md.length < 2; i++)
      if (decodeURIComponent((await links.nth(i).getAttribute('href')) ?? '').endsWith('.md')) md.push((await links.nth(i).getAttribute('href'))!);
    if (md.length === 2) { hit = { id: w.id, links: md }; break; }
  }
  test.skip(!hit, 'no workspace log carries two served .md links: the strip state is not held by the live data');
  await openLive(page, hit!.id);
  await page.locator(`#log a[href="${hit!.links[0]}"]`).last().click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await page.locator('#mdCollapse').click(); // the centered dialog covers the chat: dock before the second link
  await page.locator(`#log a[href="${hit!.links[1]}"]`).last().click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  const tabs = page.locator('#mdStrip .md-tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.filter({ has: page.locator('.md-x') })).toHaveCount(2); // two open-file tabs with their crosses
  await expect(tabs.last()).toHaveClass(/active/); // the newcomer is the active one
  await expect(page.locator('#mdSub')).toHaveText('2 open');
  const unread = await page.locator('#mdStrip .md-dot:not([hidden])').count();
  if (unread) await expect(page.locator('#mdSub')).toContainText('unread'); // a queued report of the live data rides the same strip as a dotted tab
  await bk.shoot(page, 'dialogs-mdview-strip', page.locator('#mdview'));
  await page.locator('#mdview .dlg-x').click();
  await expect(page.locator('#mdview[open]')).toHaveCount(0);
});

// The self-check: every png written exists and is non-trivially sized; the mapping merges into manifest-live.json.
test.afterAll(() => bk.done());
