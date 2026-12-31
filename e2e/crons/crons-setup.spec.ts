// The Crons tab of Workspace setup, on a server of its own: the tab lists only its own workspace's
// crons, the fixed Mode row's Simple side synthesizes the expression in both directions (an
// expression the five patterns cannot write takes the disabled Custom seat of the Mode row and the
// Repeat select, its Advanced side edits the raw
// 5-field input, an hourly expression maps back to the Hourly seat whose At row names the minute of
// each hour, and the At row hides whole under the picks with no time), the form creates and updates
// through the /api/crons routes and validates only at
// the Save attempt (the store's own refusal lines show verbatim), the optional description rides
// every surface with the prompt as the fallback and its UI edit moves no other field, the Agent
// select offers the arbiter and this workspace's logists only while a stored foreign target keeps
// saving, Delete is the small head-band control behind the amber confirm bar, the 12-cap disables
// the New cron button and the route refuses the race, and the one-shot switch owns the top group of
// the form, its arming on a saved recurring cron behind the same amber confirm bar as Delete.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect, uniq, tmp, open, openSetup, fakeRunnerSource, fakeMetricCollector, type Page } from '../helpers.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const PORT = MAIN_PORT + 1237, URL = `http://127.0.0.1:${PORT}`;
const data = tmp('crons-setup');
// Without these the server creates runners.json and metric-collectors.json from the templates, whose
// paths.sourcesDir points at the real home: the Runners and Metric collectors tabs would show only on a
// machine whose ~/.config/jarvis holds sources. One seeded source and collector per registry make the
// tab row deterministic everywhere; both stay unapproved, so nothing runs.
writeServerConfigs(data);
fakeRunnerSource({}, join(data, 'runner-sources'));
fakeMetricCollector({}, join(data, 'collector-sources'));
// One squad with one logist, the logists.spec seed: the Agent select scope test spawns it. Login roles
// only, so the file stays valid without connections.json.
writeSquadsFile(data, { squads: [testSquad({ logists: [{ id: 'gitops', description: 'the git-ops logist', model: 'haiku' }] })] });
const start = () => spawnProc(process.execPath, ['src/server/server.ts'], {
  env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_SEED_COLLECTORS: '0', JARVIS_GLOBAL_MEMORY_DIR: join(tmpdir(), `jarvis-e2e-global-memory-${PORT}`) },
  stdio: 'ignore',
});
const up = () => expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.describe.configure({ mode: 'serial' }); // one server on one port: the whole file runs in one worker, the beforeAll spawn is the only one
test.beforeAll(async () => { server = start(); await up(); });
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: Page, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const getCrons = async (page: Page, ws: string): Promise<{ crons: any[], agents: string[] }> => await (await page.request.get(`/api/crons?ws=${ws}`)).json();
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const say = (page: Page, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
async function newWs(page: Page) {
  const name = uniq('crons-setup');
  const r = await post(page, '/api/workspaces', { name });
  expect(r.ok()).toBe(true);
  return { id: (await r.json()).id as string, name };
}
const mkCron = (page: Page, ws: string, cron: string, prompt: string, extra: object = {}) => post(page, '/api/crons', { ws, cron, prompt, ...extra });

const dlg = (page: Page) => page.locator('#wsSetup');
const tab = (page: Page) => dlg(page).locator('.ws-host:not(.off)'); // the crons host: the dialog opens on the Crons tab
const rows = (page: Page) => tab(page).locator('.md-row');
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const detail = (page: Page) => tab(page).locator('.md-detail');
const save = (page: Page) => dlg(page).getByRole('button', { name: 'Save & Close' });

test('the tab sits sixth, lists only its own workspace crons, the caption counts the cap', async ({ page }) => {
  const a = await newWs(page);
  const b = await newWs(page);
  expect((await mkCron(page, a.id, '0 9 * * *', 'digest of workspace a')).ok()).toBe(true);
  expect((await mkCron(page, b.id, '*/29 * * * *', 'digest of workspace b')).ok()).toBe(true);
  await open(page, a.name);
  await openSetup(page, a.id, 'crons');
  // the tab row: Crons sits after Panel metrics, before Settings (the seeded source and collector above give the Runners and Metric collectors tabs)
  expect(await dlg(page).locator('.ws-tabs .dtab').allInnerTexts()).toEqual(['Squad', 'Runners', 'Metric collectors', 'Panel metrics', 'Crons', 'Settings']);
  await expect(dlg(page).getByRole('tab', { name: 'Crons' })).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page).locator('.md-cap')).toHaveText('1 of 12');
  // the own cron shows: the expression in mono as the main line, the prompt as the sub-line, the meta under it
  const r = row(page, 'digest of workspace a');
  await expect(r).toHaveCount(1);
  await expect(r.locator('.md-name')).toHaveText('0 9 * * *');
  await expect(r.locator('.md-name')).toHaveCSS('font-family', /JetBrains Mono/);
  await expect(r.locator('.md-sub')).toHaveText('digest of workspace a');
  await expect(r.locator('.md-meta')).toHaveText(/^arbiter - next /);
  await expect(r).toHaveAttribute('title', /^digest of workspace a\narbiter - next /); // the full prompt rides the tooltip
  // the other workspace's cron never shows, and its agent list is this workspace's own
  await expect(rows(page).filter({ hasText: 'digest of workspace b' })).toHaveCount(0);
  await expect((await getCrons(page, a.id)).agents).toEqual(['arbiter']);
  // selecting it opens the detail: the head expression, the recurring chip, the Description row, the Facts rows
  await r.click();
  await expect(detail(page).locator('.rd-title .rd-name')).toHaveText('0 9 * * *');
  await expect(detail(page).locator('.rd-title .chip')).toHaveText('recurring');
  await expect(detail(page).locator('.se-row', { hasText: 'Description' })).toBeVisible();
  for (const l of ['Created', 'Next run', 'Id']) await expect(detail(page).locator('.se-row', { hasText: l })).toBeVisible();
  await expect(detail(page).locator('.se-row', { hasText: 'Last fired' })).toHaveCount(0); // never fired yet
  await expect(detail(page).locator('.se-sec-t', { hasText: 'Cron settings' })).toBeVisible();
  await expect(detail(page).locator('.se-sec-c', { hasText: 'Saved into crons.json of this workspace' })).toBeVisible();
  await page.keyboard.press('Escape'); // clean: closes at once
  await expect(dlg(page)).not.toBeVisible();
});

