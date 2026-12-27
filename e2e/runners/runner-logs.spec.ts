// Phase 4: the run logs. The Jobs tab of the runner detail (the only place with Cancel job, C2), the Logs tab with
// the run history, and the log view that opens inside the Logs tab (C7): Back to runs, follow tail, the download,
// the redaction of env values, and no second dialog anywhere.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, createWs, open, callTool, jobsWorkspace, archivePolling, jobsBlock, type Page } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const CANCEL = { cancel: { args: ['--cancel', '{id}'] } };
const detail = (page: Page) => page.locator('#runners .md-detail');
const openWs = async (page: Page, ws: string) => {
  await page.evaluate(async (id) => {
    const W = window as any;
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    W.openRunnerSources(w);
  }, ws);
};
const jobsTab = async (page: Page) => { await detail(page).getByRole('tab', { name: 'Jobs' }).click(); };
const jrRow = (page: Page, id: string) => detail(page).locator(`.jr-tab[data-job="${id}"]`);

test('the Jobs tab shows running and finished jobs; Open log opens the log view inside the Logs tab, no second dialog', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('ok-1', { state: 'running', startedAt: new Date().toISOString(), progress: { done: 2, total: 8 }, costUsd: 1.21 });
  p.set('wait-1', { state: 'waiting', detail: 'rate-limit backoff, retry queued', startedAt: new Date().toISOString() });
  p.set('queue-1', { state: 'queued' });
  p.set('fail-1', { state: 'failed', error: 'backend refused the request', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['ok-1', 'wait-1', 'queue-1', 'fail-1'] });
  await openWs(page, p.ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await jobsTab(page);
  await expect(detail(page).locator('.rd-h5', { hasText: 'Running now' })).toBeVisible();
  await expect(detail(page).locator('.rd-h5', { hasText: 'Recent finished' })).toBeVisible();
  // the heading counts the running and queued runs, the same set the row chip and the tab badge count
  await expect(detail(page).locator('.rd-h5', { hasText: 'Running now' }).locator('small')).toHaveText('2 jobs');
  await expect(jrRow(page, 'ok-1').locator('.chip')).toHaveText('Running');
  // the progress and the spend ride the sub line of a row that carries them
  await expect(jrRow(page, 'ok-1').locator('.jr-sub')).toContainText('2/8');
  await expect(jrRow(page, 'ok-1').locator('.jr-sub')).toContainText('$1.21');
  await expect(jrRow(page, 'wait-1').locator('.jr-sub')).toHaveText('rate-limit backoff, retry queued'); // a waiting run says why it waits
  await expect(jrRow(page, 'queue-1').locator('.jr-sub')).toHaveText('in the queue'); // a queued run never started, so it claims no stamp
  await expect(jrRow(page, 'fail-1').locator('.jr-err')).toHaveText('backend refused the request');
  // one line per run: the error rides the id line and clips with an ellipsis, the full text in the title
  await expect(jrRow(page, 'fail-1').locator('.jr-line .jr-err')).toBeVisible();
  await expect(jrRow(page, 'fail-1').locator('.jr-err')).toHaveCSS('text-overflow', 'ellipsis');
  await expect(jrRow(page, 'fail-1').locator('.jr-err')).toHaveAttribute('title', 'backend refused the request');

  // Open log: the Logs tab shows the log view of the newest run of fail-1
  await jrRow(page, 'fail-1').getByRole('button', { name: 'Open log' }).click();
  await expect(detail(page).locator('.log-title')).toHaveText('Log of fail-1');
  // N6O-2, re-decided by the vision review: the log search wears the standard input chrome of
  // base.css (border, background, mono font), not the old borderless draft-input look
  const search = detail(page).locator('.log-search');
  await expect(search).toHaveCSS('padding', '0px 10px');
  await expect(search).toHaveCSS('background-color', 'rgb(10, 17, 24)');
  await expect(search).toHaveCSS('border-top-width', '1px');
  await expect(search).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(detail(page).locator('.log-pre')).toContainText('backend refused the request');
  await expect(detail(page).locator('.log-line.e').first()).toBeVisible();
  await expect(page.locator('#runLog')).toHaveCount(0); // no second dialog element anywhere
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  for (const t of ['Settings', 'Jobs', 'Logs', 'Files']) await expect(detail(page).getByRole('tab', { name: t })).toBeVisible();
  await expect(detail(page).locator('.log-status')).toContainText('lines');

  // Back to runs: the run list again, the scroll kept, the focus on the run of fail-1
  await detail(page).getByRole('button', { name: 'Back to runs' }).click();
  const runRow = detail(page).locator('.runs-row').filter({ hasText: 'fail-1' });
  await expect(runRow).toBeVisible();
  await expect(runRow).toBeFocused();
  await expect(detail(page).locator('.log-view')).toHaveCount(0);

  // the download answers the whole file as an attachment
  const dl = await page.request.get(`/api/runner-sources/runs/log?name=${encodeURIComponent(p.name)}&run=${await runRow.evaluate((e) => (e as HTMLElement).dataset.run)}&download=1`);
  expect(dl.status()).toBe(200);
  expect(dl.headers()['content-disposition']).toMatch(/^attachment; filename=".+-[a-z0-9._-]+\.log"$/);
  expect(dl.headers()['content-type']).toContain('text/plain');
  expect(await dl.text()).toContain('backend refused the request');

  // the Logs tab of the global scope lists the same run (logs belong to the runner, C14)
  await page.evaluate(() => (window as any).openRunnerSources());
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await detail(page).getByRole('tab', { name: 'Logs' }).click();
  await expect(detail(page).locator('.runs-row').filter({ hasText: 'fail-1' })).toBeVisible();
  await expect(detail(page).locator('.runs-note')).toContainText(`Keeping the last 50 runs of ${p.name}.`);
  // the table columns agree: the state chip sits under State, the When text under When, not inline in Run
  const under = await detail(page).evaluate(() => {
    const head = [...document.querySelectorAll<HTMLElement>('#runners .runs-head > span')];
    const row = document.querySelector<HTMLElement>('#runners .runs-row')!;
    const inside = (header: Element, cell: Element) => {
      const rh = header.getBoundingClientRect();
      const rc = cell.getBoundingClientRect();
      return rc.x >= rh.x - 8 && rc.x < rh.right;
    };
    return { state: inside(head[1], row.children[1]), when: inside(head[2], row.children[2]) };
  });
  expect(under.state).toBe(true);
  expect(under.when).toBe(true);
});

