import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, tmp, uniq, createWs, open, post, writeConnections, type Page } from '../helpers.ts';
import { expectNoHOverflow } from '../ux-support.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

// The squad UI of plan 3.12: the Squads list dialog (the Default radio column, the dirty NEW DEFAULT
// marking and the SAVE CHANGES footer), the squad edit dialog with its General / Roles / Logists /
// Tools tabs (the shared mcpServers catalog lives in Tools), the #via squad picker of the status
// bar, and #health.
// The specs share the worker server: every test cleans up its squads, workspaces and the file default.
test.describe.configure({ mode: 'serial' });

const squadsDlg = (page: Page) => page.locator('#squads');
const editDlg = (page: Page) => page.locator('#squadEdit');
const store = async (page: Page) => (await page.request.get('/api/squads')).json();
const openSquadsUi = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await expect(squadsDlg(page)).toBeVisible();
};
const rowOf = (page: Page, name: string) => squadsDlg(page).locator('.sq-row', { hasText: name });

let uiId = '';
const uiName = uniq('UI squad');

// The canonical template body, for the tests that need their squad without walking the dialog.
const TEMPLATE = {
  costCeilingUsd: 50,
  roles: [
    { id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: 'haiku', effort: 'low', base: 'searcher' },
    { id: 'coder', description: 'Writes and edits code.', model: 'sonnet', effort: 'medium', base: 'coder' },
    { id: 'reviewer', description: 'Hard reasoning and code review.', model: 'opus', effort: 'high', base: 'reviewer' },
    { id: 'vision', description: 'Reads screenshots and other images.', model: 'sonnet', effort: 'high', base: 'vision' },
    { id: 'planner', description: 'Plans work and breaks work into steps.', model: 'opus', effort: 'high', base: 'planner' },
  ],
  logists: [
    { id: 'git-ops', description: 'Git operations for this workspace.', model: 'sonnet', effort: 'low', scope: 'workspace' },
    { id: 'browser', description: 'Drives a browser through the Playwright MCP server.', model: 'sonnet', effort: 'low', scope: 'server', tools: ['playwright'] },
  ],
};
const makeSquad = async (page: Page) => {
  uiId = ((await (await post(page, '/api/squads/create', { name: uiName, ...TEMPLATE })).json()) as any).id;
  expect(uiId).toBeTruthy();
};
// The login catalog the squad-dialog model selects read under no connection (the template roles and
// logists name the triple): set via the API, so the parallel specs' gateway writes keep their own
// connections.json. The context windows only keep the entries whole for the current server.
const seedLogin = (page: Page) => post(page, '/api/connections/login/update', {
  models: [
    { id: 'haiku', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
    { id: 'opus', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
  ],
});

test.afterEach(async ({ page }) => {
  // back to a clean shared server: the file default on the template squad, this spec's squad and its workspaces away
  const s = await store(page);
  if (s.defaultSquadId && s.defaultSquadId !== 'default') await post(page, '/api/squads/default', { id: 'default' });
  if (uiId) {
    const list = (await (await page.request.get('/api/workspaces')).json()).workspaces as any[];
    for (const w of list.filter((x) => x.squadId === uiId)) await post(page, '/api/workspaces/archive', { ws: w.id });
    await post(page, '/api/squads/delete', { id: uiId });
    uiId = '';
  }
});

test('the list marks the default with a radio; a moved mark shows NEW DEFAULT, SAVE CHANGES applies it, CANCEL reverts', async ({ page }) => {
  await openSquadsUi(page);
  await expect(squadsDlg(page).locator('.dlg-sub')).toHaveText('Teams of agents and the connections they use');
  // the mockup width, the subtitle fits on one line (no ellipsis)
  expect(await squadsDlg(page).evaluate((d) => d.getBoundingClientRect().width)).toBe(800);
  expect(await squadsDlg(page).locator('.dlg-sub').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(squadsDlg(page).locator('.sq-head')).toHaveText('Default');
  await expect(squadsDlg(page).locator('.sq-note')).toHaveText('The default squad is preselected in new workspaces. The radio change applies on save.');
  const def = rowOf(page, 'Default squad');
  await expect(def.locator('input[type="radio"]')).toBeChecked();
  await expect(def.locator('.sp-name')).toHaveText('Default squad'); // bold name, no badge or SET AS DEFAULT button
  await expect(def.locator('.pbadge')).toHaveCount(0);
  await expect(def.getByRole('button', { name: 'SET AS DEFAULT' })).toHaveCount(0);
  // a new squad from the canonical template, saved from the edit dialog
  await expect(squadsDlg(page).locator('.sq-add')).toHaveText('ADD SQUAD');
  await squadsDlg(page).locator('.sq-add').click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('New squad');
  await expect(editDlg(page).getByLabel('Squad name')).toHaveValue('New squad');
  await expect(editDlg(page).getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled(); // clean on open: ghost+disabled (connstyle)
  await expect(squadsDlg(page).locator('.sq-add')).toBeDisabled(); // one form open at a time
  await expect(squadsDlg(page).locator('.sq-add')).toHaveAttribute('title', 'Save or cancel the open form first.');
  await editDlg(page).getByLabel('Squad name').fill(uiName);
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const added = rowOf(page, uiName);
  await expect(added.locator('.sp-sub')).toHaveText('ceiling $50, 5 roles, 2 logists');
  uiId = (await store(page)).squads.find((s: any) => s.name === uiName)?.id;
  expect(uiId).toBeTruthy();
  // a radio click only moves the mark; the clean footer shows CLOSE only
  await expect(squadsDlg(page).locator('#squadClose')).toBeVisible();
  await expect(squadsDlg(page).locator('#squadSave')).toBeHidden();
  await added.locator('input[type="radio"]').check();
  await expect(added.locator('.sq-newdef')).toHaveText('NEW DEFAULT');
  await expect(added).toHaveClass(/dirty/);
  await expect(def.locator('.sq-newdef')).toHaveCount(0);
  await expect(squadsDlg(page).locator('#squadDirtyHint')).toHaveText('1 change not saved');
  await expect(squadsDlg(page).locator('#squadClose')).toBeHidden();
  await expect(squadsDlg(page).locator('#squadSave')).toBeVisible();
  // CANCEL reverts the mark without writing
  await squadsDlg(page).locator('#squadCancel').click();
  await expect(def.locator('input[type="radio"]')).toBeChecked();
  await expect(added.locator('.sq-newdef')).toHaveCount(0);
  expect((await store(page)).defaultSquadId).toBe('default');
  // SAVE CHANGES applies the moved mark
  await added.locator('input[type="radio"]').check();
  await squadsDlg(page).locator('#squadSave').click();
  await expect(squadsDlg(page).locator('#squadDirtyHint')).toBeHidden();
  await expect(squadsDlg(page).locator('#squadClose')).toBeVisible();
  expect((await store(page)).defaultSquadId).toBe(uiId);
});

test('the edit dialog tabs edit name, ceiling, roles, logists and the shared catalog; plain errors show in the result line', async ({ page }) => {
  await seedLogin(page); // the role and logist model selects under the login list the catalog
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText(uiName);
  // the mockup width (the edit dialog is wider than the 800px list); the name is a subtitle line under the title; the tab row is inset
  expect(await editDlg(page).evaluate((d) => d.getBoundingClientRect().width)).toBe(1100);
  const headGeo = await editDlg(page).evaluate((d) => {
    const t = d.querySelector('.dlg-title')!.getBoundingClientRect();
    const s = d.querySelector('.dlg-sub')!.getBoundingClientRect();
    return { below: s.top >= t.bottom - 1, ownLine: s.left < t.right };
  });
  expect(headGeo).toEqual({ below: true, ownLine: true });
  const tabInset = await editDlg(page).evaluate((d) => d.querySelector('.dtab')!.getBoundingClientRect().x - d.getBoundingClientRect().left);
  expect(tabInset).toBeGreaterThanOrEqual(14);
  // General: no reset fields (they belong to the connection model), the limits with chips and unit tags
  await expect(editDlg(page).getByLabel('Cost ceiling, USD')).toHaveValue('50');
  await editDlg(page).getByLabel('Cost ceiling, USD').fill('30');
  await expect(editDlg(page).locator('.se-unit', { hasText: 'USD' }).first()).toBeVisible(); // the unit tag of the ceiling
  // the typed value sits inside the box, right-aligned, not pushed out by the flexible input rules
  const ceilFacts = await editDlg(page).locator('.se-unit', { hasText: 'USD' }).first().evaluate((box) => {
    const i = box.querySelector('input')!;
    const cs = getComputedStyle(i);
    const b = box.getBoundingClientRect();
    const r = i.getBoundingClientRect();
    return { minW: cs.minWidth, align: cs.textAlign, inside: r.right <= b.right + 0.5 && r.left >= b.left - 0.5, w: Math.round(b.width) };
  });
  expect(ceilFacts).toMatchObject({ minW: '0px', align: 'right', inside: true, w: expect.any(Number) });
  expect(ceilFacts.w).toBeGreaterThanOrEqual(130);
  const turnsRow = editDlg(page).locator('.se-row', { hasText: 'Max turns' }); // the maxTurns preset chips
  for (const v of ['100', '250', '500', '1000', '2000']) await expect(turnsRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  // the chip of the field value lights, a custom value lights none
  await expect(turnsRow.locator('.pchip.on')).toHaveCount(0); // the template squad carries no limits
  await editDlg(page).getByLabel('Max turns').fill('500');
  await expect(turnsRow.locator('.pchip.on')).toHaveCount(1);
  await expect(turnsRow.locator('.pchip.on')).toHaveText('500');
  await editDlg(page).getByLabel('Max turns').fill('777');
  await expect(turnsRow.locator('.pchip.on')).toHaveCount(0);
  await editDlg(page).getByLabel('Max turns').fill(''); // back to no limits for the save below
  const budgetRow = editDlg(page).locator('.se-row', { hasText: 'Max budget per agent' }); // the maxBudget preset chips
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(editDlg(page).locator('.se-sec-c', { hasText: 'Caps per agent and saving.' })).toBeVisible(); // the group captions
  for (const t of ['General', 'Roles', 'Logists', 'Tools']) await expect(editDlg(page).getByRole('tab', { name: t })).toBeVisible();
  // Roles: the "Roles N roles" header holds ADD ROLE; summary rows carry EDIT and expand in place
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  const rolesHead = editDlg(page).locator('.se-lhead', { hasText: 'Roles' });
  await expect(rolesHead.locator('.se-lcount')).toHaveText('5 roles');
  await expect(rolesHead.getByRole('button', { name: 'ADD ROLE' })).toBeVisible();
  await expect(editDlg(page).locator('.se-sum')).toHaveCount(5);
  await expect(editDlg(page).locator('.se-sum .se-id')).toHaveText(['coder', 'planner', 'reviewer', 'searcher', 'vision']); // the rows sort by id, the draft keeps insertion order
  await expect(editDlg(page).locator('.se-sum', { hasText: 'searcher' })).toContainText('Anthropic login, haiku, effort low, base searcher');
  const coderRow = editDlg(page).locator('.se-item', { hasText: 'coder' });
  await expect(coderRow.getByRole('button', { name: 'EDIT' })).toBeVisible();
  await coderRow.getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page).getByLabel('Role description')).toBeVisible();
  await expect(editDlg(page).locator('.se-rhead', { hasText: 'editing' })).toBeVisible(); // "id editing" with the actions top right
  await expect(editDlg(page).getByRole('button', { name: 'REMOVE ROLE' })).toBeVisible();
  await editDlg(page).getByRole('button', { name: 'DONE' }).click();
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0); // collapsed back, no second form open
  await editDlg(page).locator('.se-sum', { hasText: 'searcher' }).click(); // the row text stays clickable
  await expect(editDlg(page).getByLabel('Role description')).toBeVisible();
  await editDlg(page).getByLabel('Role description').fill('UI searcher description');
  await editDlg(page).getByRole('button', { name: 'DONE' }).click();
  // Logists: collapsed summary rows like the Roles tab, one click opens the form in place; the catalog
  // is gone from this tab, the header note names the Tools tab
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await expect(editDlg(page).locator('.se-lcount')).toHaveText('2 logists');
  await expect(editDlg(page).getByRole('button', { name: 'ADD LOGIST' })).toBeVisible();
  await expect(editDlg(page).getByRole('button', { name: 'ADD FROM TEMPLATE' })).toBeVisible();
  await expect(editDlg(page).locator('.se-item')).toHaveCount(2); // one collapsed row per logist
  await expect(editDlg(page).locator('.se-item .se-id')).toHaveText(['browser', 'git-ops']); // the rows sort by id, not the template order
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0);
  const gitopsRow = editDlg(page).locator('.se-item', { hasText: 'git-ops' });
  await expect(gitopsRow.locator('.se-id')).toHaveText('git-ops'); // the mono id leads the top line
  await expect(gitopsRow.locator('.se-dim').last()).toContainText('Anthropic login, sonnet, effort low');
  await expect(gitopsRow.getByRole('button', { name: 'EDIT' })).toBeVisible();
  await gitopsRow.getByRole('button', { name: 'EDIT' }).click();
  // the id and label inputs say what they are while empty
  const gitops = editDlg(page).locator('.se-form');
  await expect(gitops.getByLabel('Logist id')).toHaveAttribute('placeholder', 'git-ops');
  await expect(gitops.getByLabel('Logist label')).toHaveAttribute('placeholder', 'Label');
  await expect(editDlg(page).locator('.se-form')).toHaveCount(1); // only one logist open at a time
  // the row text stays clickable, and a second open collapses the first
  const browserRow = editDlg(page).locator('.se-item', { hasText: 'browser' });
  await browserRow.locator('.se-sum').click();
  const browser = editDlg(page).locator('.se-form'); // the sorted order puts browser first
  await expect(browser.getByLabel('Logist id')).toHaveValue('browser');
  await expect(browser.getByLabel('Logist model')).toHaveValue('sonnet');
  await expect(browser.getByLabel('Scope')).toHaveValue('server');
  await expect(browser.getByLabel('Mode', { exact: true })).toHaveValue('default'); // the Mode select sits between Scope and Tools
  await expect(browser.locator('.se-toolbtn')).toHaveText('1 tool'); // the closed Tools dropdown counts the checked
  await editDlg(page).getByRole('button', { name: 'DONE' }).click();
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0); // collapsed back
  await expect(editDlg(page).locator('.se-cat')).toHaveCount(0); // the catalog moved to the Tools tab
  await expect(editDlg(page).locator('.se-lhead .se-lnote')).toHaveText('Server catalog lives in the Tools tab');
  // Tools: the shared catalog with its column labels
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  await expect(editDlg(page).locator('.se-lnote')).toHaveText('Shared by all squads. Logists pick from this list in Tools.');
  await expect(editDlg(page).locator('.se-cat-head')).toHaveText('NameCommandArgs, separated by spaces');
  const cat = editDlg(page).locator('.se-cat');
  await expect(cat).toHaveCount(1);
  await expect(cat.getByLabel('Server name')).toHaveValue('playwright');
  await expect(cat.getByLabel('Command')).toHaveValue('npx');
  await editDlg(page).getByRole('button', { name: 'ADD SERVER' }).click();
  await expect(cat).toHaveCount(2);
  await cat.nth(1).getByLabel('Server name').fill('ui-server');
  await cat.nth(1).getByLabel('Command').fill('node');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const saved = (await store(page)).squads.find((s: any) => s.id === uiId);
  expect(saved.costCeilingUsd).toBe(30);
  expect(saved.roles.find((r: any) => r.id === 'searcher').description).toBe('UI searcher description');
  expect(saved.logists.find((l: any) => l.id === 'browser').tools).toEqual(['playwright']);
  // the catalog rides in the same body and the save persists it store-level: the new server is in
  // the store, a reopen of the dialog shows it, and REMOVE plus save takes it back out
  expect(Object.keys((await store(page)).mcpServers ?? {})).toEqual(['playwright', 'ui-server']);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  const cat2 = editDlg(page).locator('.se-cat');
  await expect(cat2).toHaveCount(2);
  await expect(cat2.getByLabel('Server name').last()).toHaveValue('ui-server'); // the reload roundtrip
  await cat2.last().getByRole('button', { name: 'REMOVE' }).click();
  await expect(cat2).toHaveCount(1);
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  expect(Object.keys((await store(page)).mcpServers ?? {})).toEqual(['playwright']);
  // a plain error from the message builder lands in the result line, the dialog stays open
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByLabel('Squad name').fill('');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditResult')).not.toBeEmpty();
  await expect(page.locator('#squadEditResult')).toHaveClass(/bad/);
  await editDlg(page).getByLabel('Squad name').fill(uiName);
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click(); // the edits ask before they go
  await expect(editDlg(page)).not.toBeVisible();
});

