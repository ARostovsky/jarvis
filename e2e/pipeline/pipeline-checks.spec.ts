import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, fakeRunnerSource, jobRows, jobsWorkspace, archivePolling, open, tmp, uniq, panelsOf, type Page } from '../helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../runners-config-file.ts';
import type { Locator } from '@playwright/test';
import { specFile, caller, agentOf, block, line } from './panel-support.ts';

// Checks: a periodic look at an approved status source for every item in some steps, shown as columns of the pipeline panel (no hover); the rows live in the jobs panel data under the item and never show there.
const spec = (source: string, pid = 'chk') => `pipeline: ${pid}
version: 2
source: {kind: list, items: [{id: c1, title: First}, {id: c2, title: Second}, {id: c3, title: Third}]}
goal: {done: all}
pool: 3
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
checks:
  k8s:
    source: ${source}
    id: "{{item.id}}"
    columns:
      - {key: pods, label: Pods, field: fields.ready}
      - {key: state, label: Cluster, field: state}
`;
const POD = 'c-k8s-pods', STATE = 'c-k8s-state';
const statusRows = (call: ReturnType<typeof caller>) => async () => (JSON.parse(await call('runners_status', {})).rows) as any[];
const cell = (l: ReturnType<typeof line>, key: string) => l.locator(`[data-ck="${key}"]`);

// A box that exists and held still over two reads: the panel redraws after a drag or a state update, and a read in between sees a detached element (null) or a half-laid-out one.
const box = async (loc: Locator) => {
  let prev = '', b: Awaited<ReturnType<Locator['boundingBox']>> = null;
  await expect.poll(async () => { b = await loc.boundingBox(); const cur = JSON.stringify(b), ok = b !== null && cur === prev; prev = cur; return ok; }).toBe(true);
  return b!;
};

// The side panel starts narrow (the narrow layout has no header row): drag its grip wide, as the columns specs do.
const wide = async (page: Page) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const pg = await box(page.locator('#pgrip'));
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
};

test.afterEach(({ page }) => archivePolling(page));

