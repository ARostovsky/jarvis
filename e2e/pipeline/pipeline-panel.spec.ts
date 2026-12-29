import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, panelsOf, jobRows, jobsBlock, jobsWorkspace, watchRunners, archivePolling, showAllColumns, type Page } from '../helpers.ts';
import { specFile, caller, agentOf, block, line, TIX } from './panel-support.ts';

// Every pipeline is a panel of its own beside Jobs: a header summary, one line per item in flight (escalated first), the finished ones folded into one line. A run an item waits on is shown in the item's line, never as a job.
const colsState = (page: Page, ws: string, id: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.cols.${ws}.${id}`);
const chips = (page: Page, pid: string) => block(page, pid).locator('.pn-sum .chip');

const counter = (source: string) => `pipeline: cnt
version: 2
source: {kind: counter, title: "Build {{n}}"}
goal: {done: 4}
pool: 2
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started {{item.id}}
    on: {verified: wait, failed: escalate}
  wait:
    kind: watch
    status_source: ${source}
    max_attempts: 3
    on: {verified: done, failed: go}
`;

test.afterEach(({ page }) => archivePolling(page));

test('a pipeline panel: its own section with a summary, one line per item, the escalated one first with what it needs, finished ones folded into one line; no Jobs panel and no tab', async ({ page }) => {
  await showAllColumns(page);
  const name = uniq('pipepanel'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  const b = block(page, 'tix');
  await expect(b).toBeVisible();
  await expect(b.locator('.pn-title')).toHaveText('tix'); // the panel title is the pipeline id, no prefix
  await expect(chips(page, 'tix')).toHaveText(['4 running', '4 total']); // every chip renders while the row has room (fitSum folds by width, never by count); the title holds the full text
  await expect(b.locator('li.pi')).toHaveCount(4);
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't1', verdict: 'verified', agent: agentOf(ws, 't1') })).toContain('t1 a -> done');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') })).toContain('ESCALATE');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') })).toContain('t3 a -> a');

  await expect(chips(page, 'tix')).toHaveText(['1 needs you', '2 running', '1 done', '4 total']); // needs you first, whatever the rest
  // in flight and escalated items only, the escalated one first, no group row
  await expect(b.locator('li.pi')).toHaveCount(3);
  await expect(b.locator('li.pi').evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.item))).resolves.toEqual(['t2', 't3', 't4']);
  const t2 = line(page, 'tix', 't2');
  await expect(t2).toHaveAttribute('data-state', 'escalated');
  await expect(t2).toHaveClass(/\bjr\b.*st-waiting/); // a Jobs row with the amber bar of a waiting job
  await expect(t2.locator('.pwhy')).toHaveText('step a verdict failed: no transition'); // the reason rides the Title cell's one line after the title
  await expect(t2.locator('.pst')).toHaveText('a'); // the Step cell keeps the step name, never the words "needs you"
  // the id sits mid-title (no link, no ticket field): the ticket cell stays empty, the title is the row's main text at full strength
  const t4 = line(page, 'tix', 't4');
  await expect(t4.locator('.ptk')).toHaveText('');
  await expect(t4.locator('.pt')).toHaveText('Update docs for t4');
  await expect(t4.locator('.pst')).toHaveText('a');
  await expect(t4.locator('.prt')).toHaveCount(0); // the first attempt is not named
  await expect(t4.locator('.pa')).toHaveText(agentOf(ws, 't4')); // the id only, no label
  await expect(line(page, 'tix', 't3').locator('.prt')).toHaveText('retry 2/2'); // a retry has its own cell
  await expect(line(page, 'tix', 't3').locator('.pst')).toHaveText('a');
  // the narrow panel keeps the agent button of a rich row (retry badge, agent name) on screen: its floor
  // stops the one flex line squeezing the cell to zero width
  await expect(line(page, 'tix', 't3').locator('.pa')).toBeVisible();
  // the panel is one line per item, the item and its status on the same row, narrow or wide
  const box = async (sel: string) => (await t4.locator(sel).boundingBox())!;
  const spread = async () => { const bs = [await box('.pt'), await box('.pst')]; return Math.max(...bs.map((x) => x.y)) - Math.min(...bs.map((x) => x.y)); };
  expect(await spread()).toBeLessThan(8);
  // a wide panel keeps the same one line
  await page.setViewportSize({ width: 1800, height: 900 });
  // The app clamps the panel to the window on every resize event and resets --panel-w: set it only after that event has run (it fires before the next frame).
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1800);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(0))));
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1400px'));
  await expect.poll(spread).toBeLessThan(8);
  // the status column is resized like the Jobs columns: drag its right edge, kept per panel, double-click fits it to its content
  const status = () => b.locator('li.pi .pst').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  await expect(b.locator('.pn-cr:visible')).toHaveCount(7); // a handle on every column, also those without cells
  const edge = b.locator('.pn-cr').nth(1);
  await expect(edge).toBeVisible();
  const auto = await status(), g = (await edge.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + 60, g.y + g.height / 2, { steps: 5 }); await page.mouse.up();
  expect(Math.abs((await status()) - (auto + 60))).toBeLessThanOrEqual(1);
  expect((await colsState(page, ws, 'pipeline:tix')).status).toBe(auto + 60);
  await edge.dblclick();
  // the default track of this column is content-sized, so the fit lands back on the content: the dragged 60px are gone, the stored width is the rendered one
  const fitted = await status();
  expect(Math.abs(fitted - auto)).toBeLessThanOrEqual(2);
  expect((await colsState(page, ws, 'pipeline:tix')).status).toBe(fitted);
  // finished ones: no fold and no row, the zone holds the in-flight items only (the detail lives in the Pipelines dialog)
  await expect(b.locator('button.pd')).toHaveCount(0);
  await expect(b.locator('li.pi[data-item="t1"]')).toHaveCount(0);
  await expect(b.locator('.pn-q')).toHaveCount(0); // no queue line either
  // pipelines are not in the Jobs panel
  await expect(jobsBlock(page)).toHaveCount(0);
  expect(await jobRows(page, ws)).toEqual([]);
  // the panel snapshot of the server, with the tab badge
  const p = (await panelsOf(page, ws)).find((x) => x.panelId === 'pipeline:tix')!;
  expect(p).toMatchObject({ kind: 'pipeline', title: 'tix', badge: { text: '◐1', level: 'warn' } });
  expect(p.data.items.map((i: any) => i.id)).toEqual(['t2', 't3', 't4']);
  // the section folds like Jobs and Open items: the whole head title is the fold toggle, the Pipelines button opens the dialog
  await block(page, 'tix').locator('.pn-tog').click();
  await expect(block(page, 'tix').locator('.pn-tog')).toHaveAttribute('aria-expanded', 'false');
  await block(page, 'tix').locator('.pn-tog').click();
  await expect(block(page, 'tix').locator('.pn-tog')).toHaveAttribute('aria-expanded', 'true');
  // the agent link opens that agent (the chat header shows the name; the id is only in its tooltip)
  await line(page, 'tix', 't4').locator('.pa').click();
  const t4name = events(ws).find((e: any) => e.type === 'spawned' && e.agent.id === agentOf(ws, 't4'))!.agent.name;
  await expect(page.locator('#ptitle')).toContainText(new RegExp(t4name, 'i'));
  expect(await page.locator('#ptitle').getAttribute('title')).toContain(agentOf(ws, 't4'));
});

// The collapse pin: the narrow row is one flex line, the check cells keep their label floors (the inline
// --ckmin widths), the retry badge, the ticket and the status are fixed, so the line's whole deficit
// landed on the only cell that could still shrink (.pwho, min-width 0) and the agent button vanished
// while its item kept running. The cell keeps a floor, the clip chain's ellipsis cuts the name.
test('a rich narrow row keeps its agent cell: three check floors and a retry badge never squeeze the Agent / run cell to zero width', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const call = caller(page, ws);
  src.set('c1', { state: 'running', fields: { ready: '3/3', zone: 'eu-central-1', wave: 'blue-green' } });
  const yaml = `pipeline: rich
version: 2
source: {kind: list, items: [{id: c1, title: Roll out the new payment service to production}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: integration-specialist, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
checks:
  deploy:
    source: ${src.name}
    id: "{{item.id}}"
    columns:
      - {key: ready, label: Replicas, field: fields.ready}
      - {key: zone, label: Availability zone, field: fields.zone}
      - {key: wave, label: Rollout wave, field: fields.wave}
`;
  expect(await call('pipeline_start', { spec: specFile('rich', yaml) })).toContain('started rich');
  const row = line(page, 'rich', 'c1');
  await expect(row.locator('[data-ck="c-deploy-ready"]')).toHaveText('3/3');
  await expect(row.locator('[data-ck="c-deploy-zone"]')).toHaveText('eu-central-1');
  await expect(row.locator('[data-ck="c-deploy-wave"]')).toHaveText('blue-green');
  // the second attempt of the same step: the retry badge joins the row, the agent cell is still there
  await call('pipeline_advance', { pipeline: 'rich', item: 'c1', verdict: 'partial', agent: agentOf(ws, 'c1') });
  await expect(row.locator('.prt')).toHaveText('retry 2/2');
  // the one narrow flex line and the wide grid agree: the rich row keeps its agent cell on a
  // floor, the clip chain cuts the long name, the deficit never squeezes the cell to zero width
  await expect.poll(async () => row.locator('.pwho').evaluate((e) => Math.round(e.getBoundingClientRect().width)).catch(() => -1), { message: 'the agent cell keeps a floor', timeout: 10_000 }).toBeGreaterThanOrEqual(30);
  await expect(row.locator('.pa')).toBeVisible();
});

test('a watch step: the run is in the item line, not a row; the Jobs panel counts the plain job only', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1800, height: 1000 }); // the wide grid layout
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('cnt', counter(src.name)) })).toContain('started cnt');
  const RID = 'run-k1-ab-12345-20261209-111905-8f03';
  src.set(RID, { state: 'running', label: 'ab-12345 x Model 1', link: 'https://runs.test/r/8f03', step: 'generate_examples', detail: 'job 7 of 12', progress: { done: 0, total: 8 }, startedAt: new Date(Date.now() - 180_000).toISOString() });
  expect(await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: RID, agent: agentOf(ws, 'cnt-1') })).toContain('cnt-1 go -> wait');
  src.set('plain-1', { state: 'running', label: 'Nightly build' });
  await watchRunners(page, ws, src.name, ['plain-1']);

  const item = line(page, 'cnt', 'cnt-1');
  const slot = item.locator('.pst');
  // separate cells as in a job row: status (plain text, no link), steps, time, run id; the bar has the colour of the run's state
  await expect(slot).toHaveText(src.name);
  await expect(slot.locator('a')).toHaveCount(0);
  await expect(item).toHaveClass(/st-running/);
  await expect(item.locator('.prog')).toHaveText(''); // no text in the cell
  await expect(item.locator('.prog .bar')).toHaveAttribute('title', '0 of 8 Running');
  await expect(item.locator('.prog .bar i')).toHaveCount(1);
  await expect(item.locator('.dur')).toHaveText(/^running [34]m$/);
  // the duration is the last column; one measurement inside the page (the time is redrawn every second, so a box read in two steps can find it briefly absent), retried until the cell is there
  await expect.poll(() => item.evaluate((li) => { const d = li.querySelector('.dur')?.getBoundingClientRect(); if (!d) return null; return Math.round(Math.max(...[...li.querySelectorAll('.l1 > *, .l2 > *')].map((e) => e.getBoundingClientRect().right)) - d.right); })).toBeLessThanOrEqual(1);
  expect(await page.evaluate('[fmtRunning(42000), fmtRunning(0), fmtRunning(185000)]')).toEqual(['running 42s', 'running 0s', 'running 3m']); // seconds only under a minute
  expect(await page.evaluate('[fmtAge(120000), fmtAge(3 * 3600000)]')).toEqual(['2 min', '3 h']);
  await expect(item.locator('.prt')).toHaveCount(0); // the first attempt is not named
  await expect(item.locator('.pwho a')).toHaveText(RID); // the whole id, not cut
  await expect(item.locator('.pwho a')).toHaveAttribute('href', 'https://runs.test/r/8f03');
  await expect(item.locator('.pwho .plab')).toHaveText('ab-12345 x Model 1'); // the source's own label, not the item title the watch passes
  await expect(slot).toHaveAttribute('title', `${src.name}: run ${RID} · generate_examples`); // run id and run step are in the tooltip
  // the other item has its agent in the same cell
  await expect(line(page, 'cnt', 'cnt-2').locator('.pa')).toHaveText(agentOf(ws, 'cnt-2'));
  // the run is no row anywhere: the Jobs panel has the plain job, no tab, and counts one running job
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  await expect(jobsBlock(page).getByRole('tab')).toHaveCount(0);
  await expect(jobsBlock(page).locator('.pn-sum')).toHaveText('1 running');
  await expect(chips(page, 'cnt')).toHaveText(['2 running', 'goal 4']); // the goal renders too; a counter source has no total
  expect(await panelsOf(page, ws).then((ps) => ps.find((p) => p.panelId === 'jobs')!.badge)).toMatchObject({ text: '▶1' });
  expect(await panelsOf(page, ws).then((ps) => ps.find((p) => p.panelId === 'pipeline:cnt')!.badge)).toMatchObject({ text: '▶2' });
  // the watched run is the pipeline own row: the jobs panel keeps no row for it, not even in its payload
  expect((await jobRows(page, ws)).find((r) => r.source === src.name && r.id === RID)).toBeUndefined();
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['plain-1']);
  // a paused pipeline dims the progress bars of its in-progress items (P16)
  await call('pipeline_stop', { pid: 'cnt', pause: true });
  await expect(item.locator('.prog .bar i')).toHaveCSS('background-color', 'rgb(147, 169, 185)');
  await expect(item.locator('.prog .bar i')).toHaveCSS('opacity', '0.6');
  await call('pipeline_start', { pid: 'cnt', resume: true });
  await expect(item.locator('.prog .bar i')).toHaveCSS('background-color', 'rgb(79, 216, 255)');
  // a failed run shows in its item line
  src.set(RID, { state: 'failed', error: 'tests failed', step: 'generate_examples' });
  await expect(slot).toHaveText('Run failed');
  await expect(item.locator('.err')).toHaveText('tests failed');
  await expect(item).toHaveClass(/st-failed/);
  await expect(jobsBlock(page).locator('.pn-sum')).toHaveText('1 running'); // a watched run is no job of this panel
  // one line per run: the error rides the Title cell's single line (the full text in the title), the row keeps the one-row tier
  await expect(item.locator('.pt .err')).toBeVisible();
  expect(await item.locator('.pt').getAttribute('title')).toContain('tests failed');
  const phs = await block(page, 'cnt').locator('li.pi').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
  expect(Math.max(...phs)).toBeLessThan(34);
  expect(Math.max(...phs) - Math.min(...phs)).toBeLessThanOrEqual(3);
  // the Pipelines dialog shows the same error in its item row, one line there too
  await block(page, 'cnt').getByRole('button', { name: 'Open the Pipelines dialog' }).click();
  const drow = page.locator('#pipelinesDlg .pl-trow[data-item="cnt-1"]');
  await expect(drow.locator('.pl-terr')).toHaveText('tests failed');
  await expect(drow.locator('.pl-ttitle')).toHaveAttribute('title', /tests failed/);
  const dhs = await page.locator('#pipelinesDlg .pl-scroll .pl-trow').evaluateAll((rs) => rs.map((r) => Math.round(r.getBoundingClientRect().height)));
  expect(Math.max(...dhs) - Math.min(...dhs)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pipelinesDlg')).toBeHidden();
});

test('the run label beside the run id: shown from the source, hidden when empty or equal to the item title or the watch label; a short run ticks every second', async ({ page }) => {
  test.setTimeout(90_000);
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  const spec = `pipeline: lab
version: 2
source: {kind: list, items: [{id: T-1, title: "T-1: Fix it", link: "https://tracker.test/T-1"}, {id: T-2, title: Second}, {id: T-3, title: Third}, {id: T-4, title: Fourth}, {id: PROJ-12, title: "PROJ-12: Fix it", link: "https://tracker.test/PROJ-12"}]}
goal: {done: 5}
pool: 5
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: w, partial: a, failed: escalate}
  w:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: a}
`;
  expect(await call('pipeline_start', { spec: specFile('lab', spec) })).toContain('started lab');
  const runs: Record<string, object> = { 'T-1': { label: 'T-1: Fix it' }, 'T-2': {}, 'T-3': { label: 'Third' }, 'T-4': { label: 'Sun run' }, 'PROJ-12': { label: 'Fix it' } }; // T-1: the label equals the whole raw title // T-3: the label equals the title // PROJ-12: the label differs from the raw title, so it shows // the watch label of an item is its whole title
  for (const [id, extra] of Object.entries(runs)) {
    src.set(`run-${id}`, { state: 'running', startedAt: new Date().toISOString(), ...extra });
    await call('pipeline_advance', { pipeline: 'lab', item: id, verdict: 'verified', ref: `run-${id}`, agent: agentOf(ws, id) });
  }
  await expect(line(page, 'lab', 'T-4').locator('.plab')).toHaveText('Sun run');
  await expect(line(page, 'lab', 'T-1').locator('.pt')).toHaveText('T-1: Fix it'); // the title renders raw; its ticket-shaped id stays in the title, the ticket column holds only the link rule
  await expect(line(page, 'lab', 'PROJ-12').locator('.pt')).toHaveText('PROJ-12: Fix it'); // the link rule carries the id into the ticket column, the Title cell still shows the whole title
  await expect(line(page, 'lab', 'PROJ-12').locator('.plab')).toHaveText('Fix it'); // the title shows raw ("PROJ-12: Fix it"), so the label is news
  for (const id of ['T-1', 'T-2', 'T-3']) await expect(line(page, 'lab', id).locator('.pwho')).toContainText(`run-${id}`), await expect(line(page, 'lab', id).locator('.plab')).toHaveCount(0);
  // a run of a few seconds shows its seconds and they move without waiting for the 30 s tick
  const dur = line(page, 'lab', 'T-4').locator('.dur');
  await expect(dur).toHaveText(/^running \d+s$/);
  const first = await dur.textContent();
  await expect.poll(() => dur.textContent(), { timeout: 4000 }).not.toBe(first);
});

test('the status column dragged wider, the mouse on its resize line: the progress bar of a watched run keeps clear of the line', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('cnt', counter(src.name).replace('on: {verified: wait, failed: escalate}', 'on: {verified: wait, partial: go, failed: escalate}')) });
  src.set('r1', { state: 'running', step: 'generate_examples', progress: { done: 0, total: 8 }, startedAt: new Date(Date.now() - 180_000).toISOString() });
  await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-1', verdict: 'verified', ref: 'r1', agent: agentOf(ws, 'cnt-1') });
  await call('pipeline_advance', { pipeline: 'cnt', item: 'cnt-2', verdict: 'partial', agent: agentOf(ws, 'cnt-2') });
  await expect(line(page, 'cnt', 'cnt-2').locator('.prt')).toHaveText('retry 2/2');
  await expect(line(page, 'cnt', 'cnt-1').locator('.prog .bar')).toHaveAttribute('title', '0 of 8 Running');
  const edge = block(page, 'cnt').locator('.pn-cr').nth(1);
  await expect.poll(async () => { await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1400px')); return edge.isVisible(); }).toBe(true); // a late resize may reset the width: set it on every try
  const g = (await edge.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + 32);
  await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + 120, g.y + 32, { steps: 5 }); await page.mouse.up();
  const after = (await edge.boundingBox())!, bar = (await line(page, 'cnt', 'cnt-1').locator('.prog').boundingBox())!;
  expect(bar.x - (after.x + after.width / 2)).toBeGreaterThanOrEqual(8);
});

test('a pipeline without items says it is idle, and a workspace without pipelines shows the Jobs panel exactly as before', async ({ page }) => {
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  src.set('only', { state: 'running' });
  await watchRunners(page, ws, src.name, ['only']);
  expect((await panelsOf(page, ws)).filter((p) => p.kind === 'pipeline')).toEqual([]);
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['only']);
  const spec = `pipeline: lazy\nversion: 2\nsource: {kind: agent, prompt: find one}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: w, role: coder}\n    workdir: none\n    prompt: say hi\n    on: {verified: done}\n`;
  expect(await call('pipeline_start', { spec: specFile('lazy', spec) })).toContain('started lazy');
  await expect(block(page, 'lazy').locator('.pn-empty')).toHaveText('No items yet. Pipeline is idle.');
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  expect((await panelsOf(page, ws)).find((p) => p.panelId === 'jobs')!.badge).toMatchObject({ text: '▶1' });
});

test('finished items are counted as done and skipped, in the header, with the total of the list', async ({ page }) => {
  const name = uniq('pipeskip'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  const adv = (item: string, a: object) => call('pipeline_advance', { pipeline: 'tix', item, agent: agentOf(ws, item), ...a });
  await adv('t1', { verdict: 'verified' });
  await adv('t2', { verdict: 'failed' });
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', resolve: 'skip' });
  await expect(chips(page, 'tix')).toHaveText(['2 running', '1 done', '1 skipped', '4 total']);
  await expect(block(page, 'tix').locator('button.pd')).toHaveCount(0); // the finished items live in the Pipelines dialog, not the panel zone
});

// The fold is width-driven: at real proportions (running and queued beside the totals) every chip renders in a row with room, and no "+"-prefixed chip exists; skipped and paused join them, still unfolded.
test('the header summary folds by width only: running, queued, done, paused, skipped, total and goal all render while the row has room, with no "+" chip', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1800, height: 900 });
  const name = uniq('pipefit'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const spec = `pipeline: big
