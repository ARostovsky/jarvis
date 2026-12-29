// The built-in cron, on a server of its own (it restarts midway): the arbiter tools validate and store,
// the Crons panel shows the timers, a fire lands as a message and a cron_fired event, a restart
// re-arms from the file, and a fire at a stopped arbiter queues its tick until the next message.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect, uniq, tmp, open, type Page } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const PORT = MAIN_PORT + 1236, URL = `http://127.0.0.1:${PORT}`;
const data = tmp('crons');
const start = () => spawnProc(process.execPath, ['src/server/server.ts'], {
  env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_SEED_COLLECTORS: '0', JARVIS_GLOBAL_MEMORY_DIR: join(tmpdir(), `jarvis-e2e-global-memory-${PORT}`) },
  stdio: 'ignore',
});
const up = () => expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => { server = start(); await up(); });
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: Page, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string);
const say = (page: Page, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
// Drives one arbiter tool call and answers with its result text (the 'result' command says it), errors included.
async function callTool(page: Page, ws: string, name: string, input: object) {
  const before = events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length;
  await say(page, ws, `tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result');
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length).toBeGreaterThan(before);
  return texts(ws, 'arbiter').at(-1) ?? '';
}
async function newWs(page: Page) {
  const name = uniq('crons');
  const r = await post(page, '/api/workspaces', { name });
  expect(r.ok()).toBe(true);
  return { id: (await r.json()).id as string, name };
}
const fires = (ws: string) => events(ws).filter((e) => e.type === 'cron_fired');

test('cron_create validates, the panel shows the cron, update and delete work, the SDK cron tools are out', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  // The SDK's own cron tools stay out of every session; jarvis's cron_create is in.
  await say(page, ws, 'option disallowedTools');
  await expect.poll(() => texts(ws, 'arbiter').length).toBeGreaterThan(0);
  const disallowed = texts(ws, 'arbiter').at(-1)!;
  expect(disallowed).toContain('CronCreate');
  expect(disallowed).toContain('CronList');
  // Validation: a broken expression, a never-firing date and an unknown agent are refused with a reason.
  expect(await callTool(page, ws, 'cron_create', { cron: 'oops', prompt: 'x' })).toContain('expected 5 fields');
  expect(await callTool(page, ws, 'cron_create', { cron: '0 0 30 2 *', prompt: 'x' })).toContain('fires on no day within a year');
  expect(await callTool(page, ws, 'cron_create', { cron: '*/29 * * * *', prompt: 'x', agent: 'ghost' })).toContain('no agent "ghost"');
  expect(fires(ws)).toEqual([]); // nothing was stored
  const made = await callTool(page, ws, 'cron_create', { cron: '*/29 * * * *', prompt: 'self-check the workspace and report' });
  expect(made).toContain('"id": "cron-');
  expect(made).toContain('"cron": "*/29 * * * *"');
  expect(made).toContain('"nextRun"');
  const id = /"id": "(cron-[0-9a-f]{8})"/.exec(made)![1];
  expect(await callTool(page, ws, 'cron_list', {})).toContain('self-check the workspace and report');
  // The read-only panel: one row with the schedule and the prompt.
  await open(page, name);
  const section = page.locator('#panels section.pn[data-panel="crons"]');
  await expect(section).toBeVisible();
  await expect(section.locator('.pn-title')).toHaveText('Crons');
  const row = section.locator('li.cr', { hasText: 'self-check the workspace and report' });
  await expect(row).toBeVisible();
  await expect(row.locator('.cr-sched')).toHaveText('*/29 * * * *');
  // A table row: the schedule, the description (an empty cell when absent) and the prompt cells come in that order.
  expect(await row.locator('span').evaluateAll((els) => els.map((e) => e.className))).toEqual(['cr-sched', 'cr-description', 'cr-prompt', 'cr-meta']);
  // One readable line: the visible meta is the next fire only; the rest (the full prompt, the
  // agent, the once flag) rides the title, the house hover pattern of clipped row text.
  await expect(row.locator('.cr-meta')).toHaveText(/^next /);
  const title = (await row.getAttribute('title'))!;
  expect(title).toContain('self-check the workspace and report');
  expect(title).toContain('arbiter');
  expect(title).toContain('next');
  // Each clipped cell carries its own full text: the cell title shows it on hover.
  await expect(row.locator('.cr-sched')).toHaveAttribute('title', '*/29 * * * *');
  await expect(row.locator('.cr-prompt')).toHaveAttribute('title', 'self-check the workspace and report');
  await expect(row.locator('.cr-meta')).toHaveAttribute('title', /^next /);
  // Update repaints the row, delete drops the panel.
  expect(await callTool(page, ws, 'cron_update', { id, prompt: 'self-check v2' })).toContain('self-check v2');
  await expect(section.locator('li.cr', { hasText: 'self-check v2' })).toBeVisible();
  expect(await callTool(page, ws, 'cron_delete', { id })).toContain(id);
  await expect(section).toHaveCount(0);
  // cron_create takes a description: crons.json persists it and the panel shows it in its own cell beside the prompt.
  const noted = await callTool(page, ws, 'cron_create', { cron: '*/31 * * * *', prompt: 'the note carrier', description: 'the user-facing note' });
  expect(noted).toContain('"description": "the user-facing note"');
  const notedId = /"id": "(cron-[0-9a-f]{8})"/.exec(noted)![1];
  const stored = JSON.parse(readFileSync(join(data, 'jarvis', 'workspaces', ws, 'crons.json'), 'utf8'));
  expect(stored.crons).toHaveLength(1);
  expect(stored.crons[0]).toMatchObject({ cron: '*/31 * * * *', prompt: 'the note carrier', description: 'the user-facing note' });
  const notedRow = section.locator('li.cr', { hasText: 'the note carrier' }); // the prompt text stays put through the edits
  await expect(notedRow).toBeVisible();
  await expect(notedRow.locator('.cr-description')).toHaveText('the user-facing note');
  await expect(notedRow.locator('.cr-prompt')).toHaveText('the note carrier');
  // cron_update sets, changes and clears the description (an empty value clears it).
  expect(await callTool(page, ws, 'cron_update', { id: notedId, description: 'the edited note' })).toContain('"description": "the edited note"');
  await expect(notedRow.locator('.cr-description')).toHaveText('the edited note');
  expect(await callTool(page, ws, 'cron_update', { id: notedId, description: '' })).not.toContain('"description"');
  await expect(notedRow.locator('.cr-description')).toBeEmpty();
});

test('a fire lands as a message and an event, and a restart re-arms the cron from the file', async ({ page }) => {
  test.setTimeout(220_000); // two minute-boundary waits around a server restart
  const { id: ws } = await newWs(page);
  const made = await callTool(page, ws, 'cron_create', { cron: '* * * * *', prompt: 'cron tick landed' });
  const id = /"id": "(cron-[0-9a-f]{8})"/.exec(made)![1];
  // The first fire: a message to the arbiter and a cron_fired event, both in the log.
  await expect.poll(() => fires(ws).filter((e) => e.id === id).length, { timeout: 75_000 }).toBe(1);
  const routed = events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && (e.text as string).startsWith(`[cron ${id}]`));
  expect(routed).toHaveLength(1);
  expect(routed[0].text).toBe(`[cron ${id}] cron tick landed`);
  expect(fires(ws)[0]).toMatchObject({ id, agent: 'arbiter' });
  // Server restart: the timer is gone with the process, the file re-arms it, the next minute fires again.
  const exit = once(server!, 'exit');
  server!.kill();
  await exit;
  server = start();
  await up();
  await expect.poll(() => fires(ws).filter((e) => e.id === id).length, { timeout: 75_000 }).toBe(2);
  expect(events(ws).filter((e) => e.type === 'routed' && (e.text as string).startsWith(`[cron ${id}]`))).toHaveLength(2);
  expect(await callTool(page, ws, 'cron_list', {})).toContain('cron tick landed');
});

test('a fire at a stopped agent queues its tick, and the next message carries it', async ({ page }) => {
  test.setTimeout(150_000); // one minute-boundary wait
  const { id: ws } = await newWs(page);
  // A stopped target exists before the cron does, so the fire can never race the stop.
  await callTool(page, ws, 'spawn_agent', { name: 'ticker', task: 'say ready' });
  await expect.poll(() => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'ticker')).toBeTruthy();
  const agent = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'ticker')!.agent.id as string;
  await expect.poll(() => texts(ws, agent)).toContain('ready');
  expect((await post(page, '/api/stop', { ws, id: agent })).ok()).toBe(true);
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === agent).at(-1)?.status).toBe('stopped');
  const made = await callTool(page, ws, 'cron_create', { cron: '* * * * *', prompt: 'tick for the stopped agent', agent });
  const id = /"id": "(cron-[0-9a-f]{8})"/.exec(made)![1];
  // The fire happens but delivers nothing: it is queued, the log says so, no routed message exists.
  await expect.poll(() => fires(ws).filter((e) => e.id === id).length, { timeout: 75_000 }).toBe(1);
  expect(fires(ws).at(-1)).toMatchObject({ id, agent, queued: true });
  expect(events(ws).filter((e) => e.type === 'routed' && (e.text as string).includes('[cron '))).toHaveLength(0);
  // The next message into that agent carries the tick in front of it (echo says the whole message).
  expect((await post(page, '/api/send', { ws, id: agent, text: 'echo' })).ok()).toBe(true);
  await expect.poll(() => texts(ws, agent).length, { timeout: 15_000 }).toBeGreaterThan(1);
  expect(texts(ws, agent).at(-1)).toContain(`[cron ${id}] tick for the stopped agent`);
});

// The zone snap of a one-row crons list: the old ladder held a step at the row's own bottom, where
// the row's margin and the list's bottom air still overflowed - a scrollbar over nothing, the user's
// "unexplained scrollbar" at 1-row height. The last step is now the full-content height (row plus
// air), so the 1-row zone shows its whole row with nothing to scroll; with rows really below the
// snap the scrollbar stays, as the fold marker of every zone.
test('a one-row crons zone shows its whole row with no scrollbar, a multi-row fold keeps its marker', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  expect(await callTool(page, ws, 'cron_create', { cron: '*/29 * * * *', prompt: 'tick' })).toContain('"id": "cron-');
  await open(page, name);
  const section = page.locator('#panels section.pn[data-panel="crons"]'), body = section.locator('.pn-body');
  await expect(section.locator('li.cr')).toHaveCount(1);
  const zone = () => body.evaluate((e) => ({ h: e.clientHeight, sh: e.scrollHeight, styleH: e.style.height }));
  // The stored height of the old lying step: the row's own bottom, the value a drag wrote before the fix.
  const rowBottom = await section.locator('li.cr').evaluate((r) => Math.round(r.getBoundingClientRect().bottom - (r.closest('.pn-body') as HTMLElement).getBoundingClientRect().top));
  await page.evaluate(([k, h]) => localStorage.setItem(k, JSON.stringify({ crons: { h } })), [`jarvis.panels.${ws}`, rowBottom] as [string, number]);
  await open(page, name); // a fresh load reads the stored height
  await expect(section.locator('li.cr')).toHaveCount(1);
  const one = await zone();
  expect(one.sh, 'nothing to scroll: the row and its air are all there is').toBe(one.h);
  expect(one.h).toBeGreaterThan(rowBottom); // the snap rose from the bare row bottom to the full content
  // Two more crons land below the fold: the same stored height now hides real rows, and the scrollbar marks that fold.
  await callTool(page, ws, 'cron_create', { cron: '*/31 * * * *', prompt: 'tick two' });
  await callTool(page, ws, 'cron_create', { cron: '*/37 * * * *', prompt: 'tick three' });
  await expect(section.locator('li.cr')).toHaveCount(3);
  const folded = await zone();
  expect(folded.sh).toBeGreaterThan(folded.h); // rows below the snap: the scrollbar is the fold marker
});