// The preset-chip twin of the connections no-op (the same symptom family): a Max turns chip that
// already equals its field neither changes the value nor dirties the form, so SAVE stays
// ghost+disabled and Escape closes without the ask.
test('a squad-edit preset chip that already equals its field is a no-op, not a dirtying edit', async ({ page }) => {
  uiId = ((await (await post(page, '/api/squads/create', { name: uiName, ...TEMPLATE, limits: { maxTurns: 500 } })).json()) as any).id;
  expect(uiId).toBeTruthy();
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  const turnsRow = editDlg(page).locator('.se-row', { hasText: 'Max turns' });
  await expect(editDlg(page).getByLabel('Max turns')).toHaveValue('500');
  await expect(turnsRow.locator('.pchip.on')).toHaveText('500'); // the chip of the field value is lit
  const save = editDlg(page).getByRole('button', { name: 'SAVE', exact: true });
  await expect(save).toBeDisabled(); // clean on open
  await turnsRow.getByRole('button', { name: '500', exact: true }).click(); // the no-op click
  await expect(editDlg(page).getByLabel('Max turns')).toHaveValue('500');
  await expect(save).toBeDisabled(); // still clean: the chip did not dirty the form
  await page.keyboard.press('Escape');
  await expect(editDlg(page)).not.toBeVisible(); // no ask on close: the form was never dirty
});