test('the fixed Mode row: Simple synthesizes both ways, Advanced edits raw, the Custom seat holds what the picker cannot write', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  expect((await mkCron(page, ws, '0 9 * * *', 'morning digest')).ok()).toBe(true);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await row(page, 'morning digest').click();
  const repeat = detail(page).getByLabel('Repeat');
  const at = detail(page).getByLabel('At', { exact: true });
  const atRow = () => detail(page).locator('.se-row').filter({ hasText: /^At/ }); // the whole At row, label and input; the label carries the row's meaning, so it is the row's own handle
  const expr = () => detail(page).locator('.se-row', { hasText: 'Expression' }).locator('.se-v');
  const simple = detail(page).getByRole('tab', { name: 'Simple' });
  const advanced = detail(page).getByRole('tab', { name: 'Advanced' });
  const customTab = () => detail(page).getByRole('tab', { name: 'Custom' });
  // the Mode row is the section's first row and never moves: a synthesized expression loads with its
  // Simple side on, Repeat Daily at 09:00, the read-only Expression under them
  await expect(simple).toHaveAttribute('aria-selected', 'true');
  await expect(detail(page).locator('.se-sec', { hasText: 'Cron settings' }).locator('.se-l')).toHaveText(['Mode', 'Repeat', 'At', 'Expression', 'Description', 'Prompt', 'Agent']);
  await expect(repeat).toHaveValue('daily');
  await expect(at).toHaveValue('09:00');
  await expect(expr()).toHaveText('0 9 * * *');
  // the synthesis table: the At minute feeds every pick, hourly uses only its minute, weekdays is 1-5
  await repeat.selectOption('hourly');
  await expect(expr()).toHaveText('0 * * * *');
  await repeat.selectOption('weekdays');
  await expect(expr()).toHaveText('0 9 * * 1-5');
  await at.fill('14:30');
  await expect(expr()).toHaveText('30 14 * * 1-5');
  // Advanced swaps only the rows below the Mode row: the raw 5-field input appears, the control stays put
  await advanced.click();
  const raw = detail(page).getByLabel('Expression');
  await expect(raw).toBeVisible();
  await expect(raw).toHaveValue('30 14 * * 1-5');
  await expect(expr()).toHaveCount(0); // the read-only value is gone: the raw field is the truth now
  await expect(advanced).toHaveAttribute('aria-selected', 'true');
  expect(await raw.evaluate((e) => e.clientWidth)).toBeGreaterThanOrEqual(230); // the house 240 px text box: no expression truncates
  // Simple folds the picker back in: a pattern loads into it, an unrecognizable expression takes the
  // disabled Custom seat, the Expression row keeps the raw text, picking a pattern overwrites it
  await simple.click();
  await expect(raw).toHaveCount(0);
  await expect(repeat).toHaveValue('weekdays');
  await expect(at).toHaveValue('14:30');
  await advanced.click();
  await raw.fill('*/29 * * * *');
  await simple.click();
  await expect(repeat).toHaveValue('custom');
  await expect(customTab()).toHaveAttribute('aria-selected', 'true'); // folding the picker back in on an unrecognizable expression words the Mode row Custom, never Simple
  await expect(repeat.locator('option[value="custom"]')).toBeDisabled();
  await expect(expr()).toHaveText('*/29 * * * *');
  await repeat.selectOption('daily');
  await expect(expr()).toHaveText('0 9 * * *'); // picking a pattern overwrites the custom expression
  await expect(simple).toHaveAttribute('aria-selected', 'true'); // and the Mode row drops its Custom seat for the Simple one
  // a custom expression saved on a cron never claims the Simple mode: the Mode row takes a disabled
  // Custom seat, the Repeat select its own Custom seat, and the At row hides whole
  expect((await mkCron(page, ws, '30 14 28 2 *', 'a pinned date')).ok()).toBe(true);
  await expect(row(page, 'a pinned date')).toHaveCount(1); // the view's own 3 s resync fetches the list while the dialog is open
  await row(page, 'a pinned date').click();
  await expect(customTab()).toHaveAttribute('aria-selected', 'true');
  await expect(customTab()).toBeDisabled();
  await expect(simple).toHaveAttribute('aria-selected', 'false');
  await expect(repeat).toHaveValue('custom');
  await expect(atRow()).toBeHidden();
  await expect(expr()).toHaveText('30 14 28 2 *');
  // an hour list is custom the same way: no preset writes a comma-separated field
  expect((await mkCron(page, ws, '0 6,18 * * *', 'twice daily')).ok()).toBe(true);
  await row(page, 'twice daily').click();
  await expect(customTab()).toHaveAttribute('aria-selected', 'true');
  await expect(simple).toHaveAttribute('aria-selected', 'false');
  await expect(repeat).toHaveValue('custom');
  await expect(atRow()).toBeHidden();
  await expect(expr()).toHaveText('0 6,18 * * *');
  // an hourly expression maps back to the Hourly seat (the every-hour star): At holds its minute,
  // and the row's label says the value is the minute of each hour
  expect((await mkCron(page, ws, '30 * * * *', 'the hourly one')).ok()).toBe(true);
  await row(page, 'the hourly one').click();
  await expect(repeat).toHaveValue('hourly');
  await expect(at).toHaveValue('09:30');
  await expect(atRow()).toBeVisible();
  await expect(atRow()).toHaveText('At, minute of each hour');
  // picks with no time hide the whole At row, never a dangling label: 5 and 15 minutes, the Custom seat
  await repeat.selectOption('5min');
  await expect(atRow()).toBeHidden();
  await repeat.selectOption('15min');
  await expect(atRow()).toBeHidden();
  await advanced.click();
  await detail(page).getByLabel('Expression').fill('*/29 * * * *');
  await simple.click();
  await expect(repeat).toHaveValue('custom');
  await expect(customTab()).toHaveAttribute('aria-selected', 'true');
  await expect(atRow()).toBeHidden();
  await row(page, 'a pinned date').click(); // back to the pinned date for the tail of this test
  // the Repeat select holds its longest label whole: "Every 15 minutes" leaves room for arrow and padding
  const room = await repeat.evaluate((el, label) => {
    const cs = getComputedStyle(el);
    const span = document.createElement('span');
    span.textContent = label;
    span.style.font = cs.font;
    span.style.whiteSpace = 'nowrap';
    span.style.visibility = 'hidden';
    span.style.position = 'absolute';
    document.body.append(span);
    const w = span.getBoundingClientRect().width;
    span.remove();
    return el.clientWidth - w;
  }, 'Every 15 minutes');
  expect(room).toBeGreaterThanOrEqual(35);
  // and the Advanced side still edits it
  await advanced.click();
  await expect(detail(page).getByLabel('Expression')).toHaveValue('30 14 28 2 *');
});

