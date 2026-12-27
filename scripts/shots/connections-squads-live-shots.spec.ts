// Live screenshots of the Connections dialog and the Squads dialogs (the list and the squad edit) of
// a RUNNING Jarvis instance (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at in
// the real data. The sibling scripts/shots/connections-shots.spec.ts and scripts/shots/squads-shots.spec.ts
// manufacture their states on a throwaway server (a seeded gateway with three models, a Night shift
// squad, an open add form, dirty footers); this spec captures only the states the real data already
// holds, and is strictly read-only: it opens the dialogs through the same entries a user does (the
// gear menu, the openSquads testhook, the EDIT of a squad row), selects rows and view tabs, and never
// touches a field. TEST CONNECTION fires an external request and is only ever looked at; nothing is
// saved, created, deleted or defaulted. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npm run shots:ui-live
// (or: npx playwright test -c scripts/shots/live-shots.config.ts connections-squads-live-shots.spec.ts)
// Every capture is preceded by DOM assertions of the state it names; the afterAll check of the lib
// fails the run unless every png written exists and is non-trivially sized, and merges the state ->
// png mapping into manifest-live.json. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for
// a live instance, whose env and data are the user's real ones. The exceptions are the cases that
// type a word, flip a switch or click a REMOVE to light the SAVE and then discard the draft at the
// close; no save ever fires in any of them, so the record stays untouched like everywhere else.
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

// The live instance serves the checkout it was started from, which may predate this branch. The css
// under test is served from THIS checkout instead, through the test browser alone (the pipe-panel
// spec's routeFix): the server itself is only read (GETs), never written, restarted or reconfigured.
const fixed = (rel: string) => fileURLToPath(new URL(`../../public/css/${rel}`, import.meta.url));
test.beforeEach(({ page }) => { page.route('**/css/connections.css', (r) => r.fulfill({ path: fixed('connections.css') })); page.route('**/css/squads.css', (r) => r.fulfill({ path: fixed('squads.css') })); });

const bk = makeShots('connections-squads');
needShotsDir();
// One running instance, one browser: the tests never race each other's dialogs.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file.
type Conn = { id: string; name: string; models: { id: string }[]; effortMap?: Record<string, string>; harness?: string };
type Squad = { id: string; name: string; costCeilingUsd?: number; roles?: unknown[]; logists?: unknown[]; arbiter?: { model?: string; connection?: string; effort?: string } | null };
const connsOf = async (page: Page) => ((await getJson(page, '/api/connections')).connections ?? []) as Conn[];
const squadsOf = async (page: Page) => {
  const j = await getJson(page, '/api/squads');
  return { squads: (j.squads ?? []) as Squad[], def: j.defaultSquadId as string };
};
const anyWs = async (page: Page) => (await getJson(page, '/api/workspaces')).workspaces[0];

const connDlg = (page: Page) => page.locator('#connections');
const sqDlg = (page: Page) => page.locator('#squads');
const editDlg = (page: Page) => page.locator('#squadEdit');

