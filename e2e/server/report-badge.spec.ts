// The reports dot on a workspace tab: a report file sent to the user with send_report (a file written into
// the shared folder lights nothing by itself) lights that tab, the user opening the file clears it, and only a
// resend re-lights it.
import { test, expect, DATA, createWs, open, say, tab, uniq, callTool } from '../helpers.ts';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('a sent report in another workspace lights its tab, viewing it clears it, a resend re-lights', async ({ page, request }) => {
  const a = uniq('Alpha'), b = uniq('Beta');
  const ib = await createWs(page, b);
  await createWs(page, a);
  await open(page, a); // the UI is on workspace a
  const dotA = tab(page, a).locator('.dot.report');
  const dotB = tab(page, b).locator('.dot.report');

  const shared = join(DATA, 'workspaces', ib, 'shared');
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, 'report.md'), '# Report\n');
  writeFileSync(join(shared, 'never-sent.md'), '# Never sent\n'); // a bare shared file, never sent
  await expect(dotA).toHaveCount(0); // nothing was sent: no badge for either workspace
  await expect(dotB).toHaveCount(0);

  await callTool(page, ib, 'send_report', { path: join(shared, 'report.md') });
  await expect(dotB).toHaveCount(1); // b's tab shows the amber dot while the UI is on a
  await expect(dotA).toHaveCount(0);
  await expect(dotB).toHaveAttribute('title', '1 sent report file to read');

  // the chat link's GET is the view: exactly that file leaves the queue
  const url = `/api/local-file?path=${encodeURIComponent(join(shared, 'report.md'))}`;
  expect((await request.get(url)).status()).toBe(200);
  await expect(dotB).toHaveCount(0);
  await expect(dotA).toHaveCount(0);

  // a resend is the re-light: the changed file is new again, and viewed again it clears again
  writeFileSync(join(shared, 'report.md'), '# Report, changed\n');
  await callTool(page, ib, 'send_report', { path: join(shared, 'report.md'), title: 'The report' });
  await expect(dotB).toHaveCount(1);
  expect((await request.get(url)).status()).toBe(200);
  await expect(dotB).toHaveCount(0);
});

test('the dot lights on the active tab too, and the open pane re-renders a re-sent report by itself', async ({ page }) => {
  const name = uniq('Gamma');
  const id = await createWs(page, name);
  await open(page, name); // the UI is on this workspace: the dot must light its own active tab as well
  const dot = tab(page, name).locator('.dot.report');
  const shared = join(DATA, 'workspaces', id, 'shared');
  mkdirSync(shared, { recursive: true });
  const report = join(shared, 'report.md');
  writeFileSync(report, '# Report\n');
  await callTool(page, id, 'send_report', { path: report });
  await expect(dot).toHaveCount(1);
  await expect(dot).toHaveAttribute('title', '1 sent report file to read');

  // a chat link names the file, its click opens the docs dialog: the dialog's own GET is a view like any serve
  await say(page, id, `say see ${report}`);
  await page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(report)}"]`).last().click();
  await expect(page.locator('#mdview[open]')).toBeVisible();
  await expect(page.locator('#mdPanes .md-pane:not([hidden]) h1')).toHaveText('Report'); // rendered: the serve happened
  await expect(dot).toHaveCount(0); // the serve cleared the dot, the file being open in the dialog adds nothing

  // the file changes and is sent again while it sits open in the dialog: the dot comes back, and the
  // open pane's own re-fetch is the serve that clears it again (no close, no reopen)
  writeFileSync(report, '# Report, changed\n');
  await callTool(page, id, 'send_report', { path: report });
  await expect(dot).toHaveCount(1);
  await expect(page.locator('#mdPanes .md-pane:not([hidden]) h1')).toHaveText('Report, changed'); // the pane re-rendered in place
  await expect(dot).toHaveCount(0);
});

test('a sent file deleted from the shared folder leaves the dot and the unread tab', async ({ page }) => {
  const name = uniq('Delta');
  const id = await createWs(page, name);
  await open(page, name);
  const shared = join(DATA, 'workspaces', id, 'shared');
  mkdirSync(shared, { recursive: true });
  const report = join(shared, 'report.md');
  writeFileSync(report, '# Report\n');
  await callTool(page, id, 'send_report', { path: report });
  const dot = tab(page, name).locator('.dot.report');
  await expect(dot).toHaveCount(1);
  await expect(page.locator(`#mdStrip .md-tab[data-p="${report}"]`)).toHaveCount(1); // the queued report is a strip tab
  rmSync(report); // the sent file is gone: a serve would 404, so summary() prunes it from the count and the list
  await expect(dot).toHaveCount(0);
  await expect(page.locator(`#mdStrip .md-tab[data-p="${report}"]`)).toHaveCount(0);
  await expect(page.locator('#docsPill')).toBeHidden(); // no open file, no readable queued file
});
