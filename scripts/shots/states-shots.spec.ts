// Screenshots of the interactive dialog states no earlier shot reaches (the FINAL.md mockups F1 test
// finished, F1 tooltip variant, F2 inline confirm + unsaved ask, F4 Roles tab, F6 dirty squads list,
// F8 status bar health, F9 both squad picker states, F10 guards and empty states) for a human to look
// at. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:states
import { createServer, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, uniq, createWs, open, post, tmp, writeConnections, DATA, type Page } from '../../e2e/helpers.ts';
import { DATA_HOME, PORT } from '../../playwright.config.ts';
import { writeSquadsFile } from '../../e2e/write-squads-file.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:states');

// The whole file shares one server, so its tests run one after another and every test cleans up its
// squads and workspaces (the shared-server pattern of scripts/shots/squads-shots.spec.ts).
test.describe.configure({ mode: 'serial' });

const KEY = 'sk-shots-states-0123456789abcd';
type Hit = { model?: string; auth?: string };

// A fake gateway: answers POST /v1/messages for chat-pro and open-pro (echoing the model, reporting the
// two cache token counts), fails embed-lite with 500 and a plain reason, 401 on a wrong bearer key.
async function gateway() {
  const hits: Hit[] = [];
  const srv: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (x) => (b += x)).on('end', () => {
      const j = (() => { try { return JSON.parse(b); } catch { return {}; } })();
      hits.push({ model: j.model, auth: req.headers.authorization });
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid key' } }));
      if (j.model === 'embed-lite') return void res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'model unavailable' } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: j.model, content: [{ type: 'text', text: 'ok' }], usage: { cache_creation_input_tokens: 5, cache_read_input_tokens: 2 } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}`, hits, close: () => srv.close() };
}

// The seeded connection: own data in the shape of the mockup samples (a vision chat model with reset
// 50/75, a wide-window model with reset 40/60, and one that fails the test).
const MODELS = [
  { id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.6, outputUsdPerMtok: 2.2 } },
  { id: 'open-pro', capabilities: { vision: false }, contextWindow: 1000000, reset: { softPercent: 40, hardPercent: 60 }, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 3 } },
  { id: 'embed-lite', capabilities: { vision: false }, contextWindow: 128000 },
];
const GATEWAY = { id: 'shots-gw', name: 'Shots gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } };

const connDlg = (page: Page) => page.locator('#connections');
const squadsDlg = (page: Page) => page.locator('#squads');
const editDlg = (page: Page) => page.locator('#squadEdit');
const pickDlg = (page: Page) => page.locator('#squads'); // the via entry of the one Squads dialog
const store = async (page: Page) => (await page.request.get('/api/squads')).json();
const openConnUi = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  await expect(connDlg(page)).toBeVisible();
};
const openSquadsUi = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await expect(squadsDlg(page)).toBeVisible();
};
const rowOf = (page: Page, name: string) => squadsDlg(page).locator('.sq-row', { hasText: name });
// Opens the seeded gateway in the form and runs TEST CONNECTION against the live fake gateway.
const testConnection = async (page: Page, url: string) => {
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway');
  await connDlg(page).getByLabel('Base URL').fill(url);
  await connDlg(page).getByLabel('API key').fill(KEY);
  await connDlg(page).getByRole('button', { name: 'TEST CONNECTION' }).click();
  await expect(connDlg(page).locator('.cf-tested')).toHaveText(/^Tested .+, 2 of 3 ok$/);
};

// The squads and workspaces each test makes; the afterEach leaves the shared server as it booted.
const made: string[] = [];
const madeWs: string[] = [];
const makeSquad = async (page: Page, body: object) => {
  const id = ((await (await post(page, '/api/squads/create', body)).json()) as any).id;
  expect(id).toBeTruthy();
  made.push(id);
  return id;
};
const makeWs = async (page: Page, name: string, extra: object = {}) => {
  const ws = await createWs(page, name, extra);
  madeWs.push(ws);
  return ws;
};
test.afterEach(async ({ page }) => {
  const s = await store(page);
  if (s.defaultSquadId && s.defaultSquadId !== 'default') await post(page, '/api/squads/default', { id: 'default' });
  for (const ws of madeWs.splice(0)) await post(page, '/api/workspaces/archive', { ws });
  for (const id of made.splice(0).reverse()) await post(page, '/api/squads/delete', { id });
});

// f1-test.png (F1): the dialog after a finished TEST CONNECTION, the chat-pro row chevron-expanded,
// the inline result under each model row (two ok, one failed with the gateway's reason), the Tested line.
test('connections dialog after a finished TEST CONNECTION', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  const gw = await gateway();
  try {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await openConnUi(page);
    await expect(connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' })).toContainText('3 models, Claude Code');
    await testConnection(page, gw.url);
    const results = connDlg(page).locator('.cf-mres');
    await expect(results).toHaveCount(3);
    await expect(results.nth(0)).toHaveText('ok');
    await expect(results.nth(1)).toHaveText('ok');
    await expect(results.nth(2)).toContainText('failed: HTTP 500 model unavailable');
    expect(gw.hits.map((h) => h.model).sort()).toEqual(['chat-pro', 'embed-lite', 'open-pro']);
    expect(gw.hits.every((h) => h.auth === `Bearer ${KEY}`)).toBe(true);
    // the mockup F1: the first row expanded with its reset percents and the live token count
    const model = connDlg(page).locator('.cf-model').first();
    await model.getByRole('button', { name: 'Context limits' }).click();
    await expect(model.locator('.cf-rx')).toBeVisible();
    await expect(model.getByLabel('Soft limit', { exact: true })).toHaveValue('50');
    await expect(model.getByLabel('Hard limit', { exact: true })).toHaveValue('75');
    await expect(model.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 100000 tokens of 200000');
    await connDlg(page).screenshot({ path: join(dir!, 'f1-test.png') });
  } finally { gw.close(); }
});

// f1-tooltip.png (F1 variant): every model row collapsed, the pointer over the cache-read cell of
// chat-pro, the custom tooltip card painted open over it: the outcome line, the caption and the two
// cache token fields (mockup F1-tooltip; a native title attribute would be invisible to the shot).
test('connections dialog result tooltip with the cache fields', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  const gw = await gateway();
  try {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await openConnUi(page);
    await testConnection(page, gw.url);
    for (const rx of await connDlg(page).locator('.cf-rx').all()) await expect(rx).toBeHidden(); // all rows collapsed
    await expect(connDlg(page).locator('.cf-model').nth(0).locator('.cf-xp-c')).toHaveText('summarises at 50%, drops at 75% of context');
    await expect(connDlg(page).locator('.cf-model').nth(1).locator('.cf-xp-c')).toHaveText('summarises at 40%, drops at 60% of context');
    await connDlg(page).getByLabel('Cache read price, USD per million tokens').first().hover(); // the pointer sits on the cache cell of chat-pro
    const tip = connDlg(page).locator('.cf-tip.open');
    await expect(tip).toBeVisible();
    await expect(tip.locator('b').first()).toHaveText('chat-pro: ok');
    await expect(tip.locator('i')).toHaveText('Usage reported by the gateway');
    await expect(tip.locator('.cf-tln').nth(0)).toContainText('cache_creation_input_tokens');
    await expect(tip.locator('.cf-tln b').nth(0)).toHaveText('5');
    await expect(tip.locator('.cf-tln').nth(1)).toContainText('cache_read_input_tokens');
    await expect(tip.locator('.cf-tln b').nth(1)).toHaveText('2');
    await connDlg(page).screenshot({ path: join(dir!, 'f1-tooltip.png') });
  } finally { gw.close(); }
});

// f2.png (F2): a model row turned into the inline KEEP/REMOVE confirm, and the unsaved-changes ask in
// the dialog's own footer after an Esc: the question "Unsaved changes:" with DISCARD and KEEP EDITING,
// no stacked #choice overlay, the close X stays in the header.
test('connections dialog inline delete confirm and the unsaved-changes ask in the footer', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  const model = connDlg(page).locator('.cf-model').first();
  await model.getByRole('button', { name: 'Remove model' }).click();
  await expect(model).toContainText('Remove chat-pro from this connection?');
  await expect(model.getByRole('button', { name: 'KEEP' })).toBeVisible();
  await expect(model.getByRole('button', { name: 'REMOVE', exact: true })).toBeVisible();
  await connDlg(page).getByLabel('Name').fill('Renamed but unsaved'); // the form has edits, so closing asks
  await page.keyboard.press('Escape');
  const foot = connDlg(page).locator('.dlg-foot');
  await expect(foot).toContainText('Unsaved changes:');
  await expect(foot.getByRole('button', { name: 'DISCARD' })).toBeVisible();
  await expect(foot.getByRole('button', { name: 'KEEP EDITING' })).toBeVisible();
  await expect(page.locator('#choice')).not.toBeVisible();
  await connDlg(page).screenshot({ path: join(dir!, 'f2.png') });
  await foot.getByRole('button', { name: 'DISCARD' }).click();
  await expect(connDlg(page)).not.toBeVisible();
});

// f4.png (F4): the Roles tab of the squad edit dialog, the canonical roles as summary rows (the
// template ships six, the five of the mockup plus advisor), one (reviewer) expanded in place into the
// role form with REMOVE ROLE and CLOSE.
test('squad edit dialog Roles tab with one role expanded', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openSquadsUi(page);
  await rowOf(page, 'Default squad').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('Default squad');
  await editDlg(page).getByRole('tab', { name: 'Roles' }).click();
  await expect(editDlg(page).locator('.se-sum')).toHaveCount(6);
  const reviewer = editDlg(page).locator('.se-sum', { hasText: 'Hard reasoning and code review.' });
  await expect(reviewer).toContainText('Anthropic login, opus, effort high, base reviewer');
  await reviewer.click();
  await expect(editDlg(page).locator('.se-form')).toBeVisible();
  await expect(editDlg(page).getByLabel('Role id')).toHaveValue('reviewer');
  await expect(editDlg(page).getByLabel('Role description')).toBeVisible();
  await expect(editDlg(page).getByRole('button', { name: 'REMOVE ROLE' })).toBeVisible();
  await expect(editDlg(page).getByRole('button', { name: 'CLOSE', exact: true })).toBeVisible();
  await expect(editDlg(page).getByRole('button', { name: 'ADD ROLE' })).toBeVisible();
  await editDlg(page).screenshot({ path: join(dir!, 'f4.png') });
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(editDlg(page)).not.toBeVisible();
});

// f6-dirty.png (F6 changed): another squad's radio checked, the changed row amber with the NEW DEFAULT
// tag, the footer hint "1 change not saved" and SAVE CHANGES + CANCEL instead of CLOSE.
test('squads list dirty state after moving the default radio', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Budget squad', costCeilingUsd: 10, roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'haiku', effort: 'low' }] });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  const def = rowOf(page, 'Default squad');
  await expect(def.locator('input[type="radio"]')).toBeChecked();
  await expect(squadsDlg(page).locator('#squadClose')).toBeVisible();
  await expect(squadsDlg(page).locator('#squadSave')).toBeHidden();
  const moved = rowOf(page, 'Budget squad');
  await moved.locator('input[type="radio"]').check();
  await expect(moved.locator('.sq-newdef')).toHaveText('NEW DEFAULT');
  await expect(moved).toHaveClass(/dirty/);
  await expect(def.locator('.sq-newdef')).toHaveCount(0);
  await expect(squadsDlg(page).locator('#squadDirtyHint')).toHaveText('1 change not saved');
  await expect(squadsDlg(page).locator('#squadClose')).toBeHidden();
  await expect(squadsDlg(page).locator('#squadSave')).toBeVisible();
  await expect(squadsDlg(page).locator('#squadSave')).toHaveText('SAVE CHANGES');
  await expect(squadsDlg(page).locator('#squadCancel')).toBeVisible();
  await squadsDlg(page).screenshot({ path: join(dir!, 'f6-dirty.png') });
  await squadsDlg(page).locator('#squadCancel').click();
  await expect(def.locator('input[type="radio"]')).toBeChecked();
  expect((await store(page)).defaultSquadId).toBe('default');
});

// f8.png (F8): the status bar with the health dot green after a probe run and the hover popover open:
// the current state on top, the "Health dot states" legend below (the popover sits above the bar, so
// the shot clips the union of the strip and the popover boxes).
test.describe(() => {
  test.use({ deviceScaleFactor: 4 }); // the strip is small and flat: shoot it at 4x like status-bar.png
  // The gray "nothing ran yet." state needs a virgin health map: earlier specs on the shared server drive
  // runs and the outcomes never clear, so this test gets its own thrown-away server (the second-server
  // pattern of scripts/shots/runners-extra-shots.spec.ts). No shots spec uses the +2000 offset.
  const F8_PORT = PORT + 2000, F8_URL = `http://127.0.0.1:${F8_PORT}`;
  let server: ChildProcess | undefined;
  const data = tmp('stsh-data'), cfg = tmp('stsh-cfg');
  test.beforeAll(async () => {
    server = spawn(process.execPath, ['src/server/server.ts'], {
      cwd: join(import.meta.dirname, '..', '..'),
      env: { ...process.env, PORT: String(F8_PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', 'e2e', 'fake-sdk.ts') },
      stdio: 'ignore',
    });
    await expect.poll(() => fetch(`${F8_URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });
  test.use({ baseURL: F8_URL });
  // The helpers post with the main server's Origin, which this server's check refuses: POST with this
  // server's own origin instead (the send() of scripts/shots/runners-extra-shots.spec.ts).
  const send = (path: string, body: object) => fetch(`${F8_URL}${path}`, { method: 'POST', headers: { origin: F8_URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  test('status bar with the health dot and its popover after a probe run', async ({ page }) => {
    mkdirSync(dir!, { recursive: true });
    const name = uniq('shotshealth');
    await send('/api/workspaces', { name }); // the server is thrown away with the test: no archive
    await open(page, name);
    await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
    const dot = page.locator('#health');
    const pop = page.locator('#healthPop');
    await expect(pop).toBeHidden(); // the popover opens on hover or keyboard focus
    await dot.hover();
    await expect(pop).toBeVisible();
    await expect(pop.locator('.hcur b')).toHaveText('Anthropic login: nothing ran yet.');
    await expect(pop.locator('.hst')).toHaveCount(7); // the legend: every dot state with its swatch
    await dot.click(); // the probe lands like a real run; the pointer stays on the dot, the open popover repaints
    await expect(dot).toHaveClass('ok', { timeout: 30_000 });
    await expect(pop.locator('.hcur b')).toHaveText('Anthropic login: ok');
    await expect(pop.locator('.hcur .hlines i').first()).toContainText('Last run ');
    const bar = (await page.locator('#status').boundingBox())!;
    const pb = (await pop.boundingBox())!;
    const x = Math.min(bar.x, pb.x);
    const y = Math.min(bar.y, pb.y);
    await page.screenshot({ path: join(dir!, 'f8.png'), clip: { x, y, width: Math.max(bar.x + bar.width, pb.x + pb.width) - x, height: Math.max(bar.y + bar.height, pb.y + pb.height) - y } });
  });
});

// f9.png (F9 left): the Squads dialog from the status bar (pick mode), the current squad checked and APPLY disabled;
// no warning in this state (the mockup shows the amber one only on the right).
test('squad picker with the current squad selected', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Night crew', costCeilingUsd: 10, roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'haiku', effort: 'low' }] });
  const name = uniq('shotspick');
  await makeWs(page, name);
  await open(page, name);
  await page.locator('#via').click();
  await expect(pickDlg(page)).toBeVisible();
  // Earlier specs on a shared server can leave extra squads in the picker; count the named rows, not all rows.
  const pickRow = (n: string) => pickDlg(page).locator('.sq-row', { hasText: n });
  await expect(pickRow('Default squad')).toHaveCount(1);
  await expect(pickRow('Night crew')).toHaveCount(1);
  // the rows sort by squad name (these two's order is pinned; other specs' squads may sit anywhere;
  // the first child node of a name is the text itself, the CURRENT tag rides the same line)
  const names = await pickDlg(page).locator('.sp-name').evaluateAll((els) => els.map((e) => e.childNodes[0]?.textContent));
  expect(names.indexOf('Default squad')).toBeLessThan(names.indexOf('Night crew'));
  await expect(pickDlg(page).locator('.sq-row', { hasText: 'Default squad' }).locator('.sp-tag')).toHaveText('CURRENT'); // the chip rides its row wherever the sort put it
  await expect(pickDlg(page).locator('.sq-row', { hasText: 'Default squad' }).locator('input[type="radio"]')).toBeChecked();
  await expect(pickDlg(page).locator('.warnbar')).toBeHidden(); // the current squad: no restart to warn about
  await expect(pickDlg(page).locator('#squadSave')).toBeDisabled();
  await expect(pickDlg(page).locator('#squadSave')).toHaveText('APPLY');
  await pickDlg(page).screenshot({ path: join(dir!, 'f9.png') });
  await pickDlg(page).getByRole('button', { name: 'CANCEL' }).click();
});

// f9-warning.png (F9 right): another squad picked, the amber restart warning and APPLY = CHANGE AND RESTART.
test('squad picker with another squad selected', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Night crew', costCeilingUsd: 10, roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'haiku', effort: 'low' }] });
  const name = uniq('shotspick');
  await makeWs(page, name);
  await open(page, name);
  await page.locator('#via').click();
  await expect(pickDlg(page)).toBeVisible();
  await pickDlg(page).locator('.sq-row', { hasText: 'Night crew' }).locator('input[type="radio"]').check();
  await expect(pickDlg(page).locator('.warnbar')).toBeVisible();
  await expect(pickDlg(page).locator('.warnbar')).toContainText('Picking another squad stops all agents of this workspace');
  const apply = pickDlg(page).locator('#squadSave');
  await expect(apply).toHaveText('CHANGE AND RESTART');
  await expect(apply).toBeEnabled();
  await pickDlg(page).screenshot({ path: join(dir!, 'f9-warning.png') });
  await pickDlg(page).getByRole('button', { name: 'CANCEL' }).click();
});

// f10-squad-in-use.png (F10): the delete guard of a squad three workspaces use, the bullet list of the
// workspace names and the fix sentence in the result line of the edit dialog.
const GUARD_ROLES = [{ id: 'searcher', description: 'Mechanical lookups.', model: 'haiku', effort: 'low' }];
test('squad delete guard naming the workspaces that use it', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Budget squad', costCeilingUsd: 10, roles: GUARD_ROLES });
  const squad = made.at(-1)!;
  for (const n of ['Inbox triage', 'Notes sync', 'Deploy check']) await makeWs(page, n, { squadId: squad });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await rowOf(page, 'Budget squad').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('button', { name: 'DELETE SQUAD' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
  await expect(editDlg(page)).toBeVisible(); // refused: the guard message stays in the form
  const line = page.locator('#squadEditResult');
  await expect(line).toContainText('Cannot delete squad Budget squad. Used by workspaces:');
  for (const n of ['Inbox triage', 'Notes sync', 'Deploy check']) await expect(line.locator('.se-names li', { hasText: n })).toHaveCount(1);
  await expect(line).toContainText('Switch them to another squad first.');
  await editDlg(page).screenshot({ path: join(dir!, 'f10-squad-in-use.png') });
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
});

// f10-squad-in-use-many.png (F10): the same guard for eight workspaces, the list long enough to scroll
// inside the result line (the mockup's small-list-with-a-scrollbar variant).
test('squad delete guard with a scrolling list of eight workspaces', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  await makeSquad(page, { name: 'Budget squad', costCeilingUsd: 10, roles: GUARD_ROLES });
  const squad = made.at(-1)!;
  for (const n of ['Inbox triage', 'Notes sync', 'Deploy check', 'Log sweep', 'Refactor pass', 'Test run', 'Docs update', 'Metrics pull']) await makeWs(page, n, { squadId: squad });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await rowOf(page, 'Budget squad').getByRole('button', { name: 'EDIT' }).click();
  await editDlg(page).getByRole('button', { name: 'DELETE SQUAD' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
  const line = page.locator('#squadEditResult');
  await expect(line).toContainText('Cannot delete squad Budget squad. Used by workspaces:');
  await expect(line).toContainText('Switch them to another squad first.');
  const names = line.locator('.se-names');
  await expect(names.locator('li')).toHaveCount(8);
  expect(await names.evaluate((n) => n.scrollHeight > n.clientHeight + 5)).toBe(true); // the scrollbar shows in the names box
  expect(await names.evaluate((n) => getComputedStyle(n, '::-webkit-scrollbar').width)).toBe('8px'); // a visible 8px thumb (F10), not an overlay bar
  await editDlg(page).screenshot({ path: join(dir!, 'f10-squad-in-use-many.png') });
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
});

// f10-last-squad.png (F10): the guard for the last squad. The store is forced to the Default squad
// alone with no live workspace on it, so the delete reaches the last-squad refusal.
test('squad delete guard for the last squad', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  // Earlier specs on a shared server leave squads and workspaces behind, and either spoils the
  // guard (a second squad, or the Default squad in use): delete the other squads, archive every
  // live workspace, and only then shoot the last-squad refusal.
  await expect.poll(async () => {
    const s = await store(page);
    for (const q of s.squads) if (q.id !== 'default') await post(page, '/api/squads/delete', { id: q.id });
    const list = await (await page.request.get('/api/workspaces')).json();
    for (const w of list.workspaces) { await post(page, '/api/stopall', { ws: w.id }); await post(page, '/api/workspaces/archive', { ws: w.id }); }
    return (await store(page)).squads.length + (await (await page.request.get('/api/workspaces')).json()).workspaces.length;
  }).toBe(1);
  expect((await store(page)).squads.length).toBe(1);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSquadsUi(page);
  await rowOf(page, 'Default squad').getByRole('button', { name: 'EDIT' }).click();
  await expect(editDlg(page)).toBeVisible();
  await editDlg(page).getByRole('button', { name: 'DELETE SQUAD' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
  await expect(editDlg(page)).toBeVisible();
  await expect(page.locator('#squadEditResult')).toHaveText('Cannot delete the last squad. Every workspace needs one.');
  await editDlg(page).screenshot({ path: join(dir!, 'f10-last-squad.png') });
  await editDlg(page).getByRole('button', { name: 'CANCEL' }).click();
});

// f10-empty-connections.png (F10): no other connections, the muted line that names the button.
test('connections dialog empty list', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await expect(connDlg(page).locator('.cd-row.login .cd-name')).toHaveText('Anthropic login');
  await expect(connDlg(page).locator('#connList .cd-empty')).toHaveText('No other connections yet. ADD CONNECTION links a LiteLLM gateway.');
  await connDlg(page).screenshot({ path: join(dir!, 'f10-empty-connections.png') });
});

// f10-empty-models.png (F10): a connection form with no model rows, the muted line that names ADD MODEL.
test('connections dialog form with no models', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-add').click();
  await expect(connDlg(page).locator('.dlg-sub')).toHaveText('New connection');
  await expect(connDlg(page).getByRole('button', { name: 'ADD MODEL' })).toHaveCount(1); // restored: sits under the model rows
  await expect(connDlg(page).locator('.cf-model')).toHaveCount(0);
  await expect(connDlg(page).locator('.cf-models .cd-empty')).toHaveText('No models yet. ADD MODEL and enter an id your gateway serves.');
  await connDlg(page).screenshot({ path: join(dir!, 'f10-empty-models.png') });
});

// f10-empty-squads.png (F10): no squads in a hand-edited file (the server validates the file at boot,
// so the empty state needs a hand edit while it runs). The file goes back to what it was right after.
test('squads list empty state of a hand-edited file', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  const file = join(DATA, 'squads.json');
  const before = readFileSync(file, 'utf8');
  try {
    writeSquadsFile(DATA_HOME, { squads: [] });
    await page.setViewportSize({ width: 1280, height: 1000 });
    await openSquadsUi(page);
    await expect(squadsDlg(page).locator('.sq-row')).toHaveCount(0);
    await expect(squadsDlg(page).locator('.dlg-sub')).toHaveText('Teams of agents'); // the empty state carries the shorter subtitle (F10)
    await expect(squadsDlg(page).locator('.cd-empty')).toHaveText('No squads yet. ADD SQUAD creates one from the canonical template.');
    await expect(squadsDlg(page).locator('.sq-add')).toHaveText('ADD SQUAD');
    await squadsDlg(page).screenshot({ path: join(dir!, 'f10-empty-squads.png') });
  } finally { writeFileSync(file, before); }
});

// ---- the conn-* states of the full-UI-shots goal (area squads-conn), appended after the F10 states ----

// The shots wait for the webfonts and a beat (the ux-shots pattern), so no png shows a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
};

// conn-url-long: a 120-char Base URL, blurred: the overflowing field turns into the middle-truncated
// stand-in (Q24 B), both ends readable, the whole value in its tooltip.
test('connections form with an overflowing Base URL', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway');
  const LONG_URL = `https://${'a'.repeat(50)}.example.com/${'p'.repeat(49)}`; // 120 chars
  await connDlg(page).getByLabel('Base URL').fill(LONG_URL);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // the snapshot takes the unfocused field
  const snap = connDlg(page).locator('.cf-urlsnap');
  await expect(snap).toBeVisible();
  await expect(snap).toHaveText(`${LONG_URL.slice(0, 36)}\u2026${LONG_URL.slice(-18)}`);
  await expect(snap).toHaveAttribute('title', LONG_URL);
  await page.mouse.move(1, 1);
  await shot(page, 'conn-url-long', connDlg(page).locator('.se-sec', { hasText: 'Where to connect and the key.' }));
});

// conn-delete-confirm: DELETE CONNECTION on the seeded gateway asks in the #choice overlay: the amber
// warning frame, the question with the name, DELETE and CANCEL. The cancel keeps the stored connection.
test('connections delete confirm of a stored gateway', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway');
  await connDlg(page).getByRole('button', { name: 'DELETE CONNECTION' }).click();
  const choice = page.locator('#choice');
  await expect(choice).toBeVisible();
  await expect(choice).toHaveClass(/warn/); // the danger frame of the mockup
  await expect(page.locator('#choiceTitle')).toHaveText('DELETE CONNECTION');
  await expect(page.locator('#choiceQuestion')).toHaveText('Delete "Shots gateway"? Its key is removed from this computer.');
  await expect(choice.getByRole('button', { name: 'DELETE' })).toBeVisible();
  await expect(choice.getByRole('button', { name: 'CANCEL' })).toBeVisible();
  await page.mouse.move(1, 1);
  await shot(page, 'conn-delete-confirm', choice);
  await choice.getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).not.toBeVisible();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway'); // the cancel kept the form
  await expect(connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' })).toBeVisible();
});

// conn-effort-map-stored: the form of the saved gateway, never tested in this shot: the Effort map
// section carries the stored words, the example line under it, no Tested line anywhere.
test('connections form of a stored gateway with a filled effort map', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway');
  for (const [k, v] of [['low', 'low'], ['medium', 'high'], ['high', 'max']] as const)
    await expect(connDlg(page).getByLabel(`${k} sends`)).toHaveValue(v);
  await expect(connDlg(page).locator('.cf-ex')).toContainText("an arbiter at medium effort sends 'high'");
  await expect(connDlg(page).locator('.cf-tested')).toHaveText(''); // a saved form, no test run behind it
  await page.mouse.move(1, 1);
  await shot(page, 'conn-effort-map-stored', connDlg(page).locator('.se-sec', { hasText: 'Words this connection understands' }));
});

// conn-dialog-900: the master-detail in a 900x700 viewport: the 96vw width cap wins, nothing runs past
// the right edge, the form scrolls inside the 92vh frame.
test('connections dialog at 900x700', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections([GATEWAY]);
  await page.setViewportSize({ width: 900, height: 700 });
  await openConnUi(page);
  await connDlg(page).locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(connDlg(page).getByLabel('Name')).toHaveValue('Shots gateway');
  const box = (await connDlg(page).boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(864); // min(1200px, 96vw): the viewport cap wins at 900
  expect(box.height).toBeLessThanOrEqual(644); // min(820px, 92vh): the viewport cap wins at 700
  expect(await connDlg(page).locator('#connDetail').evaluate((d: HTMLElement) => d.scrollWidth <= d.clientWidth + 1)).toBe(true); // nothing runs past the right edge
  await page.mouse.move(1, 1);
  await shot(page, 'conn-dialog-900', connDlg(page));
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest-states.json.
const SHOTS = [
  'f1-test', 'f1-tooltip', 'f2', 'f4', 'f6-dirty', 'f8', 'f9', 'f9-warning',
  'f10-squad-in-use', 'f10-squad-in-use-many', 'f10-last-squad', 'f10-empty-connections', 'f10-empty-models', 'f10-empty-squads',
  'conn-url-long', 'conn-delete-confirm', 'conn-effort-map-stored', 'conn-dialog-900',
];
test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-states.json'), `${JSON.stringify(map, null, 2)}\n`);
});