// The logist form's Scope / Mode / Tools row and the ADD FROM TEMPLATE picker: the Mode select
// roundtrips every value writing `mode` (the old `alwaysOn` never comes back), the Tools dropdown
// opens over the dialog, toggles a catalog server and its state survives a save, and the picker
// lists the templates of the API payload, counsel prefilled as an editable form.
test('the logist Mode select and Tools dropdown roundtrip; ADD FROM TEMPLATE prefills a built-in entry', async ({ page }) => {
  await seedLogin(page); // the counsel template's logist runs on the login: its model select lists the catalog
  await makeSquad(page);
  await openSquadsUi(page);
  const savedSquad = async () => (await store(page)).squads.find((s: any) => s.id === uiId);
  const edit = async () => {
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    await expect(editDlg(page)).toBeVisible();
    await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  };
  await edit();
  const openLogist = async (idText: string) => { // a collapsed row opens its form in place, one at a time
    const row = editDlg(page).locator('.se-item', { hasText: idText });
    if (await row.getByRole('button', { name: 'EDIT' }).count()) await row.getByRole('button', { name: 'EDIT' }).click();
    return editDlg(page).locator('.se-form');
  };
  const mode = async () => (await openLogist('git-ops')).getByLabel('Mode', { exact: true });
  await expect(await mode()).toHaveValue('default');
  for (const v of ['alwaysOn', 'fresh', 'default']) { // every value roundtrips; the save writes mode, not alwaysOn
    await (await mode()).selectOption(v);
    await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
    await expect(editDlg(page)).not.toBeVisible();
    const l = (await savedSquad()).logists.find((x: any) => x.id === 'git-ops');
    expect(l.mode).toBe(v);
    expect(l.alwaysOn).toBeUndefined();
    await edit();
  }
  // the Tools dropdown: one checkbox per catalog server, the closed button counts the checked
  const tbtn = (await openLogist('browser')).locator('.se-toolbtn');
  await expect(tbtn).toHaveText('1 tool');
  await tbtn.click();
  const pop = editDlg(page).locator('.se-pop');
  await expect(pop).toBeVisible();
  await expect(pop.getByLabel('playwright')).toBeChecked();
  await pop.getByLabel('playwright').uncheck();
  await expect(tbtn).toHaveText('none'); // the summary repaints without a form redraw
  await page.keyboard.press('Escape'); // Escape closes the popover, the dialog stays open
  await expect(pop).toHaveCount(0);
  await expect(editDlg(page)).toBeVisible();
  await tbtn.click();
  await expect(pop.getByLabel('playwright')).not.toBeChecked(); // the state is still there on reopen
  await page.keyboard.press('Escape');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  expect((await savedSquad()).logists.find((x: any) => x.id === 'browser').tools ?? []).toEqual([]); // an empty list saves as unset
  await edit();
  await expect((await openLogist('browser')).locator('.se-toolbtn')).toHaveText('none');
  // ADD FROM TEMPLATE: the picker lists the templates of the API payload, in its order
  const templates = (await store(page)).logistTemplates as any[];
  expect(templates.map((t) => t.id)).toEqual(expect.arrayContaining(['git-ops', 'counsel'])); // the built-ins of the API payload
  await editDlg(page).getByRole('button', { name: 'ADD FROM TEMPLATE' }).click();
  await expect(pop).toBeVisible();
  await expect(pop.locator('.se-pop-head')).toHaveText('LOGIST TEMPLATES'); // the picker says what it is
  await expect(pop.locator('.se-pop-id')).toHaveText(templates.map((t) => t.id));
  // the picker stays whole inside the dialog frame (the dialog clips its children) and every
  // description reads in full: nothing truncated, it only wraps inside its row
  await expect(pop.evaluate((el) => {
    const p = el.getBoundingClientRect();
    const d = el.closest('dialog')!.getBoundingClientRect();
    const lines = [...el.querySelectorAll('.se-pop-desc')].every((n) => (n as HTMLElement).scrollWidth <= n.clientWidth + 1);
    return p.left >= d.left && p.right <= d.right && p.top >= d.top && p.bottom <= d.bottom && lines;
  })).resolves.toBe(true);
  await pop.locator('.se-pop-tpl', { hasText: 'counsel' }).click();
  await expect(pop).toHaveCount(0);
  const counsel = templates.find((t) => t.id === 'counsel');
  const cform = editDlg(page).locator('.se-form'); // the added template logist opens at once, the only open form
  await expect(cform.getByLabel('Logist id')).toHaveValue('counsel');
  await expect(cform.getByLabel('Logist description')).toHaveValue(counsel.description);
  await expect(cform.getByLabel('Scope')).toHaveValue('server');
  await expect(cform.getByLabel('Mode', { exact: true })).toHaveValue('fresh');
  await expect(cform.getByLabel('Logist model')).toHaveValue('opus');
  await expect(cform.locator('.se-toolbtn')).toHaveText('none'); // counsel carries no tools
  await expect(cform.getByLabel('System prompt')).toHaveValue(counsel.prompt);
  await cform.getByLabel('Logist id').fill('my-counsel'); // a prefill, not a lock: normal fields stay editable
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const savedC = (await savedSquad()).logists.find((x: any) => x.id === 'my-counsel');
  expect(savedC).toMatchObject({ description: counsel.description, model: 'opus', effort: 'high', scope: 'server', mode: 'fresh', prompt: counsel.prompt });
});

