// Screenshots of four smaller UI areas for a human to look at (and the docs images): the New workspace
// dialog, the gear menu, the status bar and the Workspace setup dialog. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:misc
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, openSetup, post, say, uniq, fakeRunnerSource, fakeMetricCollector } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:misc');

// One server for the whole file: the second squad of the first test is what makes the pickers of the later shots show a choice.
test.describe.configure({ mode: 'serial' });
const SQUAD = 'Shots squad';

test('new-workspace.png: the squad radio list of the New workspace dialog, the file default preselected @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  expect((await post(page, '/api/squads/create', { name: SQUAD, costCeilingUsd: 30, roles: [{ id: 'coder', description: 'Writes code.', model: 'sonnet' }] })).ok()).toBe(true);
  await page.goto('/');
  await page.locator('#tabs button', { hasText: '+' }).click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  const rows = dlg.locator('#wsSquads .sp-row');
  await expect(rows).toHaveCount(2); // one line per squad
  await expect(rows.first()).toContainText('Default squad');
  await expect(rows.first().locator('input[type="radio"]')).toBeChecked(); // the file default is preselected
  await expect(rows.nth(1)).toContainText(SQUAD);
  await expect(rows.nth(1).locator('.sp-sub')).toContainText('Ceiling $30. 1 role on Anthropic login. Arbiter: sonnet.');
  // N1: the radio renders as a small circle, not a stretched field
  expect((await rows.first().locator('input[type="radio"]').boundingBox())!.width).toBeLessThan(30);
  // N3: the footer buttons fit inside the dialog
  const dlgBox = await dlg.boundingBox();
  for (const name of ['CREATE', 'CANCEL']) {
    const b = await dlg.getByRole('button', { name }).boundingBox();
    expect(b!.y + b!.height).toBeLessThanOrEqual(dlgBox!.y + dlgBox!.height + 1);
  }
  await dlg.screenshot({ path: join(dir!, 'new-workspace.png') });
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('gear-menu.png: the Settings gear menu with its entries @docs', async ({ page }) => {
  // an archived workspace, so the Archived workspaces entry is enabled and carries no "none" hint
  await post(page, '/api/workspaces/archive', { ws: await createWs(page, uniq('shotarch')) });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Archived workspaces…', 'Runners…', 'Metric collectors…', 'Connections…', 'Squads…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  await menu.screenshot({ path: join(dir!, 'gear-menu.png') });
  await page.keyboard.press('Escape');
});

// The status strip is small and flat, so at the file's 2x scale its png lands under 10 KB: shoot it at 4x.
test.describe(() => {
  test.use({ deviceScaleFactor: 4 });
  test('status-bar.png: #via with the squad label and connection name, and the #health dot @docs', async ({ page }) => {
  const name = uniq('shotstatus');
  await createWs(page, name);
  await open(page, name);
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  const dot = page.locator('#health');
  await expect(dot).toBeVisible();
  await dot.click(); // the probe run paints the dot green, like a workspace that just worked
  await expect(dot).toHaveClass('ok', { timeout: 30_000 });
  // N6C-9: the strip is fixed 16px off the viewport edges, so a 4px crop margin fits on every side
  // and the dotted underline and the dot glow are no longer cut by the element box.
  const box = (await page.locator('#status').boundingBox())!;
  await page.screenshot({ path: join(dir!, 'status-bar.png'), clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 } });
  });
});

test('approve.png: the Questions dialog on a permission ask, ALLOW and DENY in the pane @docs', async ({ page }) => {
  const name = uniq('shotask');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"rm -rf build"}');
  const dlg = page.locator('#askDlg');
  await expect(dlg).toBeVisible(); // the first live ask of the page session opens the dialog by itself
  const pane = page.locator('#askPanes .ask-pane:not([hidden])');
  await expect(pane).toContainText('arbiter wants Bash');
  await expect(pane.locator('pre')).toContainText('"command": "rm -rf build"');
  await expect(pane.getByRole('button', { name: 'ALLOW' })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'DENY' })).toBeVisible();
  await expect(page.locator('#askSub')).toHaveText('1 waiting');
  await dlg.screenshot({ path: join(dir!, 'approve.png') });
  await pane.getByRole('button', { name: 'DENY' }).click(); // the fake's turn waits for the answer: never leave it hanging
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
});

test('workspace-setup.png: the Workspace setup dialog with its tabs, no Cost ceiling tab @docs', async ({ page }) => {
  // the Runners and Metric collectors tabs show only when the server has one approved of each
  const src = fakeRunnerSource(); await src.approve(page);
  const col = fakeMetricCollector(); await col.approve(page);
  const name = uniq('shotsetup');
  const ws = await createWs(page, name);
  await open(page, name);
  // W1: the default viewport cuts the Mode/Timeout/Restart/Can cancel row at the bottom of the detail
  // pane; a taller viewport grows the dialog (its height caps at 860px) so the whole row shows
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSetup(page, ws);
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  const tabs = dlg.locator('.ws-tabs .dtab');
  await expect(tabs).toHaveCount(3);
  for (const [i, label] of ['Runners', 'Metric collectors', 'Panel metrics'].entries()) await expect(tabs.nth(i)).toHaveText(label);
  await expect(dlg.getByText('Cost ceiling')).toHaveCount(0); // the tab is gone with the workspace ceiling
  const detail = dlg.locator('.md-detail').first(); // the Runners pane; the Metric collectors one is display:none next to it
  const cell = detail.locator('.se-row', { hasText: 'Can cancel' });
  await expect(cell).toBeVisible();
  const pane = (await detail.boundingBox())!;
  const row = (await cell.boundingBox())!; // the whole Facts row sits inside the detail pane, nothing cut
  expect(row.y + row.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
  await dlg.screenshot({ path: join(dir!, 'workspace-setup.png') });
});