test('creation through the form: nothing is marked before the Save attempt, the refusal shows verbatim, Save lands and the panel republishes', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await tab(page).getByRole('button', { name: 'New cron' }).click();
  await expect(detail(page).locator('.rd-title .rd-name')).toHaveText('New cron');
  // clean: the footer is one active Close, no Cancel, no Save & Close
  await expect(dlg(page).locator('.dlg-foot').getByRole('button', { name: 'Close' })).toBeEnabled();
  await expect(save(page)).toHaveCount(0);
  await expect(detail(page).locator('.f-rule.err')).toHaveCount(0); // a fresh form never opens red: validation waits for the Save attempt
  // a schedule edit alone dirties the form with the prompt still empty: the Save attempt validates
  await detail(page).getByLabel('Repeat').selectOption('daily');
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Crons: 1 unsaved change');
  await save(page).click();
  await expect(detail(page).locator('.se-row', { hasText: 'Prompt' }).locator('.f-rule')).toHaveText('prompt: give the message each fire delivers');
  await expect(save(page)).toBeDisabled(); // the refusal holds a reason: Save stays blocked
  await detail(page).getByLabel('Prompt').fill('water the plants report');
  await expect(detail(page).locator('.f-rule.err')).toHaveCount(0); // the edit retires the refusal
  await expect(save(page)).toBeEnabled();
  // the server still owns the grammar: an out-of-range minute is refused at its own Save attempt
  await detail(page).getByRole('tab', { name: 'Advanced' }).click();
  await detail(page).getByLabel('Expression').fill('61 * * * *');
  await save(page).click();
  await expect(detail(page).locator('.se-row', { hasText: 'Expression' }).locator('.f-rule')).toHaveText('cron: minute "61" is out of range 0-59');
  await expect(save(page)).toBeDisabled();
  // fix it: the refusal clears, the create lands, the list and the panel both show the cron
  await detail(page).getByLabel('Expression').fill('*/29 * * * *');
  await expect(detail(page).locator('.f-rule.err')).toHaveCount(0);
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  expect((await getCrons(page, ws)).crons[0]).toMatchObject({ cron: '*/29 * * * *', prompt: 'water the plants report', agent: 'arbiter', recurring: true });
  await expect(page.locator('#panels section.pn[data-panel="crons"]')).toBeVisible(); // the mutation republished the panel, like the tools do
  // a reopen shows the created cron in the list
  await openSetup(page, ws, 'crons');
  await expect(row(page, 'water the plants report')).toHaveCount(1);
  await expect(tab(page).locator('.md-cap')).toHaveText('1 of 12');
  await page.keyboard.press('Escape');
  await expect(dlg(page)).not.toBeVisible();
});

