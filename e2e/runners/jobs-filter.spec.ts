// The Jobs panel as one flat list with the runner filter dropdown of its section head: no runner
// tabs, no add button, read-only rows, the banner of a selected stale or failed runner.
import { test, expect, fakeRunnerSource, jobsWorkspace, jobsBlock, jobRow, watchRunners, archivePolling, onlyRunnerSources, type Page } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const block = jobsBlock;
const pop = (page: Page) => page.locator('.jf-pop');
const jf = (page: Page) => block(page).locator('button.jf');
const option = (page: Page, name: string) => pop(page).locator('.jf-it', { hasText: name });
// The worker server is shared: the filter must list only this test's runner sources.
const scoped = async (page: Page, names: string[]) => { await onlyRunnerSources(page, () => names); await page.evaluate(() => (window as any).loadRunnerSources()); };

test('one flat list with a Runner column, a filter button, no tabs and no add button', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('a1', { state: 'running', label: 'Job one' }); a.set('a2', { state: 'failed', error: 'x' });
  b.set('b1', { state: 'running', label: 'Job two' });
  await watchRunners(page, a.ws, a.name, ['a1', 'a2']);
  await watchRunners(page, a.ws, b.name, ['b1']);
  await scoped(page, [a.name, b.name]);
  await expect(block(page).locator('li.jr')).toHaveCount(3); // every runner in one list
  await expect(block(page).locator('.jt, .jt-tabs, .jt-bar, li.jg')).toHaveCount(0);
  await expect(block(page).getByRole('button', { name: /Add/ })).toHaveCount(0);
  await expect(block(page).locator('button', { hasText: '+' })).toHaveCount(0);
  const srcs = await block(page).locator('li.jr .runner-source').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()).sort());
  expect(srcs).toEqual([a.name, a.name, b.name].sort()); // every runner in one list, order by state and time, not by runner
  await expect(block(page).locator('.ch > .chc[data-col="runnerSource"]')).toHaveText('Runner');
  await expect(jf(page)).toHaveText(new RegExp(`^Runner: All runners, 3 jobs$`));
  await jf(page).click();
  await expect(pop(page)).toBeVisible();
  await expect(pop(page).locator('[role="option"]')).toHaveCount(3); // All runners plus one per runner
  await expect(pop(page).locator('.jf-name').first()).toHaveText('All runners');
  await expect(option(page, a.name).locator('.jf-sub')).toHaveText(`oneshot, 2 jobs`);
  await expect(option(page, b.name).locator('.jf-sub')).toHaveText(`oneshot, 1 job`);
  await page.keyboard.press('Escape');
  await expect(pop(page)).toBeHidden();
});

test('choosing a runner filters the list, the choice survives a reload, a stored runner that is gone falls back to All runners', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('a1', { state: 'running', label: 'Job one' });
  b.set('b1', { state: 'running', label: 'Job two' });
  await watchRunners(page, a.ws, a.name, ['a1']);
  await watchRunners(page, a.ws, b.name, ['b1']);
  await scoped(page, [a.name, b.name]);
  await jf(page).click();
  await option(page, a.name).click();
  await expect(block(page).locator('li.jr')).toHaveCount(1);
  await expect(jobRow(page, a.name, 'a1')).toBeVisible();
  await expect(jobRow(page, b.name, 'b1')).toHaveCount(0);
  await expect(jf(page)).toHaveText(new RegExp(`^Runner: ${a.name}, oneshot, 1 job$`));
  await expect(jf(page)).toHaveAttribute('title', `Runner: ${a.name}, oneshot, 1 job`);
  expect((await page.evaluate((ws) => JSON.parse(localStorage.getItem(`jarvis.panels.${ws}`) ?? '{}').jobs, a.ws)).runner).toBe(a.name);
  await page.reload();
  await expect(block(page).locator('li.jr')).toHaveCount(1);
  await expect(jf(page)).toHaveText(new RegExp(`^Runner: ${a.name}`));
  await expect(block(page).locator('li.jr')).toHaveCount(1);

  // a stored runner that is not offered any more falls back to All runners
  await page.evaluate((ws) => { const k = `jarvis.panels.${ws}`, v = JSON.parse(localStorage.getItem(k) ?? '{}'); v.jobs = { ...v.jobs, runner: 'no-such-runner' }; localStorage.setItem(k, JSON.stringify(v)); }, a.ws);
  await page.reload();
  await expect(block(page).locator('li.jr')).toHaveCount(2);
  await expect(jf(page)).toHaveText(/^Runner: All runners, 2 jobs$/);
  // choosing All runners clears the stored choice
  await jf(page).click();
  await pop(page).locator('.jf-it').first().click();
  expect((await page.evaluate((ws) => JSON.parse(localStorage.getItem(`jarvis.panels.${ws}`) ?? '{}').jobs, a.ws)).runner).toBeUndefined();
});

