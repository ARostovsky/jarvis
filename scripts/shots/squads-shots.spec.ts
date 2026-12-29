// Screenshots of the squads dialogs (the Squads list and the squad edit dialog) for a human to look at (and the docs images). The docs family's squad-edit.png (the Default squad, the showcase desk) comes from misc-shots.spec.ts; this spec still exercises the edit dialog for its own tab shots, it just never captures the General tab.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4742 npm run shots:squads
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, post, writeConnections, DATA, type Page } from '../../e2e/helpers.ts';
import { CLAUDE_HOME } from './shots.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4742 npm run shots:squads');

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

// Night shift: the canonical template of e2e/agents/squad-ui.spec.ts (5 roles incl. vision, 7 logists of
// varied scopes, modes and tools incl. the playwright one, ceiling 50) plus an arbiter on the login and
// limits, so the General tab shows every field filled.
const NIGHT = {
  name: 'Night shift',
  costCeilingUsd: 50,
  arbiter: { model: 'opus', effort: 'high' },
  limits: { maxTurns: 500, maxBudgetUsd: 20 },
  roles: [
    { id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: 'haiku', effort: 'low', base: 'searcher' },
    { id: 'coder', description: 'Writes and edits code.', model: 'sonnet', effort: 'medium', base: 'coder' },
    { id: 'reviewer', description: 'Hard reasoning and code review.', model: 'opus', effort: 'high', base: 'reviewer' },
    { id: 'vision', description: 'Reads screenshots and other images.', model: 'sonnet', effort: 'high', base: 'vision' },
    { id: 'planner', description: 'Plans work and breaks work into steps.', model: 'opus', effort: 'high', base: 'planner' },
  ],
  logists: [
    { id: 'git-ops', description: 'Git operations for this workspace: branches, rebases, a clean history.', model: 'sonnet', effort: 'low', scope: 'workspace' },
    { id: 'browser', description: 'Drives a browser through the Playwright MCP server.', model: 'sonnet', effort: 'low', scope: 'server', tools: ['playwright'] },
    { id: 'release-notes', description: 'Drafts release notes and changelog entries from the merged tickets.', model: 'haiku', effort: 'low', scope: 'workspace', mode: 'fresh' },
    { id: 'on-call', description: 'Watches the alert feed and sums up each incident timeline.', model: 'haiku', effort: 'low', scope: 'server', mode: 'alwaysOn' },
    { id: 'db-migrator', description: 'Plans database migrations and walks them through review.', model: 'sonnet', effort: 'medium', scope: 'workspace' },
    { id: 'load-tests', description: 'Reads the k6 runs and reports where the latency budget went.', model: 'sonnet', effort: 'low', scope: 'workspace', mode: 'fresh' },
    { id: 'cost-watch', description: 'Reads the squad spend and flags the runs over budget.', model: 'haiku', effort: 'low', scope: 'server' },
  ],
};

let nightId = '';
// Migration crew: the squad the Roles shot opens (its custom role runs on the built-in Anthropic login
// like every other role of the docs desk - no gateway, no fictional model) and a row of the list shot -
// one story across the squad pictures.
const MIGRATION = {
  name: 'Migration crew',
  costCeilingUsd: 40,
  roles: [
    { id: 'searcher', description: 'Lookups and quick checks.', model: 'haiku', effort: 'low', base: 'searcher' },
    { id: 'coder', description: 'Writes and edits code.', model: 'sonnet', effort: 'medium', base: 'coder' },
    { id: 'reviewer', description: 'Hard reasoning and code review.', model: 'opus', effort: 'high', base: 'reviewer' },
    { id: 'planner', description: 'Plans work and breaks work into steps.', model: 'opus', effort: 'high', base: 'planner' },
    { id: 'migration-coder', label: 'Migration coder', description: 'Ports modules to the new API.', model: 'opus', effort: 'medium', base: 'coder' },
  ],
  logists: [
    { id: 'git-ops', description: 'Git housekeeping for the migration branches.', model: 'sonnet', effort: 'low', scope: 'workspace' },
  ],
};
test.describe.configure({ mode: 'serial' });
// The afterEach cleanup removes the squad after every test, so each test (re)creates it first.
const ensureNight = async (page: Page) => {
  if (nightId) return;
  nightId = ((await (await post(page, '/api/squads/create', NIGHT)).json()) as any).id;
  expect(nightId).toBeTruthy();
};