test('the optional description: the list, the panel and the form carry it, the prompt is the fallback', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  expect((await mkCron(page, ws, '0 9 * * *', 'prompt of the noted cron', { description: 'the morning note' })).ok()).toBe(true);
  expect((await mkCron(page, ws, '0 10 * * *', 'prompt of the bare cron')).ok()).toBe(true);
  await open(page, name);
  // the panel row shows the description and the prompt in their own cells; no description leaves an empty cell
  const section = page.locator('#panels section.pn[data-panel="crons"]');
  const notedRow = section.locator('li.cr', { hasText: 'the morning note' });
  await expect(notedRow.locator('.cr-description')).toHaveText('the morning note');
  await expect(notedRow.locator('.cr-prompt')).toHaveText('prompt of the noted cron');
  await expect(section.locator('li.cr', { hasText: 'prompt of the bare cron' }).locator('.cr-description')).toHaveText('');
  await expect(section.locator('li.cr', { hasText: 'prompt of the bare cron' }).locator('.cr-prompt')).toHaveText('prompt of the bare cron');
  await openSetup(page, ws, 'crons');
  // the setup list sub-line shows the description too, with the full prompt still first in the tooltip
  const noted = row(page, 'the morning note');
  await expect(noted.locator('.md-sub')).toHaveText('the morning note');
  await expect(noted).toHaveAttribute('title', /^the morning note\nprompt of the noted cron\narbiter - next /);
  // the form: the Description input holds the note, an edit saves through PATCH, emptying clears it
  await noted.click();
  const desc = detail(page).getByLabel('Description');
  await expect(desc).toHaveValue('the morning note');
  await expect(desc).toHaveAttribute('placeholder', 'a personal note, shown where the prompt is');
  const before = (await getCrons(page, ws)).crons.find((c) => c.description === 'the morning note')!;
  await desc.fill('the morning note v2');
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  // the description edit changed the note and nothing else: the cron still lists with its schedule,
  // prompt, target, next run and recurring flag exactly as they were (the lost-cron regression: a UI
  // description edit must never move or arm another field)
  const edited = (await getCrons(page, ws)).crons.find((c) => c.id === before.id)!;
  expect(edited).toMatchObject({ description: 'the morning note v2', cron: before.cron, prompt: before.prompt, agent: before.agent, recurring: before.recurring, nextRun: before.nextRun });
  await openSetup(page, ws, 'crons');
  await row(page, 'the morning note v2').click();
  await detail(page).getByLabel('Description').fill('');
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved again and closed the dialog
  const after = (await getCrons(page, ws)).crons;
  expect(after.every((c) => c.description === undefined)).toBe(true); // an emptied note clears it, nothing carries the key
  await openSetup(page, ws, 'crons');
  await expect(row(page, 'prompt of the noted cron')).toHaveCount(1); // the list falls back to the prompt
  await page.keyboard.press('Escape');
  await expect(dlg(page)).not.toBeVisible();
});

