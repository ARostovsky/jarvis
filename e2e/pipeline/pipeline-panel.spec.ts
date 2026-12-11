import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, events, say, tmp, uniq, open, panelsOf, jobRows, jobsBlock, jobsWorkspace, watchJobs, archivePolling, showAllColumns, type Page } from '../helpers.ts';

// Every pipeline is a panel of its own beside Jobs: a header summary, one line per item in flight (escalated first), the finished ones folded into one line. A run an item waits on is shown in the item's line, never as a job.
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
const block = (page: Page, pid: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"]`);
const line = (page: Page, pid: string, item: string) => block(page, pid).locator(`li.pi[data-item="${item}"]`);
const colsState = (page: Page, ws: string, id: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.cols.${ws}.${id}`);
const sum = (page: Page, pid: string) => block(page, pid).locator('.pn-sum');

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
  await expect(b.locator('.pn-title')).toHaveText('Pipeline tix');
  await expect(sum(page, 'tix')).toHaveText('4 in progress · 4 total'); // every number has its words
  await expect(b.locator('li.pi')).toHaveCount(4);
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't1', verdict: 'verified', agent: agentOf(ws, 't1') })).toContain('t1 a -> done');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(ws, 't2') })).toContain('ESCALATE');
  expect(await call('pipeline_advance', { pipeline: 'tix', item: 't3', verdict: 'partial', agent: agentOf(ws, 't3') })).toContain('t3 a -> a');

  await expect(sum(page, 'tix')).toHaveText('2 in progress · 1 needs you · 1 done · 4 total');
  // in flight and escalated items only, the escalated one first, no group row
  await expect(b.locator('li.pi')).toHaveCount(3);
  await expect(b.locator('li.pi').evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.item))).resolves.toEqual(['t2', 't3', 't4']);
  const t2 = line(page, 'tix', 't2');
  await expect(t2).toHaveAttribute('data-state', 'escalated');
  await expect(t2).toHaveClass(/\bjr\b.*st-waiting/); // a Jobs row with the amber bar of a waiting job
  await expect(t2.locator('.pneed')).toHaveText('step a verdict failed: no transition');
  await expect(t2.locator('.pst')).toHaveText('needs you');
  // no ticket (no link, the title does not lead with the id): the title is the main text and there is no dim title
  const t4 = line(page, 'tix', 't4');
  await expect(t4.locator('.ptk')).toHaveText('Update docs');
  await expect(t4.locator('.pt')).toHaveText('');
  await expect(t4.locator('.pst')).toHaveText('a');
  await expect(t4.locator('.prt')).toHaveCount(0); // the first attempt is not named
  await expect(t4.locator('.pa')).toHaveText(agentOf(ws, 't4')); // the id only, no label
  await expect(line(page, 'tix', 't3').locator('.prt')).toHaveText('retry 2/2'); // a retry has its own cell
  await expect(line(page, 'tix', 't3').locator('.pst')).toHaveText('a');
  // the panel is 440 px by default: narrow, two lines (the item, then the status)
  const box = async (sel: string) => (await t4.locator(sel).boundingBox())!;
  const spread = async () => { const bs = [await box('.ptk'), await box('.pst')]; return Math.max(...bs.map((x) => x.y)) - Math.min(...bs.map((x) => x.y)); };
  expect(await spread()).toBeGreaterThan(12);
  // a wide panel: one line, the item, its status and the title on the same row
  await page.setViewportSize({ width: 1800, height: 900 });
  // The app clamps the panel to the window on every resize event and resets --panel-w: set it only after that event has run (it fires before the next frame).
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1800);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(0))));
  await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '1400px'));
  await expect.poll(spread).toBeLessThan(8);
  // the status column is resized like the Jobs columns: drag its right edge, kept per panel, double-click resets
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
  expect(await status()).toBe(auto);
  // finished ones: one line, a click lists them with the tracker link
  const done = b.locator('button.pd');
  await expect(done).toHaveText('▸ 1 done');
  await expect(b.locator('li.pi[data-item="t1"]')).toHaveCount(0);
  await done.click();
  await expect(done).toHaveText('▾ 1 done');
  await expect(line(page, 'tix', 't1')).toHaveClass(/st-done/);
  await expect(line(page, 'tix', 't1').locator('a')).toHaveAttribute('href', 'https://tracker.test/t1'); // the ticket is the only link
  await expect(line(page, 'tix', 't1').locator('a')).toHaveCount(1);
  await expect(line(page, 'tix', 't1').locator('a')).toHaveClass('ptk');
  await expect(line(page, 'tix', 't1').locator('.pa')).toHaveCount(0);
  // the choice survives a reload, and pipelines are not in the Jobs panel
  await page.reload();
  await open(page, name);
  await expect(block(page, 'tix').locator('button.pd')).toHaveText('▾ 1 done');
  await expect(jobsBlock(page)).toHaveCount(0);
  expect(await jobRows(page, ws)).toEqual([]);
  // the panel snapshot of the server, with the tab badge
  const p = (await panelsOf(page, ws)).find((x) => x.panelId === 'pipeline:tix')!;
  expect(p).toMatchObject({ kind: 'pipeline', title: 'Pipeline tix', badge: { text: '◐1', level: 'warn' } });
  expect(p.data.items.map((i: any) => i.id)).toEqual(['t2', 't3', 't4']);
  // the section folds like Jobs and Open items
  await block(page, 'tix').locator('.pn-tog').click();
  await expect(block(page, 'tix').locator('.pn-tog')).toHaveAttribute('aria-expanded', 'false');
  await block(page, 'tix').locator('.pn-tog').click();
  // the agent link opens that agent
  await line(page, 'tix', 't4').locator('.pa').click();
  await expect(page.locator('#ptitle')).toContainText(agentOf(ws, 't4'));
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
  await watchJobs(page, ws, src.name, ['plain-1']);

  const item = line(page, 'cnt', 'cnt-1');
  const slot = item.locator('.pst');
  // separate cells as in a job row: status (plain text, no link), steps, time, run id; the bar has the colour of the run's state
  await expect(slot).toHaveText(src.name);
  await expect(slot.locator('a')).toHaveCount(0);
  await expect(item).toHaveClass(/st-running/);
  await expect(item.locator('.prog .cnt')).toHaveText('0/8');
  await expect(item.locator('.prog .bar i')).toHaveCount(8);
  await expect(item.locator('.dur')).toHaveText(/^0h 0[34]m$/);
  // the duration is the last column; one measurement inside the page (the time is redrawn every second, so a box read in two steps can find it briefly absent), retried until the cell is there
  await expect.poll(() => item.evaluate((li) => { const d = li.querySelector('.dur')?.getBoundingClientRect(); if (!d) return null; return Math.round(Math.max(...[...li.querySelectorAll('.l1 > *, .l2 > *')].map((e) => e.getBoundingClientRect().right)) - d.right); })).toBeLessThanOrEqual(1);
  expect(await page.evaluate('[fmtDur(42000), fmtDur(0), fmtDur(185000)]')).toEqual(['0m 42s', '0m 00s', '0h 03m']); // seconds only under a minute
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
  await expect(sum(page, 'cnt')).toHaveText('2 in progress · goal 4');
  expect(await panelsOf(page, ws).then((ps) => ps.find((p) => p.panelId === 'jobs')!.badge)).toMatchObject({ text: '▶1' });
  expect(await panelsOf(page, ws).then((ps) => ps.find((p) => p.panelId === 'pipeline:cnt')!.badge)).toMatchObject({ text: '▶2' });
  // the snapshot keeps the parent of the watched run
  expect((await jobRows(page, ws)).find((r) => r.source === src.name && r.id === RID)).toMatchObject({ parent: '@pipelines:cnt/cnt-1' });
  // a failed run shows in its item line
  src.set(RID, { state: 'failed', error: 'tests failed', step: 'generate_examples' });
  await expect(slot).toHaveText('Run failed');
  await expect(item.locator('.err')).toHaveText('tests failed');
  await expect(item).toHaveClass(/st-failed/);
  await expect(jobsBlock(page).locator('.pn-sum')).toHaveText('1 running'); // a watched run is no job of this panel
});

test('the run label beside the run id: shown from the source, hidden when empty or equal to the item title or the watch label; a short run ticks every second', async ({ page }) => {
  test.setTimeout(90_000);
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  const spec = `pipeline: lab
version: 1
source: {kind: list, items: [{id: T-1, title: "T-1: Fix it", link: "https://tracker.test/T-1"}, {id: T-2, title: Second}, {id: T-3, title: Third}, {id: T-4, title: Fourth}, {id: PROJ-12, title: "PROJ-12: Fix it", link: "https://tracker.test/PROJ-12"}]}
goal: {done: 5}
pool: 5
start: a
steps:
  a:
    agent: {name: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: w, partial: a, failed: escalate}
  w:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: a}
`;
  expect(await call('pipeline_start', { spec: specFile('lab', spec) })).toContain('started lab');
  const runs: Record<string, object> = { 'T-1': { label: 'T-1: Fix it' }, 'T-2': {}, 'T-3': { label: 'Third' }, 'T-4': { label: 'Sun run' }, 'PROJ-12': { label: 'Fix it' } }; // the last: the panel title drops the id, the label equals what is left // the watch label of an item is its whole title
  for (const [id, extra] of Object.entries(runs)) {
    src.set(`run-${id}`, { state: 'running', startedAt: new Date().toISOString(), ...extra });
    await call('pipeline_advance', { pipeline: 'lab', item: id, verdict: 'verified', ref: `run-${id}`, agent: agentOf(ws, id) });
  }
  await expect(line(page, 'lab', 'T-4').locator('.plab')).toHaveText('Sun run');
  for (const id of ['T-1', 'T-2', 'T-3', 'PROJ-12']) await expect(line(page, 'lab', id).locator('.pwho')).toContainText(`run-${id}`), await expect(line(page, 'lab', id).locator('.plab')).toHaveCount(0);
  // a run of a few seconds shows its seconds and they move without waiting for the 30 s tick
  const dur = line(page, 'lab', 'T-4').locator('.dur');
  await expect(dur).toHaveText(/^0m \d\ds$/);
  const first = await dur.textContent();
  await expect.poll(() => dur.textContent(), { timeout: 4000 }).not.toBe(first);
});

test('a pipeline without items says it is idle, and a workspace without pipelines shows the Jobs panel exactly as before', async ({ page }) => {
  const src = await jobsWorkspace(page), { ws } = src;
  const call = caller(page, ws);
  src.set('only', { state: 'running' });
  await watchJobs(page, ws, src.name, ['only']);
  expect((await panelsOf(page, ws)).filter((p) => p.kind === 'pipeline')).toEqual([]);
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['only']);
  const spec = `pipeline: lazy\nversion: 1\nsource: {kind: agent, prompt: find one}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: w}\n    workdir: none\n    prompt: say hi\n    on: {verified: done}\n`;
  expect(await call('pipeline_start', { spec: specFile('lazy', spec) })).toContain('started lazy');
  await expect(block(page, 'lazy').locator('.pn-empty')).toHaveText('No items yet. Pipeline is idle.');
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  expect((await panelsOf(page, ws)).find((p) => p.panelId === 'jobs')!.badge).toMatchObject({ text: '▶1' });
});

test('finished items are counted as done and skipped, in the header and in the group, with the total of the list', async ({ page }) => {
  const name = uniq('pipeskip'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  const adv = (item: string, a: object) => call('pipeline_advance', { pipeline: 'tix', item, agent: agentOf(ws, item), ...a });
  await adv('t1', { verdict: 'verified' });
  await adv('t2', { verdict: 'failed' });
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', resolve: 'skip' });
  await expect(sum(page, 'tix')).toHaveText('2 in progress · 1 done · 1 skipped · 4 total');
  await expect(block(page, 'tix').locator('button.pd')).toHaveText('▸ 2 finished (1 done, 1 skipped)');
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
  await expect(sum(page, 'tix-2')).toHaveText('4 in progress · 4 total');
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
  await expect(sum(page, 'tix')).toHaveText('stopped · 4 total');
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

// Screenshots for a human to look at: set PANEL_SHOTS to a folder. Wide and narrow of: one pipeline with items running; the same with an escalated item and a waiting run (the docs images); two pipelines.
test('screenshots of the pipeline panels', async ({ page }) => {
  test.skip(!process.env.PANEL_SHOTS, 'set PANEL_SHOTS=<folder> to take them');
  test.setTimeout(120_000);
  const dir = process.env.PANEL_SHOTS!;
  mkdirSync(dir, { recursive: true });
  const src = await jobsWorkspace(page, {}, {}, 'zenml-runs'), { ws } = src;
  const call = caller(page, ws);
  const ultimate = `pipeline: ultimate\nversion: 1\nsource: {kind: list, items: [{id: IDEA-379106, title: "Spring 7: prepare the migration of the build to the new framework", link: "https://tracker.test/IDEA-379106"}, {id: IJPL-67480, title: "Kubernetes: show and choose the active namespace from the editor", link: "https://tracker.test/IJPL-67480"}, {id: IJPL-71002, title: "Gradle: keep the daemon alive between two sync runs", link: "https://tracker.test/IJPL-71002"}, {id: IDEA-380221, title: "Refactoring: rename a record component in the call hierarchy", link: "https://tracker.test/IDEA-380221"}]}\ngoal: {done: all}\npool: 4\nstart: launch\nsteps:\n  launch:\n    agent: {name: launch}\n    workdir: none\n    prompt: say launching {{item.id}}\n    on: {verified: wait, partial: launch, failed: escalate}\n  wait:\n    kind: watch\n    status_source: ${src.name}\n    max_attempts: 3\n    on: {verified: done, failed: launch}\n`;
  const shoot = async (file: string, width: number) => {
    await page.setViewportSize({ width: 2200, height: 1400 });
    // set the width on every try: a late resize event clamps the panel and resets --panel-w
    await expect.poll(async () => { await page.evaluate((w) => document.documentElement.style.setProperty('--panel-w', `${w}px`), width); return Math.abs((await page.locator('#panels').boundingBox())!.width - width); }).toBeLessThan(30);
    await page.locator('#panels').screenshot({ path: join(dir, file) });
  };
  // plain jobs in the Jobs panel above, to compare the rows
  src.set('nightly-4127', { state: 'running', label: 'Nightly build', step: 'compile', progress: { done: 3, total: 8 }, startedAt: new Date(Date.now() - 1_500_000).toISOString(), link: 'https://zenml.test/runs/nightly' });
  src.set('lint-88', { state: 'waiting', label: 'Lint and format', step: 'queue', startedAt: new Date(Date.now() - 300_000).toISOString() });
  await watchJobs(page, ws, src.name, ['nightly-4127', 'lint-88']);
  // 1: one pipeline, four items running (the first shot is this state)
  await call('pipeline_start', { spec: specFile('ultimate', ultimate) });
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(2);
  await shoot('1-running-wide.png', 1800);
  await shoot('1-running-narrow.png', 440);
  // 2: one item waits on a run, one is escalated, two keep running
  src.set('8c574c9e-4f3a', { state: 'running', step: 'generate_examples', progress: { done: 0, total: 8 }, startedAt: new Date(Date.now() - 180_000).toISOString(), link: 'https://zenml.test/runs/8c574c9e' });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IDEA-379106', verdict: 'verified', ref: '8c574c9e-4f3a', agent: agentOf(ws, 'IDEA-379106') });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IJPL-67480', verdict: 'failed', agent: agentOf(ws, 'IJPL-67480') });
  await call('pipeline_advance', { pipeline: 'ultimate', item: 'IJPL-71002', verdict: 'partial', agent: agentOf(ws, 'IJPL-71002') });
  await expect(line(page, 'ultimate', 'IJPL-71002').locator('.prt')).toHaveText('retry 2/2');
  await expect(line(page, 'ultimate', 'IDEA-379106').locator('.pst')).toHaveText('zenml-runs');
  await expect(line(page, 'ultimate', 'IDEA-379106').locator('.cnt')).toHaveText('0/8');
  await shoot('2-escalated-wide.png', 1800);
  await shoot('2-escalated-narrow.png', 440);
  // the status column dragged wider, the mouse on its resize line: the progress bar keeps clear of the line
  await shoot('2-escalated-wide.png', 1800);
  const edge = block(page, 'ultimate').locator('.pn-cr').nth(1);
  await expect(edge).toBeVisible();
  const g = (await edge.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + 32);
  await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + 120, g.y + 32, { steps: 5 }); await page.mouse.up();
  const after = (await edge.boundingBox())!, bar = (await line(page, 'ultimate', 'IDEA-379106').locator('.prog').boundingBox())!;
  expect(bar.x - (after.x + after.width / 2)).toBeGreaterThanOrEqual(8);
  await page.locator('#panels').screenshot({ path: join(dir, '2-escalated-wide-status-dragged.png') });
  await edge.dblclick();
  // 3: two pipelines, both open
  await call('pipeline_start', { spec: specFile('tix', TIX) });
  await expect(block(page, 'tix')).toBeVisible();
  for (const pid of ['ultimate', 'tix']) if ((await block(page, pid).locator('.pn-tog').getAttribute('aria-expanded')) === 'false') await block(page, pid).locator('.pn-tog').click();
  await shoot('3-two-wide.png', 1800);
  await shoot('3-two-narrow.png', 440);
});

test('every column has a handle on its right edge, also an empty one; widths are per panel, survive a reload and bad storage is ignored', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['n1', 'n2']) p.set(id, { state: 'running', step: 'collect_coverage', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['n1', 'n2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await expect(J.locator('li.jr')).toHaveCount(2);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100);
  await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(J.locator('.pn-cr:visible')).toHaveCount(9);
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
  await drag(J, 1, 70); // the job source column has no cells: 0 wide
  await drag(P, 0, -20);
  const jobs = await colsState(page, p.ws, 'jobs'), pipe = await colsState(page, p.ws, 'pipeline:tix');
  expect(jobs.jobSource).toBe(70);
  expect(Object.keys(jobs)).toEqual(['jobSource']);
  expect(Object.keys(pipe)).toEqual(['ticket']); // each panel keeps its own widths
  // a drag past the room stores the width that fits, not the pointer's
  await drag(J, 3, 3000);
  const shown = await J.locator('.jr .step').first().evaluate((e) => Math.round(e.getBoundingClientRect().width)), capped = (await colsState(page, p.ws, 'jobs')).step;
  expect(capped).toBeLessThan(3000);
  expect(Math.abs(capped - shown)).toBeLessThanOrEqual(1);
  await J.locator('.pn-cr').nth(3).dblclick();
  // the ticket column dragged far past the room: the list does not overflow, the stored width is the rendered one
  await drag(P, 0, 3000);
  const list = await P.locator('.pn-body').evaluate((e) => [e.scrollWidth, e.clientWidth]), tk = await P.locator('ul.pi-list').evaluate((e) => Math.round(parseFloat(getComputedStyle(e).gridTemplateColumns))); // the first track
  expect(list[0]).toBeLessThanOrEqual(list[1]);
  expect(Math.abs((await colsState(page, p.ws, 'pipeline:tix')).ticket - (tk - 13))).toBeLessThanOrEqual(1); // the first track also holds the row's 13px left padding
  await expect(P.locator('.pn-cr').nth(0)).toHaveAttribute('aria-valuenow', String(tk - 13));
  await P.locator('.pn-cr').nth(0).dblclick();
  // the keyboard resizes too, Shift steps wider
  await J.locator('.pn-cr').nth(3).focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Shift+ArrowRight');
  const step = (await colsState(page, p.ws, 'jobs')).step;
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  expect(await colsState(page, p.ws, 'jobs')).toEqual({ jobSource: 70, step });
  expect(await J.locator('.jr .job-source').count()).toBe(0);
  // double-click removes the key; the last key removes the entry
  await J.locator('.pn-cr').nth(3).dblclick();
  expect(await colsState(page, p.ws, 'jobs')).toEqual({ jobSource: 70 });
  await J.locator('.pn-cr').nth(1).dblclick();
  expect(await page.evaluate((k) => localStorage.getItem(k), `jarvis.cols.${p.ws}.jobs`)).toBeNull();
  // junk in storage is ignored
  await page.evaluate((ws) => { localStorage.setItem(`jarvis.cols.${ws}.jobs`, '[1,'); localStorage.setItem(`jarvis.cols.${ws}.pipeline:tix`, '{"ticket":"x","status":-5,"retry":null}'); }, p.ws);
  await page.reload(); await open(page, p.wsName);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await expect(P.locator('li.pi')).toHaveCount(4);
  await expect(J.locator('.pn-cr:visible')).toHaveCount(9);
});

// Column order: the header row of a grid panel (Jobs and Pipelines share the code) lets a column be dragged by its label.
const orderState = (page: Page, ws: string, id: string) => page.evaluate((k) => localStorage.getItem(k), `jarvis.colorder.${ws}.${id}`);
const labels = (blk: ReturnType<typeof block>) => blk.locator('.ch > .chc').allTextContents();
// A cell class per column (a column nobody fills has no label to grab: its track is 0 wide); the keys of the order are read off the cells' x positions of the first row.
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
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['o1', 'o2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['o1', 'o2']);
  const J = jobsBlock(page);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await widen(page);
  await expect(J.locator('.ch > .chc').first()).toBeVisible();
  expect(await labels(J)).toEqual(['Job', 'Source', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']); // the pinned cross column has no label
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
  expect(JSON.parse((await orderState(page, p.ws, 'jobs'))!).slice(0, 3)).toEqual(['step', 'name', 'jobSource']);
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
  await expect(hs).toHaveCount(9);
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
  await expect(line(page, 'tix', 't2').locator('.pneed')).toBeVisible();
  await widen(page);
  await expect(P.locator('.ch > .chc').first()).toBeVisible();
  expect(await labels(P)).toEqual(['Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  // Agent to the front, Title before Status
  let drop = await dragCol(page, P, 'who', 'ticket'); await drop();
  expect(await labels(P)).toEqual(['Agent / run', 'Ticket', 'Status', 'Retry', 'Steps', 'Title', 'Time']);
  drop = await dragCol(page, P, 'title', 'status'); await drop();
  expect(await labels(P)).toEqual(['Agent / run', 'Ticket', 'Title', 'Status', 'Retry', 'Steps', 'Time']);
  const row = P.locator('li.pi[data-item="t3"]');
  expect(await cellOrder(P, 'li.pi[data-item="t3"]', PIPE_CELLS)).toEqual(['who', 'ticket', 'title', 'status']);
  // the escalation line spans the whole row, whatever the order
  const t2row = line(page, 'tix', 't2'), need = (await t2row.locator('.pneed').boundingBox())!, lr = (await t2row.boundingBox())!;
  expect(need.x).toBeLessThanOrEqual(lr.x + 14);
  expect(need.x + need.width).toBeGreaterThan(lr.x + lr.width - 20);
  // Title is the 1fr column wherever it is: it still takes the free room
  const title = await row.locator('.pt').evaluate((e) => e.getBoundingClientRect().width);
  expect(title).toBeGreaterThan(150);
  // same order in every row
  for (const id of ['t3', 't4']) expect(await cellOrder(P, `li.pi[data-item="${id}"]`, PIPE_CELLS)).toEqual(['who', 'ticket', 'title', 'status']);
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
  expect(await labels(P)).toEqual(['Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  expect(await orderState(page, p.ws, 'pipeline:tix')).toBeNull();
});

test('a saved column order that is junk, has unknown or repeated names, or lacks new columns is read gracefully', async ({ page }) => {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['e1', 'e2']) p.set(id, { state: 'running', step: 'collect_coverage', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['e1', 'e2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await widen(page);
  const set = async (jobs: string, pipe: string) => { await page.evaluate(([a, b, ws]) => { localStorage.setItem(`jarvis.colorder.${ws}.jobs`, a); localStorage.setItem(`jarvis.colorder.${ws}.pipeline:tix`, b); }, [jobs, pipe, p.ws]); await page.reload(); await open(page, p.wsName); await expect(P.locator('li.pi')).toHaveCount(4); await expect(J.locator('li.jr')).toHaveCount(2); };
  // unknown and repeated names and non-strings are ignored; columns the list lacks follow in default order; the pinned cross stays last
  await set('["bogus","dur","x",5,null,"dur","name"]', '["title","gone","title","ticket"]');
  expect(await labels(J)).toEqual(['Time', 'Job', 'Source', 'Id', 'Step', 'Detail', 'Progress', 'Cost']);
  expect(await labels(P)).toEqual(['Title', 'Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Time']);
  // rows still fill their cells in that order
  expect(await cellOrder(P, 'li.pi[data-item="t3"]', PIPE_CELLS)).toEqual(['title', 'ticket', 'status', 'who']);
  // junk values read as the default order
  for (const junk of ['{"a":1}', '"str"', '[1,', '7']) {
    await set(junk, junk);
    expect(await labels(J)).toEqual(['Job', 'Source', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']);
    expect(await labels(P)).toEqual(['Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  }
  // an order that equals the default is not stored after a move back
  await set('["step","name"]', '[]');
  expect((await labels(J)).slice(0, 2)).toEqual(['Step', 'Job']);
  const drop = await dragCol(page, J, 'step', 'det'); await drop(); // Step moves back right before Detail: back to the default order
  expect(await orderState(page, p.ws, 'jobs')).toBeNull();
});

test('the escalation line spans the row also with the wide Title column first; the first place holds the row padding, not a column: widths keep their size and labels line up with the cells wherever a column sits; labels of empty columns are out of the tab order and Alt+Arrow steps over them', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['q1', 'q2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['q1', 'q2']);
  await caller(page, p.ws)('pipeline_start', { spec: specFile('tix', TIX) });
  const J = jobsBlock(page), P = block(page, 'tix');
  await expect(P.locator('li.pi')).toHaveCount(4);
  await caller(page, p.ws)('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(p.ws, 't2') });
  await widen(page);
  // Title (1fr) to the first place: the reason line is still as wide as the row
  const drop = await dragCol(page, P, 'title', 'ticket'); await drop();
  expect((await labels(P))[0]).toBe('Title');
  const t2 = line(page, 'tix', 't2'), need = (await t2.locator('.pneed').boundingBox())!, row = (await t2.boundingBox())!;
  expect(need.x).toBeLessThanOrEqual(row.x + 14);
  expect(need.x + need.width).toBeGreaterThan(row.x + row.width - 20);
  expect(need.width).toBeGreaterThan(row.width * 0.9);
  const reasonX = await t2.locator('.pneed').evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; });
  expect(Math.round(reasonX - row.x)).toBe(47); // 13px row padding + 34px indent
  // header labels sit exactly over their cells, the first place included
  const over = async (blk: ReturnType<typeof block>, row: string, cells: Record<string, string>) => {
    for (const [k, sel] of Object.entries(cells)) {
      if (!(await blk.locator(`${row} ${sel}`).count())) continue; // a column this row has no cell in
      const [l, c] = (await blk.evaluate((el, [k, row, sel]) => { const tx = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }; const c = el.querySelector(`${row} ${sel}`)!; return c.textContent || c.children.length ? [tx(el.querySelector(`.chc[data-col="${k}"]`)!), tx(c)] : null; }, [k, row, sel])) ?? []; // an empty cell has no text to compare
      if (l === undefined) continue;
      expect(Math.abs(l - c!), `${k}: the label text starts where the cell text does`).toBeLessThanOrEqual(1);
    }
  };
  await over(P, 'li.pi[data-item="t3"]', PIPE_CELLS);
  // Jobs: Step first, Job in the middle
  await expect(J.locator('li.jr')).toHaveCount(2);
  const wName = () => J.locator('.jr .lab').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const edge = (await J.locator('.pn-cr[data-col="name"]').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 24);
  await page.mouse.down(); await page.mouse.move(edge.x + edge.width / 2 + 40, edge.y + 24, { steps: 5 }); await page.mouse.up();
  const w = await wName(), saved = (await colsState(page, p.ws, 'jobs')).name;
  let d = await dragCol(page, J, 'step', 'name'); await d();
  d = await dragCol(page, J, 'name', 'det'); await d(); // Job before Detail: Step, Source, Id, Job, Detail
  expect((await labels(J)).slice(0, 5)).toEqual(['Step', 'Source', 'Id', 'Job', 'Detail']);
  expect(Math.abs((await wName()) - w)).toBeLessThanOrEqual(1); // its width did not jump when it left the first place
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
  // labels of columns with no cells: out of the tab order; Alt+Arrow skips them
  await expect(J.locator('.chc[data-col="jobSource"]')).toHaveAttribute('tabindex', '-1');
  await expect(J.locator('.chc[data-col="id"]')).toHaveAttribute('tabindex', '-1');
  await expect(J.locator('.chc[data-col="step"]')).toHaveAttribute('tabindex', '0');
  await J.locator('.chc[data-col="step"]').focus();
  await page.keyboard.press('Alt+ArrowRight'); // Step steps over Source and Id: it lands after Job
  expect((await labels(J)).slice(0, 5)).toEqual(['Source', 'Id', 'Job', 'Step', 'Detail']);
  expect(await cellOrder(J, 'li.jr', JOB_CELLS)).toEqual(['name', 'step', 'det', 'prog']);
});

test('Escape before a drag has started is left to the page, after it started it only cancels the drag', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  for (const id of ['k1', 'k2']) p.set(id, { state: 'running', step: 'collect_coverage', detail: 'some detail', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['k1', 'k2']);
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
  await expect.poll(heads).toEqual(['Ticket', 'Status', 'Agent / run', 'Title']); // Retry, Steps and Time have no value in any item yet
  const key = `jarvis.colhidden.${ws}.pipeline:tix`;
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull(); // the default is not a saved choice
  await b.locator('.ch .cb').click();
  const pop = page.locator('.cpop');
  await expect(pop.locator('label', { hasText: 'Retry' }).locator('input')).not.toBeChecked();
  await pop.locator('label', { hasText: 'Retry' }).locator('input').check();
  await expect.poll(heads).toEqual(['Ticket', 'Status', 'Retry', 'Agent / run', 'Title']);
  await page.reload(); await open(page, name);
  await expect.poll(heads).toEqual(['Ticket', 'Status', 'Retry', 'Agent / run', 'Title']); // the choice stays, Steps and Time stay unchecked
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
  await expect.poll(heads).toEqual(['Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time']);
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'false'); // the saved list may be [] but it is a choice
});

test('the Jobs panel keeps every column by default', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  p.set('d1', { state: 'running', step: 'collect_coverage', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['d1']);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(jobsBlock(page).locator('.ch > .chc')).toHaveText(['Job', 'Source', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost']);
  await jobsBlock(page).locator('.ch .cb').click();
  await expect(page.locator('.cpop input:not(:disabled)')).toHaveCount(7);
  for (const c of await page.locator('.cpop input:not(:disabled)').all()) await expect(c).toBeChecked();
  await expect(jobsBlock(page).locator('.ch .cb')).toHaveAttribute('aria-label', 'Columns');
});
