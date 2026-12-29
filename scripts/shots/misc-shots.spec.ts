// Screenshots of four smaller UI areas for a human to look at (and the docs images): the New workspace
// dialog, the gear menu, the status bar, the Workspace setup dialog and the squad edit dialog of the
// Default squad (the docs family's squad-edit.png comes from here now, on the priced desk the showcase
// tells; the squads spec exercises the edit dialog for its own tab shots). Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:misc
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, openSetup, post, patch, tmp, uniq, callTool, say, fakeRunnerSource, fakeMetricCollector, DATA } from '../../e2e/helpers.ts';
import { CONFIG_HOME, DATA_HOME } from '../../playwright.config.ts';
import { seedDocsGateway, draftFolder, user, said, reported } from './docs/scene.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4743 npm run shots:misc');
if (dir) seedDocsGateway(DATA_HOME, CONFIG_HOME); // the priced class: the desk on the plain Anthropic login, the way the showcase tells it, so status-bar.png reads via Default squad (Anthropic login) and the squad summaries name the raw login ids

// One server for the whole file: the second squad of the first test is what makes the pickers of the later shots show a choice.
test.describe.configure({ mode: 'serial' });
// The second squad of the picker: the night watch of the same desk story, on the same plain login -
// no Meridian member anywhere, the priced class keeps the benchmark gateway model-free (the lanes drive it,
// no squad names it). The summaries read the raw login ids, the way a real default setup does.
const SQUAD = 'Night shift';

test('new-workspace.png: the squad radio list of the New workspace dialog, the file default preselected @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  expect((await post(page, '/api/squads/create', {
    name: SQUAD, costCeilingUsd: 40,
    arbiter: { model: 'claude-sonnet-5-6', effort: 'medium' },
    roles: [
      { id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: 'claude-haiku-5-5', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'Writes and edits code.', model: 'claude-sonnet-5-6', effort: 'medium', base: 'coder' },
      { id: 'reviewer', description: 'Hard reasoning and code review.', model: 'claude-sonnet-5-6', effort: 'high', base: 'reviewer' },
      { id: 'planner', description: 'Plans work and writes the pipeline manifests.', model: 'claude-opus-5-6', effort: 'high', base: 'planner' },
      { id: 'night-triager', label: 'Night triager', description: 'Triages the overnight flake reports and pages nobody for a known flake.', model: 'claude-haiku-5-5', effort: 'medium', base: 'searcher' },
    ],
    logists: [
      { id: 'git-ops', description: 'Git housekeeping for the night branches.', model: 'claude-haiku-5-5', effort: 'low', scope: 'workspace' },
    ],
  })).ok()).toBe(true);
  await page.goto('/');
  await page.locator('#tabs button', { hasText: '+' }).click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  // The docs shot must carry no machine-local names: the project picker's placeholder is a generic
  // path (never the local IDE folder name the old one spelled), and the throwaway server has no
  // recent folders to list, so the shot holds only the seeded squad names and the placeholders.
  await expect(dlg.locator('#wsProject')).toHaveAttribute('placeholder', '/home/you/projects/something');
  const recent = await (await page.request.get('/api/recent')).json();
  expect(recent.project).toEqual([]); // no recent folders on this server: the pickers list nothing
  expect(recent.notes).toEqual([]);
  await expect(dlg.locator('#recentProject option')).toHaveCount(0);
  await expect(dlg.locator('#recentNotes option')).toHaveCount(0);
  const rows = dlg.locator('#wsSquads .sp-row');
  await expect(rows).toHaveCount(2); // one line per squad
  await expect(rows.first()).toContainText('Default squad');
  await expect(rows.first().locator('input[type="radio"]')).toBeChecked(); // the file default is preselected
  await expect(rows.nth(1)).toContainText(SQUAD);
  await expect(rows.nth(1).locator('.sp-sub')).toContainText('Ceiling $40. 5 roles and 1 logist on Anthropic login. Arbiter: claude-sonnet-5-6.'); // the login squad's summary names the login and the raw id, no gateway
  // N1: the radio renders as a small circle, not a stretched field
  expect((await rows.first().locator('input[type="radio"]').boundingBox())!.width).toBeLessThan(30);
  // N3: the footer buttons fit inside the dialog
  const dlgBox = await dlg.boundingBox();
  for (const name of ['CREATE', 'CANCEL']) {
    const b = await dlg.getByRole('button', { name }).boundingBox();
    expect(b!.y + b!.height).toBeLessThanOrEqual(dlgBox!.y + dlgBox!.height + 1);
  }
  await dlg.screenshot({ path: join(dir!, 'new-workspace.png') });
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

