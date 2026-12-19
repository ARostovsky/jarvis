import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, uniq, tmp, post, openArchive, DATA, type Page } from '../helpers.ts';

// Archive one workspace in project folder `proj`; `at` rewrites archivedAt so the order does not depend on the clock.
async function archived(page: Page, name: string, proj: string, at?: string) {
  const ws = await createWs(page, name, { project: proj });
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  if (at) {
    const f = join(DATA, 'archive', ws, 'meta.json');
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), archivedAt: at }));
  }
  return ws;
}
const dir = (root: string, name: string) => { const d = join(root, name); mkdirSync(d); return d; };
// Three projects and four workspaces, all tagged so a shared server's other archives do not matter.
async function setup(page: Page) {
  const tag = uniq('grp'), root = tmp('grp');
  const old = dir(root, `aaa-${tag}`), mid = dir(root, `mmm-${tag}`), fresh = dir(root, `zzz-${tag}`);
  await archived(page, `old-${tag}`, old, '2020-01-01T00:00:00.000Z');
  await archived(page, `mid1-${tag}`, mid, '2024-05-01T00:00:00.000Z');
  await archived(page, `mid2-${tag}`, mid, '2024-06-01T00:00:00.000Z');
  await archived(page, `fresh-${tag}`, fresh, '2026-01-01T00:00:00.000Z');
  await page.goto('/');
  await page.waitForFunction('archivedSig !== ""');
  return tag;
}
const groups = (page: Page, tag: string) => page.locator('#archivedList .ag').filter({ hasText: tag });
const head = (page: Page, tag: string, proj: string) => page.locator(`#archivedList .agh[title$="${proj}-${tag}"]`);

test('archived groups: one collapsed group per project, newest archive first', async ({ page }) => {
  const tag = await setup(page);
  await openArchive(page);
  await expect(groups(page, tag)).toHaveCount(3);
  // The project archived in 2020 is last although its name sorts first.
  expect((await groups(page, tag).locator('.agn').allInnerTexts())).toEqual([`zzz-${tag}`, `mmm-${tag}`, `aaa-${tag}`]);
  await expect(groups(page, tag).locator('.agc').nth(1)).toHaveText('2');
  for (const p of ['aaa', 'mmm', 'zzz']) await expect(head(page, tag, p)).toHaveAttribute('aria-expanded', 'false');
  await expect(groups(page, tag).locator('.ari:visible')).toHaveCount(0);
});

test('archived groups: a header toggles its rows, newest first inside', async ({ page }) => {
  const tag = await setup(page);
  await openArchive(page);
  const h = head(page, tag, 'mmm');
  await h.click();
  await expect(h).toHaveAttribute('aria-expanded', 'true');
  expect(await page.locator(`#archivedList .ag:has(.agh[title$="mmm-${tag}"]) .arn`).allInnerTexts()).toEqual([`mid2-${tag}`, `mid1-${tag}`]);
  await expect(page.locator(`#archivedList .ari:visible`).filter({ hasText: tag })).toHaveCount(2);
  await h.focus(); await page.keyboard.press('Enter'); // a real button: the keyboard works
  await expect(h).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator(`#archivedList .ari:visible`).filter({ hasText: tag })).toHaveCount(0);
});

test('archived groups: search matches workspace and project names, clearing restores the state', async ({ page }) => {
  const tag = await setup(page);
  await openArchive(page);
  await head(page, tag, 'zzz').click(); // saved state: only zzz open
  const q = page.locator('#archSearch');
  await q.fill(`MID1-${tag.toUpperCase()}`); // case-insensitive, workspace name
  await expect(groups(page, tag)).toHaveCount(1);
  await expect(head(page, tag, 'mmm')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#archivedList .ari:visible').filter({ hasText: tag })).toHaveCount(1); // mid2 does not match
  await q.fill(`aaa-${tag}`); // project name
  await expect(groups(page, tag)).toHaveCount(1);
  await expect(page.locator('#archivedList .ari:visible').filter({ hasText: `old-${tag}` })).toHaveCount(1);
  await q.fill(`nothing-${tag}-nothing`);
  await expect(page.locator('#archivedList .are')).toContainText('No archived workspace matches');
  await q.fill('');
  await expect(groups(page, tag)).toHaveCount(3);
  await expect(head(page, tag, 'zzz')).toHaveAttribute('aria-expanded', 'true');
  await expect(head(page, tag, 'mmm')).toHaveAttribute('aria-expanded', 'false');
});

test('archived groups: a data change keeps the query, the focus and the open groups', async ({ page }) => {
  const tag = await setup(page);
  await openArchive(page);
  await head(page, tag, 'zzz').click();
  const q = page.locator('#archSearch');
  await q.click(); await q.fill(tag); await expect(q).toBeFocused();
  const proj = dir(tmp('grp2'), `new-${tag}`);
  await archived(page, `late-${tag}`, proj); // the next poll brings a new archived workspace
  await expect(page.locator('#archivedList .arn', { hasText: `late-${tag}` })).toBeVisible();
  await expect(q).toHaveValue(tag);
  await expect(q).toBeFocused();
  await q.fill('');
  await expect(head(page, tag, 'zzz')).toHaveAttribute('aria-expanded', 'true');
  await expect(head(page, tag, 'mmm')).toHaveAttribute('aria-expanded', 'false');
});

test('archived groups: a data change keeps the scroll position; headers are disabled while searching; reopening clears the query', async ({ page }) => {
  const tag = uniq('scr'), big = dir(tmp('grp3'), `big-${tag}`);
  for (let i = 0; i < 14; i++) await archived(page, `row${i}-${tag}`, big, `2025-01-${String(i + 10)}T00:00:00.000Z`);
  await page.goto('/');
  await page.waitForFunction('archivedSig !== ""');
  await openArchive(page);
  await head(page, tag, 'big').click();
  const list = page.locator('#archivedList');
  const before = await list.evaluate((e) => { e.scrollTop = e.scrollHeight; return e.scrollTop; });
  expect(before).toBeGreaterThan(0);
  await archived(page, `late-${tag}`, dir(tmp('grp4'), `new-${tag}`)); // a real change: a new group appears above
  await expect(page.locator('#archivedList .agh[title$="new-' + tag + '"]')).toBeVisible();
  expect(await list.evaluate((e) => e.scrollTop)).toBe(before);
  await page.locator('#archSearch').fill(tag);
  await expect(head(page, tag, 'big')).toHaveAttribute('aria-disabled', 'true');
  await page.locator('#archived .dlg-x').click(); // close with a query typed
  await openArchive(page);
  await expect(page.locator('#archSearch')).toHaveValue('');
  await expect(page.locator('#archived')).not.toHaveClass(/searching/);
  await expect(head(page, tag, 'big')).not.toHaveAttribute('aria-disabled');
});
