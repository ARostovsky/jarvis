import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, panelsOf, jobRows, jobsBlock, jobsWorkspace, watchJobs, archivePolling, type Page } from './helpers.ts';

// Pipeline items are rows of the jobs panel: a group row per pipeline, an item row under it, and a watched external id as a row under its item.
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const specFile = (name: string, text: string) => { const f = join(tmp('pipepanel'), `${name}.yaml`); writeFileSync(f, text); return f; };
// Runs one tool through the fake SDK as the arbiter and returns its result text (a marker line ends the script).
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string;
const row = (page: Page, key: string) => jobsBlock(page).locator(`li.jr[data-key="${key}"]`);
const subRows = (page: Page, key: string) => row(page, key).locator(':scope > ul.pn-sub > li.jr');

// A ticket-style pipeline: a list source and agent steps only.
const TIX = `pipeline: tix
version: 1
source: {kind: list, items: [{id: t1, title: Fix login, link: "https://tracker.test/t1"}, {id: t2, title: Add export}, {id: t3, title: Rename the settings page so users find it}, {id: t4, title: Update docs}]}
goal: {done: 4}
pool: 4
start: a
steps:
  a:
    agent: {name: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
const counter = (source: string) => `pipeline: cnt
version: 1
source: {kind: counter, title: "Build {{n}}"}
goal: {done: 4}
pool: 2
start: go
steps:
  go:
    agent: {name: starter}
    workdir: none
    prompt: say started {{item.id}}
    on: {verified: wait, failed: escalate}
  wait:
    kind: watch
    status_source: ${source}
    on: {verified: done, failed: go}