// The button exists only when it can choose: two or more runners with rows. No rows at all, or rows
// of one runner only, means the default view already shows everything, so no button; the list then
// offers All runners plus exactly the runners that have rows, never an idle approved one.
test('the filter button shows only for two or more occupied runners, the list carries no idle runner', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  const idle = fakeRunnerSource(); // approved, but never given a row
  await b.approve(page);
  await idle.approve(page);
  await scoped(page, [a.name, b.name, idle.name]);
  await expect(jf(page)).toHaveCount(0); // no rows anywhere: no button, approved sources or not
  a.set('solo-1', { state: 'running', label: 'Solo' });
  await watchRunners(page, a.ws, a.name, ['solo-1']);
  await expect(block(page).locator('li.jr')).toHaveCount(1);
  await expect(jf(page)).toHaveCount(0); // one runner with jobs: still nothing to choose
  b.set('pair-1', { state: 'running', label: 'Pair' });
  await watchRunners(page, a.ws, b.name, ['pair-1']);
  await expect(jf(page)).toBeVisible();
  await expect(jf(page)).toHaveText(/^Runner: All runners, 2 jobs$/); // the button counts every row of every state
  await block(page).locator('.pn-tog').click();
  await expect(block(page)).toHaveClass(/collapsed/);
  await expect(jf(page)).toBeVisible(); // on a folded head the filter stays reachable
  await block(page).locator('.pn-tog').click();
  await jf(page).click();
  await expect(pop(page).locator('[role="option"]')).toHaveCount(3); // All runners plus the two occupied ones, the idle one never listed
  await expect(option(page, a.name)).toBeVisible();
  await expect(option(page, b.name)).toBeVisible();
  await expect(pop(page).locator('.jf-it', { hasText: idle.name })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pop(page)).toBeHidden();
});

test('a stale runner: a stale chip on its item, a banner when it is selected, none for All runners or a healthy runner', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('ok-1', { state: 'running', label: 'Fine' });
  await watchRunners(page, a.ws, a.name, ['ok-1']);
  await watchRunners(page, a.ws, b.name, ['fail-9']);
  await expect(block(page)).toHaveClass(/\bstale\b/);
  await scoped(page, [a.name, b.name]);
  await expect(block(page).locator('div.jb')).toHaveCount(0); // All runners: the state lives in the chips
  await jf(page).click();
  await expect(option(page, b.name).locator('.chip.warn')).toHaveText('stale');
  await option(page, b.name).click();
  const banner = block(page).locator('div.jb');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/stale since \d\d:\d\d/);
  await expect(banner).toContainText('backend refused the request');
  await expect(banner.getByRole('button', { name: 'Check now' })).toBeVisible();
  await jf(page).click();
  await option(page, a.name).click();
  await expect(block(page).locator('div.jb')).toHaveCount(0);
  await jf(page).click();
  await pop(page).locator('.jf-it').first().click(); // back to All runners
  await expect(block(page).locator('div.jb')).toHaveCount(0);
});