test('gear-menu.png: the Settings gear menu with its entries @docs', async ({ page }) => {
  // an archived workspace, so the Archived workspaces entry is enabled and carries no "none" hint
  await post(page, '/api/workspaces/archive', { ws: await createWs(page, uniq('shotarch')) });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  for (const item of ['Archived workspaces…', 'Connections…', 'Metric collectors…', 'Runners…', 'Squads…']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible(); // the five entries, alphabetical: memory promotes moved to the Questions dialog
  await menu.screenshot({ path: join(dir!, 'gear-menu.png') });
  await page.keyboard.press('Escape');
});

// gear-menu-pending.png: the same gear while proposals wait. One runner source and one metric collector
// offered from a notes workspace put two approval cards in the chat, and the gear answers with its amber
// dot and the count in the tooltip ("Settings, 2 proposals waiting for approval"). The chat tells the
// scene the way a person lived it - the request, the answer - never the raw tool lines of the offers, so
// the story is rewritten into the log around the kept proposal events. The capture is the whole desk
// with the menu open: the dot on the gear, the menu under it and the two waiting cards in the chat,
// because the dot alone is a 7 px mark a tight crop would render meaningless.
test('gear-menu-pending.png: the amber dot on the Settings gear while two proposals wait, the count in the tooltip @docs', async ({ page }) => {
  const name = 'Approvals desk', notes = tmp('notes'), ws = await createWs(page, name, { notes });
  // the two offers as hand-written drafts: the cards and their file viewers read like real offers, with
  // plausible manifests and programs, none of the e2e fixture vocabulary
  const bots = { name: 'release-bots', dir: draftFolder('release-bots', {
    'manifest.json': JSON.stringify({ schema: 1, name: 'release-bots', label: 'Release bots', description: 'Release pipeline runs: queued, running or failed, with the failing step, refreshed every minute.', mode: 'oneshot', command: ['node', 'poll.js'], args: ['{id}'], pollS: 60, timeoutS: 30 }, null, 2) + '\n',
    'poll.js': '// Polls one release run of the pipeline service and prints its row: state, the current step and\n// the elapsed time. The run id arrives as the first argument, the way the runner queue passes it.\nasync function main() {\n  const [id] = process.argv.slice(2);\n  const r = await fetch(`${process.env.RELEASE_API ?? \'http://release.internal\'}/api/runs/${id}`);\n  if (!r.ok) { console.error(\'release service refused the poll\'); process.exit(1); }\n  const run = await r.json();\n  console.log(`${run.state} ${run.step} ${run.elapsed}s`);\n}\nmain();\n',
  }) };
  const depth = { name: 'queue-depth', dir: draftFolder('queue-depth', {
    'manifest.json': JSON.stringify({ schema: 1, name: 'queue-depth', label: 'Pending tasks', description: 'Waiting, running and done counts of the release queue, one sample per poll.', command: ['node', 'sample.js'], pollS: 15, timeoutS: 30 }, null, 2) + '\n',
    'sample.js': '// Reads the release queue counters once per poll and prints them as metric rows: waiting,\n// running and done today. A refused read exits 1, so the panel names the failed poll.\nimport { readFileSync } from \'node:fs\';\nconst q = JSON.parse(readFileSync(\'/var/lib/release/queue.json\', \'utf8\'));\nconsole.log(JSON.stringify({ schema: 1, metrics: [\n  { id: \'waiting\', label: \'Waiting\', value: q.waiting },\n  { id: \'running\', label: \'Running\', value: q.running },\n  { id: \'done\', label: \'Done today\', value: q.done },\n] }));\n',
  }) };
  await callTool(page, ws, 'propose_runner_source', { name: bots.name, dir: bots.dir, report: 'runner-check OK: reads one run id, prints one row' });
  await callTool(page, ws, 'propose_metric_collector', { name: depth.name, dir: depth.dir, report: 'metric-collector-check OK: 3 rows, no warnings' });
  // The offers went through the arbiter\'s tool calls, and the chat would show every raw line of them.
  // The log is the source of truth: the scene is rewritten the way it reads when a person asks - the
  // request, the answer, the two proposals waiting - while the proposal events stay word for word.
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
  const log = join(DATA, 'archive', ws, 'events.jsonl');
  const kept = readFileSync(log, 'utf8').split('\n').filter(Boolean).filter((l) => !['routed', 'tool', 'text', 'result'].includes(JSON.parse(l).type));
  const chat = [user('Please add the release bots runner and the queue depth collector, both drafts are ready.'), said('arbiter', 'Both are up for approval: the Release bots runner and the Pending tasks collector, with their checks green. They wait for your word.'), reported('arbiter', '', 0.02)];
  writeFileSync(log, [...kept, ...chat.map((e, i) => JSON.stringify({ at: Date.now() - (chat.length - i) * 1500, ...e }))].join('\n') + '\n');
  await post(page, '/api/workspaces/restore', { id: ws });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  // the only workspace of this server opens itself: with the two cards over the corner of the tab row
  // the tab itself is under them, so the shot takes the state the boot replay builds, no tab click
  await expect(page.locator('#tabs button.active .tn')).toHaveText(name);
  await page.waitForFunction('es.readyState === 1 && !replaying');
  // the snapshot replays the proposals, so the two cards rebuild above the chat
  const cards = page.locator('#asks [data-runner-source], #asks [data-metric-collector]');
  await expect(cards).toHaveCount(2, { timeout: 30_000 }); // both cards above the chat, the subject of the dot
  await expect(page.locator('#log')).toContainText('Both are up for approval'); // the chat tells the scene, not the raw tool lines
  for (const bad of ['mcp__jarvis__', '/tmp', 'FAKE_', 'e2e']) await expect(page.locator('#log')).not.toContainText(bad); // no raw tool names, no scratch paths, no fixture vocabulary
  for (let i = 0; i < 2; i++) {
    await expect(cards.nth(i).getByRole('button', { name: 'Approve' })).toBeEnabled(); // the draft\'s files are on screen, so the card is fully built
    for (const bad of ['/tmp', 'FAKE_', 'e2e', 'fake.']) await expect(cards.nth(i)).not.toContainText(bad); // the cards read like real offers too
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  const gear = page.locator('#gear'); // the metrics panel's own settings gear answers the same role name now
  await expect(gear).toHaveAttribute('title', 'Settings, 2 proposals waiting for approval'); // the count in the tooltip
  await expect(page.locator('#gear')).toHaveClass(/pending/); // the dot is its own class, so the capture keeps it
  await gear.click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  await expect(menu.getByRole('menuitem')).toHaveCount(5); // the open menu stays part of the shot: five entries, memory promotes sit in the Questions dialog
  // every subject inside the frame: the gear with its dot, the menu under it, the first card whole.
  // The asks column is bottom-anchored with its own scroll and two tall offers never fit one screen:
  // the second card shows its head (its own name and label), its tail sits in the column's scroll.
  const inView = async (loc: any) => { const b = (await loc.boundingBox())!; expect(b.y).toBeGreaterThanOrEqual(0); expect(b.y + b.height).toBeLessThanOrEqual(900); };
  await inView(gear); await inView(menu); await inView(cards.nth(0));
  const second = (await cards.nth(1).boundingBox())!;
  expect(second.y).toBeGreaterThan(0); expect(second.y).toBeLessThan(900); // the head of the second card is on screen
  await page.mouse.move(1, 1);
  await page.screenshot({ path: join(dir!, 'gear-menu-pending.png') });
  await page.keyboard.press('Escape');
  // the two offers are this scene's props, not a decision to keep: reject both and archive, so nothing stays installed
  const rp = (await (await page.request.get('/api/runner-sources')).json()).proposals.find((p: any) => p.name === bots.name);
  expect((await post(page, '/api/runner-sources/reject', { name: bots.name, hash: rp.hash, reason: 'the bots land with the next release' })).ok()).toBe(true);
  const cp = (await (await page.request.get('/api/metric-collectors')).json()).proposals.find((p: any) => p.name === depth.name);
  expect((await post(page, '/api/metric-collectors/reject', { name: depth.name, hash: cp.hash, reason: 'the queue rows land with the next release' })).ok()).toBe(true);
  await post(page, '/api/stopall', { ws }); // the arbiter is still in its turn after the two offers; the archive refuses while it works
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok(), { timeout: 30_000 }).toBe(true);
});

// The status strip is small and flat, so at the file's 2x scale its png lands under 10 KB: shoot it at 4x.
test.describe(() => {
  test.use({ deviceScaleFactor: 4 });
  test('status-bar.png: #via with the squad label and connection name, and the #health dot @docs', async ({ page }) => {
  const name = uniq('shotstatus');
  await createWs(page, name);
  await open(page, name);
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  const dot = page.locator('#health');
  await expect(dot).toBeVisible();
  await dot.click(); // the probe run paints the dot green, like a workspace that just worked
  await expect(dot).toHaveClass('ok', { timeout: 30_000 });
  // N6C-9: the strip is fixed 16px off the viewport edges, so a 4px crop margin fits on every side
  // and the dotted underline and the dot glow are no longer cut by the element box.
  const box = (await page.locator('#status').boundingBox())!;
  await page.screenshot({ path: join(dir!, 'status-bar.png'), clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 } });
  });
});

