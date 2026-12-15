// Optional cancel of a job source: the approval card line and the warning on the APPROVE AGAIN row of the Job sources list.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, tmp, callTool, fakeJobSource } from '../helpers.ts';

const CANCEL = { cancel: { args: ['--cancel', '{id}'] } };
const shot = (name: string) => (process.env.SHOTS_DIR ? join(process.env.SHOTS_DIR, name) : undefined);

test('the approval card says the job source can cancel jobs and shows the argv; without cancel there is no such line', async ({ page }) => {
  const name = uniq('cardc');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const withCancel = fakeJobSource(CANCEL, tmp('drafts')), plain = fakeJobSource({}, tmp('drafts'));
  await open(page, name);
  for (const d of [withCancel, plain]) expect(await callTool(page, ws, 'propose_job_source', { name: d.name, dir: d.dir, report: 'job-source-check OK' })).toContain('approval card is waiting');
  const card = page.locator(`#asks [data-job-source="${withCancel.name}"]`);
  const line = card.locator('.warn', { hasText: 'Can cancel jobs' });
  await expect(line).toHaveText('Can cancel jobs (only when you or Jarvis ask): node fake.ts --cancel {id}');
  await expect(page.locator(`#asks [data-job-source="${plain.name}"]`)).toBeVisible();
  await expect(page.locator(`#asks [data-job-source="${plain.name}"] .warn`, { hasText: 'Can cancel jobs' })).toHaveCount(0);
  await card.locator('pre', { hasText: '── manifest.json' }).waitFor();
  await card.screenshot({ path: shot('job-cancel-card.png') });
});

test('the Job sources list warns about cancel on the APPROVE AGAIN row of a changed job source that can cancel', async ({ page }) => {
  const withCancel = fakeJobSource(CANCEL), plain = fakeJobSource({});
  for (const d of [withCancel, plain]) await d.approve(page);
  for (const d of [withCancel, plain]) appendFileSync(join(d.dir, 'fake.ts'), '\n// edited\n');
  for (const d of [withCancel, plain]) await expect.poll(async () => (await d.info(page)).status).toBe('changed');
  const wsName = uniq('apag');
  await createWs(page, wsName);
  await open(page, wsName);
  await page.waitForFunction('typeof openJobSources === "function" && es.readyState === 1');
  await page.evaluate(() => (window as any).openJobSources());
  const row = (name: string) => page.locator('#jobSourceList > div', { hasText: name });
  await expect(row(withCancel.name).getByRole('button', { name: 'APPROVE AGAIN' })).toBeVisible();
  await expect(row(withCancel.name).locator('.warn')).toHaveText('Can cancel jobs (only when you or Jarvis ask)');
  await expect(row(plain.name).getByRole('button', { name: 'APPROVE AGAIN' })).toBeVisible();
  await expect(row(plain.name).locator('.warn')).toHaveCount(0);
});