test('rows are read only: no Cancel job, no inputs, the cross slot of 28 px exists in every row', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('r-run', { state: 'running', label: 'Run' }); p.set('r-done', { state: 'done' }); p.set('r-fail', { state: 'failed', error: 'x' });
  await watchRunners(page, p.ws, p.name, ['r-run', 'r-done', 'r-fail']);
  await expect(block(page).locator('li.jr')).toHaveCount(3);
  await expect(block(page).getByRole('button', { name: 'Cancel job' })).toHaveCount(0);
  await expect(block(page).locator('li.jr input')).toHaveCount(0);
  const w = await block(page).locator('li.jr .x').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  expect(w).toHaveLength(3);
  for (const x of w) expect(Math.abs(x - 28)).toBeLessThanOrEqual(1);
  await expect(jobRow(page, p.name, 'r-done').getByRole('button', { name: `Remove r-done from the list` })).toBeVisible();
  await expect(jobRow(page, p.name, 'r-run').locator('.x button')).toHaveCount(0);
});

test('the words and the exact progress: the unknown word, a bar of 56 px with no text, no "(as of" in the Cost cell', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('u1', { state: 'unknown', label: 'Mystery' });
  p.set('p1', { state: 'running', label: 'Run', progress: { done: 3, total: 8 } });
  p.set('c1', { state: 'running', label: 'Costly', costUsd: 12.4, progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['u1', 'p1', 'c1']);
  await expect(jobRow(page, p.name, 'u1')).toContainText('unknown');
  const prog = jobRow(page, p.name, 'p1').locator('.prog');
  await expect(prog).toHaveText(''); // no text in the cell, the counts live in the title
  await expect(prog.locator('.bar')).toHaveCSS('width', '56px');
  await expect(prog.locator('.bar')).toHaveAttribute('title', '3 of 8 Running');
  await expect(prog.locator('.bar')).toHaveAttribute('aria-label', '3 of 8 Running');
  await expect(jobRow(page, p.name, 'c1').locator('.cost')).toHaveText('$12.40');
  for (const id of ['u1', 'p1', 'c1']) await expect(jobRow(page, p.name, id)).not.toContainText('(as of');
});

test('sideways scroll with nothing sticky at 700 px, every row one line', async ({ page }) => {
  const p = await jobsWorkspace(page);
  const long = `a long detail line that would wrap over several lines if the column were narrow ${'x'.repeat(200)}`;
  for (const [id, state, end] of [['s-run', 'running', ''], ['s-wait', 'waiting', ''], ['s-done', 'done', new Date().toISOString()]] as const) {
    p.set(id, { state, label: `A long job label for ${id}`, startedAt: new Date(Date.now() - 3600_000).toISOString(), ...(end ? { finishedAt: end } : {}), step: 'collect_coverage', detail: long, progress: { done: 1, total: 4 }, costUsd: 1.5, link: `https://example.test/${id}` });
  }
  await watchRunners(page, p.ws, p.name, ['s-run', 's-wait', 's-done']);
  await page.evaluate(() => localStorage.setItem('jarvis.panel', JSON.stringify({ w: 700 })));
  await page.reload();
  await expect(block(page).locator('li.jr')).toHaveCount(3);
  const m = await block(page).evaluate((el) => {
    const body = el.querySelector('.pn-body') as HTMLElement, over = body.scrollWidth - body.clientWidth, lab = el.querySelector('.jr .lab') as HTMLElement;
    const x0 = Math.round(lab.getBoundingClientRect().left), hs = [...el.querySelectorAll('li.jr')].map((r) => Math.round(r.getBoundingClientRect().height));
    body.scrollLeft = 200;
    return { over, x0, x1: Math.round(lab.getBoundingClientRect().left), hs, head: getComputedStyle(el.querySelector('.ch')!).position, sl: body.scrollLeft };
  });
  expect(m.over).toBeGreaterThan(0); // the tracks are wider than the zone: it scrolls sideways
  expect(m.sl).toBeGreaterThan(0); // the content-sized tracks leave less room than the 200 px asked, the scroll clamps to what there is
  expect(Math.abs(m.x0 - m.x1 - m.sl)).toBeLessThanOrEqual(1); // the Job cell moved with the scroll: nothing is sticky
  expect(m.head).toBe('relative');
  for (const h of m.hs) expect(h).toBeLessThan(34); // one line per run, the long detail clips with an ellipsis
  expect(Math.max(...m.hs) - Math.min(...m.hs)).toBeLessThanOrEqual(3); // the long detail adds no line
});