test("the Agent select offers the arbiter and this workspace's logists only; a stored foreign target keeps saving", async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  // a live logist of the squad, and a one-shot session: both sit in the registry, only one belongs in the select
  await say(page, ws, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say ready"}');
  await expect.poll(() => events(ws).find((e) => e.type === 'spawned' && e.agent.id === 'gitops')).toBeTruthy();
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"ticker","task":"say ready"}', 'result');
  const ticker = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'ticker')?.agent.id as string | undefined;
  await expect.poll(ticker).toBeTruthy();
  expect((await getCrons(page, ws)).agents).toEqual(['arbiter', 'gitops']); // the route serves the scoped list: no one-shot ids
  await open(page, name);
  await openSetup(page, ws, 'crons');
  expect((await mkCron(page, ws, '0 9 * * *', 'for the logist', { agent: 'gitops' })).ok()).toBe(true);
  await row(page, 'for the logist').click();
  await expect(detail(page).getByLabel('Agent').locator('option')).toHaveText(['gitops', 'arbiter']); // the stored target first, the scoped list after it
  // a cron stored before the scope, aimed at a one-shot: the form keeps its target visible and a
  // prompt-only save keeps it stored; the id just cannot be picked fresh anymore
  expect((await mkCron(page, ws, '*/29 * * * *', 'aimed at a one-shot', { agent: ticker()! })).ok()).toBe(true);
  await row(page, 'aimed at a one-shot').click();
  await expect(detail(page).getByLabel('Agent').locator('option')).toHaveText([ticker()!, 'arbiter', 'gitops']);
  await detail(page).getByLabel('Prompt').fill('aimed at a one-shot v2');
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  expect((await getCrons(page, ws)).crons.find((c) => c.prompt === 'aimed at a one-shot v2')?.agent).toBe(ticker()!);
});