// The squads the full-UI-shots states below make; the afterEach leaves the server as it booted.
const made: string[] = [];
const makeSquad = async (page: Page, body: object) => {
  const id = ((await (await post(page, '/api/squads/create', body)).json()) as any).id;
  expect(id).toBeTruthy();
  made.push(id);
  return id;
};

// The server stays as it booted: the file default squad still the default, Night shift and its workspaces away.
test.afterEach(async ({ page }) => {
  const s = await store(page);
  if (s.defaultSquadId && s.defaultSquadId !== 'default') await post(page, '/api/squads/default', { id: 'default' });
  if (nightId) {
    const list = (await (await page.request.get('/api/workspaces')).json()).workspaces as any[];
    for (const w of list.filter((x) => x.squadId === nightId)) await post(page, '/api/workspaces/archive', { ws: w.id });
    await post(page, '/api/squads/delete', { id: nightId });
    nightId = '';
  }
  for (const id of made.splice(0).reverse()) await post(page, '/api/squads/delete', { id });
  writeConnections([]); // the states test's gateway never leaks into the next test
});

// squads-list.png: one row per squad, the Default column header, the default radio, the dim summary line, EDIT on the right.
test('squads list dialog @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await makeSquad(page, MIGRATION); // the Migration crew row: the Roles shot below opens this squad
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await expect(squadsDlg(page).locator('.dlg-sub')).toHaveText('Teams of agents and the connections they use');
  await expect(squadsDlg(page).locator('.sq-head')).toHaveText('Default');
  // The shared server may still carry squads other specs left, so the row count is not a constant:
  // assert the rows of this state by name instead.
  await expect(rowOf(page, 'Default squad')).toHaveCount(1);
  await expect(rowOf(page, 'Night shift')).toHaveCount(1);
  await expect(rowOf(page, 'Migration crew')).toHaveCount(1);
  await expect(rowOf(page, 'Migration crew').locator('.sp-sub')).toHaveText('ceiling $40, 5 roles, 1 logist');
  const def = rowOf(page, 'Default squad');
  await expect(def.locator('input[type="radio"]')).toBeChecked();
  await expect(def.locator('.pbadge')).toHaveCount(0); // the radio alone marks the default
  await expect(def.locator('.sp-sub')).toHaveText('ceiling $50, 6 roles, 3 logists'); // the example file ships git-ops, counsel and browser
  const night = rowOf(page, 'Night shift');
  await expect(night.locator('input[type="radio"]')).not.toBeChecked();
  await expect(night.getByRole('button', { name: 'SET AS DEFAULT' })).toHaveCount(0);
  await expect(night.locator('.sp-sub')).toHaveText('ceiling $50, 5 roles, 7 logists');
  await expect(night.getByRole('button', { name: 'DUPLICATE' })).toBeVisible(); // the row's copy action, flush with EDIT
  await expect(squadsDlg(page).locator('.sq-add')).toHaveText('ADD SQUAD');
  await expect(squadsDlg(page).locator('.sq-note')).toHaveText('The default squad is preselected in new workspaces. The radio change applies on save.');
  await expect(squadsDlg(page).locator('#squadClose')).toBeVisible(); // clean footer: no SAVE CHANGES
  await page.mouse.move(1, 1); // a click leaves the pointer on the dialog: no hover state in the shot
  await squadsDlg(page).screenshot({ path: join(dir!, 'squads-list.png') }).then(() => took.add('squads-list'));
});