// The System prompt section of a role and a logist form (plan 3.12 Q2): prefilled with the effective prompt (the
// base hint when the role has none of its own), the ghost Reset to default only while the text differs, the
// "n / max" counter bottom right (amber near the limit, red at it, input blocked at it), a role text equal to its
// base default saved as unset, a logist Reset that clears (no built-in logist default).
test('the role and logist System prompt section: prefill, reset, counter, input block and save roundtrip', async ({ page }) => {
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  const editCoder = async () => {
    await editDlg(page).locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
    return editDlg(page).locator('.se-form .se-prompt');
  };
  let sec = await editCoder();
  const ta = sec.getByLabel('System prompt');
  const count = sec.locator('.se-count');
  const reset = sec.getByRole('button', { name: 'Reset to default' });
  const hint = 'Your role kind is coder: you write and edit code.';
  await expect(ta).toHaveValue(hint); // unset: the base hint is the effective prompt, the user edits the final text
  await expect(count).toHaveText(`${hint.length} / 4000`);
  await expect(reset).toBeHidden(); // the text is the default
  await ta.fill('House rules.');
  await expect(count).toHaveText('12 / 4000');
  await expect(reset).toBeVisible();
  await ta.fill('a'.repeat(3600));
  await expect(count).toHaveClass(/warn/); // amber near the limit
  await ta.fill('a'.repeat(4000));
  await expect(count).toHaveClass(/over/); // red at it
  await expect(ta).toHaveAttribute('maxlength', '4000');
  await ta.press('x'); // typed input is blocked at the limit
  await expect(ta).toHaveValue('a'.repeat(4000));
  await reset.click();
  await expect(ta).toHaveValue(hint); // Reset restores the base default and marks the form dirty
  await ta.fill('House rules.');
  await editDlg(page).getByRole('button', { name: 'DONE' }).click();
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const savedSquad = async () => (await store(page)).squads.find((s: any) => s.id === uiId);
  expect((await savedSquad()).roles.find((r: any) => r.id === 'coder').prompt).toBe('House rules.');
  // reopen: the custom text prefills alone, nothing of the base hint is appended; Reset saves the role as unset
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  sec = await editCoder();
  await expect(sec.getByLabel('System prompt')).toHaveValue('House rules.');
  await sec.getByRole('button', { name: 'Reset to default' }).click();
  await expect(sec.getByLabel('System prompt')).toHaveValue(hint);
  await editDlg(page).getByRole('button', { name: 'DONE' }).click();
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  expect((await savedSquad()).roles.find((r: any) => r.id === 'coder').prompt).toBeUndefined();
  // Logists: the same section, max 8000, Reset clears (no built-in default), the save roundtrips the prompt
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'git-ops' }).getByRole('button', { name: 'EDIT' }).click();
  const lsec = editDlg(page).locator('.se-form .se-prompt');
  await expect(lsec.getByLabel('System prompt')).toHaveValue('');
  await expect(lsec.locator('.se-count')).toHaveText('0 / 8000');
  await expect(lsec.getByRole('button', { name: 'Reset to default' })).toBeHidden();
  await lsec.getByLabel('System prompt').fill('Logist house rules.');
  await expect(lsec.locator('.se-count')).toHaveText('19 / 8000');
  await lsec.getByRole('button', { name: 'Reset to default' }).click();
  await expect(lsec.getByLabel('System prompt')).toHaveValue(''); // Reset clears an edited prompt
  await lsec.getByLabel('System prompt').fill('Logist house rules.');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  expect((await savedSquad()).logists.find((l: any) => l.id === 'git-ops').prompt).toBe('Logist house rules.');
});