// ---- the Connections dialog: the gear-menu entry, the master-detail of the real connections, the
// form of the selected one with its model rows, harness and effort map. The fixture spec seeds a
// three-model gateway with reset percents and a live token count; the real data decides what shows.
test('the Connections dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1300 });
  const conns = await connsOf(page);
  const c = conns.find((x) => Array.isArray(x.models) && x.models.length);
  test.skip(!c, 'no connection with a model list: the real data holds no connections-dialog state');
  await openLive(page, (await anyWs(page)).id);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: /Connections/ }).click();
  await expect(connDlg(page)).toBeVisible();
  const row = connDlg(page).locator('.cd-row').filter({ hasText: c!.name });
  await expect(row).toBeVisible();
  await row.click(); // a row pick loads its stored values into the form; nothing is edited
  const d = connDlg(page).locator('#connDetail');
  await expect(d.getByLabel('Name')).toHaveValue(c!.name);
  await expect(connDlg(page).locator('.cf-model')).toHaveCount(c!.models.length);
  // the id column ellipsises a long id on purpose: its full value must ride the title tooltip
  for (let i = 0; i < c!.models.length; i++) {
    const idIn = d.locator('.cf-model .cf-mid').nth(i);
    await expect(idIn).toHaveAttribute('title', c!.models[i].id);
  }
  // no placeholder of a model row may clip mid-word: a canvas ruler must fit every one in its field
  const clipped = await d.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.cf-grid input:not([type="checkbox"])')].filter((inp) => {
    const ph = (inp as HTMLInputElement).placeholder;
    if (!ph) return false;
    const cs = getComputedStyle(inp), ps = getComputedStyle(inp, '::placeholder');
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${ps.fontSize} ${ps.fontFamily}`;
    return ctx.measureText(ph).width > inp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }).length);
  expect(clipped, 'model-row placeholders that do not fit their field').toBe(0);
  // the Squads General two-column sections (Q24 B) and the baseline fixes, all read-only here
  for (const t of ['Identity', 'Endpoint', 'Models', 'Effort map']) await expect(d.locator('.se-sec-t', { hasText: t })).toBeVisible();
  // a body tall enough shows every section; on a longer model list the Effort map section would sit
  // below the fold, so the scroll (a view switch) puts it in the picture before the capture
  await d.locator('.se-sec-t', { hasText: 'Effort map' }).scrollIntoViewIfNeeded();
  await expect(connDlg(page).locator('#connList .cd-legend')).toHaveText('reachable at last check');
  await expect(d.locator('.cf-ro')).toHaveText('Claude Code'); // harness is read-only text
  await expect(d.getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible(); // never clicked: it fires an external request
  await expect(connDlg(page).locator('.dlg-foot')).toContainText('DELETE CONNECTION'); // never clicked
  if (c!.effortMap && c!.effortMap.medium && c!.effortMap.medium !== 'medium')
    await expect(d.getByLabel('medium sends')).toHaveValue(c!.effortMap!.medium); // the real effort map of the gateway
  await page.mouse.move(1, 1); // the row click parks the pointer: no hover state in the shot
  await bk.shoot(page, 'connections-dialog', connDlg(page));
  // the labeled Context limits expander of a model row: a view switch, captured whatever the caption
  const model = connDlg(page).locator('.cf-model').first();
  const rx = model.getByRole('button', { name: /Context limits/ });
  if (await rx.count()) {
    await rx.click();
    await expect(model.locator('.cf-rx')).toBeVisible();
    await bk.shoot(page, 'connections-model-reset', connDlg(page));
  }
  await page.keyboard.press('Escape');
  await expect(connDlg(page)).not.toBeVisible();
});

// ---- the Anthropic login pane (Q2 C): the built-in row click opens the stored-form parity pane:
// read-only identity rows without the Models row, the read-only endpoint block with its disabled
// TEST CONNECTION, the shared models table (the live record's catalog, seeded by the boot) and the
// Settings block with the effort map. Strictly read-only like the rest: the row click and the Context
// limits expander are view switches; no field is typed, nothing saved.
test('the Anthropic login pane', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openLive(page, (await anyWs(page)).id);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: /Connections/ }).click();
  await expect(connDlg(page)).toBeVisible();
  const loginRow = connDlg(page).locator('.cd-row.login');
  await expect(loginRow).toContainText('Anthropic login');
  await loginRow.click(); // the row pick opens the login pane; nothing is edited
  const d = connDlg(page).locator('#connDetail');
  await expect(connDlg(page).locator('.dlg-sub')).toHaveText('Anthropic login');
  await expect(d.locator('.lg-name')).toHaveText('Anthropic login');
  await expect(d.locator('.lg-head .chip')).toHaveText('Built in');
  for (const t of ['Your own Claude CLI login; not a stored connection', 'Claude Code', 'every squad that picks no connection']) await expect(d).toContainText(t);
  await expect(d.locator('.se-l', { hasText: 'Models' })).toHaveCount(0); // the Models row is gone (Q4 A)
  await expect(d).toContainText('none: your own Claude CLI login'); // the read-only endpoint block
  await expect(connDlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeDisabled();
  // the models table: the live catalog of the record, at least the boot-seeded triple
  expect(await d.locator('.cf-model').count()).toBeGreaterThanOrEqual(3);
  await expect(connDlg(page).getByRole('button', { name: 'SAVE', exact: true })).toBeVisible(); // never clicked
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'connections-login-pane', connDlg(page));
  // the Context limits expander of the first model row: a view switch, captured open
  const first = d.locator('.cf-model').first();
  await first.getByRole('button', { name: /Context limits/ }).click();
  await expect(first.locator('.cf-rx')).toBeVisible();
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'connections-login-reset', connDlg(page));
  await page.keyboard.press('Escape'); // clean: no field was touched
  await expect(connDlg(page)).not.toBeVisible();
});

// ---- the user-reported dialog bugs, fixed (the connstyle rule): the login pane's SAVE is
// ghost+disabled on open and lights up on the first edit, and the close X turns the footer into the
// one-row ask ("Unsaved changes:" + DISCARD + KEEP EDITING on a single line, both buttons fully
// inside the dialog). The typed word is discarded: no save ever fires.
test('the login pane SAVE follows the dirty rule and the unsaved-changes ask stays one row', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1512, height: 982 });
  await openLive(page, (await anyWs(page)).id);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: /Connections/ }).click();
  const dlg = connDlg(page);
  await expect(dlg).toBeVisible();
  await dlg.locator('.cd-row.login').click();
  const save = dlg.getByRole('button', { name: 'SAVE', exact: true });
  await expect(save).toBeDisabled(); // ghost + disabled on open: the pane is clean
  await expect(save).toHaveClass(/^btn$/);
  await dlg.locator('#connDetail').getByLabel('medium sends').fill('high'); // the edit that lights it
  await expect(save).toBeEnabled();
  await expect(save).toHaveClass(/^btn pri$/);
  await dlg.locator('.dlg-x').click(); // the ask replaces the footer
  const foot = dlg.locator('.dlg-foot');
  await expect(foot).toContainText('Unsaved changes:');
  const boxes = await Promise.all(['.cf-fq', 'button:has-text("DISCARD")', 'button:has-text("KEEP EDITING")']
    .map((s) => foot.locator(s).boundingBox()));
  const centers = boxes.map((b) => b!.y + b!.height / 2);
  for (const c of centers) expect(Math.abs(c - centers[0]), 'the ask renders as one horizontal line').toBeLessThan(1);
  const fr = (await foot.boundingBox())!;
  for (const b of boxes) { // nothing grows past the footer into the dialog's overflow clip
    expect(b!.y).toBeGreaterThanOrEqual(fr.y);
    expect(b!.y + b!.height).toBeLessThanOrEqual(fr.y + fr.height);
  }
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'connections-login-ask-row', dlg);
  await foot.getByRole('button', { name: 'DISCARD' }).click(); // discard closes; the record is untouched
  await expect(dlg).not.toBeVisible();
});

// ---- the Squads list: one row per real squad, the Default column, the checked radio of the default
// squad and the summary line of each row. ADD SQUAD opens the empty form and is never clicked.
test('the Squads list dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  const { squads, def } = await squadsOf(page);
  test.skip(!squads.length, 'no squad: the real data holds no squads-list state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads()); // the testhook the gear menu item calls
  await expect(sqDlg(page)).toBeVisible();
  await expect(sqDlg(page).locator('.dlg-sub')).toHaveText('Teams of agents and the connections they use');
  await expect(sqDlg(page).locator('.sq-head')).toHaveText('Default');
  await expect(sqDlg(page).locator('.sq-row')).toHaveCount(squads.length);
  for (const s of squads) {
    const row = sqDlg(page).locator('.sq-row').filter({ hasText: s.name });
    await expect(row.locator('input[type="radio"]')).toBeVisible();
    await expect(row.locator('input[type="radio"]')).toBeChecked({ checked: s.id === def }); // the radio marks the default; changing it is a save, never touched
    await expect(row.locator('.sp-sub')).toContainText(`ceiling $${s.costCeilingUsd ?? 0}, ${(s.roles ?? []).length} roles, ${(s.logists ?? []).length} logists`);
  }
  await expect(sqDlg(page).locator('.sq-add')).toHaveText('ADD SQUAD'); // never clicked: the empty form is a fixture state
  // content-sized like the connections dialog's ADD MODEL, left-aligned with the rows, not a full-width bar (user report)
  const addBox = await sqDlg(page).locator('.sq-add').boundingBox();
  const rowBox = await sqDlg(page).locator('.sq-row').first().boundingBox();
  expect(Math.round(addBox!.x)).toBe(Math.round(rowBox!.x));
  expect(addBox!.width).toBeLessThan(rowBox!.width);
  await expect(sqDlg(page).locator('.sq-note')).toContainText('The default squad is preselected');
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-list', sqDlg(page));
});

// ---- the squad edit dialog on the squad with the most set fields (an arbiter on a connection beats
// an empty one): the EDIT of a row loads its stored values into the form. Every tab is a view switch;
// no chip, input or DELETE SQUAD is ever touched, so the dialog stays clean and Escape closes it.
test('the squad edit dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { squads } = await squadsOf(page);
  const s = [...squads].sort((a, b) => (b.arbiter ? 1 : 0) - (a.arbiter ? 1 : 0))[0];
  test.skip(!s, 'no squad: the real data holds no squad-edit state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  const row = sqDlg(page).locator('.sq-row').filter({ hasText: s!.name });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText(s!.name);
  for (const t of ['General', 'Roles', 'Logists', 'Skills', 'Tools']) await expect(editDlg(page).getByRole('tab', { name: t })).toBeVisible();
  const g = editDlg(page);
  await expect(g.getByLabel('Squad name')).toHaveValue(s!.name);
  await expect(g.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled(); // clean on open: ghost+disabled (the connstyle rule)
  await expect(g.getByLabel('Cost ceiling, USD')).toHaveValue(String(s!.costCeilingUsd ?? ''));
  if (s!.arbiter?.connection) await expect(g.getByLabel('Arbiter connection')).toHaveValue(s!.arbiter.connection);
  if (s!.arbiter?.model) await expect(g.getByLabel('Arbiter model')).toHaveValue(s!.arbiter.model);
  if (s!.arbiter?.effort) await expect(g.getByLabel('Arbiter effort')).toHaveValue(s!.arbiter.effort);
  await expect(g.getByRole('button', { name: 'DELETE SQUAD' })).toBeVisible(); // never clicked
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-general', g);
  // the Roles tab: the real role rows (id, description, connection summary); EDIT stays unclicked
  await g.getByRole('tab', { name: 'Roles' }).click();
  await expect(g.locator('.se-lcount')).toHaveText(`${(s!.roles ?? []).length} roles`);
  await expect(g.locator('.se-item .se-id').first()).toBeVisible();
  await bk.shoot(page, 'squads-edit-roles', g);
  // the Logists tab: the collapsed summary rows of the real logists (id, description, meta line), the
  // user-reported rendering bug fixed; the EDIT click and CLOSE are view switches, no field is touched
  test.skip(!(s!.logists ?? []).length, 'no squad with a logist: the real data holds no squad-edit-logists state');
  await g.getByRole('tab', { name: 'Logists' }).click();
  await expect(g.locator('.se-lcount')).toHaveText(`${(s!.logists ?? []).length} logists`);
  await expect(g.locator('.se-item')).toHaveCount((s!.logists ?? []).length);
  await expect(g.locator('.se-item.open')).toHaveCount(0); // every row collapsed, no form open
  await expect(g.locator('.se-item .se-sum').first()).toBeVisible();
  await expect(g.locator('.se-item').first().getByRole('button', { name: 'EDIT' })).toBeVisible();
  await expect(g.locator('.se-lhead .se-lnote')).toHaveText('Server catalog lives in the Tools tab');
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-logists', g);
  // the row expands in place into the form, one at a time, and CLOSE collapses it back
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(1);
  await expect(g.locator('.se-form .se-rhead', { hasText: 'editing' })).toBeVisible();
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-logists-open', g);
  await g.locator('.se-form').getByRole('button', { name: 'CLOSE' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(0); // collapsed back, still clean
  await page.keyboard.press('Escape'); // clean: no field was touched
  await expect(editDlg(page)).not.toBeVisible();
});

// ---- the user-reported squad dialog bugs, fixed: the edit dialog is 1100px wide (the squads list
// keeps its 800px) and the fields of the column .se-rf cells of a role card sit at their designed
// heights (about 32px), no input or select stretched to a 200px flex basis. Read-only like the rest:
// the EDIT click and the tab switch are view switches; no field is touched, so Escape closes it clean.
test('the squad edit dialog width and the role card field heights', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 }); // >= 1171: the 1100px width renders uncapped
  const { squads } = await squadsOf(page);
  const s = squads.find((x) => (x.roles ?? []).length);
  test.skip(!s, 'no squad with a role: the real data holds no squad-edit role-card state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  expect((await g.boundingBox())!.width).toBe(1100); // min(1100px, 94vw): the 1100px cap wins at 1280
  // the open role form: every input, select and textarea of a .se-rf cell stays at its designed height
  // (an input or select about 32px, the two-row Description textarea 44px), not stretched to a flex basis
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(1);
  const bad = await g.evaluate((d) => {
    const fields = [...d.querySelectorAll<HTMLElement>('.se-form .se-rf input, .se-form .se-rf select, .se-form .se-rf textarea')];
    return fields.filter((f) => f.clientHeight > 60 || (f.tagName !== 'TEXTAREA' && f.clientHeight < 24)).map((f) => `${f.tagName.toLowerCase()}: ${f.clientHeight}px`);
  });
  expect(bad, 'role card fields away from their designed height').toEqual([]);
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-role-card', g);
  await g.locator('.se-form').getByRole('button', { name: 'CLOSE' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(0); // collapsed back, still clean
  await page.keyboard.press('Escape'); // clean: no field was touched
  await expect(g).not.toBeVisible();
});

// ---- the user report: the role editor's connection picker listed "Anthropic login" twice (the
// reserved login rode both the select's own empty option and the option list). The pin, on the real
// data: the Role connection select holds the login exactly once (first, value '') and one option per
// stored connection, no duplicates. Read-only: the EDIT click is a view switch, no field is touched.
test('the role editor connection picker lists the login once and each real connection once', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { squads } = await squadsOf(page);
  const s = squads.find((x) => (x.roles ?? []).length);
  test.skip(!s, 'no squad with a role: the real data holds no role-connection-picker state');
  const conns = await connsOf(page);
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(1);
  const opts = await g.locator('.se-form').getByLabel('Role connection').locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent })));
  expect(opts.filter((o) => o.text === 'Anthropic login'), 'the reserved login listed once').toEqual([{ value: '', text: 'Anthropic login' }]);
  expect(opts[0], 'the login pinned first, like the connections dialog list').toEqual({ value: '', text: 'Anthropic login' });
  expect(opts.slice(1), 'one option per stored connection, no duplicates').toEqual(conns.map((c) => ({ value: c.id, text: c.name })).sort((a, b) => a.text.localeCompare(b.text)));
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-role-conn-picker', g);
  await g.locator('.se-form').getByRole('button', { name: 'CLOSE' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(0); // collapsed back, still clean
  await page.keyboard.press('Escape'); // clean: no field was touched
  await expect(g).not.toBeVisible();
});

// ---- the effort map surfaces of the squad edit dialog (Q26): the permanent effect line under the
// Arbiter Effort select, the hover/focus popover with the whole map, and the "Effective efforts"
// summary at the bottom of General. Read-only like the rest: a focus and a scroll are view switches,
// no field is touched, so Escape still closes the dialog clean.
test('the effort map surfaces of the squad edit dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { squads } = await squadsOf(page);
  const mapped = new Set((await connsOf(page)).filter((c) => c.effortMap && Object.keys(c.effortMap).length).map((c) => c.id));
  const s = squads.find((x) => x.arbiter?.connection && mapped.has(x.arbiter!.connection!));
  test.skip(!s, 'no squad with the arbiter on a mapped connection: the real data holds no effort-map state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  const row = sqDlg(page).locator('.sq-row').filter({ hasText: s!.name });
  await row.getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  const c = (await connsOf(page)).find((x) => x.id === s!.arbiter!.connection)!;
  const w = s!.arbiter!.effort ?? 'medium';
  await expect(g.getByLabel('Arbiter effort')).toHaveValue(w);
  await expect(g.locator('.se-effline')).toHaveText(`${w} sends '${c.effortMap![w] ?? w}' to ${c.name}`);
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-effort-line', g);
  // the popover: focus is a view switch, the whole map with the current row lit
  await g.getByLabel('Arbiter effort').focus();
  const pop = g.locator('.se-effpop');
  await expect(pop).toBeVisible();
  await expect(pop.locator('.se-effrow')).toHaveCount(3);
  await bk.shoot(page, 'squads-edit-effort-popover', g);
  await g.getByLabel('Arbiter effort').blur();
  // the summary block: one read-only row per arbiter, role and logist of the real squad
  await expect(g.locator('.se-effsum-r')).toHaveCount(1 + (s!.roles ?? []).length + (s!.logists ?? []).length);
  await g.locator('.se-effsum').scrollIntoViewIfNeeded();
  await bk.shoot(page, 'squads-edit-effort-summary', g);
  await page.keyboard.press('Escape'); // clean: no field was touched
  await expect(g).not.toBeVisible();
});

// ---- the user-reported Skills dropdown bugs, fixed: the popup of the role form's Skills field spans
// the field's own width (never a narrower content-based sliver), and every popup row carries its
// checkbox at the row's right edge - the text-left box-right arrangement of the Workspace setup
// metric rows - not glued to the name. Read-only like the rest: the EDIT click and the dropdown
// open are view switches, no checkbox is ever toggled, so the dialog still closes clean.
test('the Skills dropdown of the role form: the popup spans its field, the boxes sit at the row right edge', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { squads } = await squadsOf(page);
  const cat = ((await getJson(page, '/api/squads')).skillsCatalog ?? []) as { name: string }[];
  const s = squads.find((x) => (x.roles ?? []).length);
  test.skip(!s || !cat.length, 'no squad with a role and a skills catalog: the real data holds no skills-dropdown state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  await expect(g.locator('.se-item.open')).toHaveCount(1);
  const field = g.locator('.se-form button[aria-label="Skills"]');
  await expect(field).toBeVisible();
  const fw = (await field.boundingBox())!.width;
  await field.click(); // opens the popup: a view switch, nothing is toggled
  const pop = g.locator('.se-pop');
  await expect(pop).toBeVisible();
  expect(Math.abs((await pop.boundingBox())!.width - fw), 'the popup is not the width of its own field').toBeLessThanOrEqual(1);
  const bad = await pop.evaluate((p) =>
    [...p.querySelectorAll<HTMLElement>('.se-pop-item')].filter((it) => {
      const cb = it.querySelector('input')!.getBoundingClientRect();
      const nm = it.querySelector('.se-pop-name')!.getBoundingClientRect();
      const ir = it.getBoundingClientRect();
      return !(cb.right <= ir.right - 10 && cb.left > nm.right && cb.left > ir.left + ir.width / 2);
    }).map((it) => it.textContent));
  expect(bad, 'popup rows whose checkbox is not at the row right edge').toEqual([]);
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-skills-pop', g);
  await page.keyboard.press('Escape'); // the popup eats the first Escape (the app-level handler)
  await expect(pop).toHaveCount(0);
  await page.keyboard.press('Escape'); // nothing was touched: the dialog closes with no guard
  await expect(g).not.toBeVisible();
});

// ---- the user-reported Skills dropdown scroll bug, fixed: a long checkbox list used to grow the
// popup past the dialog frame (which clips its children) with no scrollbar of its own; the popup now
// caps at min(420px, 60vh), scrolls its own list (the wheel, and a focused checkbox via Tab), and
// paints a visible thumb. Strictly read-only like its sibling: the popup is only opened and scrolled.
test('the Skills dropdown of the role form: a long list caps the popup and scrolls inside it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { squads } = await squadsOf(page);
  const s = squads.find((x) => (x.roles ?? []).length);
  test.skip(!s, 'no squad with a role: the real data holds no skills-dropdown state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  const field = g.locator('.se-form button[aria-label="Skills"]');
  await expect(field).toBeVisible();
  await field.click(); // opens the popup: a view switch, nothing is toggled
  const pop = g.locator('.se-pop');
  await expect(pop).toBeVisible();
  test.skip(!(await pop.locator('.se-pop-item').count()), 'no skills rows in the popup: the real data holds no skills-dropdown state');
  // the cap and the scroll rule are pinned even on a short list (the css is served from this checkout)
  const style = await pop.evaluate((el) => {
    const cs = getComputedStyle(el);
    const p = el.getBoundingClientRect(), d = el.closest('dialog')!.getBoundingClientRect();
    return { overflowY: cs.overflowY, maxH: cs.maxHeight, inFrame: p.top >= d.top - 1 && p.bottom <= d.bottom + 1 };
  });
  expect(style.overflowY).toBe('auto');
  expect(style.maxH).not.toBe('none');
  expect(style.inFrame).toBe(true);
  // the wheel scroll and the scrolled shot need a list long enough to overflow the cap
  test.skip(!(await pop.evaluate((el) => el.scrollHeight > el.clientHeight + 1)), 'the real data holds no overflowing skills list');
  const mid = await pop.evaluate((el) => {
    const p = el.getBoundingClientRect();
    return { x: p.left + p.width / 2, y: p.top + p.height / 2 };
  });
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => pop.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await bk.shoot(page, 'squads-edit-skills-pop-scroll', g);
  await page.keyboard.press('Escape'); // the popup eats the first Escape (the app-level handler)
  await expect(pop).toHaveCount(0);
  await page.keyboard.press('Escape'); // nothing was touched: the dialog closes with no guard
  await expect(g).not.toBeVisible();
});

// ---- the user-reported Skills tab group-toggle bugs, fixed: one click of a group head's master
// switch flips every member row of the group in the same action (the pre-fix code recomputed the
// group state per row, so one click turned only the first skill off and the next click turned it
// back on), and the head switch sits vertically centered on its fixed two-line row. A write
// exception like the dirty-rule case: the flips light the SAVE but every change is discarded at the
// close, no save ever fires, so the record stays untouched like everywhere else.
test('the Skills tab group master switch flips its whole group and the head switch centers on its row', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const cat = ((await getJson(page, '/api/squads')).skillsCatalog ?? []) as { name: string; source: string }[];
  const { squads } = await squadsOf(page);
  const groups = [...new Set(cat.map((e) => e.source))].filter((src) => src !== 'jarvis-skills')
    .map((source) => ({ source, names: cat.filter((e) => e.source === source).map((e) => e.name) }))
    .sort((a, b) => b.names.length - a.names.length);
  const grp = groups[0];
  test.skip(!squads.length || !grp || grp.names.length < 2, 'no squad with a multi-skill group: the real data holds no skills group-toggle state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: squads[0].name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Skills' }).click();
  await g.getByRole('button', { name: 'Expand all' }).click(); // the member rows must show for the flip pass
  const label = grp!.source === 'user skills' ? 'user skills' : grp!.source.split('@')[0];
  const head = g.locator('.se-skill-grp').filter({ hasText: label });
  await expect(head).toBeVisible();
  const master = head.getByRole('switch');
  const rows = grp!.names.map((n) => g.locator('.se-skill', { hasText: n }).getByRole('switch'));
  for (const r of rows) await expect(r).toBeVisible();
  // the head switch centers on its fixed two-line row: symmetric space above and below
  const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
  const swB = (await master.boundingBox())!;
  const headB = (await head.boundingBox())!;
  expect(Math.abs(mid(swB) - mid(headB)), 'the head switch is not vertically centered on its row').toBeLessThan(2);
  const before = await Promise.all(rows.map((r) => r.getAttribute('aria-checked')));
  await page.mouse.move(1, 1); // the EDIT and tab clicks park the pointer: no hover state in the shot
  await bk.shoot(page, 'squads-edit-skills-group', g);
  // one master click, the whole group follows: every member row lands on the captured target, not
  // only the first row flipped with the rest left behind or turned back
  const target = before.every((v) => v === 'true') ? 'false' : 'true'; // the master flips to not-all-on
  await master.click();
  await expect(master).toHaveAttribute('aria-checked', target);
  for (const r of rows) await expect(r).toHaveAttribute('aria-checked', target);
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-skills-group-flipped', g);
  await page.keyboard.press('Escape'); // the flips made the form dirty: the guard ask opens over the dialog
  const ask = page.locator('#choice');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Unsaved changes:');
  await ask.getByRole('button', { name: 'DISCARD' }).click(); // discard closes; the record is untouched
  await expect(g).not.toBeVisible();
});

// ---- the user-reported Tools-tab delete bug, fixed: REMOVE of a catalog server cascades out of the
// logist drafts at once, so the MCP count of an open logist form drops with it and the save is never
// refused by the catalog validation. A write exception like the group-toggle case: the REMOVE lights
// the SAVE but the change is discarded at the close, no save ever fires, the record stays untouched.
test('a Tools-tab REMOVE cascades out of the logist drafts: the MCP count drops with it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const j = (await getJson(page, '/api/squads')) as { mcpServers?: Record<string, unknown>; squads: { name: string; logists?: { id: string; tools?: string[] }[] }[] };
  const cat = Object.keys(j.mcpServers ?? {});
  const s = j.squads.find((x) => (x.logists ?? []).some((g) => (g.tools ?? []).length && cat.includes(g.tools![0])));
  test.skip(!s, 'no squad whose logist names a catalog server: the real data holds no remove-cascade state');
  const g = s!.logists!.find((l) => (l.tools ?? []).length && cat.includes(l.tools![0]))!;
  const server = g.tools![0];
  const left = g.tools!.filter((t) => t !== server).length;
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const dlg = editDlg(page);
  await expect(dlg).toBeVisible();
  await dlg.getByRole('tab', { name: 'Tools' }).click();
  const rows = dlg.locator('.se-cat'); // input values are not text: find the row by its field
  let removed = false;
  for (let i = 0; i < await rows.count(); i++) {
    if ((await rows.nth(i).getByLabel('Server name').inputValue()) === server) {
      await rows.nth(i).getByRole('button', { name: 'REMOVE' }).click();
      removed = true;
      break;
    }
  }
  expect(removed, `the catalog row of ${server}`).toBe(true);
  await dlg.getByRole('tab', { name: 'Logists' }).click();
  await dlg.locator('.se-item').filter({ hasText: g.id }).getByRole('button', { name: 'EDIT' }).click();
  const btn = dlg.locator('.se-form .se-toolbtn');
  await expect(btn).toHaveText(left ? `${left} server${left === 1 ? '' : 's'}` : 'none'); // the cascade left the draft
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-remove-cascade', dlg);
  await page.keyboard.press('Escape'); // the REMOVE made the form dirty: the guard ask opens
  const ask = page.locator('#choice');
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'DISCARD' }).click(); // discard closes; the record is untouched
  await expect(dlg).not.toBeVisible();
});

// ---- the user-reported add-form cancel bug, fixed: CANCEL of the add form frees the ADD SQUAD
// button again (it used to stay disabled with no way back in). Strictly read-only: the form opens,
// one word is typed and discarded, no save ever fires.
test('CANCEL of the add form frees ADD SQUAD again', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  const { squads } = await squadsOf(page);
  test.skip(!squads.length, 'no squad: the real data holds no squads-list state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  const add = sqDlg(page).locator('.sq-add');
  await expect(add).toBeEnabled();
  await add.click(); // the add form opens; nothing is ever saved from it
  await expect(editDlg(page)).toBeVisible();
  await expect(add).toBeDisabled(); // one form open at a time
  await editDlg(page).getByLabel('Squad name').fill('A discardable draft'); // the dirtying poke
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  await expect(add).toBeEnabled(); // user report: the button never came back
  await add.click(); // and it really re-opens
  await expect(editDlg(page)).toBeVisible();
  await expect(editDlg(page).getByLabel('Squad name')).toHaveValue('New squad'); // the template prefill, no leftovers
  await page.keyboard.press('Escape'); // clean now: no guard
  await expect(editDlg(page)).not.toBeVisible();
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-list-add-freed', sqDlg(page));
});

// ---- the user-reported Skills dropdown scoping, fixed twice over: skills switched off on the
// Skills tab leave the role form's dropdown at once, and the repo's own house-keeping skills (the
// jarvis-skills group, arbiter-scoped MCP tools a role session never has) never list there at all,
// while the Skills tab keeps rendering their read-only group. So the role editor always offers the
// squad's enabled non-house set, never the raw catalog. A write exception like the group-toggle
// case: the flip lights the SAVE but is discarded at the close, no save ever fires.
test('the role form Skills dropdown drops the switched-off skills and never lists the house-keeping ones', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  const cat = ((await getJson(page, '/api/squads')).skillsCatalog ?? []) as { name: string; source: string }[];
  const house = cat.filter((e) => e.source === 'jarvis-skills').map((e) => e.name);
  const { squads } = await squadsOf(page);
  const flip = cat.find((e) => e.source !== 'jarvis-skills');
  const s = squads.find((x) => (x.roles ?? []).length);
  test.skip(!s || !flip || !house.length, 'no squad with a role, a switchable skill and a house plugin: the real data holds no skills-dropdown state');
  await openLive(page, (await anyWs(page)).id);
  await page.evaluate(() => (window as any).openSquads());
  await sqDlg(page).locator('.sq-row').filter({ hasText: s!.name }).getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Skills' }).click();
  // the house group still renders here, read-only and always on for the arbiter: only the role dropdown hides it
  const houseHead = g.locator('.se-skill-grp').filter({ hasText: 'jarvis-skills (arbiter, always on)' });
  await expect(houseHead).toBeVisible();
  await expect(houseHead.getByRole('switch')).toHaveCount(0);
  await g.getByRole('button', { name: 'Expand all' }).click(); // the member rows must show for the flip
  const row = g.locator('.se-skill').filter({ hasText: flip!.name }).last(); // the member row, not its group head
  await row.getByRole('switch').click(); // switch the skill off in the draft
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
  const field = g.locator('.se-form button[aria-label="Skills"]');
  await expect(field).toBeVisible();
  await field.click(); // the dropdown opens over the dialog: a view switch
  const pop = g.locator('.se-pop');
  await expect(pop).toBeVisible();
  await expect(pop.locator('.se-pop-name').filter({ hasText: flip!.name })).toHaveCount(0); // the switched-off skill never lists
  const listed = await pop.locator('.se-pop-name').evaluateAll((els) => els.map((e) => e.textContent));
  expect(listed.filter((n) => house.includes(n!)), 'no house-keeping skill offered to a role').toEqual([]); // the user report
  await page.mouse.move(1, 1);
  await bk.shoot(page, 'squads-edit-role-skills-live', g);
  await page.keyboard.press('Escape'); // the popup eats the first Escape
  await page.keyboard.press('Escape'); // the flip made the form dirty: the guard ask opens
  const ask = page.locator('#choice');
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'DISCARD' }).click(); // discard closes; the record is untouched
  await expect(g).not.toBeVisible();
});

// The self-check: every png written exists and is non-trivially sized; the mapping is merged into manifest-live.json.
test.afterAll(() => bk.done());