test('approve.png: the Questions dialog on a permission ask, ALLOW and DENY in the pane @docs', async ({ page }) => {
  const name = uniq('shotask');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"rm -rf build"}');
  const dlg = page.locator('#askDlg');
  await expect(dlg).toBeVisible(); // the first live ask of the page session opens the dialog by itself
  const pane = page.locator('#askPanes .ask-pane:not([hidden])');
  await expect(pane).toContainText('arbiter wants Bash');
  await expect(pane.locator('pre')).toContainText('"command": "rm -rf build"');
  await expect(pane.getByRole('button', { name: 'ALLOW' })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'DENY' })).toBeVisible();
  await expect(page.locator('#askSub')).toHaveText('1 waiting');
  await dlg.screenshot({ path: join(dir!, 'approve.png') });
  await pane.getByRole('button', { name: 'DENY' }).click(); // the fake's turn waits for the answer: never leave it hanging
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
});

test('workspace-setup.png: the Panel metrics tab, two curated collectors, search and shown counts @docs', async ({ page }) => {
  // the Runners and Metric collectors tabs show only when the server has one approved of each; the
  // collectors carry human labels, so no generated id reads in the shot
  const src = fakeRunnerSource({}, undefined, 'ci-runs'); await src.approve(page);
  const flow = fakeMetricCollector({ label: 'Main cluster' }, undefined, 'main-cluster'); await flow.approve(page);
  const load = fakeMetricCollector({ label: 'LLM pool' }, undefined, 'llm-pool'); await load.approve(page);
  flow.set([
    { id: 'queue_depth', label: 'Pending tasks', value: 3 },
    { id: 'p95_latency', label: 'p95 latency', unit: 'ms', value: 412 },
    { id: 'error_rate', label: 'Error rate', unit: '%', value: 0.4 },
    { id: 'pod_restarts', label: 'Pod restarts', value: 2 },
    { id: 'node_saturation', label: 'Node saturation', unit: '%', value: 71 },
  ]);
  load.set([
    { id: 'throughput', label: 'Throughput', unit: 'req/s', value: 121 },
    { id: 'uptime', label: 'Uptime', unit: '%', value: 99.98 },
    { id: 'cache_hit', label: 'Cache hit rate', unit: '%', value: 94.2 },
    { id: 'active_sessions', label: 'Active sessions', value: 48 },
    { id: 'tokens_per_min', label: 'Tokens per minute', unit: 'k', value: 18.4 },
  ]);
  const name = 'Release ops';
  const ws = await createWs(page, name);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [flow.name, load.name] })).ok()).toBe(true);
  await open(page, name);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openSetup(page, ws, 'metrics');
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  const tabs = dlg.locator('.ws-tabs .dtab');
  await expect(tabs).toHaveCount(6);
  for (const [i, label] of ['Squad', 'Runners', 'Metric collectors', 'Panel metrics', 'Crons', 'Settings'].entries()) await expect(tabs.nth(i)).toHaveText(label);
  await expect(dlg.getByText('Cost ceiling')).toHaveCount(1); // the Members tab's head: the squad's ceiling with its per-workspace Override row
  const top = dlg.locator('.mt-top');
  await expect(top.locator('.mt-search')).toBeVisible(); // the Find a metric search
  await expect(top.locator('.mt-graphs')).toBeVisible(); // the graphs-by-default switch
  for (const b of ['Show all', 'Reset defaults', 'Reset order']) await expect(top.getByRole('button', { name: b })).toBeVisible();
  const rows = dlg.locator('.mt-crow');
  await expect(rows).toHaveCount(2); // the left pane: one row per enabled collector, in panel order
  await expect(rows.first().locator('.mt-cname')).toHaveText('LLM pool'); // the labels read, not the folder ids (panel order: alphabetical)
  await expect(rows.nth(1).locator('.mt-cname')).toHaveText('Main cluster');
  const first = rows.first();
  await expect(first.locator('.mt-grip')).toBeVisible(); // the drag handle of the panel order
  await expect(first.locator('.mt-csub')).toHaveText('5 of 5 shown'); // the shown count of an untouched collector
  const cell = dlg.locator('.mt-rpane .mt-mrow').first(); // the right pane: the metrics of the selected collector
  await expect(cell).toBeVisible();
  await page.mouse.move(1, 1);
  await dlg.screenshot({ path: join(dir!, 'workspace-setup.png') });
});

