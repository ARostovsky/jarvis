import { test, expect, tab, uniq, createWs } from '../helpers.ts';

const archive = async (page: import('@playwright/test').Page, name: string) => {
  await tab(page, name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive workspace' }).click();
  await page.locator('#choiceButtons button', { hasText: /^ARCHIVE$/ }).click();
};

test('a running archive shows "Archiving…", its menu item is disabled, and the tabs refresh at the end', async ({ page }) => {
  const name = uniq('slow');
  await createWs(page, name);
  await createWs(page, uniq('other'));
  await page.goto('/');
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/api/workspaces/archive', async (route) => { await gate; await route.continue(); });
  await archive(page, name);
  await expect(page.locator('#note')).toHaveText(`Archiving ${name}…`);
  await tab(page, name).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Archiving…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  release();
  await expect(tab(page, name)).toHaveCount(0);
  await expect(page.locator('#note')).not.toHaveClass(/show/);
});

test('a failed archive shows a toast and keeps the workspace; "no workspace" is silent', async ({ page }) => {
  const name = uniq('fail'), gone = uniq('gone');
  await createWs(page, name);
  await createWs(page, gone);
  await page.goto('/');
  await page.route('**/api/workspaces/archive', (route) => route.fulfill({ status: 400, body: "boom" }));
  await archive(page, name);
  await expect(page.locator('#toastText')).toContainText('archive failed: boom');
  await expect(tab(page, name)).toHaveCount(1);
  await page.locator('#toastClose').click();
  await page.unroute('**/api/workspaces/archive');
  await page.route('**/api/workspaces/archive', (route) => route.fulfill({ status: 400, body: `no workspace ${gone}` }));
  await archive(page, gone);
  await page.waitForTimeout(300);
  await expect(page.locator('#toast')).not.toHaveClass(/show/);
});
