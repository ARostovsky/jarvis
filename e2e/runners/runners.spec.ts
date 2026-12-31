import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, open, uniq, tmp, post, say, events, callTool, fakeRunnerSource, jobRows, panelsOf, jobsBlock, jobRow, watchRunners, jobsWorkspace, onlyRunnerSources, archivePolling, DATA, type Page } from '../helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../runners-config-file.ts';

const block = jobsBlock, row = jobRow, watch = watchRunners, setup = jobsWorkspace;
const jobsMsgs = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && e.text.startsWith('[runners]')).map((e) => e.text as string);
const arbiterResults = (ws: string) => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length;
const act = (page: Page, ws: string, action: string, args: object = {}) => post(page, '/api/panels/action', { ws, panelId: 'jobs', action, ...args });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.afterEach(({ page }) => archivePolling(page));
// The workspaces of the Check now specs below: archived even when the test fails midway, so their 30 s polls never linger on the shared server.
const spun: string[] = [];
test.afterEach(async ({ page }) => { for (const ws of spun.splice(0)) await post(page, '/api/workspaces/archive', { ws }); });

test('prompt gating: no offer text and no propose_runner_source without notes; both with notes; never-poll rules in both', async ({ page }) => {
  const bare = await createWs(page, uniq('bare'));
  const withNotes = await createWs(page, uniq('withnotes'), { notes: tmp('notes') });
  const text = async (ws: string, opt: string) => {
    const before = events(ws).filter((e) => e.type === 'result').length;
    await say(page, ws, `option ${opt}`);
    await expect.poll(() => events(ws).filter((e) => e.type === 'result').length).toBeGreaterThan(before);
    return events(ws).filter((e) => e.type === 'result').at(-1).text as string;
  };
  const [bareTools, bareRules, notesTools, notesRules] = [await text(bare, 'allowedTools'), await text(bare, 'systemPrompt'), await text(withNotes, 'allowedTools'), await text(withNotes, 'systemPrompt')];
  for (const t of ['list_runner_sources', 'watch_runners', 'clear_runners', 'runners_status']) { expect(bareTools).toContain(`mcp__jarvis__${t}`); expect(notesTools).toContain(`mcp__jarvis__${t}`); }
  expect(bareTools).not.toContain('propose_runner_source');
  expect(notesTools).toContain('mcp__jarvis__propose_runner_source');
  for (const r of [bareRules, notesRules]) {
    expect(r).toContain('Never check a watched job yourself');
    expect(r).toContain('Never spawn an agent or send an agent a message only to check');
  }
  expect(bareRules).not.toContain('runners.md');
  expect(bareRules).not.toContain('templates/runner-source'); // the runner-source offer rules still need a notes folder
  expect(bareRules).toContain('templates/metric-collector/SKILL.md'); // the collector offer rules now work without one
  expect(bareRules).toContain('needs a notes folder');
  expect(notesRules).toContain('runners.md');
  expect(notesRules).toContain('SKILL.md');
  expect(notesRules).toContain('templates/pipelines/SKILL.md'); // the arbiter can brief an agent that writes a pipeline spec
  expect(bareRules).not.toContain('templates/pipelines/SKILL.md'); // and cannot without a notes folder
});

test('propose_runner_source shows the card, Approve installs it and the arbiter is told', async ({ page }) => {
  const notes = tmp('notes'), name = uniq('prop');
  const ws = await createWs(page, name, { notes });
  const draft = fakeRunnerSource({}, tmp('drafts'));
  await open(page, name);
  const out = await callTool(page, ws, 'propose_runner_source', { name: draft.name, dir: draft.dir, report: 'runner-check OK' });
  expect(out).toContain('approval card is waiting');
  const card = page.locator(`#asks [data-runner-source="${draft.name}"]`);
  await expect(card).toBeVisible();
  expect(await draft.info(page)).toBeUndefined(); // nothing installed before the click
  await expect(card.locator('pre', { hasText: '── manifest.json' })).toContainText('manifest.json'); // the files are on the card before Approve works
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveAttribute('title', 'Settings, 1 proposal waiting for approval');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  await expect(page.locator('#runners .md-list')).toContainText(`${draft.name}`); // pending proposals are listed in the dialog
  await page.locator('#runners .dlg-foot').getByRole('button', { name: 'Close' }).click(); // the clean footer closes the dialog
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await draft.info(page))?.status).toBe('approved');
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.startsWith(`[runner sources] The user approved runner source ${draft.name}`))).toBe(true);
});