test('check columns: the values are cells of the item lines, follow the source (also after failed), hold script text as text, never show in the jobs panel, go with the item, and a hidden column stays hidden after a reload', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  await wide(page);
  const call = caller(page, ws);
  src.set('c1', { state: 'running', fields: { ready: '3/3' } });
  src.set('c2', { state: 'running', fields: { ready: '1/3' } });
  expect(await call('pipeline_start', { spec: specFile('chk', spec(src.name)) })).toContain('started chk');
  const b = block(page, 'chk');
  await expect(cell(line(page, 'chk', 'c1'), POD)).toHaveText('3/3');
  await expect(cell(line(page, 'chk', 'c2'), POD)).toHaveText('1/3');
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toHaveText('running');
  await expect(b.locator(`.chc[data-col="${POD}"]`)).toHaveText('Pods'); // visible with no hover or click
  await expect(b.locator(`.chc[data-col="${STATE}"]`)).toHaveText('Cluster');
  // the cell sits in its own column: left of the Time column, right of the Status column, same x in every row. One evaluateAll read, polled: the panel re-renders on a poll and two separate reads can straddle the rebuild (a cell of the row being replaced reads 0)
  await expect.poll(async () => {
    const xs = await b.locator(`li.pi [data-ck="${POD}"]`).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    return xs.length === 3 && xs.every((x) => x > 0) && new Set(xs).size === 1;
  }, { message: 'the Pods cell keeps one column x in every row' }).toBe(true);
  // the check rows are the pipeline own rows, under the item: never rows of the jobs panel, still listed by runners_status
  expect((await jobRows(page, ws)).filter((r) => r.check === 'k8s')).toEqual([]);
  const rows = (await statusRows(call)()).filter((r) => r.check === 'k8s');
  expect(rows.map((r) => r.parent).sort()).toEqual(['@pipelines:chk/c1', '@pipelines:chk/c2', '@pipelines:chk/c3']);
  await expect(page.locator('#panels li.jr[data-key^="@pipelines"], #panels li.jr[data-key^="' + src.name + ':"]')).toHaveCount(0);
  // a change shows within polls; a failed source is polled on and may recover
  src.set('c1', { state: 'running', fields: { ready: '2/3' } });
  await expect(cell(line(page, 'chk', 'c1'), POD)).toHaveText('2/3');
  src.set('c1', { state: 'failed', error: 'boom', fields: { ready: '0/3' } });
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toHaveText('failed');
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toHaveClass(/ck-failed/);
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toHaveAttribute('title', /boom/);
  src.set('c1', { state: 'running', fields: { ready: '3/3' } });
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toHaveText('running');
  await expect(cell(line(page, 'chk', 'c1'), POD)).toHaveText('3/3');
  // the script's text is text
  src.set('c2', { state: 'running', fields: { ready: '<img src=x onerror=alert(1)><b>x</b>' } });
  await expect(cell(line(page, 'chk', 'c2'), POD)).toHaveText('<img src=x onerror=alert(1)><b>x</b>');
  await expect(cell(line(page, 'chk', 'c2'), POD).locator('*')).toHaveCount(0);
  // the existing column controls work on a check column: hide it with the columns button, stays hidden after a reload
  await b.locator('.cb').click();
  const pop = page.locator('#cpop');
  await expect(pop.locator('label', { hasText: 'Pods' })).toBeVisible();
  await pop.locator('label', { hasText: 'Pods' }).locator('input').uncheck();
  await expect(cell(line(page, 'chk', 'c1'), POD)).toBeHidden();
  await expect(b.locator(`.chc[data-col="${POD}"]`)).toHaveCount(0);
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toBeVisible();
  await page.reload();
  await expect(cell(line(page, 'chk', 'c1'), STATE)).toBeVisible();
  await expect(cell(line(page, 'chk', 'c1'), POD)).toBeHidden();
  await b.locator('.cb').click();
  await page.locator('#cpop button.rs').click(); // Reset brings it back
  await expect(cell(line(page, 'chk', 'c1'), POD)).toBeVisible();
  // an item that is done loses its cells and its rows
  expect(await call('pipeline_advance', { pipeline: 'chk', item: 'c1', verdict: 'verified', agent: agentOf(ws, 'c1') })).toContain('c1 a -> done');
  await expect(line(page, 'chk', 'c1')).toHaveCount(0);
  expect((await statusRows(call)()).filter((r) => r.check === 'k8s').map((r) => r.parent).sort()).toEqual(['@pipelines:chk/c2', '@pipelines:chk/c3']);
  expect((await jobRows(page, ws)).filter((r) => r.check)).toEqual([]);
  // the whole pipeline ends: no rows, no columns
  for (const i of ['c2', 'c3']) await call('pipeline_advance', { pipeline: 'chk', item: i, verdict: 'verified', agent: agentOf(ws, i) });
  expect((await statusRows(call)()).filter((r) => r.check)).toEqual([]);
  await expect(b.locator('.chc[data-col^="c-k8s-"]')).toHaveCount(0);
});

