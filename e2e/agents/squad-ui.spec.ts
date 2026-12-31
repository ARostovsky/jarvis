import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, tmp, uniq, createWs, open, openSetup, patch, post, writeConnections, events, type Page } from '../helpers.ts';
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
  for (const t of ['General', 'Roles', 'Logists', 'Skills', 'Tools']) await expect(editDlg(page).getByRole('tab', { name: t })).toBeVisible();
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
  await expect(editDlg(page).locator('.se-rhead', { hasText: 'editing' })).toContainText('Edits save with SAVE'); // the hint beside the editing word (Q4 A)
  await expect(editDlg(page).getByRole('button', { name: 'REMOVE ROLE' })).toBeVisible();
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0); // collapsed back, no second form open
  await editDlg(page).locator('.se-sum', { hasText: 'searcher' }).click(); // the row text stays clickable
  await expect(editDlg(page).getByLabel('Role description')).toBeVisible();
  await editDlg(page).getByLabel('Role description').fill('UI searcher description');
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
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
  await expect(browser.getByLabel('Mode', { exact: true })).toHaveValue('default'); // the Mode select sits between Scope and MCP
  await expect(browser.locator('.se-toolbtn')).toHaveText('1 server'); // the closed MCP dropdown counts the checked
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0); // collapsed back
  await expect(editDlg(page).locator('.se-cat')).toHaveCount(0); // the catalog moved to the Tools tab
  await expect(editDlg(page).locator('.se-lhead .se-lnote')).toHaveText('Server catalog lives in the Tools tab');
  // Tools: the shared catalog with its column labels
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  await expect(editDlg(page).locator('.se-lnote')).toHaveText('Shared by all squads. Logists pick from this list in their MCP field.');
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
  // a plain error from the message builder lands inside the bottom button bar (the metrics-collector
  // footer-note pattern), the dialog stays open and the delete-guard card stays empty
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByLabel('Squad name').fill('');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).toBeVisible();
  const errLine = editDlg(page).locator('#squadEditErr');
  await expect(errLine).toBeVisible();
  await expect(errLine).toHaveText('name is empty');
  expect(await errLine.evaluate((el) => el.closest('.dlg-foot') !== null)).toBe(true); // inside the button bar block
  await expect(errLine).toHaveAttribute('title', 'name is empty'); // the full text in the title
  await expect(page.locator('#squadEditResult')).toBeEmpty(); // the tall card carries only a delete refusal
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

// The logist form's Scope / Mode / MCP row and the ADD FROM TEMPLATE picker: the Mode select
// roundtrips every value writing `mode` (the old `alwaysOn` never comes back), the MCP dropdown
// opens over the dialog, toggles a catalog server and its state survives a save, and the picker
// lists the templates of the API payload, counsel prefilled as an editable form.
test('the logist Mode select and MCP dropdown roundtrip; ADD FROM TEMPLATE prefills a built-in entry', async ({ page }) => {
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
  // the MCP dropdown: one checkbox per catalog server, the closed button counts the checked
  const tbtn = (await openLogist('browser')).locator('.se-toolbtn');
  await expect(tbtn).toHaveText('1 server');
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
  const bform = await openLogist('browser');
  await expect(bform.locator('.se-toolbtn')).toHaveText('none');
  await expect(bform.getByLabel('Tools', { exact: true })).toHaveValue(''); // the built-in Tools input sits beside the MCP button, empty
  await bform.getByLabel('Tools', { exact: true }).fill(' Read, Grep,, Bash ');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const savedB = (await savedSquad()).logists.find((x: any) => x.id === 'browser');
  expect(savedB.agentTools).toEqual(['Read', 'Grep', 'Bash']); // trimmed, blanks dropped, saved as its own field
  expect(savedB.tools ?? []).toEqual([]); // the MCP list is untouched by the Tools input
  await edit();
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
  await expect(cform.locator('.se-toolbtn')).toHaveText('none'); // counsel carries no MCP servers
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
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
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
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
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

// The duplicate-id refusal: the message names the exact conflicting id value and lands inside the
// bottom button bar (the metrics-collector footer-note pattern), not in the delete-guard card.
test('a duplicate role id is refused naming the exact conflicting id in the footer error line', async ({ page }) => {
  await seedLogin(page);
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await editDlg(page).getByRole('button', { name: 'ADD ROLE' }).click();
  await editDlg(page).locator('.se-form').getByLabel('Role id').fill('coder'); // the template already carries a coder
  await editDlg(page).locator('.se-form').getByLabel('Role description').fill('A duplicate of the coder.'); // a valid card: the duplicate id is the only fault
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).toBeVisible(); // refused: the dialog stays open
  const errLine = editDlg(page).locator('#squadEditErr');
  await expect(errLine).toBeVisible();
  await expect(errLine).toContainText('is "coder", already used by role item 2 of this squad');
  expect(await errLine.evaluate((el) => el.closest('.dlg-foot') !== null)).toBe(true); // inside the button bar block
  await expect(page.locator('#squadEditResult')).toBeEmpty(); // the guard card carries only delete refusals
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// The Enabled switch of a role and logist card (Q5 B): the open card's switch reads Enabled and is
// checked while the member works, the draft still writes the member's disabled flag, and the collapsed
// row of a disabled member greys with its Disabled chip through the save roundtrip.
test('the Enabled switch of a role and logist card: checked while the member works, the save roundtrip, the grey collapsed row keeps its chip', async ({ page }) => {
  await seedLogin(page);
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  // Roles: the switch sits under the grid, on for the template role
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  const coderRow = editDlg(page).locator('.se-item', { hasText: 'coder' });
  await coderRow.getByRole('button', { name: 'EDIT' }).click();
  const sw = editDlg(page).locator('.se-form .se-disctl');
  await expect(sw).toContainText('Enabled');
  await expect(sw.locator('button.sw')).toHaveAttribute('aria-checked', 'true'); // checked = the member works
  await sw.locator('button.sw').click();
  await expect(sw.locator('button.sw')).toHaveAttribute('aria-checked', 'false');
  await expect(editDlg(page).getByRole('button', { name: 'SAVE', exact: true })).toBeEnabled(); // the flip dirties the form
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0);
  await expect(coderRow).toHaveClass(/dis/); // the collapsed row greys
  await expect(coderRow.locator('.se-dis')).toHaveText('Disabled');
  await expect(coderRow.getByRole('button', { name: 'EDIT' })).toBeEnabled(); // the card stays editable
  // Logists: the same switch; the disabled logist greys its row too
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  const gitopsRow = editDlg(page).locator('.se-item', { hasText: 'git-ops' });
  await gitopsRow.getByRole('button', { name: 'EDIT' }).click();
  const lsw = editDlg(page).locator('.se-form .se-disctl');
  await expect(lsw.locator('button.sw')).toHaveAttribute('aria-checked', 'true');
  await lsw.locator('button.sw').click();
  await expect(lsw.locator('button.sw')).toHaveAttribute('aria-checked', 'false');
  await editDlg(page).getByRole('button', { name: 'CLOSE', exact: true }).click();
  await expect(gitopsRow).toHaveClass(/dis/);
  await expect(gitopsRow.locator('.se-dis')).toHaveText('Disabled');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const saved = (await store(page)).squads.find((s: any) => s.id === uiId);
  expect(saved.roles.find((r: any) => r.id === 'coder').disabled).toBe(true); // the draft writes the disabled flag, not an enabled one
  expect(saved.logists.find((l: any) => l.id === 'git-ops').disabled).toBe(true);
  expect(saved.roles.find((r: any) => r.id === 'searcher').disabled).toBeUndefined(); // untouched roles stay unset
  // reopen: the rows still grey and the switches still off
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await expect(coderRow).toHaveClass(/dis/);
  await coderRow.getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page).locator('.se-form .se-disctl button.sw')).toHaveAttribute('aria-checked', 'false');
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // reopened clean: no ask
  await expect(editDlg(page)).not.toBeVisible();
});