test('the head summary is chips: the failed one first, at most three chips and one +N, the full text in the title', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('h-fail', { state: 'failed', error: 'x' });
  p.set('h-wait', { state: 'waiting' });
  p.set('h-run1', { state: 'running' }); p.set('h-run2', { state: 'queued' });
  p.set('h-done', { state: 'done' });
  await watchRunners(page, p.ws, p.name, ['h-fail', 'h-wait', 'h-run1', 'h-run2', 'h-done']);
  const chips = block(page).locator('.pn-sum .chip');
  await expect(chips).toHaveCount(4); // three counts plus one +N
  await expect(chips.first()).toHaveText('1 failed');
  await expect(chips.first()).toHaveClass(/crit/);
  await expect(chips.nth(1)).toHaveText('1 waiting');
  await expect(chips.nth(2)).toHaveText('2 running');
  await expect(chips.last()).toHaveText('+1');
  await expect(chips.last()).toHaveClass(/more/);
  await expect(block(page).locator('.pn-sum')).toHaveAttribute('title', '1 failed, 1 waiting, 2 running, 1 done');
});

test('a tight head cuts the last-check meta with an ellipsis, never a mid-word hard clip', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('m-fail', { state: 'failed', error: 'x' });
  p.set('m-wait', { state: 'waiting' });
  p.set('m-run', { state: 'running', label: 'Job one' });
  p.set('m-done', { state: 'done', finishedAt: new Date().toISOString() });
  await watchRunners(page, p.ws, p.name, ['m-fail', 'm-wait', 'm-run', 'm-done']);
  const b = fakeRunnerSource(); // a second runner with a row: the tight head must carry the filter button too
  await b.approve(page);
  b.set('b1', { state: 'running', label: 'Second' });
  await watchRunners(page, p.ws, b.name, ['b1']);
  const meta = block(page).locator('.pn-meta');
  await expect(meta).toHaveText(/^checked /); // the check ran, the head carries its time
  await page.evaluate(() => localStorage.setItem('jarvis.panel', JSON.stringify({ w: 620 })));
  await page.reload();
  await expect(meta).toHaveText(/^checked /); // the check status lands again after the reload
  // the head re-renders every poll: poll the measurement through the re-renders instead of reading one frame
  await expect.poll(() => meta.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0); // the tight head really clips the meta
  expect(await meta.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
});

test('the refresh button shows only while the section is open', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('f1', { state: 'running' });
  await watchRunners(page, p.ws, p.name, ['f1']);
  const refresh = block(page).getByRole('button', { name: 'Check now' });
  await expect(refresh).toBeVisible();
  await block(page).locator('.pn-tog').click();
  await expect(block(page)).toHaveClass(/collapsed/);
  await expect(refresh).toHaveCount(0);
  await expect(jf(page)).toHaveCount(0); // one runner with jobs: no filter button, folded or not
  await block(page).locator('.pn-tog').click();
  await expect(refresh).toBeVisible();
});

test('a column no row fills is hidden by default and shows again when a row fills it', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('d1', { state: 'running', label: 'No cost yet', startedAt: new Date().toISOString(), progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['d1']);
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.evaluate(() => localStorage.setItem('jarvis.panel', JSON.stringify({ w: 1100 })));
  await page.reload();
  await expect(block(page).locator('.ch > .chc[data-col="cost"]')).toHaveCount(0); // empty in every row: hidden by default
  await expect(block(page).locator('.ch .cb b')).toBeHidden(); // an empty hidden column gives no badge
  p.set('d1', { state: 'running', label: 'No cost yet', startedAt: new Date().toISOString(), progress: { done: 1, total: 4 }, costUsd: 2.5 });
  await expect(block(page).locator('.ch > .chc[data-col="cost"]')).toHaveText('Cost'); // a filled column comes back
});