test('several checks side by side: any labels and fields, a long value is cut with its full text in the title, a missing field or no result shows a dash, a pipeline without checks has no check column', async ({ page }) => {
  const a = await jobsWorkspace(page), b = fakeRunnerSource(); await b.approve(page);
  await wide(page);
  const call = caller(page, a.ws), long = 'registry.example.test/team/service:' + 'x'.repeat(120);
  a.set('c1', { state: 'running', progress: { done: 2, total: 5 }, costUsd: 0.5, detail: 'rolling out', step: 'wave 2', fields: { image: long, zone: 'eu-1' } });
  b.set('c1', { state: 'done' }); // no fields at all
  const yaml = `pipeline: multi
version: 2
source: {kind: list, items: [{id: c1, title: First}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
checks:
  deploy:
    source: ${a.name}
    id: "{{item.id}}"
    columns:
      - {key: img, label: Image, field: fields.image}
      - {key: prog, label: Rollout, field: progress}
      - {key: cost, label: Spend, field: costUsd}
      - {key: det, label: Note, field: detail}
      - {key: stp, label: Phase, field: step}
      - {key: gone, label: Absent, field: fields.nothing}
  pods:
    source: ${b.name}
    id: "{{item.id}}"
    columns:
      - {key: zone, label: Zone, field: fields.zone}
      - {key: st, label: Pods, field: state}
`;
  expect(await call('pipeline_start', { spec: specFile('multi', yaml) })).toContain('started multi');
  const l = line(page, 'multi', 'c1'), c = (k: string) => cell(l, `c-${k}`);
  await expect(c('deploy-img')).toHaveText(long);
  await expect(c('deploy-img')).toHaveAttribute('title', new RegExp(long));
  await expect.poll(() => c('deploy-img').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // cut, not widening the row
  await expect(c('deploy-prog')).toHaveText('2/5');
  await expect(c('deploy-cost')).toHaveText('$0.50');
  await expect(c('deploy-det')).toHaveText('rolling out');
  await expect(c('deploy-stp')).toHaveText('wave 2');
  await expect(c('deploy-gone')).toHaveText('-');
  await expect(c('pods-zone')).toHaveText('-');
  await expect(c('pods-st')).toHaveText('done');
  await expect(block(page, 'multi').locator('.ch > .chc').evaluateAll((e) => e.map((x) => x.textContent))).resolves.toEqual(expect.arrayContaining(['Image', 'Rollout', 'Spend', 'Note', 'Phase', 'Absent', 'Zone', 'Pods']));
  expect(await block(page, 'multi').evaluate((el) => { const r = el.querySelector('.pn-list')!.getBoundingClientRect(); return [...el.querySelectorAll('[data-ck]')].every((x) => x.getBoundingClientRect().right <= r.right + 1); })).toBe(true);
  await call('pipeline_advance', { pipeline: 'multi', item: 'c1', verdict: 'verified', agent: agentOf(a.ws, 'c1') });
  // a pipeline without checks keeps the columns it had
  await call('pipeline_start', { spec: specFile('plain', spec('x').replace(/checks:[\s\S]*$/, '').replace('pipeline: chk', 'pipeline: plain')) });
  await expect(line(page, 'plain', 'c1')).toHaveCount(1);
  await expect(block(page, 'plain').locator('[data-ck], .chc[data-col^="c-"]')).toHaveCount(0);
});

// Every check cell sits under the header of its own column: same x, whatever the order, the cells an item lacks and the other cells of its line. Returns the mismatches: cells not under their header, plus the difference to the `expected` number of cells.
const aligned = async (page: Page, pid: string, expected: number) => {
  const heads = await block(page, pid).locator('.ch > .chc[data-col^="c-"]').evaluateAll((e) => e.map((x) => [(x as HTMLElement).dataset.col!, Math.round(x.getBoundingClientRect().left)] as const));
  let n = 0, bad = 0;
  for (const [key, left] of heads) for (const c of await block(page, pid).locator(`li.pi [data-ck="${key}"]`).all()) { if ((await c.evaluate((e) => Math.round(e.getBoundingClientRect().left))) !== left) bad++; n++; }
  return bad + Math.abs(n - expected);
};
// How far the widest cell of a column sticks out past its header (a column narrower than its label must not overlap the next one).
const overhang = async (page: Page, pid: string, key: string) => {
  const head = (await box(block(page, pid).locator(`.ch > .chc[data-col="${key}"]`))).width;
  const w = await block(page, pid).locator(`li.pi [data-ck="${key}"]`).evaluateAll((e) => e.map((x) => x.getBoundingClientRect().width));
  return w.length ? Math.max(...w) - head : 999;
};

test('check cells stay under their headers after a column is dragged and for an escalated item, which has no agent cell; a user width may be narrower than the label', async ({ page }) => {
  const { ws, wsName, ...src } = await jobsWorkspace(page);
  await wide(page);
  const call = caller(page, ws), b = block(page, 'chk');
  for (const i of ['c1', 'c2', 'c3']) src.set(i, { state: 'running', fields: { ready: `${i}/3` } });
  expect(await call('pipeline_start', { spec: specFile('chk', spec(src.name)) })).toContain('started chk');
  await expect(cell(line(page, 'chk', 'c3'), STATE)).toHaveText('running');
  await expect.poll(() => aligned(page, 'chk', 6)).toBe(0);
  // drag Cluster before Pods
  const pods = await box(b.locator(`.chc[data-col="${POD}"]`)), st = await box(b.locator(`.chc[data-col="${STATE}"]`));
  await page.mouse.move(st.x + st.width / 2, st.y + st.height / 2); await page.mouse.down();
  await page.mouse.move(pods.x + 2, st.y + st.height / 2, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => b.locator('.ch > .chc[data-col^="c-"]').evaluateAll((e) => e.map((x) => (x as HTMLElement).dataset.col))).toEqual([STATE, POD]);
  await expect.poll(() => aligned(page, 'chk', 6)).toBe(0);
  // an escalated item: no agent cell, a reason line
  await call('pipeline_advance', { pipeline: 'chk', item: 'c2', verdict: 'failed', agent: agentOf(ws, 'c2') });
  await expect(line(page, 'chk', 'c2').locator('.pa')).toHaveCount(0);
  await expect(b.locator('.pwhy')).toHaveCount(1);
  await expect(cell(line(page, 'chk', 'c2'), POD)).toHaveText('c2/3');
  await expect.poll(() => aligned(page, 'chk', 6)).toBe(0);
  // a width the user chose may be narrower than the label: dragged live (no reload), then restored from storage
  const label = await b.locator(`.chc[data-col="${POD}"]`).evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().width); }); // the header text, not the cell
  const handle = await box(b.locator(`.pn-cr[data-col="${POD}"]`));
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down();
  await page.mouse.move(handle.x - (label - 30), handle.y + handle.height / 2, { steps: 8 }); // asks for about 30 px: the clamp holds the header text plus 20 px
  await expect.poll(() => overhang(page, 'chk', POD)).toBeLessThanOrEqual(1); // while the button is still down: no redraw has run yet
  await page.mouse.up();
  await expect.poll(async () => (await b.locator(`.chc[data-col="${POD}"]`).boundingBox())?.width ?? 999).toBeGreaterThanOrEqual(label + 19); // a column never goes below its header text plus 20 px
  await expect.poll(() => overhang(page, 'chk', POD)).toBeLessThanOrEqual(1);
  await expect.poll(() => aligned(page, 'chk', 6)).toBe(0);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`jarvis.cols.${ws}.pipeline:chk`, JSON.stringify({ [POD]: 30 })]);
  await page.reload(); await open(page, wsName);
  await expect.poll(async () => (await b.locator(`.chc[data-col="${POD}"]`).boundingBox())?.width ?? 999).toBeLessThan(45); // a stored width is applied as stored, narrower than the label
  await expect.poll(() => overhang(page, 'chk', POD)).toBeLessThanOrEqual(1);
  await expect.poll(() => aligned(page, 'chk', 6)).toBe(0);
});

