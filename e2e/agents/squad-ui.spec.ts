import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, tmp, uniq, createWs, open, post, writeConnections, type Page } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

// The squad UI of plan 3.12: the Squads list dialog (the Default radio column, the dirty NEW DEFAULT
// marking and the SAVE CHANGES footer), the squad edit dialog with its General / Roles / Logists and
// catalog tabs and the shared mcpServers catalog, the #via squad picker of the status bar, and #health.
// The specs share the worker server: every test cleans up its squads, workspaces and the file default.
test.describe.configure({ mode: 'serial' });

const squadsDlg = (page: Page) => page.locator('#squads');
const editDlg = (page: Page) => page.locator('#squadEdit');
const store = async (page: Page) => (await page.request.get('/api/squads')).json();
const openSquadsUi = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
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
  await makeSquad(page);
  await openSquadsUi(page);
  await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText(uiName);
  // the mockup width; the name is a subtitle line under the title; the tab row is inset
  expect(await editDlg(page).evaluate((d) => d.getBoundingClientRect().width)).toBe(800);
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
  await expect(turnsRow.locator('.cf-chip.on')).toHaveCount(0); // the template squad carries no limits
  await editDlg(page).getByLabel('Max turns').fill('500');
  await expect(turnsRow.locator('.cf-chip.on')).toHaveCount(1);
  await expect(turnsRow.locator('.cf-chip.on')).toHaveText('500');
  await editDlg(page).getByLabel('Max turns').fill('777');
  await expect(turnsRow.locator('.cf-chip.on')).toHaveCount(0);
  await editDlg(page).getByLabel('Max turns').fill(''); // back to no limits for the save below
  const budgetRow = editDlg(page).locator('.se-row', { hasText: 'Max budget per agent' }); // the maxBudget preset chips
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(editDlg(page).locator('.se-sec-c', { hasText: 'Caps per agent and saving.' })).toBeVisible(); // the group captions
  for (const t of ['General', 'Roles', 'Logists and catalog']) await expect(editDlg(page).getByRole('tab', { name: t })).toBeVisible();
  // Roles: the "Roles N roles" header holds ADD ROLE; summary rows carry EDIT and expand in place
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  const rolesHead = editDlg(page).locator('.se-lhead', { hasText: 'Roles' });
  await expect(rolesHead.locator('.se-lcount')).toHaveText('5 roles');
  await expect(rolesHead.getByRole('button', { name: 'ADD ROLE' })).toBeVisible();
  await expect(editDlg(page).locator('.se-sum')).toHaveCount(5);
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
  // Logists and catalog: every logist is an editable form, the catalog has its column labels
  await editDlg(page).getByRole('tab', { name: 'Logists and catalog' }).click();
  await expect(editDlg(page).locator('.se-lcount')).toHaveText('2 logists');
  await expect(editDlg(page).getByRole('button', { name: 'ADD LOGIST' })).toBeVisible();
  await expect(editDlg(page).locator('.se-lform')).toHaveCount(2);
  // the id and label inputs say what they are while empty
  const gitops = editDlg(page).locator('.se-lform').nth(0);
  await expect(gitops.getByLabel('Logist id')).toHaveAttribute('placeholder', 'git-ops');
  await expect(gitops.getByLabel('Logist label')).toHaveAttribute('placeholder', 'Label');
  const browser = editDlg(page).locator('.se-lform').nth(1); // the template order: git-ops, then browser
  await expect(browser.getByLabel('Logist model')).toHaveValue('sonnet');
  await expect(browser.getByLabel('Scope')).toHaveValue('server');
  await expect(browser.getByLabel('playwright')).toBeChecked(); // the Tools checkbox of the catalog entry
  await expect(editDlg(page).locator('.se-lnote')).toHaveText('Shared by all squads. Logists pick from this list in Tools.');
  await expect(editDlg(page).locator('.se-cat-head')).toHaveText('NameCommandArgs, separated by spaces');
  const cat = editDlg(page).locator('.se-cat');
  await expect(cat).toHaveCount(1);
  await expect(cat.getByLabel('Server name')).toHaveValue('playwright');
  await expect(cat.getByLabel('Command')).toHaveValue('npx');
  await editDlg(page).getByRole('button', { name: 'ADD SERVER' }).click();
  await expect(cat).toHaveCount(2);
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  await expect(editDlg(page)).not.toBeVisible();
  const saved = (await store(page)).squads.find((s: any) => s.id === uiId);
  expect(saved.costCeilingUsd).toBe(30);
  expect(saved.roles.find((r: any) => r.id === 'searcher').description).toBe('UI searcher description');
  expect(saved.logists.find((l: any) => l.id === 'browser').tools).toEqual(['playwright']);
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

test('a squad delete refused by a live workspace names the workspaces in the result line', async ({ page }) => {
  await makeSquad(page);
  const wsName = uniq('uiguard');
  const ws = await createWs(page, wsName, { squadId: uiId });
  try {
    await openSquadsUi(page);
    await rowOf(page, uiName).getByRole('button', { name: 'EDIT' }).click();
    await editDlg(page).getByRole('button', { name: 'DELETE SQUAD' }).click();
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
      await page.locator('#core').click({ button: 'right', force: true }); // the node pulses, so it is never stable
      await page.locator('#menu.open').getByRole('menuitem', { name: 'Effort…' }).click();
      for (const w of ['LOW', 'MEDIUM', 'HIGH']) await expect(choice.getByRole('button', { name: w })).toBeVisible();
      for (const gone of ['XHIGH', 'MAX']) await expect(choice.getByRole('button', { name: gone })).toHaveCount(0);
      await expect(choice.locator('#choiceQuestion')).toHaveText('Reasoning effort for Jarvis. Higher is slower and pricier.');
      await choice.getByRole('button', { name: 'LOW' }).click();
      await expect.poll(() => config).toMatchObject({ id: 'arbiter', effort: 'low' });
    } finally { await post(page, '/api/workspaces/archive', { ws }); }
  } finally { writeConnections([]); }
});
