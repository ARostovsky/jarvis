import { test, expect, createWs, uniq, post, type Page } from '../helpers.ts';
import { parseColor } from '../ux-support.ts';

// The dialog frame kit: every dialog shares one head of the two documented conventions (the 62 px
// flex head, or the block head with the subtitle under the title, pinned by the frames shots corpus),
// a 22 px sentence-case title, one close cross, an opaque surface with the neutral cyan frame, and
// returns the focus to its opener.

async function openFromMenu(page: Page, item: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function assertFrame(page: Page, id: string, title: string, headKind: 'flex' | 'block' = 'flex') {
  const dlg = page.locator(`#${id}`);
  await expect(dlg).toBeVisible();
  const head = dlg.locator('.dlg-head');
  await expect(head).toHaveCount(1);
  const headStyle = await head.evaluate((el) => ({ display: getComputedStyle(el).display, padding: getComputedStyle(el).padding }));
  if (headKind === 'flex') {
    expect(Math.abs((await head.boundingBox())!.height - 62)).toBeLessThanOrEqual(1);
  } else {
    // the block tier (e.g. Connections, connections.css): the subtitle sits under the title and the
    // head grows, so the flex 62 px does not hold; the cross is absolutely placed instead of in flow
    expect(headStyle.display).toBe('block');
    expect(headStyle.padding).toBe('14px 20px 10px'); // the block-head padding the frames corpus pins
  }
  const t = dlg.locator('.dlg-title');
  expect(await t.textContent()).toBe(title);
  const style = await t.evaluate((el) => ({ size: getComputedStyle(el).fontSize, transform: getComputedStyle(el).textTransform }));
  expect(style.size).toBe('22px');
  expect(style.transform).toBe('none');
  await expect(dlg.locator('.dlg-x')).toHaveCount(1);
  // every dialog keeps the header X even with a footer, and in the head the X is the only close;
  // Connections also keeps its documented empty-state CLOSE in the footer (mockup F10), so the head
  // alone is counted
  if (await dlg.locator('.dlg-foot, form[method="dialog"] button[value=""]').count()) {
    await expect(dlg.locator('.dlg-head').getByRole('button', { name: 'Close' })).toHaveCount(1);
  }
  const s = await dlg.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderTopColor }));
  expect(parseColor(s.bg).a).toBe(1);
  expect(parseColor(s.border)).toEqual({ r: 79, g: 216, b: 255, a: 0.42 });
}

test('the frame of Connections, and the X returns the focus to the gear', async ({ page }) => {
  await openFromMenu(page, 'Connections…');
  await assertFrame(page, 'connections', 'Connections', 'block');
  await page.locator('#connections .dlg-x').click();
  await expect(page.locator('#connections')).not.toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('gear');
});

// The close event of a dialog is a queued task, but close() drops the open attribute at once: a
// re-ask inside that window reopens the choice dialog before the stale close event runs. The re-ask
// must hand the first ask its answer, and the stale close must no-op on the reopened dialog instead
// of resolving the second ask as a cancel and orphaning the first ask's promise.
test('the choice dialog: a re-ask inside the close-event window resolves both asks, the stale close no-ops', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const src = '/js/util/choose.js'; // a variable, so tsc does not try to resolve the served URL
    const { choose } = await import(src);
    const choice = document.querySelector('#choice') as HTMLDialogElement;
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    choice.addEventListener('close', () => seen.push(choice.open ? 'stale' : 'real'));
    const first = choose('ONE', '', 'first?', [{ value: 'discard', label: 'DISCARD', danger: true }]);
    (document.querySelector('#choiceButtons button[value="discard"]') as HTMLButtonElement).click(); // form submit: closed, close event queued
    const second = choose('TWO', '', 'second?', [{ value: 'ok', label: 'OK' }]); // the re-ask, same task: reopen before the queued event
    (window as unknown as { __answers: Promise<string[]> }).__answers = Promise.all([first, second]);
  });
  await expect(page.locator('#choiceTitle')).toHaveText('TWO'); // the reopen shows the second ask
  await page.evaluate(() => new Promise((r) => setTimeout(r))); // let the queued close event run
  expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual(['stale']); // it fired on the reopened dialog and no-opped
  await expect(page.locator('#choice')).toBeVisible(); // the stale close did not swallow the reopen
  await page.locator('#choiceButtons button', { hasText: /^OK$/ }).click();
  await expect(page.locator('#choice')).not.toBeVisible();
  // awaiting the answers first waits out the queued close task: the resolver runs in that event
  expect(await page.evaluate(() => (window as unknown as { __answers: Promise<string[]> }).__answers)).toEqual(['discard', 'ok']); // no orphaned promise
  expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual(['stale', 'real']); // the second ask's own close resolved it
});

test('the frame of Archived workspaces', async ({ page }) => {
  const tag = uniq('frame');
  const ws = await createWs(page, `arch-${tag}`, {});
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  await openFromMenu(page, 'Archived workspaces…');
  await assertFrame(page, 'archived', 'Archived workspaces');
  await page.locator('#archived .dlg-x').click();
  await expect(page.locator('#archived')).not.toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('gear');
});