test('update via PATCH: a prompt edit and a picker schedule change save, a changed schedule restarts from now', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  expect((await mkCron(page, ws, '0 9 * * *', 'self-check v1')).ok()).toBe(true);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await row(page, 'self-check v1').click();
  const prompt = detail(page).getByLabel('Prompt');
  await prompt.fill('self-check v2');
  await expect(detail(page).locator('.se-row', { hasText: 'Prompt' })).toHaveClass(/chg/); // the amber tint of the edited row
  await detail(page).getByLabel('Repeat').selectOption('daily');
  await detail(page).getByLabel('At', { exact: true }).fill('07:15');
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Crons: 2 unsaved changes');
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  const saved = (await getCrons(page, ws)).crons[0];
  expect(saved).toMatchObject({ cron: '15 7 * * *', prompt: 'self-check v2' });
  expect(saved.nextRun).toBeGreaterThan(Date.now()); // a changed schedule starts from now
  // a reopen and a dirty close attempt holds the dialog: the amber bar names the tab, Discard drops the edit
  await openSetup(page, ws, 'crons');
  await row(page, 'self-check v2').click();
  await detail(page).getByLabel('Prompt').fill('self-check v3');
  await page.keyboard.press('Escape');
  await expect(dlg(page).locator('.dlg-dirty-t')).toHaveText('Unsaved changes in Crons.');
  await dlg(page).getByRole('button', { name: 'Discard' }).click();
  await expect(dlg(page)).not.toBeVisible();
  expect((await getCrons(page, ws)).crons[0].prompt).toBe('self-check v2');
});

test('delete asks from the head band and goes through the amber confirm, never a silent click', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  expect((await mkCron(page, ws, '*/29 * * * *', 'one to remove')).ok()).toBe(true);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await row(page, 'one to remove').click();
  const headDel = detail(page).locator('.rd-title').getByRole('button', { name: 'Delete' });
  await expect(headDel).toBeVisible(); // the small quiet control of the title band, the pipelines Pause pattern
  await expect(headDel).toHaveClass(/quiet/);
  const flush = await headDel.evaluate((b) => { const h = b.closest('.rd-title'); return h ? Math.abs(h.getBoundingClientRect().right - b.getBoundingClientRect().right) : -1; });
  expect(flush).toBeLessThan(1); // flush right of the band: the shared .rd-title .btn rule resets the dialog button's 6px
  await headDel.click();
  // the confirm bar, the dirty-bar idiom: the question with Keep and Delete at the pane's foot
  await expect(detail(page).locator('.warnbar')).toHaveText('Delete this cron? The prompt text is lost.');
  await detail(page).getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(detail(page).locator('.warnbar')).toHaveCount(0); // Keep backs out, the cron stays
  await expect(row(page, 'one to remove')).toHaveCount(1);
  await headDel.click();
  await detail(page).locator('.crn-del-acts').getByRole('button', { name: 'Delete' }).click(); // the confirm bar's Delete
  await expect(page.locator('#note')).toHaveText('Cron deleted');
  await expect(rows(page)).toHaveCount(0);
  await expect(tab(page).locator('.md-cap')).toHaveText('0 of 12');
  expect((await getCrons(page, ws)).crons).toEqual([]);
  await expect(page.locator('#panels section.pn[data-panel="crons"]')).toHaveCount(0); // the panel went with it
  await expect(tab(page).getByRole('button', { name: 'New cron' })).toBeEnabled(); // the cap freed a slot
  await page.keyboard.press('Escape');
  await expect(dlg(page)).not.toBeVisible();
});

