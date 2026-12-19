import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ORIGIN } from '../../playwright.config.ts';

const root = mkdtempSync(join(tmpdir(), 'jarvis-e2e-prefill-'));
const dir = (name: string) => { const d = join(root, name); mkdirSync(d); return d; };
const [withHistory, noHistory, notes] = ['with', 'without', 'notes'].map(dir);

// No afterAll rmSync of `root`: fullyParallel can hand the tests of this file to one worker in separate
// scheduler rounds, and afterAll fires between the rounds while the module cache still holds the removed
// paths, so the next round's test POSTs a project folder that is already gone ("project folder does not
// exist"). The runner removes the whole run root (playwright.config.ts) on exit, so nothing leaks anyway.

test('the New workspace dialog prefills the notes folder of the project, never over a typed value', async ({ page }) => {
  const r = await page.request.post('/api/workspaces', { headers: { origin: ORIGIN }, data: { name: 'prefill', project: withHistory, notes } });
  expect(r.ok()).toBe(true);
  await page.goto('/');
  await page.locator('#tabs button[title="New workspace"]').click();
  await expect(page.locator('#newws')).toBeVisible();

  await page.fill('#wsProject', noHistory);
  await expect(page.locator('#wsNotes')).toHaveValue('');

  await page.fill('#wsProject', withHistory);
  await expect(page.locator('#wsNotes')).toHaveValue(notes);
  await expect(page.locator('#notesHint')).toBeVisible();
  await page.locator('#wsName').focus();
  if (process.env.PREFILL_SHOT) await page.locator('#newws').screenshot({ path: process.env.PREFILL_SHOT });

  // A project without history clears the auto-prefill and its hint.
  await page.fill('#wsProject', noHistory);
  await expect(page.locator('#wsNotes')).toHaveValue('');
  await expect(page.locator('#notesHint')).toBeHidden();
  await page.fill('#wsProject', withHistory + '/');
  await expect(page.locator('#wsNotes')).toHaveValue(notes);

  // Switching projects keeps the prefill logic live; a hand-typed value then survives a re-pick.
  await page.fill('#wsProject', noHistory);
  await page.fill('#wsProject', withHistory);
  await page.fill('#wsNotes', '/typed/by/hand');
  await page.fill('#wsProject', withHistory + ' ');
  await page.fill('#wsProject', withHistory);
  await expect(page.locator('#wsNotes')).toHaveValue('/typed/by/hand');
  await expect(page.locator('#notesHint')).toBeHidden();
});

test('the themed dropdowns work from the keyboard and long paths stay readable', async ({ page }) => {
  const r = await page.request.post('/api/workspaces', { headers: { origin: ORIGIN }, data: { name: 'dropdowns', project: withHistory } });
  expect(r.ok()).toBe(true);
  await page.goto('/');
  await page.locator('#tabs button[title="New workspace"]').click();
  await expect(page.locator('#newws')).toBeVisible(); // focus() on a button of a dialog that is not open yet does nothing
  const proj = page.locator('#wsProject'); // the model dropdown is gone with the squad radio list; the project combobox is the themed dropdown
  const list = page.locator('#wsProject-list');
  await proj.focus();
  await page.keyboard.press('ArrowDown');
  await expect(list).toBeVisible();
  await expect(list.getByRole('option').filter({ hasText: 'with' })).toHaveCount(1); // the recent project folders of this server
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(proj).toHaveValue(withHistory);
  await proj.press('ArrowDown'); // reopens the list
  await page.keyboard.press('Escape'); // closes the list only, not the dialog
  await expect(list).toBeHidden();
  await expect(page.locator('#newws')).toBeVisible();

  const long = join(withHistory, 'a-very-long-folder-name-for-the-project', 'and-another-deep-level', 'final-segment');
  await page.fill('#wsProject', long);
  await page.locator('#wsName').focus();
  await expect(page.locator('.cb:has(#wsProject) .short')).toContainText('…/');
  await expect(page.locator('#wsProject')).toHaveAttribute('title', long);
  if (process.env.LONG_SHOT) await page.locator('#newws').screenshot({ path: process.env.LONG_SHOT });
});