version: 2
source: {kind: list, items: [{id: b1, title: One}, {id: b2, title: Two}, {id: b3, title: Three}, {id: b4, title: Four}, {id: b5, title: Five}, {id: b6, title: Six}]}
goal: {done: 4}
pool: 3
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
  await call('pipeline_start', { spec: specFile('big', spec) });
  await expect.poll(async () => { await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '900px')); return block(page, 'big').isVisible(); }).toBe(true); // a late resize may reset the width: set it on every try
  await expect(chips(page, 'big')).toHaveText(['3 running', '1 queued', '6 total', 'goal 4']); // the proportions of the report: running and queued beside the totals, nothing folds
  await expect(chips(page, 'big').filter({ hasText: /^\+/ })).toHaveCount(0); // no "+"-prefixed chip while everything fits
  await call('pipeline_advance', { pipeline: 'big', item: 'b1', verdict: 'verified', agent: agentOf(ws, 'b1') });
  await call('pipeline_advance', { pipeline: 'big', item: 'b2', verdict: 'failed', agent: agentOf(ws, 'b2') });
  await expect(chips(page, 'big')).toHaveText(['1 needs you', '2 running', '1 queued', '1 done', '6 total', 'goal 4']); // needs you first, the escalated item holds its slot: b5 waits
  await call('pipeline_advance', { pipeline: 'big', item: 'b2', resolve: 'skip' });
  await expect(chips(page, 'big')).toHaveText(['3 running', '1 done', '1 skipped', '6 total', 'goal 4']);
  await call('pipeline_stop', { pid: 'big', pause: true });
  await expect(chips(page, 'big')).toHaveText(['3 running', '1 done', 'paused', '1 skipped', '6 total', 'goal 4']); // paused slots in after the counts, still unfolded
  await expect(chips(page, 'big').filter({ hasText: /^\+/ })).toHaveCount(0);
});