// squad-edit.png: the edit dialog of the Default squad, the priced desk the showcase tells (the docs
// family's shot; the squads spec keeps its own edit-dialog exercises without this capture). The
// General tab whole: the name and the ceiling, the arbiter on the plain Anthropic login at its raw id
// and the product's default effort, the limit rows with their preset chips (the 500 turns chip lit,
// the $10 budget on its own lit chip), and the Effective efforts block holding every member.
test('squad-edit.png: the Default squad, the General tab with the arbiter, the ceiling and the limit chips @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const list = page.locator('#squads');
  await expect(list).toBeVisible();
  await list.locator('.sq-row', { hasText: 'Default squad' }).getByRole('button', { name: 'EDIT' }).click();
  const g = page.locator('#squadEdit');
  await expect(g).toBeVisible();
  await expect(page.locator('#squadEditSub')).toHaveText('Default squad');
  for (const t of ['General', 'Roles', 'Logists', 'Skills', 'Tools']) await expect(g.getByRole('tab', { name: t })).toBeVisible();
  await expect(g.getByLabel('Squad name')).toHaveValue('Default squad');
  await expect(g.getByLabel('Cost ceiling, USD')).toHaveValue('50');
  await expect(g.locator('.se-unit', { hasText: 'USD' }).first()).toBeVisible(); // the ceiling unit tag
  await expect(g.getByLabel('Arbiter connection')).toHaveValue(''); // the plain Anthropic login
  await expect(g.getByLabel('Arbiter model')).toHaveValue('claude-sonnet-5-6'); // the login's raw id
  await expect(g.getByLabel('Arbiter effort')).toHaveValue('medium'); // the product's own default
  await expect(g.getByLabel('Max turns')).toHaveValue('500');
  await expect(g.getByLabel('Max budget, USD')).toHaveValue('10');
  const turnsRow = g.locator('.se-row', { hasText: 'Max turns' }); // the maxTurns preset chips
  for (const v of ['100', '250', '500', '1000', '2000']) await expect(turnsRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(turnsRow.locator('.pchip.on', { hasText: '500' })).toBeVisible(); // the chip of the current value lights
  const budgetRow = g.locator('.se-row', { hasText: 'Max budget per agent' }); // the maxBudget preset chips
  for (const v of ['5', '10', '25', '50', '100']) await expect(budgetRow.getByRole('button', { name: v, exact: true })).toBeVisible();
  await expect(budgetRow.locator('.pchip.on', { hasText: '10' })).toBeVisible(); // the $10 budget, its own chip lit
  await expect(g.getByRole('button', { name: 'DELETE SQUAD' })).toBeVisible();
  await expect(g.locator('.se-effsum-r')).toHaveCount(10); // the arbiter, six roles and three logists of the desk
  // the Effective efforts block rides below the fold of the capped dialog frame: stretch the frame to
  // its content, so the whole block is in the shot, cut at no row
  await g.evaluate((el) => { el.style.height = 'fit-content'; el.style.maxHeight = 'none'; });
  await page.mouse.move(1, 1); // the EDIT click parks the pointer on the row: no hover state in the shot
  await g.screenshot({ path: join(dir!, 'squad-edit.png') });
  await g.getByRole('button', { name: 'CANCEL' }).click(); // nothing was edited: no guard
  await expect(g).not.toBeVisible();
});
