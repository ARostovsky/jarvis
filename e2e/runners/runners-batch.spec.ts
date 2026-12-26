// Batch runner sources: one process per sweep covers every due id ({ids} expands to the id list), one output parses
// into one row per id, the sweep is paced by batchPollS, and the single-id mode is untouched (one process per id).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, post, events, callTool, fakeRunnerSource, jobsWorkspace, jobRow, watchRunners, jobRows, archivePolling, type Page } from '../helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jobsMsgs = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && e.text.startsWith('[runners]')).map((e) => e.text as string);
// One line per oneshot process of the fake runner source: the ids of its call.
const sweepsOf = (p: { jobs: string }) => readFileSync(join(p.jobs, 'sweeps.log'), 'utf8').split('\n').filter(Boolean);

test.afterEach(({ page }) => archivePolling(page));

test('a batch runner source: one process per sweep for all due ids, one output parsed into per-id rows', async ({ page }) => {
  const p = await jobsWorkspace(page, { batch: true, batchPollS: 1, args: ['{ids}'] });
  p.set('b1', { state: 'running', step: 'train', progress: { done: 2, total: 8 } });
  p.set('b2', { state: 'failed', error: 'CUDA out of memory' });
  p.set('b3', { state: 'waiting' });
  const out = await watchRunners(page, p.ws, p.name, ['b1', 'b2', 'b3']);
  expect((out.match(/"runnerId": "[0-9a-f]{16}"/g) ?? []).length).toBe(3); // one runnerId per id, as in the single-id mode
  await expect(jobRow(page, p.name, 'b1')).toHaveClass(/st-running/);
  await expect(jobRow(page, p.name, 'b1').locator('.prog .bar')).toHaveAttribute('title', '2 of 8 Running');
  await expect(jobRow(page, p.name, 'b2')).toHaveClass(/st-failed/);
  await expect(jobRow(page, p.name, 'b3')).toHaveClass(/st-waiting/);
  expect((await jobRows(page, p.ws)).map((r: any) => [r.id, r.state]).sort()).toEqual([['b1', 'running'], ['b2', 'failed'], ['b3', 'waiting']]);
  // One process per sweep: the first sweep already carried all three ids.
  const sweeps = sweepsOf(p);
  expect(sweeps.length).toBeGreaterThanOrEqual(1);
  expect(sweeps[0].split(' ').sort()).toEqual(['b1', 'b2', 'b3']);

  // One sweep sees the changes: one batched [runners] message (b2 keeps its failed state, so it is no change and stays out).
  const msgs = jobsMsgs(p.ws);
  p.set('b1', { state: 'done', progress: { done: 8, total: 8 } });
  p.set('b2', { state: 'failed', error: 'still gone' });
  p.set('b3', { state: 'stopped' });
  await expect(jobRow(page, p.name, 'b3')).toHaveClass(/st-stopped/);
  await expect.poll(() => jobsMsgs(p.ws).length).toBe(msgs.length + 1);
  const msg = jobsMsgs(p.ws).at(-1)!;
  for (const id of ['b1', 'b3']) expect(msg).toContain(id);
  expect(msg).toContain('running -> done');
  expect(msg).toContain('waiting -> stopped');
  await sleep(1500);
  expect(jobsMsgs(p.ws).length).toBe(msgs.length + 1); // no repeat for an unchanged state
});

test('the batch poll cadence: every sweep is the full id set, and the single-id mode still spawns one process per id', async ({ page }) => {
  // Both sources in ONE workspace: the jobs panel renders one row set, both pollers run on their own cadence.
  const name = uniq('cadence'), ws = await createWs(page, name);
  const b = fakeRunnerSource({ batch: true, batchPollS: 1, args: ['{ids}'] });
  const s = fakeRunnerSource({}); // the plain fake: pollS 1, args {id}
  await b.approve(page); await s.approve(page);
  await open(page, name);
  b.set('x1', { state: 'running' }); b.set('x2', { state: 'running' });
  s.set('y1', { state: 'running' }); s.set('y2', { state: 'running' });
  await watchRunners(page, ws, b.name, ['x1', 'x2']);
  await watchRunners(page, ws, s.name, ['y1', 'y2']);
  await expect(jobRow(page, b.name, 'x1')).toHaveClass(/st-running/);
  await expect(jobRow(page, s.name, 'y1')).toHaveClass(/st-running/);
  await sleep(3500); // at least two more polls of each
  const bs = sweepsOf(b), ss = sweepsOf(s);
  expect(bs.length).toBeGreaterThanOrEqual(3);
  for (const line of bs) expect(line.split(' ').sort(), `a batch sweep carries every due id, never a subset: ${line}`).toEqual(['x1', 'x2']);
  expect(ss.length).toBeGreaterThanOrEqual(3);
  for (const line of ss) expect(line.split(' ').length, `the single-id mode serves one id per process: ${line}`).toBe(1);
  expect(ss.length).toBeGreaterThanOrEqual(bs.length); // two ids polled each second against one sweep per second
  await post(page, '/api/workspaces/archive', { ws });
});

test('a batch sweep parses one result set into per-id rows and a new bind joins the next sweep', async ({ page }) => {
  const p = await jobsWorkspace(page, { batch: true, batchPollS: 1, args: ['{ids}'] });
  p.set('m1', { state: 'running', step: 'first' });
  await watchRunners(page, p.ws, p.name, ['m1']);
  await expect(jobRow(page, p.name, 'm1')).toHaveClass(/st-running/);
  // A new id joins between sweeps: the next sweep carries both, and each row applies its own part of the answer.
  p.set('m2', { state: 'waiting', step: 'needs a person' });
  await watchRunners(page, p.ws, p.name, ['m2']);
  await expect(jobRow(page, p.name, 'm2')).toHaveClass(/st-waiting/);
  const sweeps = sweepsOf(p);
  expect(sweeps.at(-1)!.split(' ').sort(), 'the fresh id joined the sweep').toEqual(['m1', 'm2']);
  expect(sweeps.every((l) => l.split(' ').includes('m1'))).toBe(true);
  expect(sweeps.some((l) => l.split(' ').includes('m2'))).toBe(true);
  await expect(jobRow(page, p.name, 'm1').locator('.step')).toHaveText('first');
  await expect(jobRow(page, p.name, 'm2').locator('.step')).toHaveText('needs a person');
});