test('a squad delete refused by a live workspace names the workspaces in the result line', async ({ page }) => {
  await makeSquad(page);
  const wsName = uniq('uiguard');
  const ws = await createWs(page, wsName, { squadId: uiId });
  try {
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    const del = editDlg(page).getByRole('button', { name: 'DELETE SQUAD' });
    await del.click();
    await expect(page.locator('#choice')).toBeVisible(); // the confirm is up
    await expect(del).toBeEnabled(); // the confirm runs before the busy state: the button keeps its label while the user deliberates
    await expect(del).not.toHaveAttribute('aria-busy', 'true');
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
    await expect(editDlg(page)).toBeVisible(); // refused: the guard message stays in the form
    const line = page.locator('#squadEditResult');
    await expect(line).toContainText(`Cannot delete squad ${uiName}. Used by workspaces:`); // the guard card wording (F10)
    await expect(line).toHaveClass(/bad/);
    await expect(line.locator('.se-names li', { hasText: wsName })).toBeVisible(); // the names as a real bullet list
    await expect(line).toContainText('Switch them to another squad first.');
    await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  } finally { await post(page, '/api/workspaces/archive', { ws }); }
});

test('#via opens the squad picker: CHANGE AND RESTART with the amber warning, APPLY disabled for the current squad', async ({ page }) => {
  await makeSquad(page);
  const wsName = uniq('uivia');
  const ws = await createWs(page, wsName);
  try {
    await open(page, wsName);
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
    await page.locator('#via').click();
    const pick = page.locator('#squadPick');
    await expect(pick).toBeVisible();
    await expect(pick.locator('#squadPickSub')).toHaveText(`Workspace ${wsName}. Now: Default squad.`); // the subtitle under the title (F9)
    await expect(pick.locator('#squadPickQ')).toHaveText('Which squad should its agents use?');
    const mine = pick.locator('.sp-row', { hasText: 'Default squad' });
    const other = pick.locator('.sp-row', { hasText: uiName });
    await expect(mine.locator('input[type="radio"]')).toBeChecked();
    await expect(mine).toHaveClass(/sel/); // the selected row carries the cyan border highlight
    await expect(mine.locator('.sp-tag')).toHaveText('CURRENT'); // the tag of the squad in use now
    await expect(other.locator('.sp-tag')).toHaveCount(0);
    await expect(mine.locator('.sp-sub')).toContainText(', Anthropic login'); // the row summary names the connection
    await expect(pick.locator('.warnbar')).toBeHidden(); // the current squad: no warning (mockup F9)
    await expect(pick.locator('#squadPickApply')).toBeDisabled(); // the current squad: nothing to apply
    await expect(pick.locator('#squadPickApply')).not.toHaveClass(/danger/);
    await other.locator('input[type="radio"]').check();
    await expect(other).toHaveClass(/sel/);
    const apply = pick.locator('#squadPickApply');
    await expect(apply).toHaveText('CHANGE AND RESTART');
    await expect(apply).toHaveClass(/danger/); // the restart action wears the red outline (F9)
    await expect(apply).toBeEnabled();
    await expect(pick.locator('.warnbar')).toBeVisible(); // another squad: the restart warning
    await expect(pick.locator('.warnbar')).toContainText('Picking another squad stops all agents of this workspace');
    await apply.click();
    await expect(pick).not.toBeVisible();
    const w = (await (await page.request.get('/api/workspaces')).json()).workspaces.find((x: any) => x.id === ws);
    expect(w.squadId).toBe(uiId);
    expect(w.squadLabel).toBe(uiName);
    await expect(page.locator('#via')).toHaveText(`via ${uiName} (Anthropic login)`);
  } finally { await post(page, '/api/workspaces/archive', { ws }); }
});