test('an item outside the steps of one check has no cell for it and the cells of the other check stay under their headers', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  await wide(page);
  const call = caller(page, ws);
  for (const i of ['c1', 'c2']) src.set(i, { state: 'running', fields: { ready: 'ok' } });
  const yaml = `pipeline: stp
version: 2
source: {kind: list, items: [{id: c1, title: First}, {id: c2, title: Second}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: b, failed: escalate}
  b:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say finishing {{item.id}}
    on: {verified: done, failed: escalate}
checks:
  early:
    source: ${src.name}
    id: "{{item.id}}"
    steps: [a]
    columns: [{key: e, label: Early, field: fields.ready}]
  late:
    source: ${src.name}
    id: "{{item.id}}"
    steps: [b]
    columns: [{key: l, label: Late, field: state}]
`;
  expect(await call('pipeline_start', { spec: specFile('stp', yaml) })).toContain('started stp');
  const E = 'c-early-e', L = 'c-late-l';
  await expect(cell(line(page, 'stp', 'c1'), E)).toHaveText('ok');
  await expect(cell(line(page, 'stp', 'c1'), L)).toHaveCount(0);
  await call('pipeline_advance', { pipeline: 'stp', item: 'c2', verdict: 'verified', agent: agentOf(ws, 'c2') });
  await expect(cell(line(page, 'stp', 'c2'), L)).toHaveText('running');
  await expect(cell(line(page, 'stp', 'c2'), E)).toHaveCount(0);
  await expect.poll(() => aligned(page, 'stp', 2)).toBe(0); // c1 under Early, c2 under Late
});