// The edit dialog on Night shift: the General tab's groups, ceiling USD unit tag and limits with their
// chips asserted (the General tab capture itself lives in the docs family now), then squad-logists.png:
// the Logists tab with its collapsed summary rows, and the Tools tab
// with the shared catalog, plus the open logist form's MCP dropdown and the ADD FROM TEMPLATE picker.
test('squad edit dialog @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('Night shift');
  for (const t of ['General', 'Roles', 'Logists', 'Skills', 'Tools']) await expect(editDlg(page).getByRole('tab', { name: t })).toBeVisible();
  await expect(editDlg(page).getByLabel('Squad name')).toHaveValue('Night shift');
  await expect(editDlg(page).getByLabel('Cost ceiling, USD')).toHaveValue('50');
  await expect(editDlg(page).locator('.se-unit', { hasText: 'USD' }).first()).toBeVisible(); // the ceiling unit tag
  await expect(editDlg(page).locator('.se-sec-c', { hasText: 'Name and spending cap.' })).toBeVisible();
  await expect(editDlg(page).getByLabel('Arbiter connection')).toHaveValue(''); // the Anthropic login
  await expect(editDlg(page).getByLabel('Arbiter model')).toHaveValue('opus');
  await expect(editDlg(page).getByLabel('Arbiter effort')).toHaveValue('high');
  await expect(editDlg(page).getByLabel('Max turns')).toHaveValue('500');
  await expect(editDlg(page).getByLabel('Max budget, USD')).toHaveValue('20');
  const turnsRow = editDlg(page).locator('.se-row', { hasText: 'Max turns' }); // the maxTurns preset chips
  for (const v of ['100', '250', '500', '1000', '2000']) await expect(turnsRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(turnsRow.locator('.pchip.on', { hasText: '500' })).toBeVisible(); // the chip of the current value lights
  const budgetRow = editDlg(page).locator('.se-row', { hasText: 'Max budget per agent' }); // the maxBudget preset chips
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(editDlg(page).getByRole('button', { name: 'DELETE SQUAD' })).toBeVisible();
  await expect(editDlg(page).locator('.se-effsum-r')).toHaveCount(13); // the arbiter, 5 roles and 7 logists
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await expect(editDlg(page).locator('.se-lcount')).toHaveText('7 logists');
  await expect(editDlg(page).locator('.se-item')).toHaveCount(7); // collapsed summary rows, no form open
  await expect(editDlg(page).locator('.se-form')).toHaveCount(0);
  await expect(editDlg(page).locator('.se-item .se-sum').first()).toBeVisible();
  await expect(editDlg(page).locator('.se-lhead .se-lnote')).toHaveText('Server catalog lives in the Tools tab');
  await page.mouse.move(1, 1);
  await editDlg(page).screenshot({ path: join(dir!, 'squad-logists.png') }).then(() => took.add('squad-logists')); // the collapsed rows: id, description, meta line, EDIT
  const pop = editDlg(page).locator('.se-pop');
  await editDlg(page).locator('.se-item', { hasText: 'browser' }).getByRole('button', { name: 'EDIT' }).click(); // the row expands in place
  await expect(editDlg(page).locator('.se-form').getByLabel('Mode', { exact: true })).toHaveValue('default'); // the Scope / Mode / MCP / Tools rows
  await expect(editDlg(page).locator('.se-form').locator('.se-toolbtn')).toHaveText('1 server');
  await editDlg(page).locator('.se-form').locator('.se-toolbtn').click(); // the MCP dropdown open
  await expect(pop).toBeVisible();
  await expect(pop.getByLabel('playwright')).toBeChecked();
  await page.mouse.move(1, 1);
  await editDlg(page).screenshot({ path: join(dir!, 'squad-logist-tools-open.png') }).then(() => took.add('squad-logist-tools-open'));
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // nothing was edited: no guard
  await expect(editDlg(page)).not.toBeVisible();
});