// #health on a server of its own (offset 1221): the '' outcome key is global per server, so the gray
// state needs a boot with nothing run through the login yet.
test.describe('#health', () => {
  const URL = `http://127.0.0.1:${MAIN_PORT + 1221}`;
  test.use({ baseURL: URL });
  let server: ChildProcess | undefined;
  test.beforeAll(async () => {
    server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1221), XDG_DATA_HOME: tmp('uihealth'), JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

  test('gray when nothing ran, and a click runs the probe of the open workspace', async ({ page }) => {
    await page.goto('/');
    const dot = page.locator('#health');
    await expect(dot).toHaveClass(/^$/); // gray: nothing ran through the login yet
    await expect(dot).not.toHaveAttribute('title'); // the popover replaces the native tooltip
    const pop = page.locator('#healthPop');
    await expect(pop).toBeHidden(); // the popover opens on hover or keyboard focus
    await dot.focus(); // focus opens it too, for keyboard and screen reader users
    await expect(pop).toBeVisible();
    await expect(dot).toHaveAttribute('aria-label', 'Health of the connection of this workspace');
    await expect(dot).toHaveAttribute('aria-description', 'Anthropic login: nothing ran yet. Click to test now.');
    await dot.blur();
    await expect(pop).toBeHidden();
    await dot.hover();
    await expect(pop).toBeVisible();
    await expect(pop.locator('.hcur b')).toHaveText('Anthropic login: nothing ran yet.');
    await expect(pop.locator('.hcur .hlines i')).toHaveText(['Click to test now.']);
    await expect(pop.locator('.hcur > .hdot')).toHaveClass('hdot'); // the gray swatch of the current state
    // the legend: every dot state with its swatch and its dim detail column (mockup F8 "Health dot states" card)
    await expect(pop.locator('h4')).toHaveText('Health dot states');
    const rows = pop.locator('.hst');
    await expect(rows).toHaveCount(7);
    const STATES = [
      ['ok', 'Anthropic login: ok', 'Last run 14:05, 5 min ago, took 3.4 s'],
      ['minor', 'Anthropic login: slow', 'Last run 14:05, 5 min ago, took 14.2 s'],
      ['minor', 'Anthropic login: rate limited', 'Last run 13:58, 12 min ago'],
      ['major', 'Anthropic login: auth error', 'Last run 17 Dec 09:12, 1 d ago'],
      ['major', 'Anthropic login: network error', 'Last run 13:40, 2 h ago'],
      ['', 'Anthropic login: nothing ran yet.', 'Click to test now.'],
      ['probe', 'Testing Anthropic login...', ''],
    ];
    for (const [i, [cls, text, detail]] of STATES.entries()) {
      await expect(rows.nth(i).locator('.wst')).toHaveText(text);
      await expect(rows.nth(i).locator('.wdet')).toHaveText(detail);
      await expect(rows.nth(i).locator('.hdot')).toHaveClass(cls ? `hdot ${cls}` : 'hdot');
    }
    const wsName = uniq('uihealth');
    const r = await page.request.post('/api/workspaces', { headers: { origin: URL }, data: { name: wsName } });
    expect(r.ok()).toBe(true);
    await open(page, wsName);
    await dot.click();
    await expect(dot).toHaveClass('ok', { timeout: 30_000 }); // the probe ran through the squad's searcher and landed like a real run
    await expect(pop.locator('.hcur b')).toHaveText('Anthropic login: ok'); // an open popover repaints with the new state
    await expect(pop.locator('.hcur .hlines i').first()).toContainText('Last run ');
    await expect(pop.locator('.hcur .hlines i').last()).toHaveText('Click to test now.');
  });
});

// Q26: the effort map of a connection shows on the squads side. One mapped connection (medium ->
// 'high', high -> 'max', low passes through) and one without a map: the effect line under every
// Effort select, the sent word in the select labels, the hover/focus popover with its Connections
// link, the role meta suffix only where the map changes the word, and the Effective efforts summary.
test('the effort map: effect line, select suffix, popover with link, role meta suffix, Effective efforts summary', async ({ page }) => {
  writeConnections([
    { id: 'ui-gw', name: 'UI gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-ui-gw-0123456789', harness: 'claude-code', models: [{ id: 'qwen2.5-72b', capabilities: { vision: true } }], effortMap: { medium: 'high', high: 'max' } },
    { id: 'plain-gw', name: 'Plain gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-plain-0123456789', harness: 'claude-code', models: [{ id: 'qwen-flash', capabilities: { vision: false } }] },
  ], { login: { effortMap: { medium: 'high' }, models: [
    { id: 'haiku', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
    { id: 'opus', contextWindow: 200000, capabilities: { vision: true, websearch: true } },
  ] } }); // the login record's map applies to connectionless sessions (effortFor), so the dialog must show it too; the catalog holds the model the loner role names
  try {
    const r = await post(page, '/api/squads/create', {
      name: uiName,
      arbiter: { connection: 'ui-gw', model: 'qwen2.5-72b', effort: 'medium' },
      roles: [
        { id: 'coder', description: 'Writes and edits code.', model: 'qwen2.5-72b', connection: 'ui-gw', effort: 'medium', base: 'coder' },
        { id: 'searcher', description: 'Lookups and quick checks.', model: 'qwen-flash', connection: 'plain-gw', effort: 'low', base: 'searcher' },
        { id: 'loner', description: 'Runs on the login.', model: 'haiku', effort: 'medium' },
      ],
      logists: [{ id: 'git-ops', description: 'Git operations.', model: 'qwen2.5-72b', connection: 'ui-gw', effort: 'low', scope: 'workspace' }],
    });
    uiId = ((await r.json()) as any).id;
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    const g = editDlg(page);
    await expect(g).toBeVisible();
    // A: the permanent effect line under the Effort select states the sent word as a sentence
    const effLine = g.locator('.se-effline');
    await expect(effLine).toHaveText("medium sends 'high' to UI gateway");
    // B: every option label carries the sent word, the pass-through ('low') included
    const arbSel = g.getByLabel('Arbiter effort');
    for (const t of ["low -> 'low'", "medium -> 'high'", "high -> 'max'"]) await expect(arbSel.locator('option', { hasText: t })).toHaveCount(1);
    // the line updates live on an Effort change, no reload, and the summary row follows
    await arbSel.selectOption('high');
    await expect(effLine).toHaveText("high sends 'max' to UI gateway");
    await expect(g.locator('.se-effsum-r').first()).toHaveText("arbiter: high sends 'max' to UI gateway");
    await arbSel.selectOption('medium');
    // the line updates on a Connection change too: the plain gateway has no map, the word passes as-is
    await g.getByLabel('Arbiter connection').selectOption('plain-gw');
    await expect(effLine).toHaveText("medium sends 'medium' to Plain gateway");
    await g.getByLabel('Arbiter connection').selectOption('ui-gw');
    await expect(effLine).toHaveText("medium sends 'high' to UI gateway");
    // the login record's map applies on the no-connection path too: the server sends it (effortFor
    // with the login map), so the line must not claim a pass-through
    await g.getByLabel('Arbiter connection').selectOption('');
    await expect(effLine).toHaveText("medium sends 'high' to Anthropic login");
    await g.getByLabel('Arbiter connection').selectOption('ui-gw');
    await expect(effLine).toHaveText("medium sends 'high' to UI gateway");
    // B: the popover opens on focus, shows the whole map with the current row lit and the link
    const pop = g.locator('.se-effpop');
    await expect(pop).toBeHidden();
    await arbSel.focus();
    await expect(pop).toBeVisible();
    // the popover floats above the select, fully inside the dialog, and the wider select and the
    // effect line stay inside the field column
    const popGeo = await g.evaluate((d) => {
      const p = d.querySelector('.se-effpop')!.getBoundingClientRect();
      const s = d.querySelector('.se-effsel')!.getBoundingClientRect();
      const dl = d.getBoundingClientRect();
      return { inside: p.top >= dl.top && p.left >= dl.left && p.right <= dl.right && p.bottom <= dl.bottom, above: p.bottom <= s.top + 1 };
    });
    expect(popGeo).toEqual({ inside: true, above: true });
    await expectNoHOverflow(g);
    await expect(pop.locator('h4')).toHaveText('UI gateway, effort map');
    await expect(pop.locator('.se-effrow')).toHaveText(["low -> 'low'", "medium -> 'high'", "high -> 'max'"]);
    await expect(pop.locator('.se-effrow.cur')).toHaveText("medium -> 'high'");
    await pop.getByRole('button', { name: 'Connections' }).click();
    await expect(page.locator('#connections')).toBeVisible(); // the link opens the dialog on top
    await page.keyboard.press('Escape');
    await expect(page.locator('#connections')).not.toBeVisible();
    await expect(g).toBeVisible();
    // C: the Effective efforts summary lists arbiter, roles and logists, pass-throughs and the
    // no-map connection included
    const rows = g.locator('.se-effsum-r');
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toHaveText("arbiter: medium sends 'high' to UI gateway");
    await expect(rows.nth(1)).toHaveText("coder: medium sends 'high' to UI gateway");
    await expect(rows.nth(2)).toHaveText("searcher: low sends 'low' to Plain gateway (no map: sent as-is)");
    await expect(rows.nth(3)).toHaveText("loner: medium sends 'high' to Anthropic login"); // the login record's map, not a pass-through claim
    await expect(rows.nth(4)).toHaveText("git-ops: low sends 'low' to UI gateway"); // a pass-through on a mapped connection: no note
    // A: the role meta line gains the sent word only where the map changes it
    await g.getByRole('tab', { name: 'Roles' }).click();
    const coder = g.locator('.se-sum', { hasText: 'coder' });
    await expect(coder.locator('.se-dim').last()).toHaveText("UI gateway, qwen2.5-72b, effort medium, sends 'high', base coder");
    await expect(coder.locator('.se-send')).toHaveText(", sends 'high'");
    const searcher = g.locator('.se-sum', { hasText: 'searcher' });
    await expect(searcher.locator('.se-dim').last()).toHaveText('Plain gateway, qwen-flash, effort low, base searcher');
    await expect(searcher.locator('.se-send')).toHaveCount(0);
    // the login record's map changes the word on the role meta line too
    const loner = g.locator('.se-sum', { hasText: 'loner' });
    await expect(loner.locator('.se-dim').last()).toHaveText("Anthropic login, haiku, effort medium, sends 'high'");
    // B + A inside the open role form: the same select suffix and effect line
    await coder.click();
    const form = g.locator('.se-form');
    await expect(form.getByLabel('Role effort')).toHaveValue('medium');
    await expect(form.locator('option', { hasText: "medium -> 'high'" })).toHaveCount(1);
    await expect(form.locator('.se-effline')).toHaveText("medium sends 'high' to UI gateway");
    // the same popover in the role form, opening below the select (the grid sits too close to the panel top)
    await form.getByLabel('Role effort').focus();
    const fpop = form.locator('.se-effpop');
    await expect(fpop).toBeVisible();
    const fGeo = await g.evaluate((d) => {
      const p = d.querySelector('.se-form .se-effpop')!.getBoundingClientRect();
      const s = d.querySelector('.se-form .se-effsel')!.getBoundingClientRect();
      const dl = d.getBoundingClientRect();
      return { inside: p.left >= dl.left && p.right <= dl.right && p.bottom <= dl.bottom, below: p.top >= s.bottom - 1 };
    });
    expect(fGeo).toEqual({ inside: true, below: true });
    await form.getByLabel('Role effort').blur();
    // the logist form carries the same affordances; the summary row shows the sent word where the map
    // changes it (a pass-through here), and the open form gains the select suffix and effect line
    await g.getByRole('tab', { name: 'Logists' }).click();
    const gitopsSum = g.locator('.se-sum', { hasText: 'git-ops' });
    await expect(gitopsSum.locator('.se-dim').last()).toHaveText("UI gateway, qwen2.5-72b, effort low, scope workspace, Default, 0 tools");
    await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
    const logist = g.locator('.se-form');
    await expect(logist.getByLabel('Logist effort')).toHaveValue('low');
    await expect(logist.locator('.se-effline')).toHaveText("low sends 'low' to UI gateway");
    await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click(); // the edits ask before they go
    await expect(g).not.toBeVisible();
  } finally { writeConnections([]); }
});

test('the sidebar pickers: the models of the agent connection in their own case, efforts low/medium/high only', async ({ page }) => {
  writeConnections([{ id: 'ui-gw', name: 'UI gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-ui-gw-0123456789', harness: 'claude-code', models: [{ id: 'qwen2.5-72b', capabilities: { vision: true } }, { id: 'qwen-flash', capabilities: { vision: false } }] }]);
  try {
    const r = await post(page, '/api/squads/create', { name: uiName, arbiter: { connection: 'ui-gw', model: 'qwen2.5-72b', effort: 'high' }, ...TEMPLATE });
    uiId = (await r.json()).id;
    const wsName = uniq('uipick');
    const ws = await createWs(page, wsName, { squadId: uiId });
    let config: any = null;
    page.on('request', (req) => { if (req.url().endsWith('/api/config')) config = JSON.parse(req.postData() ?? '{}'); });
    try {
      await open(page, wsName);
      await page.locator('#via').click(); // the label names the squad's arbiter connection
      await expect(page.locator('#via')).toHaveText(`via ${uiName} (UI gateway)`);
      await page.locator('#squadPick').getByRole('button', { name: 'CANCEL' }).click();
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Model…' }).click();
      const choice = page.locator('#choice');
      await expect(choice.locator('#choiceQuestion')).toHaveText('Model for Jarvis on UI gateway. A running session switches right away.');
      await expect(choice.getByRole('button', { name: 'qwen2.5-72b' })).toBeVisible(); // own case, not uppercased
      await expect(choice.getByRole('button', { name: 'qwen-flash' })).toBeVisible();
      await choice.getByRole('button', { name: 'qwen-flash' }).click();
      await expect(choice).not.toBeVisible();
      await expect.poll(() => config).toMatchObject({ id: 'arbiter', model: 'qwen-flash' });
      // a role-less spawned agent: the picker lists the models of the connection it runs on (the squad
      // arbiter's, resolved like the server does), not the login list
      await post(page, '/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'pickme', task: 'say done' })}` });
      const node = page.locator('#nodes .node', { hasText: 'pickme' });
      await expect(node).toBeVisible();
      // the node pulses and sits under the core disc, so a real right-click cannot hit it: open its menu from the node itself
      await node.evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 30, clientY: r.y + 5 })); });
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Model…' }).click();
      await expect(choice.locator('#choiceQuestion')).toHaveText('Model for pickme on UI gateway. A running session switches right away.');
      await expect(choice.getByRole('button', { name: 'qwen2.5-72b' })).toBeVisible();
      await expect(choice.getByRole('button', { name: 'qwen-flash' })).toBeVisible();
      await choice.getByRole('button', { name: 'qwen2.5-72b' }).click(); // picks and closes; a live session switches right away
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Effort…' }).click();
      for (const w of ['LOW', 'MEDIUM', 'HIGH']) await expect(choice.getByRole('button', { name: w })).toBeVisible();
      for (const gone of ['XHIGH', 'MAX']) await expect(choice.getByRole('button', { name: gone })).toHaveCount(0);
      await expect(choice.locator('#choiceQuestion')).toHaveText('Reasoning effort for Jarvis. Higher is slower and pricier.');
      await choice.getByRole('button', { name: 'LOW' }).click();
      await expect.poll(() => config).toMatchObject({ id: 'arbiter', effort: 'low' });
      // the login branch: a workspace on the default squad runs its arbiter under the Anthropic login,
      // so the picker lists the login record's model catalog, not a hardcoded triple
      await seedLogin(page);
      const loginName = uniq('uipicklogin'), loginWs = await createWs(page, loginName);
      try {
        await open(page, loginName);
        await page.locator('#core').click({ button: 'right', force: true });
        await page.locator('#menu.open').getByRole('menuitem', { name: 'Model…' }).click();
        await expect(choice.locator('#choiceQuestion')).toHaveText('Model for Jarvis on Anthropic login. A running session switches right away.');
        for (const m of ['haiku', 'sonnet', 'opus']) await expect(choice.getByRole('button', { name: m })).toBeVisible();
        await choice.getByRole('button', { name: 'sonnet' }).click();
        await expect.poll(() => config).toMatchObject({ id: 'arbiter', model: 'sonnet' });
      } finally { await post(page, '/api/workspaces/archive', { ws: loginWs }); }
    } finally { await post(page, '/api/workspaces/archive', { ws }); }
  } finally { writeConnections([]); }
});