// DUPLICATE AS ROLE (Q6 B): the logist card button copies the shared fields into a new role of the same
// draft, drops scope, mode and the logist's MCP tools silently (the built-in agentTools list crosses
// over into the role's own Tools field; git-ops has none, so it starts empty here), jumps to the new
// role's open form on the Roles tab, and
// suggests a unique id (<id>-role, then -2, -3...) in the roles-and-logists address space. The logist stays.
test('DUPLICATE AS ROLE copies the shared fields into a new role of the same draft and opens it on the Roles tab', async ({ page }) => {
  await seedLogin(page);
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'git-ops' }).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByLabel('Logist description').fill('Git operations for this workspace.');
  await editDlg(page).getByLabel('Logist label').fill('Git keeper');
  await editDlg(page).getByRole('button', { name: 'DUPLICATE AS ROLE' }).click();
  // the Roles tab opens with the new role's form, no confirm on the way
  await expect(editDlg(page).getByRole('tab', { name: 'Roles' })).toHaveClass(/on/);
  const form = editDlg(page).locator('.se-form');
  await expect(form).toHaveCount(1);
  await expect(form.getByLabel('Role id')).toHaveValue('git-ops-role'); // the suggested unique id
  await expect(form.getByLabel('Label')).toHaveValue('Git keeper'); // the shared fields copied
  await expect(form.getByLabel('Role description')).toHaveValue('Git operations for this workspace.');
  await expect(form.getByLabel('Role model')).toHaveValue('sonnet');
  await expect(form.getByLabel('Effort')).toHaveValue('low');
  for (const gone of ['Scope', 'Mode']) await expect(form.getByLabel(gone, { exact: true })).toHaveCount(0); // dropped without a word
  await expect(form.getByLabel('Tools', { exact: true })).toHaveValue(''); // the logist's MCP tools never cross over; the role's own Tools field starts empty
  // the logist stays on its tab, its form still open from the first duplicate
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  const again = editDlg(page).locator('.se-form');
  await expect(again.getByLabel('Logist id')).toHaveValue('git-ops');
  await again.getByRole('button', { name: 'DUPLICATE AS ROLE' }).click(); // a second duplicate suggests the next free id
  await expect(editDlg(page).locator('.se-form').getByLabel('Role id')).toHaveValue('git-ops-role-2');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const saved = (await store(page)).squads.find((s: any) => s.id === uiId);
  const one = saved.roles.find((r: any) => r.id === 'git-ops-role');
  expect(one).toMatchObject({ label: 'Git keeper', description: 'Git operations for this workspace.', model: 'sonnet', effort: 'low' });
  expect(one.scope).toBeUndefined(); // the logist-only fields never crossed over
  expect(saved.roles.find((r: any) => r.id === 'git-ops-role-2').description).toBe('Git operations for this workspace.');
  expect(saved.logists.map((l: any) => l.id)).toEqual(expect.arrayContaining(['git-ops', 'browser'])); // the logist stays
  expect(saved.logists.find((l: any) => l.id === 'git-ops').scope).toBe('workspace');
});