`;

test.afterEach(({ page }) => archivePolling(page));

test('a pipeline without watch steps: group row with done/total, items under it with step and attempt, an escalated item in amber with its reason, no tab bar', async ({ page }) => {
  const name = uniq('pipepanel'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  await expect(jobsBlock(page)).toBeVisible();
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(4);
  // nothing finished yet: the group row has the bar at 0 of 4, the items are running at attempt 1 of 2
  await expect(row(page, '@pipelines:tix').locator(':scope > .l2 .cnt')).toHaveText('0/4');
  await expect(row(page, '@pipelines:tix/t1')).toHaveCount(1); // the key of an item row is @pipelines:<pid>/<item>
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't1', verdict: 'verified', agent: agentOf(ws, 't1') })).toContain('t1 a -> done');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') })).toContain('ESCALATE');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') })).toContain('t3 a -> a');

  const group = row(page, '@pipelines:tix');
  await expect(group).toHaveClass(/st-waiting/); // an escalated item turns the group row amber
  await expect(group.locator(':scope > .l2 .cnt')).toHaveText('1/4');
  await expect(group.locator(':scope > .l2 .det')).toHaveText('in progress 2 · retrying 1 · escalated 1');
  await expect(group.locator(':scope > .l1 .lab')).toContainText('tix');
  // items sit inside the group row's ul.pn-sub, none at the top level
  await expect(jobsBlock(page).locator('ul.pn-list > li.jr')).toHaveCount(1);
  const item = (id: string) => row(page, `@pipelines:tix/${id}`);
  for (const id of ['t1', 't2', 't3', 't4']) await expect(group.locator(`:scope > ul.pn-sub > li.jr[data-key="@pipelines:tix/${id}"]`)).toHaveCount(1);
  // step and attempt per item; the retried one shows attempt 2/2
  await expect(item('t4').locator(':scope > .l2 .step')).toHaveText('a');
  await expect(item('t4').locator(':scope > .l2 .det')).toContainText('attempt 1/2');
  await expect(item('t3').locator(':scope > .l2 .det')).toContainText('attempt 2/2');
  await expect(item('t3')).toHaveClass(/st-running/);
  // the escalated item: amber edge class and the red reason
  await expect(item('t2')).toHaveClass(/st-waiting/);
  await expect(item('t2').locator(':scope > .l2 .err')).toHaveText('escalated: step a verdict failed: no transition');
  // the done item: its own id and the tracker link, the agent link only on items in flight
  await expect(item('t1')).toHaveClass(/st-done/);
  await expect(item('t1').locator(':scope > .l2 a')).toHaveAttribute('href', 'https://tracker.test/t1');
  await expect(item('t1').locator('.agent')).toHaveCount(0);
  await expect(item('t4').locator(':scope > .l2 .agent')).toHaveText(`agent ${agentOf(ws, 't4')}`);
  // one source: no tab bar; no × on pipeline rows; nothing for Clear done to remove
  await expect(jobsBlock(page).getByRole('tab')).toHaveCount(0);
  await expect(jobsBlock(page).locator('li.jr .x')).toHaveCount(0);
  await expect(jobsBlock(page).getByRole('button', { name: 'Clear done' })).toHaveCount(0);
  // the panel summary counts items, not the group row
  await jobsBlock(page).locator('.pn-tog').click();
  await expect(jobsBlock(page).locator('.pn-sum')).toHaveText('2 running · 1 waiting · 1 done');
  await jobsBlock(page).locator('.pn-tog').click();
  // the same rows are in the panel snapshot of the server
  const rows = await jobRows(page, ws);
  expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(['tix', 'tix/t1', 'tix/t2', 'tix/t3', 'tix/t4']));
  expect(rows.find((r) => r.id === 'tix')).toMatchObject({ source: '@pipelines', state: 'waiting', progress: { done: 1, total: 4 } });
  expect(rows.find((r) => r.id === 'tix/t2')).toMatchObject({ parent: '@pipelines:tix', state: 'waiting', step: 'a', error: 'escalated: step a verdict failed: no transition' });

  // the group row folds its items away and the choice survives a reload
  await group.locator(':scope > .l1 .fold').click();
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(0);
  await expect(group.locator(':scope > .l1 .fold')).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await open(page, name);
  await expect(row(page, '@pipelines:tix')).toBeVisible();
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(0);
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click();
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(4);

  // the agent link opens that agent
  await item('t4').locator(':scope > .l2 .agent').click();
  await expect(page.locator('#ptitle')).toContainText(agentOf(ws, 't4'));
});

test('a watch step: the external id is a row under its item, not in its own tab; the plain job keeps its tab next to Pipelines', async ({ page }) => {
  test.setTimeout(90_000);
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('cnt', counter(src.name)) })).toContain('started cnt');
  src.set('RUN-1', { state: 'running', detail: 'job 7 of 12' });
  expect(await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: 'RUN-1', agent: agentOf(ws, 'cnt-1') })).toContain('cnt-1 go -> wait');
  src.set('plain-1', { state: 'running', label: 'Nightly build' });
  await watchJobs(page, ws, src.name, ['plain-1']);

  // two top-level sources: two tabs, Pipelines first
  const tabs = jobsBlock(page).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toContainText('Pipelines');
  await expect(tabs.nth(1)).toContainText(src.name);
  // the group row shows done/total; the item rows are under it
  await expect(row(page, '@pipelines:cnt').locator(':scope > .l2 .cnt')).toHaveText('0/4');
  await expect(subRows(page, '@pipelines:cnt')).toHaveCount(2);
  // the external id is inside its item's ul.pn-sub, listed once in the whole panel
  const item = row(page, '@pipelines:cnt/cnt-1');
  await expect(item.locator(':scope > .l2 .step')).toHaveText('wait');
  await expect(subRows(page, '@pipelines:cnt/cnt-1')).toHaveCount(1);
  await expect(item.locator(`:scope > ul.pn-sub > li.jr[data-key="${src.name}:RUN-1"]`)).toHaveCount(1);
  await expect(jobsBlock(page).locator(`li.jr[data-key="${src.name}:RUN-1"]`)).toHaveCount(1);
  await expect(row(page, `${src.name}:RUN-1`).locator(':scope > .l2 .det')).toHaveText('job 7 of 12');
  await expect(row(page, `${src.name}:RUN-1`)).toHaveAttribute('data-depth', '2'); // group row 0, item 1, external id 2
  await expect(row(page, '@pipelines:cnt/cnt-1')).toHaveAttribute('data-depth', '1');
  // the snapshot carries the parent
  expect((await jobRows(page, ws)).find((r) => r.source === src.name && r.id === 'RUN-1')).toMatchObject({ parent: '@pipelines:cnt/cnt-1' });
  // the plain job is in its own tab only
  await expect(jobsBlock(page).locator(`li.jr[data-key="${src.name}:plain-1"]`)).toHaveCount(0);
  await tabs.nth(1).click();
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  await expect(row(page, `${src.name}:plain-1`)).toBeVisible();
  await expect(jobsBlock(page).locator(`li.jr[data-key="${src.name}:RUN-1"]`)).toHaveCount(0); // not again in the source's tab
  await tabs.first().click();
  // a failed external id: the failure shows in the Pipelines tab, the item row keeps what the pipeline does
  src.set('RUN-1', { state: 'failed', error: 'tests failed', detail: 'job 7 of 12' });
  await expect(row(page, `${src.name}:RUN-1`)).toHaveClass(/st-failed/);
  await expect(tabs.first().locator('.jt-f')).toHaveText('✕1');
  // the summary counts items and watched rows, not the group row
  await jobsBlock(page).locator('.pn-tog').click();
  await expect(jobsBlock(page).locator('.pn-sum')).toHaveText('3 running · 1 failed'); // cnt-1, cnt-2, plain-1 and the failed RUN-1
  await jobsBlock(page).locator('.pn-tog').click();
  // the item row folds its external id away
  await item.locator(':scope > .l1 .fold').click();
  await expect(subRows(page, '@pipelines:cnt/cnt-1')).toHaveCount(0);
  await item.locator(':scope > .l1 .fold').click();
  await expect(subRows(page, '@pipelines:cnt/cnt-1')).toHaveCount(1);
  // Clear done takes the finished external id and never a pipeline row
  await jobsBlock(page).getByRole('button', { name: 'Clear done' }).click();
  await expect(row(page, `${src.name}:RUN-1`)).toHaveCount(0);
  await expect(subRows(page, '@pipelines:cnt')).toHaveCount(2);
  expect((await jobRows(page, ws)).filter((r) => r.source === '@pipelines').map((r) => r.id).sort()).toEqual(['cnt', 'cnt/cnt-1', 'cnt/cnt-2']);
});

test('a workspace without pipeline items shows a jobs panel exactly as before', async ({ page }) => {
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  src.set('only', { state: 'running' });
  await watchJobs(page, ws, src.name, ['only']);
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['only']);
  // a started pipeline whose first item is not added yet (an agent source) adds no row
  const spec = `pipeline: lazy\nversion: 1\nsource: {kind: agent, prompt: find one}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: w}\n    workdir: none\n    prompt: say hi\n    on: {verified: done}\n`;
  expect(await call('pipeline_start', { spec: specFile('lazy', spec) })).toContain('started lazy');
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['only']);
  await expect(jobsBlock(page).getByRole('tab')).toHaveCount(0);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  await expect(jobsBlock(page).locator('ul.pn-sub')).toHaveCount(0);
  await expect(jobsBlock(page).locator('.fold')).toHaveCount(0);
  expect((await panelsOf(page, ws)).find((p) => p.panelId === 'jobs')!.badge).toMatchObject({ text: '▶1' });
});

// Screenshots for a human to look at: set PANEL_SHOTS to a folder. Three states in one panel: a ticket pipeline with an escalated item, a counter pipeline with an external id, a plain job.
test('screenshots of the jobs panel with pipeline rows', async ({ page }) => {
  test.skip(!process.env.PANEL_SHOTS, 'set PANEL_SHOTS=<folder> to take them');
  test.setTimeout(90_000);
  const dir = process.env.PANEL_SHOTS!;
  mkdirSync(dir, { recursive: true });
  const src = await jobsWorkspace(page, {}, {}, 'ci-builds'), { ws } = src; // a neutral job source name for the tab
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX.replace('Rename the settings page so users find it', 'Rename settings page')) });
  await call('pipeline_advance', { pipeline: 'tix', item: 't1', verdict: 'verified', agent: agentOf(ws, 't1') });
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') });
  await call('pipeline_advance', { pipeline: 'tix', item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') });
  await call('pipeline_start', { spec: specFile('cnt', counter(src.name)) });
  src.set('RUN-1', { state: 'running', detail: 'job 7 of 12', progress: { done: 7, total: 12 } });
  await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: 'RUN-1', agent: agentOf(ws, 'cnt-1') });
  src.set('plain-1', { state: 'running', label: 'Nightly build' });
  await watchJobs(page, ws, src.name, ['plain-1']);
  await expect(subRows(page, '@pipelines:cnt/cnt-1')).toHaveCount(1);
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(4);
  await page.setViewportSize({ width: 2200, height: 1600 });
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1000px')); // the one-line-per-row grid needs a panel of 640px or more
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(9);
  await jobsBlock(page).screenshot({ path: join(dir, '01-pipelines-wide.png') });
  await jobsBlock(page).getByRole('tab').nth(1).click();
  await jobsBlock(page).screenshot({ path: join(dir, '02-plain-tab.png') });
  await jobsBlock(page).getByRole('tab').first().click();
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click();
  await jobsBlock(page).screenshot({ path: join(dir, '03-tix-folded.png') });
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click();
  await page.evaluate(() => document.documentElement.style.removeProperty('--panel-w'));
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(9);
  await jobsBlock(page).screenshot({ path: join(dir, '04-pipelines-narrow.png') });
});

test('rows of the Pipelines tab: counts without the group row, depth, fold aria, a nested row is not dragged with its group, the agent button is not cut off', async ({ page }) => {
  test.setTimeout(90_000);
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await call('pipeline_start', { spec: specFile('cnt', counter(src.name)) });
  src.set('RUN-1', { state: 'running' });
  await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: 'RUN-1', agent: agentOf(ws, 'cnt-1') });
  src.set('plain-1', { state: 'running' });
  await watchJobs(page, ws, src.name, ['plain-1']);
  const tabs = jobsBlock(page).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  // 4 tix items + cnt-1 + cnt-2 + RUN-1 run; the two group rows are no jobs
  await expect(tabs.first().locator('.jt-r')).toHaveText('▶7');
  // fold button: aria-controls names the list of the rows under it, and only while it is open
  const fold = row(page, '@pipelines:tix').locator(':scope > .l1 .fold');
  const sub = await fold.getAttribute('aria-controls');
  expect(sub).toBeTruthy();
  await expect(row(page, '@pipelines:tix').locator(':scope > ul.pn-sub')).toHaveAttribute('id', sub!);
  await fold.click();
  await expect(fold).not.toHaveAttribute('aria-controls');
  await fold.click();
  // an item sits at depth 1, its external id at 2
  await expect(row(page, '@pipelines:tix/t1')).toHaveAttribute('data-depth', '1');
  await expect(row(page, `${src.name}:RUN-1`)).toHaveAttribute('data-depth', '2');
  // dragging an item row does not drag its pipeline (no manual order appears); dragging the group row does
  const reset = jobsBlock(page).getByRole('button', { name: 'Reset order' });
  await row(page, '@pipelines:tix/t1').locator(':scope > .l1 .lab').dragTo(row(page, '@pipelines:cnt').locator(':scope > .l1 .lab'));
  await expect(reset).toHaveCount(0);
  await row(page, '@pipelines:tix').locator(':scope > .l1 .lab').dragTo(row(page, '@pipelines:cnt').locator(':scope > .l1 .lab'));
  await expect(reset).toHaveCount(1);
  // narrow wide-layout: the agent button of an item stays inside its detail cell
  await page.evaluate(() => { document.documentElement.style.setProperty('--panel-w', '800px'); document.documentElement.style.setProperty('--col-name', '330px'); }); // a narrow detail column
  const cell = row(page, '@pipelines:tix/t1').locator(':scope > .l2 .det'), btn = cell.locator('.agent');
  await expect(btn).toBeVisible();
  const [c, b] = [await cell.boundingBox(), await btn.boundingBox()];
  expect(b!.x + b!.width).toBeLessThanOrEqual(c!.x + c!.width + 1);
});

test('an ended pipeline: its items show as stopped without agent button, and only the last five ended pipelines stay in the panel, their fold marks with them', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('pipeend'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click(); // a fold mark for the pipeline that will go
  await call('pipeline_stop', { pid: 'tix' });
  const tog = jobsBlock(page).locator('.pn-tog');
  await expect(tog).toHaveAttribute('aria-expanded', 'false'); // nothing runs any more: the panel closes itself
  await tog.click();
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click();
  await expect(row(page, '@pipelines:tix')).toHaveClass(/st-stopped/);
  await expect(subRows(page, '@pipelines:tix')).toHaveCount(4);
  await expect(subRows(page, '@pipelines:tix').first()).toHaveClass(/st-stopped/);
  await expect(row(page, '@pipelines:tix').locator('.agent')).toHaveCount(0);
  await expect(jobsBlock(page).locator('li.jr.st-running, li.jr.st-waiting')).toHaveCount(0);
  await row(page, '@pipelines:tix').locator(':scope > .l1 .fold').click(); // folded again, and stays so
  const folds = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}').jobs?.fold ?? [], `jarvis.panels.${ws}`);
  expect(await folds()).toEqual(['@pipelines:tix']);
  for (let i = 0; i < 5; i++) {
    await call('pipeline_start', { spec: specFile('tix', TIX) });
    await call('pipeline_stop', { pid: `tix-${i + 2}` });
  }
  const groups = jobsBlock(page).locator('ul.pn-list > li.jr');
  await expect(groups).toHaveCount(5);
  await expect(row(page, '@pipelines:tix')).toHaveCount(0); // the first one made room
  await expect(row(page, '@pipelines:tix-6')).toHaveCount(1);
  await expect.poll(folds).toEqual([]);
});