test('several pipelines are several sections, folded until opened', async ({ page }) => {
  const name = uniq('pipemany'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await expect(block(page, 'tix').locator('.pn-tog')).toHaveAttribute('aria-expanded', 'true'); // one pipeline: open
  await call('pipeline_start', { spec: specFile('tix', TIX) }); // the same name again starts tix-2
  await expect(block(page, 'tix-2')).toBeVisible();
  for (const pid of ['tix', 'tix-2']) await expect(block(page, pid).locator('.pn-tog')).toHaveAttribute('aria-expanded', 'false');
  await expect(chips(page, 'tix-2')).toHaveText(['4 running', '4 total']);
  await block(page, 'tix-2').locator('.pn-tog').click();
  await expect(block(page, 'tix-2').locator('li.pi')).toHaveCount(4);
});

test('an ended pipeline: its items show as stopped without agent, it folds itself, and only the last five ended pipelines keep a panel', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('pipeend'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await call('pipeline_stop', { pid: 'tix' });
  const tog = block(page, 'tix').locator('.pn-tog');
  await expect(tog).toHaveAttribute('aria-expanded', 'false'); // nothing runs any more
  await expect(chips(page, 'tix')).toHaveText(['stopped', '4 total']);
  await tog.click();
  await expect(block(page, 'tix').locator('li.pi')).toHaveCount(4);
  await expect(block(page, 'tix').locator('li.pi.st-stopped')).toHaveCount(4);
  await expect(block(page, 'tix').locator('.pa')).toHaveCount(0);
  for (let i = 0; i < 5; i++) {
    await call('pipeline_start', { spec: specFile('tix', TIX) });
    await call('pipeline_stop', { pid: `tix-${i + 2}` });
  }
  await expect(page.locator('#panels section.pn[data-kind="pipeline"]')).toHaveCount(5);
  await expect(block(page, 'tix')).toHaveCount(0); // the first one made room
  await expect(block(page, 'tix-6')).toHaveCount(1);
});

test('every column has a handle on its right edge, also an empty one; widths are per panel, survive a reload and bad storage is ignored', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['n1', 'n2']) p.set(id, { state: 'running', step: 'collect_coverage', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['n1', 'n2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await expect(J.locator('li.jr')).toHaveCount(2);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(J.locator('.pn-cr:visible')).toHaveCount(8); // one per movable column: the pinned cross and columns button have none
  await expect(P.locator('.pn-cr:visible')).toHaveCount(7);
  // a handle sits on the right edge of its column (the first cell of the column)
  const atEdge = async (blk: ReturnType<typeof block>, handle: number, cell: string) => {
    const h = (await blk.locator('.pn-cr').nth(handle).boundingBox())!, c = (await blk.locator(cell).first().boundingBox())!;
    expect(Math.abs(h.x + h.width / 2 - (c.x + c.width)), cell).toBeLessThanOrEqual(1);
  };
  await atEdge(J, 0, '.jr .lab'); await atEdge(J, 3, '.jr .step');
  await atEdge(P, 0, '.pi .ptk'); await atEdge(P, 1, '.pi .pst'); await atEdge(P, 4, '.pi .pwho');
  const drag = async (blk: ReturnType<typeof block>, handle: number, dx: number) => {
    const g = (await blk.locator('.pn-cr').nth(handle).boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + 32);
    await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + dx, g.y + 32, { steps: 5 }); await page.mouse.up();
  };
  // the Runner column sizes to its cells by default: read its rendered track, the drag adds to that
  const rs = await J.locator('.pn-list').evaluate((l) => Math.round(parseFloat(getComputedStyle(l).gridTemplateColumns.split(' ')[1])));
  await drag(J, 1, 70);
  await drag(P, 0, -20);
  const jobs = await colsState(page, p.ws, 'jobs'), pipe = await colsState(page, p.ws, 'pipeline:tix');
  expect(jobs.runnerSource).toBe(rs + 70); // the rendered auto width plus the 70 px drag
  expect(Object.keys(jobs)).toEqual(['runnerSource']);
  expect(Object.keys(pipe)).toEqual(['ticket']); // each panel keeps its own widths
  // a drag past the visible room keeps the width: the columns are fixed and the zone scrolls sideways (C4)
  await drag(J, 3, 3000);
  // the rendered width catches up with the stored one only after the next re-render: poll both reads together
  await expect.poll(async () => {
    const shown = await J.locator('.jr .step').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const wide = (await colsState(page, p.ws, 'jobs')).step;
    return wide > 1000 && Math.abs(wide - shown) <= 1;
  }, { message: 'the stored width is the rendered one' }).toBe(true);
  await J.locator('.pn-cr').nth(3).dblclick(); // autofit: the step column leaves the huge drag and hugs its cells
  // the ticket column dragged far past the room: the zone scrolls, the stored width is the rendered one
  await drag(P, 0, 3000);
  await expect.poll(async () => {
    const [sw, cw] = await P.locator('.pn-body').evaluate((e) => [e.scrollWidth, e.clientWidth]);
    return sw > cw;
  }, { message: 'the zone scrolls sideways instead of squeezing' }).toBe(true);
  // the first track: the panel re-renders on every pipeline update and briefly detaches the list, and a
  // one-shot computed-style read then sees NaN instead of the width (the width itself never changes)
  let tk = await P.locator('ul.pi-list').evaluate((e) => Math.round(parseFloat(getComputedStyle(e).gridTemplateColumns)));
  for (let i = 0; Number.isNaN(tk) && i < 20; i++) tk = await P.locator('ul.pi-list').evaluate((e) => Math.round(parseFloat(getComputedStyle(e).gridTemplateColumns)));
  expect(Math.abs((await colsState(page, p.ws, 'pipeline:tix')).ticket - (tk - 13))).toBeLessThanOrEqual(1); // the first track also holds the row's 13px left padding
  await expect(P.locator('.pn-cr').nth(0)).toHaveAttribute('aria-valuenow', String(tk - 13));
  await P.locator('.pn-cr').nth(0).dblclick(); // autofit: the ticket column leaves the huge drag and hugs its cells
  // the keyboard resizes too, Shift steps wider
  await J.locator('.pn-cr').nth(3).focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Shift+ArrowRight');
  const step = (await colsState(page, p.ws, 'jobs')).step;
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  expect(await colsState(page, p.ws, 'jobs')).toEqual({ runnerSource: rs + 70, step });
  expect(await J.locator('.jr .runner-source').count()).toBe(2); // the Runner column exists in every row
  // the popover's Reset removes every stored width of the panel, the entry goes away (a double-click now fits a column instead)
  await J.locator('.ch .cb').click();
  await page.locator('.cpop .rs').click();
  expect(await page.evaluate((k) => localStorage.getItem(k), `jarvis.cols.${p.ws}.jobs`)).toBeNull();
  // junk in storage is ignored
  await page.evaluate((ws) => { localStorage.setItem(`jarvis.cols.${ws}.jobs`, '[1,'); localStorage.setItem(`jarvis.cols.${ws}.pipeline:tix`, '{"ticket":"x","status":-5,"retry":null}'); }, p.ws);
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await expect(P.locator('li.pi')).toHaveCount(4);
  await expect(J.locator('.pn-cr:visible')).toHaveCount(8); // one per movable column: the pinned cross and columns button have none
});

// Column order: the header row of a grid panel (Jobs and Pipelines share the code) lets a column be dragged by its label.
const orderState = (page: Page, ws: string, id: string) => page.evaluate((k) => localStorage.getItem(k), `jarvis.colorder.${ws}.${id}`);
const labels = (blk: ReturnType<typeof block>) => blk.locator('.ch > .chc').allTextContents();
// A cell class per column; the keys of the order are read off the x positions of the first row's cells.
const cellOrder = (blk: ReturnType<typeof block>, row: string, cells: Record<string, string>) => blk.locator(row).first().evaluate((r, m) => Object.entries(m).map(([k, sel]) => [k, (r.querySelector(sel as string) as HTMLElement | null)?.getBoundingClientRect().x ?? NaN] as const).filter(([, x]) => !Number.isNaN(x)).sort((a, b) => a[1] - b[1]).map(([k]) => k), cells);
const widen = async (page: Page) => {
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
};
// Drags a header label with the mouse until it sits over the left or right half of another label.
const dragCol = async (page: Page, blk: ReturnType<typeof block>, from: string, to: string, side: 'left' | 'right' = 'left') => {
  for (let tries = 0; ; tries++) { // a poll redraws the panel: when the press lands on a label that was just replaced, release and press again
    await expect(blk.locator(`.chc[data-col="${to}"]`)).toBeVisible();
    const [a, b] = await blk.evaluate((el, [f, t]) => [f, t].map((k) => { const r = el.querySelector(`.chc[data-col="${k}"]`)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }), [from, to]); // both boxes in one go
    await page.mouse.move(a.x + 12, a.y + a.height / 2);
    await page.mouse.down(); await page.mouse.move(b.x + (side === 'left' ? 12 : b.width - 12), a.y + a.height / 2, { steps: 8 });
    if (await blk.locator('.pn-cd').waitFor({ timeout: 1500 }).then(() => true, () => false)) break;
    await page.mouse.up();
    if (tries > 3) throw new Error('the drag never started');
  }
  return async () => { await page.mouse.up(); };
};
const JOB_CELLS = { name: '.lab', step: '.step', det: '.det', prog: '.prog' };
const PIPE_CELLS = { ticket: '.ptk', status: '.pst', retry: '.prt', prog: '.prog', who: '.pwho', title: '.pt', dur: '.dur' };

test('dragging a header label moves the whole column in the Jobs panel: header and every row, a drop line shows while dragging, it survives a reload, resizing still works, Escape cancels, double-click restores', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['o1', 'o2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['o1', 'o2']);
  const J = jobsBlock(page);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await widen(page);
  await expect(J.locator('.ch > .chc').first()).toBeVisible();
  expect(await labels(J)).toEqual(['Job', 'Runner', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']); // the pinned cross column has no label
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['name', 'step', 'det', 'prog']);
  // Escape cancels a drag in progress
  let drop = await dragCol(page, J, 'step', 'name');
  await expect(J.locator('.pn-cd')).toBeVisible();
  await expect(J.locator('.chc.dragging')).toHaveText('Step');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(J.locator('.pn-cd')).toHaveCount(0);
  expect(await orderState(page, p.ws, 'jobs')).toBeNull();
  // drag Step before Job
  drop = await dragCol(page, J, 'step', 'name');
  await drop();
  await expect(J.locator('.pn-cd')).toHaveCount(0);
  expect((await labels(J))[0]).toBe('Step');
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['step', 'name', 'det', 'prog']);
  expect(JSON.parse((await orderState(page, p.ws, 'jobs'))!).slice(0, 3)).toEqual(['step', 'name', 'runnerSource']);
  // every row has the same x for the moved column, and the header label sits over the cells
  const xs = await J.locator('.jr .step').evaluateAll((l) => l.map((e) => Math.round(e.getBoundingClientRect().x)));
  expect(new Set(xs).size).toBe(1);
  // the wide Detail column (1fr) moved to the end still fills the room
  drop = await dragCol(page, J, 'det', 'prog', 'right'); await drop();
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['step', 'name', 'prog', 'det']);
  const det = await J.locator('.jr .det').first().evaluate((e) => e.getBoundingClientRect().width);
  expect(det).toBeGreaterThan(200);
  // reload keeps the order
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['step', 'name', 'prog', 'det']);
  // resizing still works on a moved column: the handle sits on the column's right edge and sets its width
  const hs = J.locator('.pn-cr:visible');
  await expect(hs).toHaveCount(8);
  const stepCell = (await J.locator('.jr .step').first().boundingBox())!, h0 = (await hs.and(page.locator('[data-col="step"]')).boundingBox())!;
  expect(Math.abs(h0.x + h0.width / 2 - (stepCell.x + stepCell.width))).toBeLessThanOrEqual(1); // the Step handle follows its column to the first track
  await page.mouse.move(h0.x + h0.width / 2, h0.y + 32);
  await page.mouse.down(); await page.mouse.move(h0.x + h0.width / 2 + 40, h0.y + 32, { steps: 5 }); await page.mouse.up();
  const set = await J.locator('.jr .step').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  expect(Math.abs(set - Math.round(stepCell.width + 40))).toBeLessThanOrEqual(1);
  expect(Object.keys(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), `jarvis.cols.${p.ws}.jobs`))).toEqual(['step']); // the width is stored under the column's name, not its place
  // a click (no drag) changes nothing; double-click restores the default order
  await J.locator('.chc[data-col="name"]').click();
  expect(JSON.parse((await orderState(page, p.ws, 'jobs'))!).slice(0, 2)).toEqual(['step', 'name']);
  await J.locator('.chc[data-col="name"]').dblclick();
  expect(await orderState(page, p.ws, 'jobs')).toBeNull();
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['name', 'step', 'det', 'prog']);
});