// DUPLICATE AS ROLE refuses up front when the logist prompt is over the role cap: the role schema holds
// 4000, the logist 8000, so the copy would build a role card the save refuses. The footer error line names
// it, nothing enters the draft and the save still goes through.
test('DUPLICATE AS ROLE refuses a logist prompt over the 4000 a role accepts, with the footer error line', async ({ page }) => {
  await seedLogin(page);
  uiId = ((await (await post(page, '/api/squads/create', {
    name: uiName, costCeilingUsd: 50,
    roles: [{ id: 'coder', description: 'Writes code.', model: 'sonnet', effort: 'medium' }],
    logists: [{ id: 'git-ops', description: 'Git operations.', model: 'sonnet', effort: 'low', prompt: 'x'.repeat(4050) }],
  })).json()) as any).id;
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'git-ops' }).getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page).locator('.se-form .se-count')).toHaveText('4050 / 8000'); // the logist holds what a role cannot
  await editDlg(page).getByRole('button', { name: 'DUPLICATE AS ROLE' }).click();
  const errLine = editDlg(page).locator('#squadEditErr');
  await expect(errLine).toBeVisible();
  await expect(errLine).toContainText('the logist prompt is 4050 characters, a role accepts at most 4000');
  expect(await errLine.evaluate((el) => el.closest('.dlg-foot') !== null)).toBe(true); // inside the button bar block
  await expect(editDlg(page).getByRole('tab', { name: 'Roles' })).not.toHaveClass(/on/); // no jump: the logist form stays open
  await expect(editDlg(page).locator('.se-form').getByLabel('Logist id')).toHaveValue('git-ops');
  await editDlg(page).locator('.se-form').getByLabel('Logist description').fill('Git operations.'); // an edit of the logist itself, so SAVE applies the draft
  await editDlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(editDlg(page)).not.toBeVisible(); // the draft never held the oversized role: the save goes through
  const saved = (await store(page)).squads.find((s: any) => s.id === uiId);
  expect(saved.roles).toHaveLength(1); // the refused role never entered the draft
  expect(saved.logists.find((l: any) => l.id === 'git-ops').prompt).toHaveLength(4050); // the logist is untouched
});