test('the 12-cap disables New cron with the store refusal, and the route refuses the race', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  for (let i = 0; i < 12; i++) expect((await mkCron(page, ws, `*/${29 + i} * * * *`, `cap filler ${i}`)).ok()).toBe(true);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await expect(tab(page).locator('.md-cap')).toHaveText('12 of 12');
  const btn = tab(page).getByRole('button', { name: 'New cron' });
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveAttribute('title', 'this workspace holds at most 12 crons: delete one first');
  // the race: the button can be stale, the route returns the same refusal
  const r = await mkCron(page, ws, '*/29 * * * *', 'over the cap');
  expect(r.ok()).toBe(false);
  expect(await r.text()).toBe('this workspace holds at most 12 crons: delete one first');
});

test('the one-shot switch owns the top group of the form and writes recurring false', async ({ page }) => {
  const { id: ws, name } = await newWs(page);
  await open(page, name);
  await openSetup(page, ws, 'crons');
  await tab(page).getByRole('button', { name: 'New cron' }).click();
  // the One-shot group sits above the Cron settings group, its own titled section (the collectors'
  // Status and scope pattern), not a row inside it
  await expect(detail(page).locator('.se-sec-t')).toHaveText(['One-shot', 'Cron settings']);
  await expect(detail(page).locator('.se-sec', { hasText: 'One-shot' }).locator('.se-sec-c')).toHaveText('off means recurring: the cron fires on every match, until deleted');
  await detail(page).getByLabel('Prompt').fill('one-time reminder');
  await detail(page).locator('.sw-row', { hasText: 'One-shot' }).locator('button.sw').click(); // on: fires once, then deletes itself
  await expect(dlg(page).locator('.dlg-count')).toHaveText('Crons: 2 unsaved changes');
  await save(page).click();
  await expect(page.locator('#note')).toHaveText('Saved');
  await expect(dlg(page)).not.toBeVisible(); // Save & Close saved the tab and closed the dialog
  expect((await getCrons(page, ws)).crons[0]).toMatchObject({ prompt: 'one-time reminder', recurring: false });
  await openSetup(page, ws, 'crons');
  const r = row(page, 'one-time reminder');
  await expect(r.locator('.md-meta')).toHaveText(/ once$/); // the once marker on the list row
  await r.click();
  await expect(detail(page).locator('.se-sec-t')).toHaveText(['One-shot', 'Cron settings', 'Facts']);
  await expect(detail(page).locator('.rd-title .chip')).toHaveText('once');
  await expect(detail(page).locator('.sw-row', { hasText: 'One-shot' }).locator('button.sw')).toHaveAttribute('aria-checked', 'true');
  // arming one-shot on a saved recurring cron asks through the amber confirm bar, the Delete
  // formation: it is the same record-destroying act, only delayed to the next fire, so a stray
  // toggle can never arm a self-deletion that a later Save carries silently
  expect((await mkCron(page, ws, '0 10 * * *', 'the recurring one')).ok()).toBe(true);
  await row(page, 'the recurring one').click();
  const sw = detail(page).locator('.sw-row', { hasText: 'One-shot' }).locator('button.sw');
  await sw.click();
  const bar = dlg(page).locator('.crn-del');
  await expect(bar.locator('.warnbar')).toHaveText('One-shot fires once at the next match, then this cron deletes itself. The prompt is lost with it.');
  await bar.getByRole('button', { name: 'Keep recurring' }).click();
  await expect(sw).toHaveAttribute('aria-checked', 'false'); // the switch never armed
  await expect(dlg(page).locator('.crn-del')).toHaveCount(0);
  await expect(dlg(page).locator('.dlg-count')).toHaveCount(0); // nothing unsaved: no edit was armed
  await sw.click();
  await bar.getByRole('button', { name: 'Arm one-shot' }).click();
  await save(page).click();
  // the note already reads Saved from the draft save above, so it proves nothing here: the closed
  // dialog is the save's completion proof
  await expect(dlg(page)).not.toBeVisible();
  expect((await getCrons(page, ws)).crons.find((c) => c.prompt === 'the recurring one')?.recurring).toBe(false); // only through the bar
});