// squad-skills.png and squad-role-skills-open.png: the two Skills surfaces of the squad dialog. The shots
// server runs with its own CLI config dir (CLAUDE_HOME of shots.config), so the catalog is this scene's
// own - one installed plugin with two skills plus two user skills, next to the repo's read-only
// jarvis-skills group - never the machine's real skills folder. The store names the plugin for the
// scene and drops it again at the end, so the later tests and the afterEach see the booted store.
test('squad-skills.png and squad-role-skills-open.png: the Skills tab grouped by source, collapsed, and the role form picker @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  // the fixture CLI config: one installed plugin (two skills) and two user skills, the release-ops story
  rmSync(join(CLAUDE_HOME, 'skills'), { recursive: true, force: true }); // a stale dir of an older run never leaks a skill
  const skill = (root: string, name: string, desc: string) => { mkdirSync(join(root, name), { recursive: true }); writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody\n`); };
  const plug = join(CLAUDE_HOME, 'plug');
  rmSync(plug, { recursive: true, force: true });
  mkdirSync(join(plug, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'releaseplug' }));
  skill(join(plug, 'skills'), 'changelog-notes', 'Drafts changelog entries from the merged work.');
  skill(join(plug, 'skills'), 'deploy-checklist', 'Walks a deploy through its checklist.');
  mkdirSync(join(CLAUDE_HOME, 'plugins'), { recursive: true });
  writeFileSync(join(CLAUDE_HOME, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'releaseplug@fp': [{ installPath: plug }] } }));
  skill(join(CLAUDE_HOME, 'skills'), 'incident-timeline', 'Sums up an incident timeline from its alerts.');
  skill(join(CLAUDE_HOME, 'skills'), 'screenshot-review', 'Reads screenshots and reports what they show.');
  const squadsFile = join(DATA, 'squads.json');
  const orig = readFileSync(squadsFile, 'utf8');
  writeFileSync(squadsFile, JSON.stringify({ ...JSON.parse(orig), plugins: ['releaseplug@fp'] }, null, 2));
  const catalog: { name: string; source: string }[] = (await store(page)).skillsCatalog;
  expect(catalog.filter((e) => e.source !== 'jarvis-skills').map((e) => e.name).sort()).toEqual(['incident-timeline', 'releaseplug:changelog-notes', 'releaseplug:deploy-checklist', 'screenshot-review']); // only the seeded names: no machine-local skill ever lists (the catalog keeps disk order, the picker sorts)
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Skills' }).click();
  await expect(g.locator('.se-lhead', { hasText: 'Skills' }).locator('.se-lcount')).toHaveText(`${catalog.length} on`); // default-all: nothing was switched
  await expect(g.getByRole('button', { name: 'Expand all' })).toBeVisible(); // the head button of the folded overview
  const heads = g.locator('.se-skill-grp');
  await expect(heads).toHaveCount(3); // one group per source
  const house = catalog.filter((e) => e.source === 'jarvis-skills').length;
  await expect(heads.nth(0)).toContainText('jarvis-skills (arbiter, always on)'); // the read-only house group
  await expect(heads.nth(0).locator('.se-dim')).toHaveText(`${house} skills, folded`);
  await expect(heads.nth(1)).toContainText('releaseplug');
  await expect(heads.nth(1).locator('.se-dim')).toHaveText('2 skills, folded');
  await expect(heads.nth(2)).toContainText('user skills');
  await expect(heads.nth(2).locator('.se-dim')).toHaveText('2 skills, folded');
  await expect(g.locator('.se-skill:not(.se-skill-grp)')).toHaveCount(0); // collapsed default: the heads alone, no skill row
  for (const i of [1, 2]) await expect(heads.nth(i).getByRole('switch')).toHaveAttribute('aria-checked', 'true'); // the master switch of every switchable group
  await expect(heads.nth(0).getByRole('switch')).toHaveCount(0);
  await page.mouse.move(1, 1);
  await g.screenshot({ path: join(dir!, 'squad-skills.png') }).then(() => took.add('squad-skills'));
  // the role form's own Skills picker: the offered list alphabetical, the house-keeping group absent
  await g.getByRole('tab', { name: 'Roles' }).click();
  await g.locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
  const skillsBtn = g.locator('.se-form').getByRole('button', { name: 'Skills', exact: true });
  await expect(skillsBtn).toHaveText('default'); // the role follows the squad's list
  await skillsBtn.click();
  const pop = g.locator('.se-pop');
  await expect(pop).toBeVisible();
  await expect(pop.locator('.se-pop-name')).toHaveText(['incident-timeline', 'releaseplug:changelog-notes', 'releaseplug:deploy-checklist', 'screenshot-review']); // ascending alphabetical, never catalog order, no house-keeping name
  await expect(pop.locator('input').first()).toBeChecked(); // default: everything on offer is on
  await page.mouse.move(1, 1);
  await g.screenshot({ path: join(dir!, 'squad-role-skills-open.png') }).then(() => took.add('squad-role-skills-open'));
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await g.getByRole('button', { name: 'CANCEL' }).click(); // no checkbox was touched: no guard
  await expect(g).not.toBeVisible();
  writeFileSync(squadsFile, orig); // the plugin list was this scene's prop, the booted store is back
});

// squad-template-pop.png and squad-tools-tab.png: raw dialog states of the Logists template picker and the
// Tools tab, no docs prose references them (the docs family owns the docs images now).
test('squad edit dialog: the template picker and the Tools tab (design states)', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  const pop = editDlg(page).locator('.se-pop');
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).getByRole('button', { name: 'ADD FROM TEMPLATE' }).click(); // the built-in template picker
  await expect(pop).toBeVisible();
  await expect(pop.locator('.se-pop-id')).toHaveText(['git-ops', 'counsel']);
  await page.mouse.move(1, 1);
  await editDlg(page).screenshot({ path: join(dir!, 'squad-template-pop.png') }).then(() => took.add('squad-template-pop'));
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  await expect(editDlg(page).locator('.se-lnote')).toHaveText('Shared by all squads. Logists pick from this list in their MCP field.');
  await expect(editDlg(page).locator('.se-cat-head')).toHaveText('NameCommandArgs, separated by spaces');
  await expect(editDlg(page).locator('.se-cat')).toHaveCount(1); // the playwright server of the auto-created store
  await expect(editDlg(page).getByLabel('Server name')).toHaveValue('playwright');
  await expect(editDlg(page).getByLabel('Command')).toHaveValue('npx');
  await page.mouse.move(1, 1);
  await editDlg(page).screenshot({ path: join(dir!, 'squad-tools-tab.png') }).then(() => took.add('squad-tools-tab'));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // nothing was edited: no guard
  await expect(editDlg(page)).not.toBeVisible();
});

// squad-role-prompt.png: the System prompt section of the coder role form with a real working prompt
// (the base-hint default is proved first, then replaced by squad guidance) and its counter.
const CODER_PROMPT = [
  'You are the coder of a release engineering squad.',
  'Read the ticket and its linked context before you touch any code.',
  'Work only inside the worktree Jarvis gives you; never edit files outside it.',
  'Keep every change small: one concern per change, with a test that fails without it.',
  'Run the local checks before you report, and paste the command with its result.',
  'When a task needs a decision you cannot make, stop and ask the arbiter one clear question.',
  'Finish with a short report: what changed, why, and what you verified.',
].join('\n');
test('squad-role-prompt.png: the role System prompt with real guidance and its counter @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
  const sec = editDlg(page).locator('.se-form .se-prompt');
  await expect(sec.getByLabel('System prompt')).toHaveValue('Your role kind is coder: you write and edit code.'); // the base-hint default
  await sec.getByLabel('System prompt').fill(CODER_PROMPT); // a real prompt replaces the one-line default
  await expect(sec.locator('.se-count')).toHaveText(`${CODER_PROMPT.length} / 4000`);
  await expect(sec.getByRole('button', { name: 'Reset to default' })).toBeVisible(); // the text differs from the default
  await sec.getByLabel('System prompt').evaluate((t) => {
    t.scrollTop = 0; // fill() parks the cursor at the end and scrolls the tail up: back to the top, so the shot holds the prompt's first line whole
    t.style.height = `${Math.ceil(t.scrollHeight) + 6}px`; // the frame grows with the form (the squad-edit stretch): the seventh line is never half-cut at the box edge
  });
  await expect.poll(() => sec.getByLabel('System prompt').evaluate((t) => t.scrollHeight <= t.clientHeight)).toBe(true); // every prompt line is inside the box
  await page.mouse.move(1, 1);
  await sec.screenshot({ path: join(dir!, 'squad-role-prompt.png') }).then(() => took.add('squad-role-prompt'));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // the filled prompt is a draft: the guard asks
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squad-roles.png: the Roles tab of a squad that shows the whole register - the stock roles and a custom
// one, all on the built-in Anthropic login - with one role expanded: the Id/Label/Base grid, the
// Connection/Model/Effort selects and the effort-map suffix line.
test('squad-roles.png: the Roles tab, five roles, the custom one expanded @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, MIGRATION); // the list shot's Migration crew and its custom role
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Migration crew').getByRole('button', { name: 'EDIT' }).click();
  const g = editDlg(page);
  await expect(g).toBeVisible();
  await g.getByRole('tab', { name: 'Roles' }).click();
  const rolesHead = g.locator('.se-lhead', { hasText: 'Roles' });
  await expect(rolesHead.locator('.se-lcount')).toHaveText('5 roles');
  await expect(rolesHead.getByRole('button', { name: 'ADD ROLE' })).toBeVisible();
  await expect(g.locator('.se-sum')).toHaveCount(5);
  await expect(g.locator('.se-sum', { hasText: 'searcher' })).toContainText('Anthropic login, haiku, effort low, base searcher');
  await expect(g.locator('.se-sum', { hasText: 'migration-coder' })).toContainText('Anthropic login, opus, effort medium, base coder'); // the custom role reads like the login rows
  await g.locator('.se-item', { hasText: 'migration-coder' }).getByRole('button', { name: 'EDIT' }).click();
  await expect(g.getByLabel('Role id')).toHaveValue('migration-coder'); // the Id / Label / Base grid
  await expect(g.getByLabel('Label')).toHaveValue('Migration coder');
  await expect(g.getByLabel('Base')).toHaveValue('coder');
  await expect(g.getByLabel('Connection')).toHaveValue(''); // the Connection select: the empty value is the Anthropic login
  await expect(g.getByLabel('Model')).toHaveValue('opus');
  await expect(g.locator('.se-effline')).toHaveText("medium sends 'medium' to Anthropic login"); // the effort-map suffix, pass-through under the login
  await expect(g.getByLabel('Role description')).toHaveValue('Ports modules to the new API.');
  await page.mouse.move(1, 1);
  await g.screenshot({ path: join(dir!, 'squad-roles.png') }).then(() => took.add('squad-roles'));
  await g.getByRole('button', { name: 'CANCEL' }).click(); // nothing was edited: no guard
  await expect(g).not.toBeVisible();
});

// squad-role-prompt-edit/count/max.png and squad-logist-prompt.png: raw prompt states (an edited prompt, the
// counter amber near its limit and red at it, a logist prompt), no docs prose references them.
test('squad prompt states (design states)', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
  const sec = editDlg(page).locator('.se-form .se-prompt');
  await sec.getByLabel('System prompt').fill('You write and edit code.\nHouse rules:\n- stay on the branch\n- no pushes');
  await expect(sec.locator('.se-count')).toHaveText('70 / 4000');
  await expect(sec.getByRole('button', { name: 'Reset to default' })).toBeVisible(); // differs from the default
  await page.mouse.move(1, 1);
  await sec.screenshot({ path: join(dir!, 'squad-role-prompt-edit.png') }).then(() => took.add('squad-role-prompt-edit'));
  await sec.getByLabel('System prompt').fill('a'.repeat(3950));
  await expect(sec.locator('.se-count')).toHaveClass(/warn/); // amber near the limit
  await page.mouse.move(1, 1);
  await sec.screenshot({ path: join(dir!, 'squad-role-prompt-count.png') }).then(() => took.add('squad-role-prompt-count'));
  await sec.getByLabel('System prompt').fill('b'.repeat(4000)); // maxlength holds it at exactly 4000
  await expect(sec.locator('.se-count')).toHaveText('4000 / 4000');
  await expect(sec.locator('.se-count')).toHaveClass(/over/); // red at the limit
  await page.mouse.move(1, 1);
  await sec.screenshot({ path: join(dir!, 'squad-role-prompt-max.png') }).then(() => took.add('squad-role-prompt-max'));
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await editDlg(page).locator('.se-item', { hasText: 'git-ops' }).getByRole('button', { name: 'EDIT' }).click();
  const lsec = editDlg(page).locator('.se-form .se-prompt');
  await expect(lsec.getByLabel('System prompt')).toHaveValue(''); // no built-in logist default
  await lsec.getByLabel('System prompt').fill('You run git for this workspace.\nAsk before any destructive command.');
  await expect(lsec.locator('.se-count')).toHaveText('67 / 8000');
  await page.mouse.move(1, 1);
  await lsec.screenshot({ path: join(dir!, 'squad-logist-prompt.png') }).then(() => took.add('squad-logist-prompt'));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// ---- the full-UI-shots states (area squads-conn), appended after the docs shots ----

// The shots wait for the webfonts and a beat (the ux-shots pattern), so no png shows a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) }).then(() => took.add(name));
};

// The effortMap-carrying gateway of the states-shots pattern: the effort surfaces need a mapped connection.
const GW = {
  id: 'shots-gw', name: 'Shots gateway', baseUrl: 'https://llm.example.com', apiKey: 'sk-shots-squads-0123456789abcd',
  harness: 'claude-code',
  models: [{ id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 0.6, outputUsdPerMtok: 2.2 } }],
  effortMap: { low: 'low', medium: 'high', high: 'max' },
};

// squads-effort-popover-above / squads-effective-efforts / squads-effort-popover: the effort map surfaces
// (Q26) of a squad whose arbiter and one role run through the gateway. The popover side is static per tab
// ('above' on General, 'below' in the forms), so the two placements are shot on their own tabs.
test('squad edit effort map popover above and below, and the effective efforts summary', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GW]);
  await makeSquad(page, {
    name: 'Effort squad', costCeilingUsd: 20,
    arbiter: { connection: 'shots-gw', model: 'chat-pro', effort: 'high' },
    roles: [{ id: 'scanner', description: 'Scans incoming screenshots.', model: 'chat-pro', effort: 'medium', connection: 'shots-gw' }],
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await rowOf(page, 'Effort squad').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();

  // General: the arbiter popover opens above the Effort select, three rows, the current one lit
  await page.mouse.move(1, 1);
  await editDlg(page).getByLabel('Arbiter effort').focus();
  const above = editDlg(page).locator('.se-effpop.open.above');
  await expect(above).toBeVisible();
  await expect(above.locator('h4')).toHaveText('Shots gateway, effort map');
  const rows = ["low -> 'low'", "medium -> 'high'", "high -> 'max'"];
  for (const [i, t] of rows.entries()) await expect(above.locator('.se-effrow').nth(i)).toHaveText(t);
  await expect(above.locator('.se-effrow.cur')).toHaveText("high -> 'max'");
  const wrap = editDlg(page).locator('.se-effwrap').first();
  const pb = (await above.boundingBox())!, wb = (await wrap.boundingBox())!;
  expect(pb.y + pb.height).toBeLessThanOrEqual(wb.y); // above: the popover sits over the Arbiter rows
  await expect(editDlg(page).locator('.se-effline').first()).toContainText("high sends 'max' to Shots gateway");
  await shot(page, 'squads-effort-popover-above', editDlg(page));
  await editDlg(page).getByLabel('Squad name').focus(); // the blur closes it
  await expect(above).toBeHidden();

  // the Effective efforts summary: one row per arbiter and role, the remapped words spelled out
  const sum = editDlg(page).locator('.se-effsum');
  await expect(sum.locator('h4')).toHaveText('Effective efforts');
  await expect(sum.locator('.se-effsum-r')).toHaveCount(2);
  await expect(sum.locator('.se-effsum-r').nth(0)).toHaveText("arbiter: high sends 'max' to Shots gateway");
  await expect(sum.locator('.se-effsum-r').nth(1)).toHaveText("scanner: medium sends 'high' to Shots gateway");
  await page.mouse.move(1, 1);
  await shot(page, 'squads-effective-efforts', editDlg(page));

  // Roles: the role form popover opens below the Effort select, the role's own word lit
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await editDlg(page).locator('.se-sum', { hasText: 'Scans incoming screenshots.' }).click();
  await page.mouse.move(1, 1);
  const roleSel = editDlg(page).getByLabel('Role effort');
  await roleSel.focus();
  const below = editDlg(page).locator('.se-effpop.open.below');
  await expect(below).toBeVisible();
  await expect(below.locator('.se-effrow.cur')).toHaveText("medium -> 'high'");
  const rb = (await below.boundingBox())!, sb = (await roleSel.boundingBox())!;
  expect(rb.y).toBeGreaterThanOrEqual(sb.y + sb.height); // below: the popover hangs under the select
  await shot(page, 'squads-effort-popover', editDlg(page));
  await editDlg(page).getByLabel('Role id').focus();
  await expect(below).toBeHidden();
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squads-save-error-line: a refused save paints its plain message inside the bottom button bar (the
// metrics-collector footer-note tier), the fail color between DELETE SQUAD and CANCEL/SAVE, while the
// tall delete-guard card above the bar stays empty. The route answers 409.
test('squad edit save error line of a refused update', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  const REFUSED = 'squads.json: squads item 1.roles item 6.id (id) is "coder", already used by role item 2 of this squad. Allowed: an id no other role or logist of this squad uses.';
  await page.route('**/api/squads/update', (r) => r.fulfill({ status: 409, contentType: 'text/plain', body: REFUSED }));
  await editDlg(page).getByLabel('Squad name').fill('Night shift'); // a real edit first: SAVE is ghost+disabled on a clean form (connstyle)
  await editDlg(page).getByRole('button', { name: 'SAVE' }).click();
  const line = editDlg(page).locator('#squadEditErr');
  await expect(line).toBeVisible();
  await expect(line).toHaveText(REFUSED);
  await expect(line).toHaveAttribute('title', REFUSED); // the clamp can cut the view, the title holds it whole
  expect(await line.evaluate((el) => el.closest('.dlg-foot') !== null)).toBe(true); // inside the button bar block
  await expect(editDlg(page).locator('#squadEditResult')).toBeEmpty(); // the guard card carries only a delete refusal
  await page.mouse.move(1, 1);
  await shot(page, 'squads-save-error-line', editDlg(page));
  await page.unroute('**/api/squads/update');
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // the edit above leaves the form dirty: the ask opens
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squads-add-prefill: ADD SQUAD opens the edit dialog on the canonical template: the New squad name, the
// 50 ceiling, the five template roles, the two logists.
test('squad edit dialog prefilled from the canonical template', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await squadsDlg(page).locator('.sq-add').click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('New squad');
  await expect(editDlg(page).getByLabel('Squad name')).toHaveValue('New squad');
  await expect(editDlg(page).getByLabel('Cost ceiling, USD')).toHaveValue('50');
  await expect(editDlg(page).getByLabel('Arbiter effort')).toHaveValue(''); // the template sets no arbiter effort
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await expect(editDlg(page).locator('.se-sum')).toHaveCount(5);
  await expect(editDlg(page).locator('.se-sum .se-id')).toHaveText(['coder', 'planner', 'reviewer', 'searcher', 'vision']); // the rows sort by id, the template order was searcher first
  await editDlg(page).getByRole('tab', { name: 'Logists' }).click();
  await expect(editDlg(page).locator('.se-item')).toHaveCount(2); // the two template logists as collapsed rows
  await editDlg(page).getByRole('tab', { name: 'General' }).click();
  await page.mouse.move(1, 1);
  await shot(page, 'squads-add-prefill', editDlg(page));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squads-role-long-id: a 30-char role id in the Roles summary: the id spans read in mono (F4).
const LONG_ID = 'archival-pipeline-maintainer-x'; // 30 chars
test('squad edit Roles tab with a 30-char role id', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Long id squad', costCeilingUsd: 10, roles: [{ id: LONG_ID, description: 'Keeps the archive tidy.', model: 'haiku', effort: 'low' }] });
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Long id squad').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  const id = editDlg(page).locator('.se-sum .se-id').first();
  await expect(id).toHaveText(LONG_ID);
  await expect(id).toHaveCSS('font-family', /mono/);
  await page.mouse.move(1, 1);
  await shot(page, 'squads-role-long-id', editDlg(page));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squads-catalog-long-args: a 120-char args value in the catalog grid: the input clips it mid-glyph, the
// title tooltip carries it whole (F5).
test('squad edit catalog row with a 120-char args value', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('tab', { name: 'Tools' }).click();
  const LONG_ARGS = `--mode=shots ${'x'.repeat(107)}`; // 120 chars
  const args = editDlg(page).getByLabel('Args, separated by spaces');
  await args.fill(LONG_ARGS);
  await expect(args).toHaveAttribute('title', LONG_ARGS);
  expect(await args.evaluate((i: HTMLInputElement) => i.scrollWidth > i.clientWidth)).toBe(true); // it overflows the cell
  await editDlg(page).getByLabel('Command').focus(); // at rest, not focused: the clip shows in the shot
  await page.mouse.move(1, 1);
  await shot(page, 'squads-catalog-long-args', editDlg(page));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click(); // the catalog edit made the form dirty
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// squads-edit-900: the edit dialog in a 900x700 viewport: the 94vw width cap wins over the 1100px mockup
// width, the 92vh frame caps the height and the panel scrolls inside it, the tab strip stays put.
test('squad edit dialog at 900x700: the capped frame scrolls the panel', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await ensureNight(page);
  await page.setViewportSize({ width: 900, height: 700 });
  await openSquadsUi(page);
  await rowOf(page, 'Night shift').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  const box = (await editDlg(page).boundingBox())!;
  expect(box.width).toBe(846); // min(1100px, 94vw): the viewport cap wins at 900
  expect(box.height).toBe(644); // min(860px, 92vh): the viewport cap wins at 700
  const panel = editDlg(page).locator('.se-panel');
  expect(await panel.evaluate((p: HTMLElement) => p.scrollHeight > p.clientHeight)).toBe(true); // the body scrolls
  await expect(editDlg(page).locator('.dtabs')).toBeVisible(); // the tab strip stays above the scroll
  await page.mouse.move(1, 1);
  await shot(page, 'squads-edit-900', editDlg(page));
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest-squads.json.
const SHOTS = [
  'squads-list', 'squad-logists',
  'squads-effort-popover', 'squads-effort-popover-above', 'squads-save-error-line', 'squads-add-prefill',
  'squads-role-long-id', 'squads-catalog-long-args', 'squads-edit-900', 'squads-effective-efforts',
];
const took = new Set<string>(); // what this run's tests actually shot: a grep run checks only these
test.afterAll(() => {
  if (!dir) return;
  const names = took.size ? [...took] : SHOTS; // a grep run checks only the pngs its tests took
  const map: Record<string, string> = {};
  for (const s of names) {
    const f = join(dir, `${s}.png`);
    if (!existsSync(f)) continue; // npm run shots greps @docs: the full-UI states never ran, their pngs are not there to stat
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-squads.json'), `${JSON.stringify(map, null, 2)}\n`);
});