// The Squad tab of Workspace setup (Members before the rename; Q5 B) and the resolution chain it feeds: Follow keeps the
// squad's own disabled flag, On and Off force the member for this workspace alone, and the server applies
// the same chain live (memberEnabled) at every refusal point: spawn_agent, send_to_agent and stop_agent.
test('the Squad tab: Follow keeps the squad flag, On and Off win over it at spawn, send and stop', async ({ page }) => {
  await seedLogin(page);
  uiId = ((await (await post(page, '/api/squads/create', {
    name: uiName, costCeilingUsd: 50,
    roles: [
      { id: 'searcher', description: 'Lookups and quick checks.', model: 'haiku', effort: 'low' },
      { id: 'coder', description: 'Writes and edits code.', model: 'sonnet', effort: 'medium', disabled: true },
    ],
    logists: [
      { id: 'git-ops', description: 'Git operations.', model: 'sonnet', effort: 'low', disabled: true },
      { id: 'browser', description: 'Drives a browser.', model: 'sonnet', effort: 'low' },
    ],
  })).json()) as any).id;
  const wsName = uniq('uimembers');
  const ws = await createWs(page, wsName, { squadId: uiId });
  try {
    await open(page, wsName);
    await openSetup(page, ws, 'members');
    const dlg = page.locator('#wsSetup');
    await expect(dlg.getByRole('tab', { name: 'Squad' })).toHaveClass(/on/);
    await expect(dlg.locator('.ms-row .seg')).toHaveCount(4); // two roles, two logists; the ceiling override row above them carries no seg
    await expect(dlg.locator('.ms-head', { hasText: 'Roles' }).locator('.ms-count')).toHaveText('2 roles');
    await expect(dlg.locator('.ms-head', { hasText: 'Logists' }).locator('.ms-count')).toHaveText('2 logists');
    // the squad-disabled members grey with Follow pressed; the enabled ones read normal
    const coderRow = dlg.locator('.ms-row', { hasText: 'coder' });
    const gitopsRow = dlg.locator('.ms-row', { hasText: 'git-ops' });
    const searchRow = dlg.locator('.ms-row', { hasText: 'searcher' });
    const browserRow = dlg.locator('.ms-row', { hasText: 'browser' });
    await expect(coderRow).toHaveClass(/off/);
    await expect(gitopsRow).toHaveClass(/off/);
    await expect(searchRow).not.toHaveClass(/off/);
    await expect(browserRow).not.toHaveClass(/off/);
    for (const r of [coderRow, gitopsRow, searchRow, browserRow]) await expect(r.locator('.seg-b.on')).toHaveText('Follow');
    await expect(coderRow.locator('.ms-sub')).toContainText('disabled in the squad');
    // On and Off flip the rows, the footer counts the changes, Save writes the override map
    await coderRow.getByRole('radio', { name: 'On' }).click();
    await expect(coderRow).not.toHaveClass(/off/);
    await gitopsRow.getByRole('radio', { name: 'On' }).click();
    await browserRow.getByRole('radio', { name: 'Off' }).click();
    await expect(browserRow).toHaveClass(/off/);
    await searchRow.getByRole('radio', { name: 'Off' }).click();
    await expect(searchRow).toHaveClass(/off/);
    await expect(dlg.locator('.dlg-count')).toHaveText('Squad: 4 unsaved changes');
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#note')).toHaveText('Saved');
    await expect(dlg.locator('.dlg-count')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dlg).not.toBeVisible();
    // the server applies the same chain live (memberEnabled: the override over the squad flag)
    const arbiterTexts = () => events(ws).filter((e: any) => e.type === 'text' && e.agentId === 'arbiter').map((e: any) => e.text).join('\n');
    // the trailing 'result' line makes the fake arbiter say the tool call's result text, refusal text included
    const spawn = (role: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: `pick-${role}`, task: 'say done', role })}\nresult` });
    const send = (id: string, message: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message })}\nresult` });
    const stopTool = (id: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__stop_agent ${JSON.stringify({ id })}\nresult` });
    const spawnedRole = (role: string) => events(ws).some((e: any) => e.type === 'spawned' && e.agent.role === role);
    await spawn('coder'); // squad-disabled, workspace On: the override wins
    await expect.poll(() => spawnedRole('coder')).toBe(true);
    await spawn('searcher'); // squad-enabled, workspace Off: refused
    await expect.poll(arbiterTexts, { timeout: 15_000 }).toContain('role "searcher" is disabled for this workspace');
    expect(spawnedRole('searcher')).toBe(false);
    // logists: the disabled git-ops answers under its On override, the Off browser refuses both ways
    await send('git-ops', 'say hello from gitops');
    await expect.poll(() => events(ws).filter((e: any) => e.type === 'text' && e.agentId === 'git-ops').map((e: any) => e.text).join('\n')).toContain('hello from gitops');
    await send('browser', 'say nope');
    await expect.poll(arbiterTexts, { timeout: 15_000 }).toContain('logist "browser" is disabled for this workspace');
    await stopTool('browser');
    await expect.poll(arbiterTexts, { timeout: 15_000 }).toContain('logist "browser" is disabled for this workspace');
    expect(events(ws).some((e: any) => e.type === 'spawned' && e.agent.id === 'browser')).toBe(false);
    // a live logist entry survives its own Off: the git-ops session is untouched, only new sends refuse
    await patch(page, '/api/workspaces/members', { ws, members: { 'git-ops': 'off', coder: 'on' } });
    await send('git-ops', 'say again');
    await expect.poll(arbiterTexts, { timeout: 15_000 }).toContain('logist "git-ops" is disabled for this workspace');
    const lastGit = () => events(ws).filter((e: any) => e.type === 'status' && e.agentId === 'git-ops').at(-1)?.status;
    await expect.poll(lastGit).toBe('idle'); // the registry entry stayed: nothing stopped the live session
    // an empty members map clears every override: the squad flags apply again
    await patch(page, '/api/workspaces/members', { ws, members: {} });
    await spawn('coder');
    await expect.poll(arbiterTexts, { timeout: 15_000 }).toContain('role "coder" is disabled for this workspace');
  } finally { await post(page, '/api/workspaces/archive', { ws }); }
});

// The long-list behaviors of the Roles and Logists tabs: ADD ROLE on a list that overflows the panel
// opens the new card focused and scrolled into view, and a Connection change inside the open card
// keeps the panel at the card instead of jumping back to the top.
test('a long roles list: the added card is focused and revealed, a connection change keeps the scroll', async ({ page }) => {
  await seedLogin(page); // the role form's model select under the login lists the catalog
  writeConnections([{ id: 'ui-gw', name: 'UI gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-ui-gw-0123456789', harness: 'claude-code', models: [{ id: 'qwen-flash', capabilities: { vision: false } }] }]);
  try {
    const roles = Array.from({ length: 18 }, (_, i) => ({ id: `a-role-${String(i).padStart(2, '0')}`, description: `Long list role ${i}.`, model: 'haiku', effort: 'low' }));
    uiId = ((await (await post(page, '/api/squads/create', { name: uiName, roles })).json()) as any).id;
    expect(uiId).toBeTruthy();
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
    const panel = editDlg(page).locator('.se-panel');
    expect(await panel.evaluate((p: HTMLElement) => p.scrollHeight > p.clientHeight)).toBe(true); // the list overflows the panel
    // ADD ROLE: the new card appends after every a-role, below the fold, and must be focused and revealed
    await editDlg(page).getByRole('button', { name: 'ADD ROLE' }).click();
    const form = editDlg(page).locator('.se-form');
    await expect(form).toHaveCount(1);
    await expect(form.getByLabel('Role id')).toBeFocused();
    const inView = () => form.getByLabel('Role id').evaluate((el) => {
      const p = el.closest('.se-panel')!;
      const f = el.getBoundingClientRect(), b = p.getBoundingClientRect();
      return f.top >= b.top - 1 && f.bottom <= b.bottom + 1;
    });
    // With the Skills picker the open card is taller than the panel at this viewport, so the reveal
    // anchors its top: the focused id input reads whole inside the panel.
    await expect.poll(inView).toBe(true);
    const scrolled = await panel.evaluate((p: HTMLElement) => p.scrollTop);
    expect(scrolled).toBeGreaterThan(0); // the reveal actually scrolled the long list
    // a Connection change inside the open card re-renders the tab: the scroll stays at the card
    await form.getByLabel('Role connection').selectOption('ui-gw');
    await expect(form.getByLabel('Role model')).toHaveValue('qwen-flash'); // the model select follows the connection
    expect(await panel.evaluate((p: HTMLElement) => p.scrollTop)).toBe(scrolled); // no jump to the top
    await expect.poll(inView).toBe(true); // the card still reads whole
    // the Logists tab: ADD LOGIST opens the new card focused as well (a short list needs no scroll)
    await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
    await editDlg(page).getByRole('button', { name: 'ADD LOGIST' }).click();
    const lform = editDlg(page).locator('.se-form');
    await expect(lform.getByLabel('Logist id')).toBeFocused();
    await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
    await expect(editDlg(page)).not.toBeVisible();
  } finally { writeConnections([]); }
});

// The user report: the role editor's connection picker listed "Anthropic login" twice. The reserved
// login is the select's own empty option (emptyText, pinned first like the connections dialog pins
// its login row); connOptions used to carry it as an entry too, so one record rendered as two
// <option>s. The pin: every picker's exact option list, the login first and once, each stored
// connection exactly once.
test('the connection pickers list the Anthropic login once and every stored connection once', async ({ page }) => {
  writeConnections([
    { id: 'ui-gw', name: 'UI gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-ui-gw-0123456789', harness: 'claude-code', models: [{ id: 'qwen2.5-72b', capabilities: { vision: true } }] },
    { id: 'plain-gw', name: 'Plain gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-plain-0123456789', harness: 'claude-code', models: [{ id: 'qwen-flash', capabilities: { vision: false } }] },
  ]);
  try {
    await makeSquad(page);
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    const g = editDlg(page);
    await expect(g).toBeVisible();
    const optsOf = (sel: ReturnType<Page['locator']>) => sel.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent })));
    const want = [
      { value: '', text: 'Anthropic login' }, // the reserved login: present once, its own value, first
      { value: 'plain-gw', text: 'Plain gateway' },
      { value: 'ui-gw', text: 'UI gateway' }, // alphabetical, like the connections dialog list
    ];
    expect(await optsOf(g.getByLabel('Arbiter connection'))).toEqual(want);
    await g.getByRole('tab', { name: 'Roles' }).click();
    await g.locator('.se-item').first().getByRole('button', { name: 'EDIT' }).click();
    expect(await optsOf(g.locator('.se-form').getByLabel('Role connection'))).toEqual(want);
    await g.getByRole('tab', { name: 'Logists' }).click();
    await g.getByRole('button', { name: 'ADD LOGIST' }).click();
    expect(await optsOf(g.locator('.se-form').getByLabel('Logist connection'))).toEqual(want);
    await g.getByRole('button', { name: 'CANCEL' }).click(); // the button bar sits outside .se-form
    // no Escape after DISCARD: the dialog close event is queued, and a keypress that lands before it
    // fires reopens #choice and swallows the event, leaving the ask unresolved forever
    await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click(); // the fresh card counts as dirty
    await expect(g).not.toBeVisible();
  } finally { writeConnections([]); }
});

// The checkbox-list popups (the role form's Skills dropdown, the logist form's MCP dropdown) must
// cap and scroll on a long list instead of growing past the dialog frame, which clips its children:
// the popup keeps the field's width, the wheel scrolls it, and Tab (a focused checkbox) scrolls it too.
test('a long skills or MCP list: the dropdown popup caps at its height limit and scrolls, the wheel and Tab both reach the tail', async ({ page }) => {
  await seedLogin(page);
  // a squad whose explicit skills set holds 30 names and whose MCP catalog holds 20 servers (the
  // schema's maxProperties), so each popup lists rows well past the cap (~840px and ~560px against
  // 420px); unknown skill names only boot-warn. The catalog keeps its original keys (the example
  // squad's logist names playwright, a dropped server would be a fatal cross-field fault)
  const names = Array.from({ length: 30 }, (_, i) => `long-entry-${String(i).padStart(2, '0')}`);
  const before = await store(page);
  const origCatalog = before.mcpServers ?? {};
  const origDefault = before.squads.find((s: any) => s.id === 'default');
  const serverNames = [...Object.keys(origCatalog), ...names].slice(0, 20);
  const rowsMcp = serverNames.length;
  uiId = ((await (await post(page, '/api/squads/create', {
    name: uiName, skills: names,
    roles: [{ id: 'searcher', description: 'long list role', model: 'haiku', effort: 'low', base: 'searcher' }],
    logists: [{ id: 'long-ops', description: 'long list logist', model: 'haiku', effort: 'low', scope: 'workspace' }],
    mcpServers: Object.fromEntries(serverNames.map((n) => [n, origCatalog[n] ?? { command: 'node', args: ['x'] }])),
  })).json()) as any).id;
  expect(uiId).toBeTruthy();
  try {
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    await expect(editDlg(page)).toBeVisible();
    // both popups share the component, so the cap, frame-fit, wheel and keyboard pins run on each
    const openPopup = async (btn: ReturnType<Page['locator']>, rows: number) => {
      await btn.click();
      const pop = editDlg(page).locator('.se-pop');
      await expect(pop).toBeVisible();
      await expect(pop.locator('.se-pop-item')).toHaveCount(rows);
      // the cap: the popup tops out at its height limit, the list overflows inside it, and it stays
      // whole inside the dialog frame (the dialog clips its children)
      const facts = await pop.evaluate((el) => {
        const p = el.getBoundingClientRect();
        const d = el.closest('dialog')!.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          h: p.height, scrollable: el.scrollHeight > el.clientHeight + 1,
          inside: p.left >= d.left - 1 && p.right <= d.right + 1 && p.top >= d.top - 1 && p.bottom <= d.bottom + 1,
          overflowY: cs.overflowY, w: p.width,
        };
      });
      expect(facts.scrollable).toBe(true);
      expect(facts.h).toBeLessThanOrEqual(421); // the 420px cap (border-box) with rounding slack
      expect(facts.overflowY).toBe('auto');
      expect(facts.inside).toBe(true);
      // the dropdown-field width behavior is untouched: the popup spans its button's width
      const btnW = await btn.evaluate((b: HTMLElement) => b.getBoundingClientRect().width);
      expect(Math.abs(facts.w - btnW)).toBeLessThanOrEqual(1);
      // the wheel scrolls the popup's own list
      const mid = await pop.evaluate((el) => {
        const p = el.getBoundingClientRect();
        return { x: p.left + p.width / 2, y: p.top + p.height / 2 };
      });
      await page.mouse.move(mid.x, mid.y);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => pop.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      // Tab (keyboard) reaches the tail: the focused checkbox scrolls into view inside the popup
      await pop.evaluate((el) => { el.scrollTop = 0; });
      for (let i = 0; i < 40; i++) {
        if (await pop.locator('input').last().evaluate((el) => document.activeElement === el)) break;
        await page.keyboard.press('Tab');
      }
      const kb = await pop.evaluate((el) => {
        const f = el.querySelector('input:focus') as HTMLInputElement | null;
        if (!f) return { focused: false };
        const fr = f.getBoundingClientRect(), p = el.getBoundingClientRect();
        return { focused: true, scrolled: el.scrollTop > 0, inView: fr.top >= p.top - 1 && fr.bottom <= p.bottom + 1 };
      });
      expect(kb.focused).toBe(true);
      expect(kb.scrolled).toBe(true);
      expect(kb.inView).toBe(true);
      await page.keyboard.press('Escape'); // back to the form, the dialog stays open
      await expect(pop).toHaveCount(0);
      return pop;
    };
    // the role form's Skills dropdown
    await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
    await editDlg(page).locator('.se-item', { hasText: 'searcher' }).getByRole('button', { name: 'EDIT' }).click();
    await openPopup(editDlg(page).locator('.se-form').getByRole('button', { name: 'Skills', exact: true }), 30);
    await editDlg(page).locator('.se-form').getByRole('button', { name: 'CLOSE' }).click();
    // the logist form's MCP dropdown: the same component, the same pins
    await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
    await editDlg(page).locator('.se-item', { hasText: 'long-ops' }).getByRole('button', { name: 'EDIT' }).click();
    await openPopup(editDlg(page).locator('.se-form').getByRole('button', { name: 'MCP', exact: true }), rowsMcp);
  } finally {
    // the MCP catalog is store-level and shared: restore it with the default squad's own body
    await post(page, '/api/squads/update', { ...origDefault, mcpServers: origCatalog });
  }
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

test('#via opens the same Squads dialog in pick mode: rows sorted by name, the management buttons, CHANGE AND RESTART with the amber warning', async ({ page }) => {
  const early = uniq('Aardvark squad');
  const earlyId = ((await (await post(page, '/api/squads/create', { name: early, ...TEMPLATE })).json()) as any).id;
  await makeSquad(page);
  const wsName = uniq('uivia');
  const ws = await createWs(page, wsName);
  try {
    await open(page, wsName);
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
    await page.locator('#via').click();
    const pick = page.locator('#squads'); // the one Squads dialog, opened from the via label
    await expect(pick).toBeVisible();
    await expect(pick.locator('.dlg-sub')).toHaveText(`Workspace ${wsName}. Now: Default squad.`); // the subtitle under the title (F9)
    await expect(pick.locator('#squadListQ')).toHaveText('Which squad should its agents use?');
    await expect(pick.locator('.sq-note')).toHaveCount(0); // the settings note stays with the settings entry
    await expect(pick.locator('.sq-add')).toHaveText('ADD SQUAD'); // the management actions ride the pick mode too
    // alphabetical by name: the A-named squad precedes both, whatever the creation order was
    // (the shared server can hold other specs' squads between them, so the order of these three is all we pin;
    // the first child node is the name text, the CURRENT tag rides the same line)
    const names = await pick.locator('.sp-name').evaluateAll((els) => els.map((e) => e.childNodes[0]?.textContent));
    expect(names.indexOf(early)).toBeLessThan(names.indexOf('Default squad'));
    expect(names.indexOf('Default squad')).toBeLessThan(names.indexOf(uiName));
    const mine = pick.locator('.sq-row', { hasText: 'Default squad' });
    const other = pick.locator('.sq-row', { hasText: uiName });
    await expect(mine.getByRole('button', { name: 'EDIT' })).toBeVisible();
    await expect(mine.getByRole('button', { name: 'DUPLICATE' })).toBeVisible();
    await expect(mine.locator('input[type="radio"]')).toBeChecked();
    await expect(mine).toHaveClass(/sel/); // the selected row carries the cyan border highlight
    await expect(mine.locator('.sp-tag')).toHaveText('CURRENT'); // the tag rides the row of the squad in use now, wherever the sort put it
    await expect(other.locator('.sp-tag')).toHaveCount(0);
    await expect(mine.locator('.sp-sub')).toContainText(', Anthropic login'); // the row summary names the connection
    // every pick radio names its own squad for a screen reader, so the radios of one workspace differ
    const labels = await pick.locator('.sq-row input[type="radio"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(labels).toContain(`Squad of ${wsName}: Default squad`);
    expect(labels).toContain(`Squad of ${wsName}: ${uiName}`);
    expect(new Set(labels).size).toBe(labels.length);
    await expect(pick.locator('.warnbar')).toBeHidden(); // the current squad: no warning (mockup F9)
    await expect(pick.locator('#squadClose')).toBeHidden(); // the pick footer keeps CANCEL and APPLY, not CLOSE
    await expect(pick.locator('#squadCancel')).toBeVisible();
    const apply = pick.locator('#squadSave');
    await expect(apply).toBeDisabled(); // the current squad: nothing to apply
    await expect(apply).toHaveText('APPLY');
    await expect(apply).not.toHaveClass(/danger/);
    await other.locator('.sp-txt').click(); // the row text picks like the radio does
    await expect(other).toHaveClass(/sel/);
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
  } finally {
    await post(page, '/api/squads/delete', { id: earlyId });
    await post(page, '/api/workspaces/archive', { ws });
  }
});

// The two entries open one dialog: the Settings menu shows the default-squad radio and its note, the
// via label the workspace pick; both carry ADD SQUAD, EDIT and DUPLICATE on every row, and a row
// DUPLICATE opens the edit dialog as an unsaved copy under a collision-free name.
test('both entry points open the same dialog: ADD SQUAD, EDIT and DUPLICATE from the pick mode too, DUPLICATE saves a copy', async ({ page }) => {
  await makeSquad(page);
  const wsName = uniq('uione');
  const ws = await createWs(page, wsName);
  let copyId = '';
  try {
    // the Settings entry: the default radio column and the note
    await openSquadsUi(page);
    const dlg = squadsDlg(page);
    await expect(dlg.locator('.sq-note')).toBeVisible();
    await dlg.locator('.dlg-x').click();
    await expect(dlg).toBeHidden();
    // the via entry: the same #squads dialog in pick mode, the same management actions
    await open(page, wsName);
    await page.locator('#via').click();
    await expect(dlg).toBeVisible();
    await expect(dlg.locator('#squadListQ')).toBeVisible();
    await expect(dlg.locator('.sq-note')).toHaveCount(0);
    // ADD SQUAD from the pick mode opens the edit dialog prefilled from the template
    await dlg.locator('.sq-add').click();
    await expect(editDlg(page)).toBeVisible();
    await expect(page.locator('#squadEditSub')).toHaveText('New squad');
    await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // a clean form closes without the ask
    await expect(editDlg(page)).not.toBeVisible();
    // EDIT from the pick mode opens the squad's own form
    await dlg.locator('.sq-row', { hasText: uiName }).getByRole('button', { name: 'EDIT' }).click();
    await expect(editDlg(page)).toBeVisible();
    await expect(page.locator('#squadEditSub')).toHaveText(uiName);
    await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
    await expect(editDlg(page)).not.toBeVisible();
    // DUPLICATE: the edit dialog opens as an unsaved copy under a name that never collides
    await dlg.locator('.sq-row', { hasText: uiName }).getByRole('button', { name: 'DUPLICATE' }).click();
    await expect(editDlg(page)).toBeVisible();
    await expect(editDlg(page).getByLabel('Squad name')).toHaveValue(`${uiName} (copy)`);
    await editDlg(page).getByLabel('Squad name').fill(`${uiName} (copy)`); // the connstyle rule: SAVE wakes on the first edit
    await editDlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(editDlg(page)).not.toBeVisible();
    const copy = (await store(page)).squads.find((s: any) => s.name === `${uiName} (copy)`);
    expect(copy).toBeTruthy();
    expect(copy.roles).toHaveLength(5); // the full member roster came along
    expect(copy.logists).toHaveLength(2);
    copyId = copy.id;
    await post(page, '/api/squads/delete', { id: copyId });
    copyId = '';
  } finally {
    if (copyId) await post(page, '/api/squads/delete', { id: copyId });
    await post(page, '/api/workspaces/archive', { ws });
  }
});

// The stale-pick heal: a squad picked in the via dialog and then deleted from its own row must not
// leave APPLY holding a dead id (the server would throw "no squad <id>"); the list falls back to the
// workspace's current squad, the footer back to a disabled APPLY.
test('a picked squad deleted from its row dialog heals the pick back to the current squad', async ({ page }) => {
  await makeSquad(page);
  const wsName = uniq('uiheal');
  const ws = await createWs(page, wsName);
  try {
    await open(page, wsName);
    await page.locator('#via').click();
    const pick = page.locator('#squads');
    await expect(pick).toBeVisible();
    const other = pick.locator('.sq-row', { hasText: uiName });
    await other.locator('input[type="radio"]').check(); // the pick sits on the other squad, not applied
    const apply = pick.locator('#squadSave');
    await expect(apply).toHaveText('CHANGE AND RESTART');
    // delete the picked squad from its own row: the pick would dangle
    await other.getByRole('button', { name: 'EDIT' }).click();
    await editDlg(page).getByRole('button', { name: 'DELETE SQUAD' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
    await expect(editDlg(page)).not.toBeVisible();
    const mine = pick.locator('.sq-row', { hasText: 'Default squad' });
    await expect(mine.locator('input[type="radio"]')).toBeChecked(); // healed: the current squad is picked again
    await expect(mine).toHaveClass(/sel/);
    await expect(apply).toBeDisabled(); // nothing to apply: no dead id reaches the server
    await expect(apply).toHaveText('APPLY');
  } finally {
    await post(page, '/api/workspaces/archive', { ws });
    uiId = ''; // the dialog already deleted the squad; the shared afterEach must not delete it twice
  }
});

// The ceiling override on the via line: while set, the label of the open workspace appends the number
// in amber (the only surface besides the Squad tab that shows it); removed, the line is as before.
test('the via line names a set ceiling override in amber, and nothing once it is removed', async ({ page }) => {
  const wsName = uniq('uiviaover');
  const ws = await createWs(page, wsName);
  try {
    await open(page, wsName);
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
    await patch(page, '/api/workspaces/members', { ws, members: {}, ceilingUsd: 25 });
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login) ceiling $25 (override)');
    const over = page.locator('#via .via-over');
    await expect(over).toHaveText('ceiling $25 (override)');
    await expect(over).toHaveCSS('color', 'rgb(240, 180, 90)'); // the amber token, the only mark a set override adds
    await patch(page, '/api/workspaces/members', { ws, members: {}, ceilingUsd: '' }); // empty removes it
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
    await expect(page.locator('#via .via-over')).toHaveCount(0);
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

// A Tools-tab REMOVE of a catalog server cascades: the name leaves every logist's MCP list, so the
// save lands instead of being refused by the catalog validation ("names X which is not in the MCP
// server catalog"), and neither the editor draft nor the store keeps a dangling reference (user report).
test('a Tools-tab REMOVE of an MCP server cascades out of the logists and the save lands', async ({ page }) => {
  await makeSquad(page);
  await openSquadsUi(page);
  const savedSquad = async () => (await store(page)).squads.find((s: any) => s.id === uiId);
  // a catalog server of this test's own, attached to the browser logist through the MCP dropdown
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  await editDlg(page).getByRole('button', { name: 'ADD SERVER' }).click();
  const cat = editDlg(page).locator('.se-cat');
  await cat.last().getByLabel('Server name').fill('cascade-server');
  await cat.last().getByLabel('Command').fill('node');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'browser' }).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).locator('.se-form .se-toolbtn').click();
  await editDlg(page).locator('.se-pop').getByLabel('cascade-server').check();
  await page.keyboard.press('Escape');
  await expect(editDlg(page).locator('.se-form .se-toolbtn')).toHaveText('2 servers');
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  expect((await savedSquad()).logists.find((l: any) => l.id === 'browser').tools).toEqual(['playwright', 'cascade-server']);
  // REMOVE the server from the Tools tab and save: the save lands and no logist keeps the name
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  const catRows = editDlg(page).locator('.se-cat'); // input values are not text: find the row by its field
  let removed = false;
  for (let i = 0; i < await catRows.count(); i++) {
    if ((await catRows.nth(i).getByLabel('Server name').inputValue()) === 'cascade-server') {
      await catRows.nth(i).getByRole('button', { name: 'REMOVE' }).click();
      removed = true;
      break;
    }
  }
  expect(removed).toBe(true);
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible(); // pre-fix: refused with the catalog message
  expect((await savedSquad()).logists.find((l: any) => l.id === 'browser').tools).toEqual(['playwright']); // pruned, never dangling
  expect(Object.keys((await store(page)).mcpServers ?? {})).not.toContain('cascade-server');
  // the editor state is clean too: a reopened logist form counts only what the catalog holds
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'browser' }).getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page).locator('.se-form .se-toolbtn')).toHaveText('1 server');
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // the poke-free session stays clean: no ask
  await expect(editDlg(page)).not.toBeVisible();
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
    // C: the Effective efforts summary splits into arbiter, roles and logists sections, each role and
    // logist section in id order (a mixed single list would read git-ops between coder and loner),
    // pass-throughs and the no-map connection included
    const groups = g.locator('.se-effsum-g');
    await expect(groups).toHaveText(['arbiter', 'roles', 'logists']);
    const rows = g.locator('.se-effsum-r');
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toHaveText("arbiter: medium sends 'high' to UI gateway");
    await expect(rows.nth(1)).toHaveText("coder: medium sends 'high' to UI gateway");
    await expect(rows.nth(2)).toHaveText("loner: medium sends 'high' to Anthropic login"); // the login record's map, not a pass-through claim
    await expect(rows.nth(3)).toHaveText("searcher: low sends 'low' to Plain gateway (no map: sent as-is)"); // role section id-sorted, ahead of the draft order's place
    await expect(rows.nth(4)).toHaveText("git-ops: low sends 'low' to UI gateway"); // the logist stays in its own section, never between roles; a pass-through on a mapped connection: no note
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
    await expect(gitopsSum.locator('.se-dim').last()).toHaveText("UI gateway, qwen2.5-72b, effort low, scope workspace, Default, 0 MCP servers");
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
      await page.locator('#squads').getByRole('button', { name: 'CANCEL' }).click();
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Model' }).click();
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
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Model' }).click();
      await expect(choice.locator('#choiceQuestion')).toHaveText('Model for pickme on UI gateway. A running session switches right away.');
      await expect(choice.getByRole('button', { name: 'qwen2.5-72b' })).toBeVisible();
      await expect(choice.getByRole('button', { name: 'qwen-flash' })).toBeVisible();
      await choice.getByRole('button', { name: 'qwen2.5-72b' }).click(); // picks and closes; a live session switches right away
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Effort' }).click();
      for (const w of ['LOW', 'MEDIUM', 'HIGH']) await expect(choice.getByRole('button', { name: w })).toBeVisible();
      for (const gone of ['XHIGH', 'MAX']) await expect(choice.getByRole('button', { name: gone })).toHaveCount(0);
      expect(await choice.locator('#choiceButtons').evaluate((e) => [...e.children].map((b) => b.className))).toEqual(['btn', 'btn', 'btn', 'btn']); // a picker has no confirm: no button takes the pri fill, the tick is the only signal
      await expect(choice.locator('#choiceQuestion')).toHaveText('Reasoning effort for Jarvis. Higher is slower and pricier.');
      await choice.getByRole('button', { name: 'LOW' }).click();
      await expect.poll(() => config).toMatchObject({ id: 'arbiter', effort: 'low' });
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Effort' }).click();
      await expect(choice.getByRole('button', { name: 'LOW ✓' })).toBeVisible(); // the tick marks the value just picked, still with no pri fill
      expect(await choice.locator('#choiceButtons').evaluate((e) => [...e.children].map((b) => b.className))).toEqual(['btn', 'btn', 'btn', 'btn']);
      await choice.getByRole('button', { name: 'CANCEL' }).click();
      // the login branch: a workspace on the default squad runs its arbiter under the Anthropic login,
      // so the picker lists the login record's model catalog, not a hardcoded triple
      await seedLogin(page);
      const loginName = uniq('uipicklogin'), loginWs = await createWs(page, loginName);
      try {
        await open(page, loginName);
        await page.locator('#core').click({ button: 'right', force: true });
        await page.locator('#menu.open').getByRole('menuitem', { name: 'Model' }).click();
        await expect(choice.locator('#choiceQuestion')).toHaveText('Model for Jarvis on Anthropic login. A running session switches right away.');
        for (const m of ['haiku', 'sonnet', 'opus']) await expect(choice.getByRole('button', { name: m })).toBeVisible();
        await choice.getByRole('button', { name: 'sonnet' }).click();
        await expect.poll(() => config).toMatchObject({ id: 'arbiter', model: 'sonnet' });
      } finally { await post(page, '/api/workspaces/archive', { ws: loginWs }); }
    } finally { await post(page, '/api/workspaces/archive', { ws }); }
  } finally { writeConnections([]); }
});