test('a check whose source is not approved is refused at start and names the check', async ({ page }) => {
  const draft = fakeRunnerSource(); // placed, not approved
  const name = uniq('chkref'), ws = await createWs(page, name);
  await open(page, name);
  const r = await caller(page, ws)('pipeline_start', { spec: specFile('chkref', spec(draft.name, 'chkref')) });
  expect(r).toMatch(/check "k8s"/);
  expect(r).toMatch(/not approved/);
  expect(await panelsOf(page, ws)).not.toContainEqual(expect.objectContaining({ panelId: 'pipeline:chkref' }));
});

// A restart needs a server of its own, as in resume.spec.ts.
test.describe('restart', () => {
  const PORT = MAIN_PORT + 1000, URL = `http://127.0.0.1:${PORT}`;
  const data = tmp('checks-restart');
  let server: ChildProcess | undefined;
  async function start(runnerSources: string) {
    writeRunnersConfig(data, runnerSources);
    writeCollectorConfig(data, join(data, 'collector-sources'));
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  }
  test.afterEach(stop);
  test.use({ baseURL: URL, cutStream: true }); // the test stops the server under the open page

  test('after a restart the check cells come back and follow the source again', async ({ page }) => {
    const runnerSources = tmp('runner-sources');
    const p = fakeRunnerSource({}, runnerSources);
    await start(runnerSources);
    const o = { headers: { origin: URL } };
    const hash = (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((x: any) => x.name === p.name).hash;
    expect((await page.request.post('/api/runner-sources/approve', { ...o, data: { name: p.name, hash } })).ok()).toBe(true);
    const name = uniq('chkrestart');
    const ws = (await (await page.request.post('/api/workspaces', { ...o, data: { name } })).json()).id;
    p.set('c1', { state: 'running', fields: { ready: '3/3' } });
    const file = specFile('chkrestart', spec(p.name, 'rs'));
    await page.request.post('/api/say', { ...o, data: { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: file })}` } });
    const show = async () => { await page.goto('/'); await page.locator('#tabs button', { hasText: name }).click(); };
    await show();
    await expect(cell(line(page, 'rs', 'c1'), POD)).toHaveText('3/3');
    await page.goto('about:blank');
    await stop();
    p.set('c1', { state: 'running', fields: { ready: '1/3' } });
    await start(runnerSources);
    await show();
    await expect(cell(line(page, 'rs', 'c1'), POD)).toHaveText('1/3');
    p.set('c1', { state: 'running', fields: { ready: '2/3' } });
    await expect(cell(line(page, 'rs', 'c1'), POD)).toHaveText('2/3');
    expect(readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8')).not.toContain('[runners] Status from runner source'); // a check never reaches the arbiter
  });
});
