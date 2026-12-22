import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, tmp, open, jobsBlock, jobsWorkspace, watchRunners, showAllColumns, type Page } from '../helpers.ts';
import { caller, agentOf } from '../pipeline/panel-support.ts';

// The Jobs panel with two jobs and the Pipelines panel with three items, shared by the columns spec and scripts/shots/panel-shots.spec.ts.
export const TIX = `pipeline: tix
version: 2
source: {kind: list, items: [{id: t1, title: Fix login, link: "https://tracker.test/t1"}, {id: t2, title: Add export}, {id: t3, title: Rename the settings page so users find it}]}
goal: {done: 3}
pool: 3
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
export const block = (page: Page, pid: string) => page.locator(`#panels section.pn[data-panel="${pid}"]`);
export const popover = (page: Page) => page.locator('.cpop');
export const hiddenKey = (ws: string, id: string) => `jarvis.colhidden.${ws}.${id}`;
// A panel with two jobs (one failed with an error line; every Jobs column has a value) and a pipeline of three items (one escalated), wide.
export async function setup(page: Page) {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  p.set('e1', { state: 'failed', label: 'Eval one', startedAt: new Date(Date.now() - 3600_000).toISOString(), finishedAt: new Date().toISOString(), step: 'collect_coverage', detail: 'some detail', error: 'it broke badly', progress: { done: 1, total: 4 }, costUsd: 1.5 });
  p.set('e2', { state: 'running', label: 'Eval two', startedAt: new Date().toISOString(), step: 'collect_coverage', detail: 'other detail', progress: { done: 1, total: 4 }, costUsd: 1.5 });
  await watchRunners(page, p.ws, p.name, ['e1', 'e2']);
  const call = caller(page, p.ws);
  const f = join(tmp('panelcols'), 'tix.yaml'); writeFileSync(f, TIX);
  await call('pipeline_start', { spec: f });
  const J = jobsBlock(page), P = block(page, 'pipeline:tix');
  await expect(P.locator('li.pi')).toHaveCount(3);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(p.ws, 't2') });
  await expect(P.locator('.pwhy')).toHaveCount(1);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(J.locator('.ch .cb')).toBeVisible();
  await expect(P.locator('.ch .cb')).toBeVisible();
  const reload = async () => { await page.reload(); await open(page, p.wsName); await expect(P.locator('li.pi')).toHaveCount(3); await expect(J.locator('li.jr')).toHaveCount(2); };
  return { ...p, J, P, call, reload };
}
export const setHidden = (page: Page, ws: string, id: string, raw: string) => page.evaluate(([k, v]) => localStorage.setItem(k, v), [hiddenKey(ws, id), raw]);