test('Runners dialog keeps unsaved switch changes over a refresh and an all-on save stores []', async ({ page }) => {
  const name = uniq('dlg');
  const ws = await createWs(page, name);
  const [a, b] = [fakeRunnerSource(), fakeRunnerSource()];
  await a.approve(page); await b.approve(page);
  await open(page, name);
  const openDlg = async () => page.evaluate(async (id) => { const W = window as any; await W.loadRunnerSources(); W.openRunnerSources((await (await fetch('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)); }, ws);
  await openDlg();
  const row = page.locator(`#runners .md-row[data-name="${a.name}"]`);
  const sw = page.locator('#runners .md-detail [role=switch]');
  await row.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(row).toHaveClass(/chg/);
  await page.evaluate(() => (window as any).loadRunnerSources()); // a refresh while the dialog is open
  await expect(row).toHaveClass(/chg/); // the edit survives the rebuild
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await sw.click(); // everything back on
  // the row is clean again: the footer is one active Close, no Cancel, no Save & Close
  await expect(page.locator('#runners .dlg-foot').getByRole('button', { name: 'Close' })).toBeEnabled();
  await expect(page.locator('#runners .dlg-foot').getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(page.locator('#runners .dlg-foot').getByRole('button', { name: 'Save & Close' })).toHaveCount(0);
  await page.locator('#runners .dlg-x').click();
  await expect(page.locator('#runners')).not.toBeVisible();
  const w = (await (await page.request.get('/api/workspaces')).json()).workspaces.find((x: any) => x.id === ws);
  expect(w.runnerSources ?? []).toEqual([]); // no list stored: all approved, the empty-list meaning is kept
});

test('Reject sends the reason to the arbiter and installs nothing', async ({ page }) => {
  const name = uniq('rej');
  const ws = await createWs(page, name, { notes: tmp('notes') });
  const draft = fakeRunnerSource({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_runner_source', { name: draft.name, dir: draft.dir, report: 'ok' });
  const card = page.locator(`#asks [data-runner-source="${draft.name}"]`);
  const reason = card.getByPlaceholder('Reason (optional)');
  // N6O-2: the runner-source ask input keeps the look the composer draft rule used to give every input
  await expect(reason).toHaveCSS('padding', '6px 10px');
  await expect(reason).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(reason).toHaveCSS('border-top-width', '1px');
  await expect(reason).toHaveCSS('font-family', 'Rajdhani, sans-serif');
  await reason.fill('polls too often');
  await card.getByRole('button', { name: 'Reject' }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.includes(`rejected runner source ${draft.name}`) && e.text.includes('polls too often'))).toBe(true);
  expect(await draft.info(page)).toBeUndefined();
});

test('propose_runner_source with a folder inside the notes folder is a tool error', async ({ page }) => {
  const notes = tmp('notes'), name = uniq('innotes');
  const ws = await createWs(page, name, { notes });
  const draft = fakeRunnerSource({}, notes);
  const out = await callTool(page, ws, 'propose_runner_source', { name: draft.name, dir: draft.dir, report: 'ok' });
  expect(out).toMatch(/notes folder/);
  await open(page, name);
  await expect(page.locator(`#asks [data-runner-source="${draft.name}"]`)).toHaveCount(0);
});

test('watch_runners pins the jobs panel above the chat, a failure gives one batched [runners] message and no turn per poll', async ({ page }) => {
  const p = await setup(page);
  const link = 'https://example.test/run/r1';
  p.set('r1', { state: 'running', step: 'train', progress: { done: 2, total: 8 }, link });
  p.set('r2', { state: 'running' });
  const out = await watch(page, p.ws, p.name, ['r1', 'r2'], { r1: 'Nightly train' });
  expect(out).toContain('"id": "r1"'); // one runner per id, with its runnerId
  expect(out).toContain('"id": "r2"');
  expect((out.match(/"runnerId": "[0-9a-f]{16}"/g) ?? []).length).toBe(2);
  await expect(block(page)).toBeVisible();
  const box = await page.locator('#panels').boundingBox(), log = await page.locator('#log').boundingBox();
  expect(box!.y).toBeLessThan(log!.y); // above the chat log
  const r1 = row(page, p.name, 'r1');
  await expect(r1).toContainText('Nightly train');
  await expect(r1.locator('a.id')).toHaveAttribute('href', link);
  await expect(r1.locator('.prog .bar')).toHaveAttribute('title', '2 of 8 Running');

  // Polls without a state change: rows move, the arbiter gets no turn and no message.
  const results = arbiterResults(p.ws);
  p.set('r1', { state: 'running', step: 'train', progress: { done: 5, total: 8 }, link });
  await expect(r1.locator('.prog .bar')).toHaveAttribute('title', '5 of 8 Running');
  await sleep(2500); // at least two more polls
  expect(jobsMsgs(p.ws)).toEqual([]);
  expect(arbiterResults(p.ws)).toBe(results);

  // Two jobs change in one poll: one message with both lines.
  writeFileSync(join(p.jobs, '.hold'), '');
  p.set('r1', { state: 'failed', error: 'CUDA out of memory' });
  p.set('r2', { state: 'done' });
  rmSync(join(p.jobs, '.hold'));
  await expect(r1).toHaveClass(/st-failed/);
  await expect(row(page, p.name, 'r2')).toHaveClass(/st-done/);
  const xb = row(page, p.name, 'r2').locator('.x .xb'); // the remove button of an ended row carries no frame, the muted glyph reads bare
  await expect(xb).toBeVisible();
  await expect(xb).toHaveCSS('border-top-width', '0px');
  await expect(xb).toHaveCSS('border-left-width', '0px');
  await expect.poll(() => jobsMsgs(p.ws).length).toBe(1);
  const msg = jobsMsgs(p.ws)[0];
  expect(msg).toContain('r1 ("Nightly train")');
  expect(msg).toContain('running -> failed');
  expect(msg).toContain('CUDA out of memory');
  expect(msg).toContain('r2');
  expect(msg).toContain('running -> done');
  await sleep(2500);
  expect(jobsMsgs(p.ws).length).toBe(1); // no repeat for an unchanged state
});

test('rows whose ids share a long prefix: labels stay visible, the id is whole in the DOM and CSS cuts it at the end when the column is narrow', async ({ page }) => {
  const p = await setup(page);
  const ids = ['evalx-ijpl-73459-20261208-171906-dfab', 'evalx-ijpl-73459-20261208-171928-bcc1', 'evalx-ijpl-73459-20261208-171950-a01e', 'evalx-ijpl-73459-20261208-172011-9f3d', 'evalx-ijpl-73459-20261208-172033-c7b2'];
  for (const id of ids) p.set(id, { state: 'running', link: `https://example.test/run/${id}` });
  const labels = Object.fromEntries(ids.map((id, i) => [id, `Fable 5.2 k${i}`]));
  await watch(page, p.ws, p.name, ids, labels);
  const texts: string[] = [];
  for (const id of ids) {
    const r = row(page, p.name, id), a = r.locator('.l2 a');
    await expect(r.locator('.lab')).toHaveText(labels[id]);
    await expect(a).toHaveText(id); // no cut in JS
    await expect(a).toHaveAttribute('title', id);
    await expect(a).toHaveCSS('text-overflow', 'ellipsis');
    texts.push(await r.locator('.lab').innerText());
  }
  expect(new Set(texts).size).toBe(ids.length);
  const a = row(page, p.name, ids[0]).locator('.l2 a');
  const cut = () => a.evaluate((el) => el.scrollWidth > el.clientWidth);
  const widen = async (dx: number) => { const g = (await page.locator('#pgrip').boundingBox())!, y = g.y + g.height / 2, x = g.x + g.width / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - dx, y, { steps: 5 }); await page.mouse.up(); };
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 440 })); // the app's own geometry path (testhooks): the narrow drag floor
  expect(await cut()).toBe(true); // the 440px panel: one line per run, the label stays visible and the id clips with its ellipsis (the whole id in the title)
  await widen(700);
  await expect(page.locator('#panels')).toHaveCSS('display', 'flex');
  await expect.poll(async () => (await page.locator('#panels').boundingBox())!.width).toBeGreaterThan(640); // widened: the columns layout
  expect(await cut()).toBe(false); // the Id column is content-sized now: the whole id stays visible, no cut
  // as dragged by the column handle. A redraw of the panel (every poll) resets a width that is not stored, so set it and measure in one step, retried until a measurement saw it
  await expect.poll(() => a.evaluate((el) => { el.closest<HTMLElement>('.pn-body')!.style.setProperty('--col-id', '80px'); return el.scrollWidth > el.clientWidth; })).toBe(true);
  await expect(a).toHaveText(ids[0]);
});

test('a failing runner source: a stale chip on its filter item, the error in the banner of the selected runner', async ({ page }) => {
  const p = await setup(page);
  p.set('ok-1', { state: 'running' });
  await watch(page, p.ws, p.name, ['ok-1']);
  await expect(row(page, p.name, 'ok-1')).toHaveClass(/st-running/);
  await watch(page, p.ws, p.name, ['fail-1']);
  await expect(block(page)).toHaveClass(/\bstale\b/);
  const b = fakeRunnerSource(); // a second runner with a row: the filter button needs two occupied runners
  await b.approve(page);
  b.set('b1', { state: 'running', label: 'Healthy' });
  await watch(page, p.ws, b.name, ['b1']);
  await onlyRunnerSources(page, () => [p.name, b.name]); await page.evaluate(() => (window as any).loadRunnerSources()); // the shared server holds other tests' sources
  await expect(block(page).locator('.pn-note, .jb')).toHaveCount(0); // All runners: the state lives in the filter item
  await block(page).locator('button.jf').click();
  const item = page.locator('.jf-pop .jf-it', { hasText: p.name });
  await expect(item.locator('.chip.warn')).toHaveText('stale');
  await item.click();
  await expect(block(page).locator('.jb')).toContainText('backend refused the request');
  await expect(row(page, p.name, 'fail-1')).toBeVisible();
  const status = (await panelsOf(page, p.ws)).find((x) => x.panelId === 'jobs').status;
  expect(status.ok).toBe(false);
  expect(status.error).toContain('backend refused');
});

test('unknown fields are ignored; a schema 2 runner source shows its error in the banner of the selected runner', async ({ page }) => {
  const p = await setup(page);
  p.set('extra-1', { state: 'running', label: 'Has extras' });
  await watch(page, p.ws, p.name, ['extra-1']);
  await expect(row(page, p.name, 'extra-1')).toContainText('Has extras');
  await expect(block(page)).not.toHaveClass(/\bstale\b/);
  expect(Object.keys((await jobRows(page, p.ws))[0]).sort()).not.toContain('flavour');
  await watch(page, p.ws, p.name, ['v2-1']);
  await expect(block(page)).toHaveClass(/\bstale\b/);
  const b = fakeRunnerSource(); // a second runner with a row: the filter button needs two occupied runners
  await b.approve(page);
  b.set('b1', { state: 'running', label: 'Healthy' });
  await watch(page, p.ws, b.name, ['b1']);
  await onlyRunnerSources(page, () => [p.name, b.name]); await page.evaluate(() => (window as any).loadRunnerSources());
  await block(page).locator('button.jf').click();
  await page.locator('.jf-pop .jf-it', { hasText: p.name }).click();
  await expect(block(page).locator('.jb')).toContainText('schema 2');
});

test('runner sources dialog: Approve again of a changed runner source works with one click and shows a rejection', async ({ page }) => {
  const p = await setup(page);
  appendFileSync(join(p.dir, 'fake.ts'), '\n// edited\n');
  await expect.poll(async () => (await p.info(page)).status).toBe('changed');
  await page.goto('/');
  await page.waitForFunction('typeof openRunnerSources === "function" && es.readyState === 1');
  await page.evaluate(() => (window as any).openRunnerSources());
  const row = page.locator(`#runners .md-row[data-name="${p.name}"]`);
  await expect(row.locator('.chip')).toHaveText('Changed');
  await row.click();
  const ap = page.locator('#runners .md-detail').getByRole('button', { name: 'Approve' });
  await expect(ap).toBeEnabled(); // no FILES click first: the files load with the row
  // the first approve carries a hash that matches nothing: the server refuses. Editing the files instead raced with the list refresh, which could swap in a button with the new hash
  let sent = 0;
  await page.route('**/api/runner-sources/approve', (r) => r.continue(sent++ ? undefined : { postData: JSON.stringify({ ...r.request().postDataJSON(), hash: '0'.repeat(64) }) }));
  await ap.click();
  await expect(page.locator('#toast')).toContainText('The files changed. Read them again.');
  await page.evaluate(() => (window as any).loadRunnerSources());
  await ap.click();
  await expect.poll(async () => (await p.info(page)).status).toBe('approved');
});

test('runner sources dialog: a changed runner source with files, screenshot and a long description keeps its row readable', async ({ page }) => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const p = await setup(page);
  const m = JSON.parse(readFileSync(join(p.dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(p.dir, 'screenshot.png'), PNG);
  writeFileSync(join(p.dir, 'long.ts'), `// ${'x'.repeat(400)}\n`); // an unbreakable wide line in the files view
  writeFileSync(join(p.dir, 'manifest.json'), JSON.stringify({ ...m, screenshot: 'screenshot.png', description: 'ZenML pipeline runs: state, current step and a long tail of words so the status line needs more than one line of the dialog' }));
  await expect.poll(async () => (await p.info(page)).status).toBe('changed');
  await page.setViewportSize({ width: 1480, height: 1880 });
  await page.goto('/');
  await page.waitForFunction('typeof openRunnerSources === "function" && es.readyState === 1');
  await page.evaluate(() => (window as any).openRunnerSources());
  const row = page.locator(`#runners .md-row[data-name="${p.name}"]`);
  await expect(row.locator('.chip')).toHaveText('Changed');
  await expect(row.locator('.md-sub')).toHaveCSS('text-overflow', 'ellipsis'); // one line, the full text in the title
  await expect(row.locator('.md-sub')).toHaveAttribute('title', /ZenML pipeline runs/);
  await row.click();
  await expect(page.locator('#runners .md-detail a.rd-shot img')).toBeVisible(); // the Settings tab keeps the screenshot link
  await page.locator('#runners .md-detail').getByRole('tab', { name: 'Files' }).click(); // the code lives on the Files tab
  const pre = page.locator('#runners .md-detail .code-pre');
  await page.locator('#runners .md-detail .code-tab', { hasText: 'long.ts' }).click();
  await expect.poll(() => pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0); // the wide line scrolls, nothing wraps
});

test('editing an installed runner source file asks for approval again and stops polling until then', async ({ page }) => {
  const p = await setup(page);
  p.set('c1', { state: 'running' });
  await watch(page, p.ws, p.name, ['c1']);
  await expect(row(page, p.name, 'c1')).toHaveClass(/st-running/);
  appendFileSync(join(p.dir, 'fake.ts'), '\n// edited\n');
  p.set('c1', { state: 'failed', error: 'late' });
  const b = fakeRunnerSource(); // a second runner with a row, watched after c1 so jobRows()[0] stays c1: the filter button needs two occupied runners
  await b.approve(page);
  b.set('b1', { state: 'running', label: 'Healthy' });
  await watch(page, p.ws, b.name, ['b1']);
  await onlyRunnerSources(page, () => [p.name, b.name]); await page.evaluate(() => (window as any).loadRunnerSources());
  await block(page).locator('button.jf').click();
  await page.locator('.jf-pop .jf-it', { hasText: p.name }).click();
  await expect(block(page).locator('.jb')).toContainText('files changed, approve again'); // the banner of the selected runner names the reason
  await expect(block(page).getByRole('button', { name: 'Approve again' })).toHaveCount(0); // the panel rows are read only: approval lives in the Runners dialog
  await expect.poll(async () => (await p.info(page)).status).toBe('changed');
  await expect.poll(() => jobsMsgs(p.ws).some((m) => m.includes('files changed'))).toBe(true);
  await sleep(2500);
  expect((await jobRows(page, p.ws))[0].state).toBe('running'); // not polled while unapproved
  const info = await p.info(page);
  expect((await post(page, '/api/runner-sources/approve', { name: p.name, hash: info.hash })).ok()).toBe(true);
  await act(page, p.ws, 'refresh');
  await expect(row(page, p.name, 'c1')).toHaveClass(/st-failed/);
  await expect(block(page).locator('.jb')).toContainText('1 job failed'); // the stale banner is gone, the selected runner's failed job counts
});

// Check now must not ride the round: the action acks at once, so the spinner clears in a blink however slow
// the runner source is. Both cases below use a source whose call lingers 3 s past its answer (a round ends at
// the process exit): a refresh that awaited its round held the spinner that whole time, and on the empty panel
// the old rerender race (the round's own panel event replaced the record the spinner's rerender cleared) could
// wedge the busy button until a minute boundary repainted it. The forced round still runs behind the ack, and
// the pollS of 30 s proves it: its change lands in seconds, never on the poll timer.
const slowSource = async (page: Page) => {
  const p = fakeRunnerSource({ pollS: 30, timeoutS: 10 });
  appendFileSync(join(p.dir, 'fake.ts'), '\nawait new Promise((r) => setTimeout(r, 3000));\n');
  await p.approve(page);
  return p;
};
const spunWs = async (page: Page) => {
  const name = uniq('spn');
  const ws = await createWs(page, name);
  spun.push(ws);
  await open(page, name);
  return { ws, name };
};

test('Check now on an empty Jobs panel: the spinner clears at once while the forced round polls the invisible rows', async ({ page }) => {
  test.setTimeout(90_000);
  const p = await slowSource(page);
  const { ws, name } = await spunWs(page);
  // A pre-assembly payload, the live shape of the bug: the panel holds only pipeline watch rows. They restore
  // into the poller (load keeps non-check rows), render nothing (every row is a hidden parent) and are still polled.
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const hidden = [1, 2].map((n) => ({ id: `w${n}`, source: p.name, state: 'queued', parent: `@pipelines:spn/${n}:go`, label: `hidden ${n}` }));
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), JSON.stringify({ type: 'panel', at: Date.now(), panelId: 'jobs', kind: 'jobs', title: 'Jobs', data: { rows: hidden } }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  await expect(block(page)).toBeVisible({ timeout: 15_000 });
  await expect(block(page).locator('li.jr')).toHaveCount(0); // empty: both restored rows are hidden pipeline watches
  await expect.poll(async () => (await jobRows(page, ws)).map((r: any) => r.state), { timeout: 15_000 }).toEqual(['running', 'running']); // the start round read the files
  await block(page).locator('.pn-tog').click(); // the empty panel folds: open it, so the head shows Check now
  const btn = block(page).getByRole('button', { name: 'Check now' });
  await expect(btn).toBeVisible();
  p.set('w1', { state: 'done' });
  await btn.click();
  await expect(btn).toBeEnabled({ timeout: 1500 }); // the reply never rides the 3 s round, and no rerender race wedges it
  await expect.poll(async () => (await jobRows(page, ws)).map((r: any) => r.state), { timeout: 10_000 }).toEqual(['done', 'running']); // the forced round ran behind the ack
});

test('Check now with rows: an unchanged round and a round that lands a change both clear the spinner at once', async ({ page }) => {
  test.setTimeout(90_000);
  const p = await slowSource(page);
  const { ws } = await spunWs(page);
  p.set('v1', { state: 'running', label: 'Run one' });
  await watch(page, ws, p.name, ['v1']); // the watch call itself rides its own 3 s round
  await expect(row(page, p.name, 'v1')).toBeVisible();
  const btn = block(page).getByRole('button', { name: 'Check now' });
  await btn.click(); // nothing changed: the forced round re-reads the same state
  await expect(btn).toBeEnabled({ timeout: 1500 }); // the reply never rides the round, changed rows or not
  await expect.poll(async () => !((await panelsOf(page, ws)).find((x: any) => x.panelId === 'jobs')?.status?.detail ?? []).some((d: any) => d.busy), { timeout: 15_000 }).toBe(true); // the round behind the ack ended
  p.set('v1', { state: 'failed', error: 'late' });
  await btn.click();
  await expect(btn).toBeEnabled({ timeout: 1500 });
  await expect(row(page, p.name, 'v1')).toHaveClass(/st-failed/, { timeout: 10_000 }); // the forced round ran now, not on the 30 s poll
});

test('× and Clear done remove rows, and a reload keeps what is left', async ({ page }) => {
  const p = await setup(page);
  p.set('d1', { state: 'done' }); p.set('d2', { state: 'failed', error: 'x' }); p.set('d3', { state: 'running' });
  await watch(page, p.ws, p.name, ['d1', 'd2', 'd3']);
  await expect(row(page, p.name, 'd2')).toHaveClass(/st-failed/);
  for (const id of ['d1', 'd2', 'd3']) { // every row reserves the 28px cross slot, ended rows carry the button in it
    const slot = (await row(page, p.name, id).locator('.x').boundingBox())!;
    expect(Math.abs(slot.width - 28)).toBeLessThanOrEqual(1);
    const rb = (await row(page, p.name, id).boundingBox())!;
    expect(slot.y).toBeGreaterThanOrEqual(rb.y - 0.5); expect(slot.y + slot.height).toBeLessThanOrEqual(rb.y + rb.height + 0.5);
  }
  await row(page, p.name, 'd1').getByRole('button', { name: /^Remove/ }).click();
  await expect(row(page, p.name, 'd1')).toHaveCount(0);
  expect((await act(page, p.ws, 'bogus')).status()).toBe(400);
  expect((await act(page, p.ws, 'clear')).ok()).toBe(true);
  await expect(row(page, p.name, 'd2')).toHaveCount(0);
  await page.reload();
  await expect(block(page)).toBeVisible();
  await expect(block(page).locator('li.jr')).toHaveCount(1);
  await expect(row(page, p.name, 'd3')).toBeVisible();
  expect((await jobRows(page, p.ws)).map((r) => r.id)).toEqual(['d3']);
});

test('a slow field shows no value, then the value with its fetch time; fast polls leave it alone', async ({ page }) => {
  const p = await setup(page, { slow_fields: { cost: '2s' } });
  p.set('s1', { state: 'running' });
  await watch(page, p.ws, p.name, ['s1']);
  await expect(row(page, p.name, 's1')).toHaveClass(/st-running/);
  await expect(row(page, p.name, 's1').locator('.cost')).toHaveCount(0);
  p.set('s1', { state: 'running', costUsd: 12.4 });
  const cost = row(page, p.name, 's1').locator('.cost');
  await expect(cost).toHaveText('$12.40', { timeout: 15_000 }); // the fetch time moved into the title
  await expect(cost).toHaveAttribute('title', /^Cost as of \d\d:\d\d$/);
});

test('with a long slow interval fast polls never touch the slow value', async ({ page }) => {
  const p = await setup(page, { slow_fields: { cost: '1h' } });
  p.set('s2', { state: 'running', costUsd: 12.4 });
  await watch(page, p.ws, p.name, ['s2']);
  const cost = row(page, p.name, 's2').locator('.cost');
  await expect(cost).toHaveText('$12.40');
  await expect(cost).toHaveAttribute('title', /^Cost as of \d\d:\d\d$/);
  const asOf = (await jobRows(page, p.ws))[0].asOf;
  p.set('s2', { state: 'running', costUsd: 99, step: 'later' });
  await expect(row(page, p.name, 's2').locator('.step')).toHaveText('later'); // a fast poll ran
  await sleep(1500);
  await expect(cost).toHaveText('$12.40');
  expect((await jobRows(page, p.ws))[0].asOf).toEqual(asOf);
});

test('absent fields are not in the DOM at all', async ({ page }) => {
  const p = await setup(page);
  p.set('bare-1', { state: 'running' });
  p.set('full-1', { state: 'running', step: 'eval', progress: { done: 1, total: 4 }, costUsd: 3.5, link: 'https://example.test/x', error: 'warn text' });
  await watch(page, p.ws, p.name, ['bare-1', 'full-1']);
  await expect(row(page, p.name, 'full-1').locator('.cost')).toHaveText('$3.50'); // no slow field: no "as of" title
  for (const sel of ['.cost', '.bar', '.step', 'a.id', '.err']) await expect(row(page, p.name, 'full-1').locator(sel)).toHaveCount(1);
  for (const sel of ['.cost', '.asof', '.bar', '.cnt', '.step', 'a', '.err', 'button']) await expect(row(page, p.name, 'bare-1').locator(sel)).toHaveCount(0);
  await expect(row(page, p.name, 'bare-1').locator('.l2 > *')).toHaveCount(1); // the runner column only: the id is on the first line
  await expect(row(page, p.name, 'bare-1').locator('.runner-source')).toHaveText(p.name);
  const ink = await row(page, p.name, 'bare-1').evaluate((li) => [li.querySelector('.runner-source')!, li.querySelector('.lab')!].map((e) => { const s = getComputedStyle(e); return `${s.color}/${s.opacity}`; }));
  expect(ink[0]).toEqual(ink[1]); // the runner cell sits on the title's ink tier, never muted
});

test('the progress bar is vertically centered with the row text', async ({ page }) => {
  const p = await setup(page);
  p.set('c-1', { state: 'running', step: 'eval', progress: { done: 1, total: 8 } });
  p.set('c-2', { state: 'running', step: 'eval', progress: { done: 4, total: 8 } });
  await watch(page, p.ws, p.name, ['c-1', 'c-2']);
  const mid = (r: { y: number; height: number }) => r.y + r.height / 2;
  for (const id of ['c-1', 'c-2']) {
    const r = row(page, p.name, id);
    const bar = (await r.locator('.bar').boundingBox())!;
    const lab = (await r.locator('.lab').boundingBox())!;
    if ((await r.boundingBox())!.width >= 640) expect(Math.abs(mid(bar) - mid(lab))).toBeLessThanOrEqual(1); // one-line layout: same line as the name
  }
});

test('the × button is vertically centered in every row variant, wide and narrow', async ({ page }) => {
  const p = await setup(page);
  const long = 'a very long step name that has to be cut short with an ellipsis because it never fits '.repeat(3);
  p.set('x-fail', { state: 'failed', error: 'boom' }); p.set('x-short', { state: 'done', step: 'merged' }); p.set('x-long', { state: 'done', step: long, label: 'Long step' });
  p.set('x-run', { state: 'running', step: 'eval', progress: { done: 3, total: 8 } }); p.set('x-fin', { state: 'done', progress: { done: 8, total: 8 }, costUsd: 1.5 });
  const ids = ['x-fail', 'x-short', 'x-long', 'x-run', 'x-fin'];
  await watch(page, p.ws, p.name, ids);
  const mid = (r: { y: number; height: number }) => r.y + r.height / 2;
  for (const [width, shot] of [[760, 'wide'], [440, 'narrow']] as const) { // the panel is a container: 640px and up is the one-line grid, below it the stacked rows
    await page.evaluate((w) => (window as any).setPanel({ ...(window as any).panelBox, w }), width); // the app's own geometry path (testhooks)
    await expect(block(page)).toBeVisible();
    expect((await block(page).boundingBox())!.width >= 640).toBe(width >= 640);
    for (const id of ids) {
      const r = row(page, p.name, id);
      await expect(r).toBeVisible();
      const rb = (await r.boundingBox())!;
      if (id === 'x-run') { await expect(r.getByRole('button', { name: /^Remove/ })).toHaveCount(0); continue; } // a running job has no ×
      const xb = (await r.getByRole('button', { name: /^Remove/ }).boundingBox())!;
      expect(Math.abs(mid(xb) - mid(rb)), `${id} at ${width}px: × at ${mid(xb)}, row at ${mid(rb)}`).toBeLessThanOrEqual(1);
    }
    if (process.env.SHOTS) await block(page).screenshot({ path: join(process.env.SHOTS, `x-center-${shot}.png`) });
  }
});

test('progress bars have one width and no text whatever the step total', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await setup(page);
  const totals: [string, number, number][] = [['t1', 1, 1], ['t6', 3, 6], ['t8', 5, 8], ['t12', 7, 12], ['t20', 9, 20], ['t50', 25, 50], ['t0', 0, 8]];
  for (const [id, done, total] of totals) p.set(id, { state: 'running', step: 'eval', progress: { done, total } });
  await watch(page, p.ws, p.name, totals.map(([id]) => id));
  for (const [id, done, total] of totals) {
    const r = row(page, p.name, id);
    const bar = (await r.locator('.bar').boundingBox())!;
    expect(Math.round(bar.width)).toBe(56); // one thin bar, its fill is the share of the total
    expect(Math.round(bar.height)).toBe(4);
    await expect(r.locator('.prog')).toHaveText(''); // no text in the cell
    await expect(r.locator('.bar')).toHaveAttribute('title', `${done} of ${total} Running`);
    const fill = (await r.locator('.bar i').boundingBox())!;
    expect(Math.abs(fill.width - 56 * done / total)).toBeLessThanOrEqual(1);
  }
});

test('clear_runners keepCurrent leaves only the unfinished rows; agents never get watch_runners or clear_runners', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const p = await setup(page, {}, { project: repo });
  p.set('k1', { state: 'running' }); p.set('k2', { state: 'done' }); p.set('k3', { state: 'failed' }); p.set('k4', { state: 'waiting' });
  await watch(page, p.ws, p.name, ['k1', 'k2', 'k3', 'k4']);
  await expect(row(page, p.name, 'k3')).toHaveClass(/st-failed/);
  const out = await callTool(page, p.ws, 'clear_runners', { keepCurrent: true });
  expect(out).toContain('"removed": 2');
  await expect(block(page).locator('li.jr')).toHaveCount(2);
  expect((await jobRows(page, p.ws)).map((r) => r.id).sort()).toEqual(['k1', 'k4']);
  expect(await callTool(page, p.ws, 'clear_runners', {})).toMatch(/give ids/);
  expect(await callTool(page, p.ws, 'clear_runners', { ids: ['k4'] })).toContain('"removed": 1');

  expect((await say(page, p.ws, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"option allowedTools"}')).ok()).toBe(true);
  const helper = () => events(p.ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent.id;
  await expect.poll(() => helper()).toBeTruthy();
  await expect.poll(() => events(p.ws).some((e) => e.type === 'routed' && e.from === helper() && e.finish === true)).toBe(true); // the turn ended and reported: the header-only finish line
  const tools = String(events(p.ws).find((e) => e.type === 'text' && e.agentId === helper() && String(e.text).startsWith('allowedTools='))?.text ?? '');
  expect(tools).toMatch(/^allowedTools=/); // the worker dumped its allowedTools, the body behind the finish header
  for (const t of ['watch_runners', 'clear_runners', 'runners_status', 'propose_runner_source']) expect(tools).not.toContain(t);
});

test('watch_runners refuses an unapproved runner source and a bad id', async ({ page }) => {
  const draft = fakeRunnerSource(); // placed, not approved
  const ws = await createWs(page, uniq('refuse'));
  expect(await callTool(page, ws, 'watch_runners', { source: draft.name, ids: ['a'] })).toMatch(/not approved/);
  await draft.approve(page);
  expect(await callTool(page, ws, 'watch_runners', { source: draft.name, ids: ['bad id'] })).toMatch(/id not accepted/);
  expect(await callTool(page, ws, 'watch_runners', { source: 'no-such-runner-source', ids: ['a'] })).toMatch(/unknown runner source/);
});

// A restart needs a server of its own, as in resume.spec.ts.
test.describe('restart', () => {
  const PORT = MAIN_PORT + 1000, URL = `http://127.0.0.1:${PORT}`;
  const data = tmp('jobs-restart');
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

  test('after a restart the rows are still there and an unfinished job is polled again', async ({ page }) => {
    const runnerSources = tmp('runner-sources');
    const p = fakeRunnerSource({}, runnerSources);
    await start(runnerSources);
    const o = { headers: { origin: URL } };
    const hash = (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((x: any) => x.name === p.name).hash;
    expect((await page.request.post('/api/runner-sources/approve', { ...o, data: { name: p.name, hash } })).ok()).toBe(true);
    const name = uniq('restart');
    const ws = (await (await page.request.post('/api/workspaces', { ...o, data: { name } })).json()).id;
    p.set('u1', { state: 'running', label: 'Long run' }); p.set('u2', { state: 'done' });
    await page.request.post('/api/say', { ...o, data: { ws, text: `tool mcp__jarvis__watch_runners ${JSON.stringify({ source: p.name, ids: ['u1', 'u2'] })}` } });
    const rows = async () => (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).find((x: any) => x.panelId === 'jobs')?.data.rows ?? [];
    await expect.poll(async () => (await rows()).map((r: any) => `${r.id}:${r.state}`).sort()).toEqual(['u1:running', 'u2:done']);

    await page.goto('about:blank');
    await stop();
    p.set('u1', { state: 'failed', error: 'died while down' });
    await start(runnerSources);
    await expect.poll(async () => (await rows()).map((r: any) => `${r.id}:${r.state}`).sort()).toContain('u1:failed');
    expect((await rows()).find((r: any) => r.id === 'u2').state).toBe('done');
    await expect.poll(() => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8')).toContain('[runners] Status from runner source');
    await page.goto('/');
    await page.locator('#tabs button', { hasText: name }).click(); // the tab also carries the jobs badge
    await expect(row(page, p.name, 'u1')).toHaveClass(/st-failed/);
  });
});

test('runner source details: manifest with masked env, approval state, changed manifest, traversal rejected', async ({ page }) => {
  const p = fakeRunnerSource({ args: ['{id}', '--flag'], env: { pass: ['HOME'], set: { FAKE_JOBS_DIR: '/tmp/x', MY_SECRET: 'hunter2' } } });
  await p.approve(page);
  const det = async (n: string) => (await (await page.request.get(`/api/runner-sources/details?name=${encodeURIComponent(n)}`)).json());
  let d = await det(p.name);
  expect(d.status).toBe('approved');
  expect(d.approvedHash).toBe((await p.info(page)).hash);
  expect(d.manifestText).toContain('"--flag"');
  expect(d.manifestText).toContain('"node"');
  expect(d.manifestText).toContain('"MY_SECRET": "••••"'); // env values are masked in the details answer
  expect(d.manifestText).not.toContain('hunter2');
  // the detail pane shows the folder and the approval time, never a raw hash
  await page.goto('/');
  await page.evaluate(() => (window as any).openRunnerSources());
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  const body = page.locator('#runners .md-detail');
  await expect(body).toContainText(d.folder);
  await expect(body).not.toContainText((await p.info(page)).hash); // the raw hash never shows, only the folder and the approval time
  await page.keyboard.press('Escape');
  writeFileSync(join(p.dir, 'README.md'), 'changed');
  d = await det(p.name);
  expect(d.status).toBe('changed');
  expect(d.files).toContain('README.md');
  for (const n of ['../x', '..%2Fx', 'nope']) expect((await page.request.get(`/api/runner-sources/details?name=${n}`)).status()).toBe(404);
});

test('runner source screenshot: image in the detail pane, approval kept, traversal and bad field handled', async ({ page }) => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const p = fakeRunnerSource(), bare = fakeRunnerSource();
  const m = JSON.parse(readFileSync(join(p.dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(p.dir, 'screenshot.png'), PNG);
  writeFileSync(join(p.dir, 'manifest.json'), JSON.stringify({ ...m, screenshot: 'screenshot.png' }));
  await p.approve(page); await bare.approve(page);
  expect((await p.info(page)).status).toBe('approved');
  const r = await page.request.get(`/api/runner-sources/screenshot?name=${p.name}`);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toBe('image/png');
  expect((await r.body()).equals(PNG)).toBe(true);
  for (const n of ['../x', '..%2Fx', 'nope', bare.name]) expect((await page.request.get(`/api/runner-sources/screenshot?name=${n}`)).status()).toBe(404);

  await page.goto('/');
  await page.evaluate(() => (window as any).openRunnerSources());
  await page.locator(`#runners .md-row[data-name="${p.name}"]`).click();
  const img = page.locator('#runners .md-detail a.rd-shot img');
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(1);
  await expect(page.locator('#runners .md-detail a.rd-shot')).toHaveAttribute('target', '_blank');
  await page.locator(`#runners .md-row[data-name="${bare.name}"]`).click(); // no screenshot member: no image in its detail
  await expect(page.locator('#runners .md-detail a.rd-shot')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // the picture is part of the approval: changing it needs a new approval
  writeFileSync(join(p.dir, 'screenshot.png'), Buffer.concat([PNG, Buffer.from('x')]));
  expect((await p.info(page)).status).toBe('changed');
  writeFileSync(join(p.dir, 'screenshot.png'), PNG);
  expect((await p.info(page)).status).toBe('approved');

  // a bad field: no image from the endpoint (the member is not hashed and the file is unchanged, so still approved)
  writeFileSync(join(p.dir, 'manifest.json'), JSON.stringify({ ...m, screenshot: '../x.png' }));
  expect((await p.info(page)).status).toBe('approved');
  expect((await page.request.get(`/api/runner-sources/screenshot?name=${p.name}`)).status()).toBe(404);
});