test('Follow tail rides the scroll: on at open, off when scrolling up, back on at the bottom', async ({ page }) => {
  const p = await jobsWorkspace(page);
  // a wide row: every tick prints about 40 lines of pretty JSON, so the log overflows the view within a tick or two
  const fields = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field_${String(i).padStart(2, '0')}`, `value-${String(i).padStart(2, '0')}`]));
  p.set('ok-3', { state: 'running', ...fields });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['ok-3'] });
  await openWs(page, p.ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await jobsTab(page);
  await jrRow(page, 'ok-3').getByRole('button', { name: 'Open log' }).click();
  const pre = detail(page).locator('.log-pre');
  await expect(pre).toContainText('job started');
  const follow = detail(page).getByRole('button', { name: 'Follow tail' });
  await expect(follow).toHaveAttribute('aria-pressed', 'true'); // a fresh open starts with follow on
  await expect.poll(() => pre.evaluate((e) => e.scrollHeight - e.clientHeight), { timeout: 20_000 }).toBeGreaterThan(60); // the log overflows the view
  const lines = () => pre.evaluate((e) => e.children.length);

  // scrolling up hands the log to the reader: follow goes off (re-applied: a follow tick landing in
  // the same instant could snap the view back to the bottom before the scroll event fires)
  await expect.poll(async () => {
    await pre.evaluate((e) => { e.scrollTop = 0; });
    return await follow.getAttribute('aria-pressed');
  }, { timeout: 10_000 }).toBe('false');
  // the view stays where the reader put it: a follow tick would have snapped it back to the bottom
  await page.waitForTimeout(2500);
  await expect(pre.evaluate((e) => e.scrollTop)).resolves.toBe(0);

  // scrolling back to the bottom re-enables follow: the missed tail is fetched and the view sticks to it again
  await expect.poll(async () => {
    await pre.evaluate((e) => { e.scrollTop = e.scrollHeight; });
    return await follow.getAttribute('aria-pressed');
  }, { timeout: 10_000 }).toBe('true');
  const rejoin = await lines();
  await expect.poll(async () => {
    const n = await lines();
    return n > rejoin && await pre.evaluate((e) => e.scrollTop + e.clientHeight >= e.scrollHeight - 1);
  }, { timeout: 15_000 }).toBe(true);
});

test('a running job: Follow tail is on and new tick lines arrive; env values are redacted', async ({ page }) => {
  const p = await jobsWorkspace(page, { env: { set: { API_TOKEN: 'abcdef123456' } } });
  p.set('ok-2', { state: 'running', startedAt: new Date().toISOString() });
  p.set('leak-1', { state: 'running', startedAt: new Date().toISOString() });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['ok-2', 'leak-1'] });
  await openWs(page, p.ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await jobsTab(page);
  await jrRow(page, 'ok-2').getByRole('button', { name: 'Open log' }).click();
  const pre = detail(page).locator('.log-pre');
  await expect(pre).toContainText('job started');
  await expect(detail(page).locator('.log-sub')).toContainText('running since');
  await expect(detail(page).locator('.log-status')).toContainText('live,');
  const follow = detail(page).getByRole('button', { name: 'Follow tail' });
  await expect(follow).toBeVisible();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => pre.textContent(), { timeout: 8000 }).toContain('tick 2'); // pollS 1, the tail polls every 2 s
  await expect(pre).toContainText('tick ok, state running');

  // the leaked env value of leak-1 never appears: the log shows the mask instead
  await detail(page).getByRole('tab', { name: 'Jobs' }).click();
  await jrRow(page, 'leak-1').getByRole('button', { name: 'Open log' }).click();
  await expect(pre).toContainText('••••');
  await expect(pre).not.toContainText('abcdef123456');
});

test('Cancel job: inline confirmation in the row, Keep restores, Cancel job stops it; the panel row is read only', async ({ page }) => {
  const p = await jobsWorkspace(page, CANCEL);
  p.set('x1', { state: 'running', startedAt: new Date().toISOString() });
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['x1'] });
  const cancelled = () => { const f = join(p.jobs, 'cancelled.log'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n') : []; };
  await openWs(page, p.ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await jobsTab(page);
  const row = jrRow(page, 'x1');
  await expect(row.getByRole('button', { name: 'Open log' })).toBeVisible();
  await expect(jobsBlock(page).getByRole('button', { name: 'Cancel job' })).toHaveCount(0); // C2: the panel row is read only
  await row.getByRole('button', { name: 'Cancel job' }).click();
  await expect(row).toContainText('Stop x1 at the source?');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // the confirm is inline, never a modal
  await row.getByRole('button', { name: 'Keep' }).click();
  await expect(row).not.toContainText('Stop x1');
  await expect(row.getByRole('button', { name: 'Cancel job' })).toBeVisible();
  await row.getByRole('button', { name: 'Cancel job' }).click();
  await row.getByRole('button', { name: 'Cancel job' }).click();
  await expect(page.locator('#note')).toHaveText('Cancel sent for x1');
  await expect.poll(cancelled).toContain('x1');
  await expect.poll(async () => (await (await page.request.get(`/api/panels?ws=${p.ws}`)).json()).find((x: any) => x.panelId === 'jobs')?.data.rows[0]?.state).toBe('stopped');
});

test('the Logs tab of a workspace with no runs yet and the empty Jobs tab', async ({ page }) => {
  const name = uniq('nruns');
  const ws = await createWs(page, name);
  await open(page, name);
  const p = await jobsWorkspace(page); // a runner with no job in this workspace
  await openWs(page, ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await jobsTab(page);
  await expect(detail(page).locator('.rd-empty')).toHaveText(`No jobs from ${p.name} in this workspace yet.`);
  await detail(page).getByRole('tab', { name: 'Logs' }).click();
  await expect(detail(page).locator('.runs-note')).toHaveText('No runs logged yet.');
});

test('the run log of a job that never ran and the watch of it still logs the ticks', async ({ page }) => {
  // fail- without a row file: the source check fails, the row stays, the run log holds the failing ticks
  const p = await jobsWorkspace(page);
  await callTool(page, p.ws, 'watch_runners', { source: p.name, ids: ['fail-9'] });
  await openWs(page, p.ws);
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  await detail(page).getByRole('tab', { name: 'Logs' }).click();
  await expect(detail(page).locator('.runs-row').filter({ hasText: 'fail-9' })).toBeVisible();
  await detail(page).locator('.runs-row').filter({ hasText: 'fail-9' }).click();
  await expect(detail(page).locator('.log-pre')).toContainText('backend refused the request');
  await expect(detail(page).locator('.log-pre')).toContainText('tick failed');
});