test('dragging a header label moves the whole column in a Pipelines panel, also in rows with an escalation line; Alt+Arrow moves by keyboard; a handle follows its column', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const call = caller(page, p.ws), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(p.ws, 't2') });
  await expect(line(page, 'tix', 't2').locator('.pwhy')).toBeVisible();
  await widen(page);
  await expect(P.locator('.ch > .chc').first()).toBeVisible();
  expect(await labels(P)).toEqual(['Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  // Agent to the front, Title before Status
  let drop = await dragCol(page, P, 'who', 'ticket'); await drop();
  expect(await labels(P)).toEqual(['Agent / run', 'Ticket', 'Step', 'Retry', 'Steps', 'Title', 'Time']);
  drop = await dragCol(page, P, 'title', 'status'); await drop();
  expect(await labels(P)).toEqual(['Agent / run', 'Ticket', 'Title', 'Step', 'Retry', 'Steps', 'Time']);
  const row = P.locator('li.pi[data-item="t3"]');
  expect(await cellOrder(P, 'li.pi[data-item="t3"]', PIPE_CELLS)).toEqual(['who', 'ticket', 'title', 'status', 'dur']); // t3 has no ticket: its row keeps the ticket cell under the header, empty; its live duration rides the row's right end like every running agent row
  await expect(row.locator('.ptk')).toHaveText(''); // the ticket column shows nothing readable
  await expect(row.locator('.pt')).toHaveClass('pt ptl'); // the ticketless title is the main text of the Title column, ptl only marks it
  // the reason stays on the Title cell's one line, whatever the order
  const t2row = line(page, 'tix', 't2'), edges = await t2row.evaluate((li) => { const pt = li.querySelector('.pt')!.getBoundingClientRect(), why = li.querySelector('.pwhy')!.getBoundingClientRect(); return [pt.left, pt.top, pt.right, why.left, why.top, why.right]; });
  expect(Math.abs(edges[4] - edges[1])).toBeLessThanOrEqual(1); // the reason text sits on the title's own line, never a wrapped second one
  expect(edges[3]).toBeGreaterThan(edges[0]); // after the title text, a middot away
  expect(edges[5]).toBeLessThanOrEqual(edges[2] + 1); // the cell's clip chain ends it with an ellipsis inside the cell
  // Title is the 1fr column wherever it is: it still takes the free room
  const title = await row.locator('.pt').evaluate((e) => e.getBoundingClientRect().width);
  expect(title).toBeGreaterThan(150);
  // same order in every row
  for (const id of ['t3', 't4']) expect(await cellOrder(P, `li.pi[data-item="${id}"]`, PIPE_CELLS)).toEqual(['who', 'ticket', 'title', 'status', 'dur']);
  await expect(P.locator('li.pi[data-item="t3"] .dur')).toHaveText(/^running \d+[sm]$/); // a running agent row carries its live duration, the way a watched run does
  expect(JSON.parse((await orderState(page, p.ws, 'pipeline:tix'))!).slice(0, 3)).toEqual(['who', 'ticket', 'title']);
  expect(await orderState(page, p.ws, 'jobs')).toBeNull(); // each panel keeps its own order
  // keyboard: Alt+ArrowRight moves Ticket one place right, focus stays on it
  await P.locator('.chc[data-col="ticket"]').focus();
  await page.keyboard.press('Alt+ArrowRight');
  expect((await labels(P)).slice(0, 3)).toEqual(['Agent / run', 'Title', 'Ticket']);
  await expect(P.locator('.chc[data-col="ticket"]')).toBeFocused();
  await page.reload(); await open(page, p.wsName);
  await expect(P.locator('li.pi')).toHaveCount(4);
  expect((await labels(P)).slice(0, 3)).toEqual(['Agent / run', 'Title', 'Ticket']);
  // a handle belongs to its column: the first track is the agent, its handle sits on the right edge of the agent cells
  await expect(P.locator('li.pi[data-item="t3"] .pwho')).toBeVisible();
  await expect(P.locator('.pn-cr[data-col="who"]')).toBeVisible();
  await expect.poll(async () => { // the handle is placed after the layout settles and a poll redraws the rows: measure until both agree
    const d = await P.locator('li.pi[data-item="t3"] .pwho').boundingBox(), hd = await P.locator('.pn-cr[data-col="who"]').boundingBox();
    return d && hd ? Math.round(Math.abs(hd.x + hd.width / 2 - (d.x + d.width))) : 99;
  }).toBeLessThanOrEqual(1);
  // double-click on a label restores the default order
  await P.locator('.chc[data-col="who"]').dblclick();
  expect(await labels(P)).toEqual(['Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  expect(await orderState(page, p.ws, 'pipeline:tix')).toBeNull();
});

test('a saved column order that is junk, has unknown or repeated names, or lacks new columns is read gracefully', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['e1', 'e2']) p.set(id, { state: 'running', step: 'collect_coverage', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['e1', 'e2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await widen(page);
  const set = async (jobs: string, pipe: string) => { await page.evaluate(([a, b, ws]) => { localStorage.setItem(`jarvis.colorder.${ws}.jobs`, a); localStorage.setItem(`jarvis.colorder.${ws}.pipeline:tix`, b); }, [jobs, pipe, p.ws]); await page.reload(); await open(page, p.wsName); await expect(P.locator('li.pi')).toHaveCount(4); await expect(J.locator('li.jr')).toHaveCount(2); };
  // unknown and repeated names and non-strings are ignored; columns the list lacks follow in default order; the pinned cross stays last
  await set('["bogus","dur","x",5,null,"dur","name"]', '["title","gone","title","ticket"]');
  expect(await labels(J)).toEqual(['Time', 'Job', 'Runner', 'Id', 'Step', 'Detail', 'Progress', 'Cost']);
  expect(await labels(P)).toEqual(['Title', 'Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Time']);
  // rows still fill their cells in that order
  expect(await cellOrder(P, 'li.pi[data-item="t3"]', PIPE_CELLS)).toEqual(['title', 'ticket', 'status', 'who', 'dur']); // t3 has no ticket: the cell stays in its place, empty; its live duration rides the row's right end
  // junk values read as the default order
  for (const junk of ['{"a":1}', '"str"', '[1,', '7']) {
    await set(junk, junk);
    expect(await labels(J)).toEqual(['Job', 'Runner', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']);
    expect(await labels(P)).toEqual(['Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  }
  // an order that equals the default is not stored after a move back
  await set('["step","name"]', '[]');
  expect((await labels(J)).slice(0, 2)).toEqual(['Step', 'Job']);
  const drop = await dragCol(page, J, 'step', 'det'); await drop(); // Step moves back right before Detail: back to the default order
  expect(await orderState(page, p.ws, 'jobs')).toBeNull();
});

test('the reason keeps its place in the Title cell also with the wide Title column first; the first place holds the row padding, not a column: widths keep their size and labels line up with the cells wherever a column sits; every label is in the tab order and Alt+Arrow swaps with the next visible column', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['q1', 'q2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['q1', 'q2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await caller(page, p.ws)('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(p.ws, 't2') });
  await widen(page);
  // Title (1fr) to the first place: the reason keeps its place on the Title cell's one line
  const drop = await dragCol(page, P, 'title', 'ticket'); await drop();
  expect((await labels(P))[0]).toBe('Title');
  const t2 = line(page, 'tix', 't2'), edges = await t2.evaluate((li) => { const pt = li.querySelector('.pt')!.getBoundingClientRect(), why = li.querySelector('.pwhy')!.getBoundingClientRect(); return [pt.left, pt.top, why.left, why.top]; });
  expect(edges[3]).toBeGreaterThanOrEqual(edges[1] - 1); // the reason stays inside the Title cell wherever the column sits (the shared left edge is covered by the drag test above)
  // header labels sit exactly over their cells, the first place included
  const over = async (blk: ReturnType<typeof block>, row: string, cells: Record<string, string>, off = 0) => {
    for (const [k, sel] of Object.entries(cells)) {
      if (!(await blk.locator(`${row} ${sel}`).count())) continue; // a column this row has no cell in
      const [l, c] = (await blk.evaluate((el, [k, row, sel]) => { const tx = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }; const c = el.querySelector(`${row} ${sel}`)!; return c.textContent || c.children.length ? [tx(el.querySelector(`.chc[data-col="${k}"]`)!), tx(c)] : null; }, [k, row, sel])) ?? []; // an empty cell has no text to compare
      if (l === undefined) continue;
      expect(Math.abs(l - c! - off), `${k}: the label text starts where the cell text does`).toBeLessThanOrEqual(1);
    }
  };
  // the pipeline's cells hug their text with 4px of side air (jobs keeps 10px), the header label keeps its 10px indent: a 6px shift
  await over(P, 'li.pi[data-item="t3"]', PIPE_CELLS, 6);
  // Jobs: Step first, Job in the middle
  await expect(J.locator('li.jr')).toHaveCount(2);
  const wName = () => J.locator('.jr .lab').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const edge = (await J.locator('.pn-cr[data-col="name"]').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 24);
  await page.mouse.down(); await page.mouse.move(edge.x + edge.width / 2 + 40, edge.y + 24, { steps: 5 }); await page.mouse.up();
  const w = await wName(), saved = (await colsState(page, p.ws, 'jobs')).name;
  let d = await dragCol(page, J, 'step', 'name'); await d();
  d = await dragCol(page, J, 'name', 'det'); await d(); // Job before Detail: Step, Source, Id, Job, Detail
  expect((await labels(J)).slice(0, 5)).toEqual(['Step', 'Runner', 'Id', 'Job', 'Detail']);
  expect(Math.abs((await wName()) - w)).toBeLessThanOrEqual(5); // its width did not jump when it left the first place (the 13px row padding moves with the first track)
  expect((await colsState(page, p.ws, 'jobs')).name).toBe(saved);
  await over(J, 'li.jr', JOB_CELLS);
  // a width saved for the first column is its own: the cell has exactly that width, also after a reload
  await J.locator('.pn-cr[data-col="step"]').focus();
  await page.keyboard.press('Shift+ArrowRight');
  const stepSaved = (await colsState(page, p.ws, 'jobs')).step;
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  expect(await J.locator('.jr .step').first().evaluate((e) => Math.round(e.getBoundingClientRect().width))).toBe(stepSaved);
  // the drag mark belongs to its own panel: Jobs and Pipelines both have a Progress column, a redraw mid-drag marks only Jobs'
  const prog = await dragCol(page, J, 'prog', 'name');
  await page.evaluate('for (const q of panelMap.values()) q.sig = ""; renderPanels();');
  await expect(J.locator('.chc.dragging')).toHaveText('Progress');
  await expect(P.locator('.chc.dragging')).toHaveCount(0);
  await page.keyboard.press('Escape'); await prog();
  const first = await J.locator('.jr .step').first().boundingBox(), rowJ = (await J.locator('li.jr').first().boundingBox())!;
  expect(first!.x - rowJ.x).toBeLessThanOrEqual(14); // the first place starts at the row's padding
  // every label is in the tab order: a fixed width keeps an empty column on screen too; Alt+Arrow swaps with the next visible one
  await expect(J.locator('.chc[data-col="runnerSource"]')).toHaveAttribute('tabindex', '0');
  await expect(J.locator('.chc[data-col="id"]')).toHaveAttribute('tabindex', '0');
  await expect(J.locator('.chc[data-col="step"]')).toHaveAttribute('tabindex', '0');
  await J.locator('.chc[data-col="step"]').focus();
  await page.keyboard.press('Alt+ArrowRight'); // Step swaps with Runner: it lands second
  expect((await labels(J)).slice(0, 5)).toEqual(['Runner', 'Step', 'Id', 'Job', 'Detail']);
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['step', 'name', 'det', 'prog']);
});

test('Escape before a drag has started is left to the page, after it started it only cancels the drag', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['k1', 'k2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchRunners(page, p.ws, p.name, ['k1', 'k2']);
  const J = jobsBlock(page);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await widen(page);
  const drop = await dragCol(page, J, 'step', 'name');
  await page.keyboard.press('Escape'); await drop();
  await expect(J).toBeVisible(); // the drag took the Escape
  expect(await orderState(page, p.ws, 'jobs')).toBeNull();
  const a = (await J.locator('.chc[data-col="step"]').boundingBox())!;
  await page.mouse.move(a.x + 12, a.y + a.height / 2); await page.mouse.down(); // pressed, not moved: no drag yet
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(J).toBeHidden(); // the page's own Escape left the agent
});

test('a new pipeline panel starts with its empty columns unchecked; a column the user toggles keeps that choice, the others stay as they were', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const name = uniq('pipedef'), ws = await createWs(page, name);
  await open(page, name);
  expect(await caller(page, ws)('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  const pg = (await page.locator('#pgrip').boundingBox())!; // widen the panel: the columns button is wide layout only
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  const b = block(page, 'tix'), heads = () => b.locator('.ch > .chc').allTextContents();
  await expect(b.locator('li.pi')).not.toHaveCount(0);
  await expect.poll(heads).toEqual(['Ticket', 'Step', 'Agent / run', 'Title', 'Time']); // Retry and Steps have no value in any item yet; Time carries the live duration of every running row
  const key = `jarvis.colhidden.${ws}.pipeline:tix`;
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull(); // the default is not a saved choice
  await b.locator('.ch .cb').click();
  const pop = page.locator('.cpop');
  await expect(pop.locator('label', { hasText: 'Retry' }).locator('input')).not.toBeChecked();
  await pop.locator('label', { hasText: 'Retry' }).locator('input').check();
  await expect.poll(heads).toEqual(['Ticket', 'Step', 'Retry', 'Agent / run', 'Title', 'Time']);
  await page.reload(); await open(page, name);
  await expect.poll(heads).toEqual(['Ticket', 'Step', 'Retry', 'Agent / run', 'Title', 'Time']); // the choice stays, Steps stays unchecked
});

// A wide, untouched pipeline panel of the TIX spec: its header labels and the columns popover.
async function untouched(page: Page) {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const name = uniq('pipedef'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  const b = block(page, 'tix');
  await expect(b.locator('li.pi')).not.toHaveCount(0);
  return { name, ws, call, b, heads: () => b.locator('.ch > .chc').allTextContents() };
}

test('on an untouched pipeline panel an empty column shows by itself once an item has a value in it', async ({ page }) => {
  const { ws, call, b, heads } = await untouched(page);
  await expect.poll(heads).not.toContain('Retry');
  await call('pipeline_advance', { pipeline: 'tix', item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') }); // a retry: the Retry cell gets text
  await expect.poll(heads).toContain('Retry'); // data arrived: no saved choice, the default follows it
  expect(await page.evaluate((k) => localStorage.getItem(k), `jarvis.colhidden.${ws}.pipeline:tix`)).toBeNull();
  await expect(b.locator('.ch .cb')).toHaveAttribute('aria-label', /^Columns/);
});

test('Reset after a touch restores the default: the empty columns are hidden again', async ({ page }) => {
  const { ws, b, heads } = await untouched(page);
  const before = await heads();
  await b.locator('.ch .cb').click();
  const pop = page.locator('.cpop');
  await pop.locator('label', { hasText: 'Retry' }).locator('input').check();
  await expect.poll(heads).toContain('Retry');
  await pop.locator('label', { hasText: 'Steps' }).locator('input').check();
  await pop.locator('label', { hasText: 'Agent / run' }).locator('input').uncheck();
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'false');
  await pop.locator('.rs').click();
  expect(await page.evaluate((k) => localStorage.getItem(k), `jarvis.colhidden.${ws}.pipeline:tix`)).toBeNull();
  await expect.poll(heads).toEqual(before);
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'true');
});

test('ticking every empty column of an untouched pipeline panel keeps Reset enabled', async ({ page }) => {
  const { b, heads } = await untouched(page);
  await b.locator('.ch .cb').click();
  const pop = page.locator('.cpop');
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'true');
  for (const l of ['Retry', 'Steps', 'Time']) await pop.locator('label', { hasText: l }).locator('input').check();
  await expect.poll(heads).toEqual(['Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'false'); // the saved list may be [] but it is a choice
});

test('the Jobs panel keeps every column by default', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  p.set('d1', { state: 'running', label: 'Nightly build', step: 'collect_coverage', detail: 'job 7 of 12', progress: { done: 1, total: 4 }, startedAt: new Date(Date.now() - 600_000).toISOString(), costUsd: 0.5 }); // every column has a value, so none hides by default
  await watchRunners(page, p.ws, p.name, ['d1']);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(jobsBlock(page).locator('.ch > .chc')).toHaveText(['Job', 'Runner', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']);
  await jobsBlock(page).locator('.ch .cb').click();
  await expect(page.locator('.cpop input:not(:disabled)')).toHaveCount(7);
  for (const c of await page.locator('.cpop input:not(:disabled)').all()) await expect(c).toBeChecked();
  await expect(jobsBlock(page).locator('.ch .cb')).toHaveAttribute('aria-label', 'Columns');
});

// The shared pipeline table (phase 10): fixed widths with sideways scroll, nothing sticky, no overprint, one DECIDE per escalated row.
const USER_TIX = TIX
  .replace('pool: 4', 'pool: 2')
  .replace('version: 2', 'version: 2\nescalate: {to: user}');

test('the pipeline table: no queue line in the zone, at panel 700 the Title keeps its 240px and the zone scrolls sideways with nothing sticky, no cell paints over its neighbour, and a user-routed escalation gets one DECIDE button in its row', async ({ page }) => {
  await showAllColumns(page);
  const name = uniq('pipetable'), ws = await createWs(page, name);
  await open(page, name);
  // the text columns hug their content now, so the 700px squeeze below rides user-set widths (the
  // supported override): the widened columns stay fixed and the zone scrolls sideways
  await page.evaluate((id) => localStorage.setItem(`jarvis.cols.${id}.pipeline:tix`, JSON.stringify({ ticket: 160, who: 200 })), ws);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', USER_TIX) })).toContain('started tix');
  const b = block(page, 'tix'), body = b.locator('.pn-body');
  await expect(b.locator('li.pi')).toHaveCount(2);
  const p = (await panelsOf(page, ws)).find((x) => x.panelId === 'pipeline:tix')!;
  expect(p.data.queued).toBe(2);
  expect(p.data.queuedNext).toEqual(['t3', 't4']); // the queue itself lives in the Pipelines dialog, not the panel zone
  await expect(b.locator('.pn-q')).toHaveCount(0);
  // the wide layout at panel width 700: the fixed columns do not squeeze, the zone scrolls sideways
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1400);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(0))));
  await expect.poll(async () => { await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '700px')); return await body.evaluate((el) => el.scrollWidth - el.clientWidth); }).toBeGreaterThan(40); // the user-set widths still do not squeeze; the 24px columns-button slot shrinks the overflow the old wide button added
  const t1 = line(page, 'tix', 't1');
  expect(await t1.locator('.pt').evaluate((e) => Math.round(e.getBoundingClientRect().width))).toBeGreaterThanOrEqual(240); // W4: the title has a min width and wins
  // nothing sticky (C4): the whole row and its header move with the scroll
  const at = () => b.evaluate((el) => { const r = (q: string) => el.querySelector(q)!.getBoundingClientRect(); return [r('li.pi .ptk').x, r('li.pi .pt').x, r('.chc[data-col="ticket"]')!.x]; });
  const before = await at();
  const room = await body.evaluate((el) => { el.scrollLeft = el.scrollWidth; return el.scrollLeft; }); // to the end
  const after = await at();
  for (let i = 0; i < 3; i++) expect(Math.abs(before[i] - after[i] - room), `cell ${i}`).toBeLessThanOrEqual(1); // the row and its header move as one, nothing pinned (C4)
  // no cell paints over its neighbour (W4): every pair of adjacent cells keeps a gap
  const gaps = await b.evaluate((el) => { const row = el.querySelector('li.pi')!, cells = [...row.querySelectorAll('.l1 > *, .l2 > *')].filter((c) => (c as HTMLElement).offsetWidth).map((c) => c.getBoundingClientRect()).sort((a, c) => a.left - c.left); return cells.slice(1).map((c, i) => Math.round((c.left - cells[i].right) * 10) / 10); }); // one row: cells of different rows share an x
  expect(gaps.every((d) => d >= -0.5)).toBe(true);
  // a user-routed escalation: one DECIDE button in its row, the row stays two text lines high
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') });
  const t2 = line(page, 'tix', 't2');
  await expect(t2.locator('.pdecide')).toHaveCount(1);
  await expect(t2.locator('.pdecide')).toHaveAttribute('aria-label', 'Decide on t2 of tix');
  expect(await t2.evaluate((li) => li.getBoundingClientRect().height)).toBeLessThanOrEqual(60);
  await expect(b.locator('.pdecide')).toHaveCount(1);
});

// The pool stepper of the panel head: a head rebuild that lands between typing and blur (a poll
// tick bringing changed panel data) must not eat the edit - the focused input's draft value is
// captured before the rebuild and written back into the fresh cell, with the focus on it.
test('a mid-edit stepper number survives a head rebuild: the draft value and the focus stay, nothing is sent', async ({ page }) => {
  const name = uniq('pipedraft'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const spec = `pipeline: drf
version: 2
source: {kind: list, items: [{id: d1, title: One}, {id: d2, title: Two}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;
  expect(await call('pipeline_start', { spec: specFile('drf', spec) })).toContain('started drf');
  const pdata = async () => (await panelsOf(page, ws)).find((p) => p.panelId === 'pipeline:drf')?.data;
  const n = block(page, 'drf').locator('.pn-step-n');
  await expect(n).toHaveValue('1');
  await n.click();
  await n.fill('7'); // the edit is in progress: typed, not committed, never blurred
  await n.evaluate((el) => { el.dataset.probe = 'typed'; }); // marks this node: a rebuild swaps it for a fresh one
  // the panel data changes behind the edit: the next poll tick rebuilds the head mid-edit
  await call('pipeline_advance', { pipeline: 'drf', item: 'd1', verdict: 'verified', agent: agentOf(ws, 'd1') });
  await expect.poll(() => n.evaluate((el) => el.dataset.probe ?? ''), { timeout: 15_000 }).toBe(''); // the fresh cell: the rebuild really happened
  await expect(n).toHaveValue('7'); // the draft survived it
  await expect(n).toBeFocused(); // and the focus is back on the number cell
  expect((await pdata()).pool).toBe(1); // the draft never went to the server
  await n.press('Enter'); // the fresh cell still commits
  await expect(n).toHaveClass(/\bpend\b/);
  await expect.poll(async () => (await pdata()).pool).toBe(7);
});

test('an explicit ticket field: the Ticket column shows it and the title stays raw; without it only the link rule can fill the column, never the title', async ({ page }) => {
  await showAllColumns(page);
  const name = uniq('pipetixf'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  const spec = `pipeline: tixf
version: 2
source: {kind: list, items: [{id: k1, title: Fix the login form, ticket: JIRA-100}, {id: k2, title: Add export, link: "https://tracker.test/k2"}, {id: IDEA-3, title: "IDEA-3 Luna trial"}]}
goal: {done: all}
pool: 4
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
  expect(await call('pipeline_start', { spec: specFile('tixf', spec) })).toContain('started tixf');
  await expect(block(page, 'tixf')).toBeVisible();
  const k1 = line(page, 'tixf', 'k1');
  await expect(k1.locator('.ptk')).toHaveText('JIRA-100'); // the explicit field, not the id
  await expect(k1.locator('.pt')).toHaveText('Fix the login form'); // the title renders raw, never rewritten
  await expect(k1.locator('.pt')).not.toHaveClass(/ptl/); // beside a ticket the class marks a ticketed item
  const k1ink = await k1.evaluate((li) => [li.querySelector('.pt')!, li.querySelector('.ptk')!].map((e) => { const s = getComputedStyle(e); return `${s.color}/${s.opacity}`; }));
  expect(k1ink[0]).toEqual(k1ink[1]); // a running row's title sits on the ticket cell's ink tier, never dim
  const k2 = line(page, 'tixf', 'k2');
  await expect(k2.locator('.ptk')).toHaveText('k2'); // no field: the link rule carries the id
  const idea = line(page, 'tixf', 'IDEA-3');
  await expect(idea.locator('.ptk')).toHaveText(''); // a title that leads with the id is no ticket: the cell stays empty
  await expect(idea.locator('.pt')).toHaveText('IDEA-3 Luna trial'); // the raw title shows whole, never rewritten
  await expect(idea.locator('.pt')).toHaveClass('pt ptl'); // ticketless: ptl only marks it now, every title reads at full strength
  // a hand-added item carries its ticket too, and a blank one is refused
  expect(await call('pipeline_advance', { pipeline: 'tixf', item: '@add', new_item: { id: 'x9', title: 'Hand added', ticket: 'JIRA-900' } })).toContain('ok: item x9 added');
  await expect(line(page, 'tixf', 'x9').locator('.ptk')).toHaveText('JIRA-900');
  expect(await call('pipeline_advance', { pipeline: 'tixf', item: '@add', new_item: { id: 'x10', title: 'Bad', ticket: '   ' } })).toContain('ticket'); // the tool refuses a blank ticket
});
