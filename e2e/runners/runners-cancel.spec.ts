// Optional cancel of a runner source: the approval card line and the warning on the APPROVE AGAIN row of the Runner sources list.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, tmp, post, say, events, callTool, fakeRunnerSource, jobsWorkspace, archivePolling } from '../helpers.ts';

test.afterEach(({ page }) => archivePolling(page));

const CANCEL = { cancel: { args: ['--cancel', '{id}'] } };
const shot = (name: string) => (process.env.SHOTS_DIR ? join(process.env.SHOTS_DIR, name) : undefined);

test('the approval card says the runner source can cancel jobs and shows the argv; without cancel there is no such line', async ({ page }) => {
  const name = uniq('cardc');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const withCancel = fakeRunnerSource(CANCEL, tmp('drafts')), plain = fakeRunnerSource({}, tmp('drafts'));
  await open(page, name);
  for (const d of [withCancel, plain]) expect(await callTool(page, ws, 'propose_runner_source', { name: d.name, dir: d.dir, report: 'runner-check OK' })).toContain('approval card is waiting');
  const card = page.locator(`#asks [data-runner-source="${withCancel.name}"]`);
  const line = card.locator('.warn', { hasText: 'Can cancel jobs' });
  await expect(line).toHaveText('Can cancel jobs (only when you or Jarvis ask): node fake.ts --cancel {id}');
  await expect(page.locator(`#asks [data-runner-source="${plain.name}"]`)).toBeVisible();
  await expect(page.locator(`#asks [data-runner-source="${plain.name}"] .warn`, { hasText: 'Can cancel jobs' })).toHaveCount(0);
  await card.locator('pre', { hasText: '── manifest.json' }).waitFor();
  await card.screenshot({ path: shot('job-cancel-card.png') });
});

test('the Runner sources list warns about cancel on the APPROVE AGAIN row of a changed runner source that can cancel', async ({ page }) => {
  const withCancel = fakeRunnerSource(CANCEL), plain = fakeRunnerSource({});
  for (const d of [withCancel, plain]) await d.approve(page);
  for (const d of [withCancel, plain]) appendFileSync(join(d.dir, 'fake.ts'), '\n// edited\n');
  for (const d of [withCancel, plain]) await expect.poll(async () => (await d.info(page)).status).toBe('changed');
  const wsName = uniq('apag');
  await createWs(page, wsName);
  await open(page, wsName);
  await page.waitForFunction('typeof openRunnerSources === "function" && es.readyState === 1');
  await page.evaluate(() => (window as any).openRunnerSources());
  const row = (name: string) => page.locator('#runnerList > div', { hasText: name });
  await expect(row(withCancel.name).getByRole('button', { name: 'APPROVE AGAIN' })).toBeVisible();
  await expect(row(withCancel.name).locator('.warn')).toHaveText('Can cancel jobs (only when you or Jarvis ask)');
  await expect(row(plain.name).getByRole('button', { name: 'APPROVE AGAIN' })).toBeVisible();
  await expect(row(plain.name).locator('.warn')).toHaveCount(0);
});

test('cancel by runnerId: cancel_runner and POST /api/runners/cancel run the command for that runner only; a runnerId of another source or workspace is refused and nothing runs', async ({ page }) => {
  const a = await jobsWorkspace(page, CANCEL), other = await jobsWorkspace(page, CANCEL);
  const mine = fakeRunnerSource(CANCEL);
  await mine.approve(page);
  const cancelled = (src: { jobs: string }) => { const f = join(src.jobs, 'cancelled.log'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n') : []; };
  await callTool(page, a.ws, 'watch_runners', { source: a.name, ids: ['x1', 'x2'] });
  await callTool(page, a.ws, 'watch_runners', { source: mine.name, ids: ['x1'] });
  await callTool(page, other.ws, 'watch_runners', { source: other.name, ids: ['x1'] });
  const list = async (ws: string) => (await (await page.request.get(`/api/runners?ws=${ws}`)).json()) as { runnerId: string; source: string; id: string }[];
  const rid = async (ws: string, source: string, id: string) => (await list(ws)).find((r) => r.source === source && r.id === id)!.runnerId;
  const x1 = await rid(a.ws, a.name, 'x1'), x2 = await rid(a.ws, a.name, 'x2');

  // the tool refuses another source's runnerId and another workspace's runnerId
  expect(await callTool(page, a.ws, 'cancel_runner', { source: a.name, runnerId: await rid(a.ws, mine.name, 'x1') })).toContain('is not a runner of runner source');
  expect(await callTool(page, a.ws, 'cancel_runner', { source: a.name, runnerId: await rid(other.ws, other.name, 'x1') })).toContain('is not a runner of runner source');
  const refused = await post(page, '/api/runners/cancel', { ws: a.ws, source: a.name, runnerId: await rid(other.ws, other.name, 'x1') });
  expect(refused.status()).toBe(404);
  expect([cancelled(a), cancelled(mine), cancelled(other)]).toEqual([[], [], []]);

  // the endpoint cancels x1 only
  const ok = await post(page, '/api/runners/cancel', { ws: a.ws, source: a.name, runnerId: x1 });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toEqual({ ok: true, state: 'stopped' });
  expect(cancelled(a)).toEqual(['x1']);
  // the tool cancels x2 only. A [runners] wake from the endpoint's or the tool's own poll ends with an empty
  // result turn, so wait for the tool output itself, not for the next result event of any kind.
  const oks = () => events(a.ws).filter((e) => e.type === 'result' && (e.text ?? '').includes('"ok": true')).length;
  const had = oks();
  await say(page, a.ws, `tool mcp__jarvis__cancel_runner ${JSON.stringify({ source: a.name, runnerId: x2 })}`, 'result');
  await expect.poll(oks).toBeGreaterThan(had);
  expect(cancelled(a)).toEqual(['x1', 'x2']);
  expect([cancelled(mine), cancelled(other)]).toEqual([[], []]);
});

test('Runners dialog from a workspace tab: a runner line has Cancel only when its type can cancel, and Cancel runs the command', async ({ page }) => {
  const a = await jobsWorkspace(page, CANCEL), plain = fakeRunnerSource();
  await plain.approve(page);
  await callTool(page, a.ws, 'watch_runners', { source: a.name, ids: ['c1'] });
  await callTool(page, a.ws, 'watch_runners', { source: plain.name, ids: ['p1'] });
  await page.goto('/');
  await page.waitForFunction('typeof openRunnerSources === "function" && es.readyState === 1');
  await page.evaluate(async (id) => { const W = window as any; await W.loadRunnerSources(); W.openRunnerSources((await (await fetch('/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, a.ws);
  const lines = page.locator('#runnerList .runner-line');
  await expect(lines).toHaveCount(2);
  await expect(lines.filter({ hasText: 'p1' }).locator('button[data-cancel]')).toHaveCount(0);
  await lines.filter({ hasText: 'c1' }).locator('button[data-cancel]').click();
  await expect.poll(() => { const f = join(a.jobs, 'cancelled.log'); return existsSync(f) ? readFileSync(f, 'utf8').trim() : ''; }).toContain('c1');
});
