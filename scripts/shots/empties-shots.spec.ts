// The empties corpus gallery: every no-data surface of the web UI (the first-run page, the empty
// lists of the dialogs, the panel stubs, the no-hit searches) shot side by side, plus the automated
// invariants of the empty-message tiers. The corpus is a GUARD for typography consistency: one
// font-size, weight and color per tier, no raw hex and no raw font-size inside the empty-state
// selector families (the .es-title keeps its own 18px display size). Spacing is bespoke per surface
// by design, so the sweep records it in the report instead of failing; the DOM asserts pin the tier
// paddings that matter (34px 24px of the centered empties). Not part of `npm run e2e`; the pngs are
// never referenced by docs prose, they live in the notes gallery folder.
//
// Documented gaps, reachable only through store surgery the seed helpers cannot do: the squad edit
// "No built-in templates." and "The catalog is empty." picker lines (both .se-pop-empty, token-fixed
// and swept here; the template and tool catalogs are built into the app and never empty).
// Writes the shots, manifest-empties.json and empties-report.json into SHOTS_DIR.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4782 npm run shots:empties
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, patch, uniq, writeConnections, fakeRunnerSource, fakeMetricCollector, metricsUiOn, jobsWorkspace, jobsBlock, watchRunners, onlyRunnerSources, openSetup, metricsCleanup, archivePolling, type Page } from '../../e2e/helpers.ts';
import { writeSquadsFile } from '../../e2e/write-squads-file.ts';
import { DATA_HOME } from '../../playwright.config.ts';
import { specFile, caller, agentOf } from '../../e2e/pipeline/panel-support.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4782 npm run shots:empties');

// The whole file shares one server, so its tests run one after another; the first-run tests run
// before anything is created, and every test cleans up its workspaces and collectors.
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 2 });
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics.
const shot = async (page: Page, name: string, loc?: import('@playwright/test').Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};
// The computed value of one design token, read through a throwaway probe element (the connstyle pattern).
const tok = (page: Page, name: string) => page.evaluate((v) => {
  const d = document.createElement('div');
  d.style.backgroundColor = v;
  document.body.append(d);
  const c = getComputedStyle(d).backgroundColor;
  d.remove();
  return c;
}, `var(${name})`);
// One empty message's tier signature: the size, weight and color the consistency test compares.
const sig = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => {
  const s = getComputedStyle(el);
  return { size: s.fontSize, weight: s.fontWeight, color: s.color, pad: s.padding };
});
// The collected signatures per tier: 'line' (a one-line empty inside a dialog), 'panel' (an empty
// stub of a panel body) and 'center' (a big centered empty). The final test asserts one value each.
const tiers: Record<string, { surface: string; size: string; weight: string; color: string }[]> = { page: [], line: [], panel: [], center: [] };
const collect = async (surface: string, tier: 'page' | 'line' | 'panel' | 'center', loc: import('@playwright/test').Locator) => {
  const s = await sig(loc);
  tiers[tier].push({ surface, size: s.size, weight: s.weight, color: s.color });
  return s;
};

// The assert-before-shoot of every crop: the empty line must sit fully inside the clip, or the png
// would only show the collapsed header the line lives under.
const inFrame = async (clip: import('@playwright/test').Locator, target: import('@playwright/test').Locator) => {
  const [c, t] = await Promise.all([clip.boundingBox(), target.boundingBox()]);
  expect(c, 'the clip has no box').toBeTruthy();
  expect(t, 'the target has no box').toBeTruthy();
  expect(t!.x >= c!.x - 1 && t!.y >= c!.y - 1 && t!.x + t!.width <= c!.x + c!.width + 1 && t!.y + t!.height <= c!.y + c!.height + 1, `the target box ${JSON.stringify(t)} escapes the clip ${JSON.stringify(c)}`).toBe(true);
};

const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const ws of made.splice(0)) {
    await post(page, '/api/stopall', { ws }).catch(() => {});
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
  await metricsCleanup(page);
  await archivePolling(page);
});

const VP = { width: 1400, height: 900 };

// The first-run page: no workspaces exist, the fixed overlay replaces the graph, and the settings
// menu's Archived item is the disabled "No archived workspaces" near-empty.
test('empties-page-1, empties-menu-archived-2: the no-workspaces page and the disabled Archived item', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  await page.goto('/');
  await expect(page.locator('body')).toHaveClass(/(^| )empty( |$)/);
  const empty = page.locator('#empty');
  await expect(empty).toBeVisible();
  await expect(empty.locator('h2')).toHaveText('NO WORKSPACES');
  await expect(empty.locator('p')).toHaveText('Create a workspace to start.');
  await expect(page.locator('#emptyNew')).toBeVisible();
  await expect(page.locator('#emptyArchive')).toBeHidden(); // no archived workspaces: the ARCHIVE shortcut stays hidden
  await expect(page.locator('#view')).toBeHidden(); // body.empty hides the graph, the hint and the asks
  await expect(page.locator('#hint')).toBeHidden();
  // the pinned geometry of the page tier: the 12px stack gap, the button air and the tokened colors
  expect(await sig(empty).then((s) => s.pad)).toBe('0px');
  expect(await empty.evaluate((el) => getComputedStyle(el).gap)).toBe('12px');
  expect(await sig(page.locator('#emptyNew')).then((s) => s.pad)).toBe('10px 18px');
  await expect(empty.locator('h2')).toHaveCSS('color', await tok(page, '--cyan'));
  await expect(empty.locator('p')).toHaveCSS('color', await tok(page, '--muted'));
  await collect('first-run page', 'page', empty.locator('p')); // the page tier: one surface, recorded and pinned, never compared across
  await shot(page, 'empties-page-1');
  // the settings menu: the first item disabled with the muted hint line
  await page.locator('#gear').click();
  const menu = page.locator('#menu');
  await expect(menu).toHaveClass(/open/);
  const arch = menu.getByRole('menuitem', { name: 'Archived workspaces…' });
  await expect(arch).toHaveAttribute('aria-disabled', 'true');
  await expect(arch.locator('.sub')).toHaveText('No archived workspaces');
  await shot(page, 'empties-menu-archived-2', menu);
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass(/open/);
});

// The three dialogs whose empty state is the fresh-server default: Runners, Metric collectors and
// Squads (the last one seeded by an empty squads store: the default squad otherwise always lists).
test('empties-runners-3, empties-collectors-4, empties-squads-5: the fresh-dialog empty states', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  await page.goto('/');
  // the Runners empty state: the dashed centered box with the ask button
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  const runners = page.locator('#runners');
  await expect(runners).toBeVisible();
  const rbox = runners.locator('.empty-state');
  await expect(rbox).toBeVisible();
  await expect(rbox.locator('.es-title')).toHaveText('No runners yet');
  await expect(rbox.locator('.es-line').first()).toContainText('A runner is a small script');
  await expect(rbox.locator('.es-line')).toHaveCount(5); // the four copy lines plus the inserted approve hint
  await expect(rbox.locator('.es-steps')).toHaveCount(0); // the numbered steps belong to the collectors box only
  await expect(rbox.getByRole('button', { name: 'Ask Jarvis to create one' })).toBeVisible();
  expect(await rbox.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed');
  const rbig = await collect('runners empty-state', 'center', rbox);
  expect(rbig.pad).toBe('34px 24px');
  const rtitle = await sig(rbox.locator('.es-title'));
  expect(rtitle.size).toBe('18px'); // the display size of the big empty titles
  expect(rtitle.weight).toBe('600');
  await expect(rbox.locator('.es-title')).toHaveCSS('color', await tok(page, '--text'));
  await expect(rbox.locator('.es-line').first()).toHaveCSS('color', await tok(page, '--muted'));
  await shot(page, 'empties-runners-3', runners);
  await page.keyboard.press('Escape');
  await expect(runners).not.toBeVisible();
  // the Metric collectors empty state: the same dashed box, left-aligned, with the copyable prompt chip
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  const collectors = page.locator('#collectors');
  await expect(collectors).toBeVisible();
  const cbox = collectors.locator('.empty-state.coll-empty');
  await expect(cbox).toBeVisible();
  await expect(cbox.locator('.es-title')).toHaveText('No metric collectors yet');
  await expect(cbox.locator('.es-steps li')).toHaveCount(3);
  await expect(cbox.locator('.es-chip')).toContainText('Create a metric collector');
  expect(await cbox.evaluate((el) => getComputedStyle(el).textAlign)).toBe('left');
  const cbig = await collect('collectors empty-state', 'center', cbox);
  expect(cbig.pad).toBe('34px 24px'); // the same centered tier as the Runners box, only the alignment differs
  await shot(page, 'empties-collectors-4', collectors);
  await page.keyboard.press('Escape');
  await expect(collectors).not.toBeVisible();
  // the Squads list without a single squad: the store re-reads the file live, so an empty list seeds it
  writeSquadsFile(DATA_HOME, { squads: [] });
  try { // a mid-test failure must not leave the empty store for the rest of the serial run
    await page.locator('#gear').click();
    await page.getByRole('menuitem', { name: 'Squads…' }).click();
    const squads = page.locator('#squads');
    await expect(squads).toBeVisible();
    const sempty = squads.locator('#squadList .cd-empty');
    await expect(sempty).toHaveText('No squads yet. ADD SQUAD creates one from the canonical template.');
    await collect('squad list', 'line', sempty);
    await expect(sempty).toHaveCSS('color', await tok(page, '--muted'));
    await shot(page, 'empties-squads-5', squads);
    await page.keyboard.press('Escape');
    await expect(squads).not.toBeVisible();
  } finally {
    writeSquadsFile(DATA_HOME); // the default squad back for every later test
  }
});

// The Connections dialog on a fresh server: the built-in login is not a row, so the list and the
// detail pane both carry their empty line. The Pipelines dialog on a fresh workspace: nothing
// running, no specs in the catalog, the detail pane asks for a pick.
test('empties-connections-6, empties-pipelines-7: the Connections and Pipelines dialog empties', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const conns = page.locator('#connections');
  await expect(conns).toBeVisible();
  const cList = conns.locator('.cd-empty').first();
  await expect(cList).toContainText('No other connections yet.');
  const cDetail = conns.locator('#connDetail .cd-empty');
  await expect(cDetail).toContainText('Pick a connection on the left to edit it');
  await collect('connections list', 'line', cList);
  await collect('connections detail', 'line', cDetail);
  await shot(page, 'empties-connections-6', conns);
  await page.keyboard.press('Escape');
  await expect(conns).not.toBeVisible();
  // the Pipelines dialog through the module export (no panel carries the open button on a fresh workspace)
  const name = uniq('emppl');
  made.push(await createWs(page, name));
  await open(page, name);
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  const pl = page.locator('#pipelinesDlg');
  await expect(pl).toBeVisible();
  const list = pl.locator('.md-list');
  await expect(pl.locator('.pl-empty', { hasText: 'No pipeline is running.' })).toBeVisible();
  await expect(pl.locator('.pl-empty', { hasText: 'No specs in the catalog.' })).toBeVisible();
  const pick = pl.locator('.md-detail .pl-empty');
  await expect(pick).toHaveText('Pick a pipeline or a spec on the left.');
  await collect('pipelines no-run line', 'line', pl.locator('.pl-empty', { hasText: 'No pipeline is running.' }));
  await collect('pipelines pick detail', 'line', pick);
  await shot(page, 'empties-pipelines-7', pl);
  await page.keyboard.press('Escape');
  await expect(pl).not.toBeVisible();
});

// A fresh workspace: the Metrics panel stub (the panel is on, no collector exists at all) and the
// Panel metrics tab of Workspace setup, the same centered tier as the dialog empty states.
test('empties-metrics-panel-8, empties-wssetup-9: the collector-free workspace stubs', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  const name = uniq('empfresh');
  const ws = await createWs(page, name);
  made.push(ws);
  await metricsUiOn(page, ws); // the Metrics panel is off by default: switch it on in the server-side layout
  await open(page, name);
  const ms = page.locator('#panels section.pn[data-panel="metrics"]');
  const stub = ms.locator('.ms-empty');
  await expect(stub).toBeVisible();
  await expect(stub.locator('p')).toHaveText('No collectors yet.');
  await expect(stub.getByRole('button', { name: 'Open collectors dialog' })).toBeVisible();
  expect(await sig(stub).then((s) => s.pad)).toBe('10px 12px 12px');
  const psig = await collect('metrics panel stub', 'panel', stub.locator('p'));
  await expect(stub.locator('p')).toHaveCSS('color', await tok(page, '--muted'));
  await shot(page, 'empties-metrics-panel-8', ms);
  // the Panel metrics tab of Workspace setup: the same centered tier, its own copy
  await openSetup(page, ws, 'metrics');
  const setup = page.locator('#wsSetup');
  await expect(setup).toBeVisible();
  const mt = setup.locator('.mt-none');
  await expect(mt).toHaveText('No metric collectors in this workspace. Enable them in the Metric collectors tab.');
  const msig = await collect('wssetup mt-none', 'center', mt);
  expect(msig.pad).toBe('34px 24px');
  await shot(page, 'empties-wssetup-9', setup);
  await setup.getByRole('button', { name: 'Close' }).click(); // the search box keeps the focus: Escape only blurs it
  await expect(setup).not.toBeVisible();
});

// The seeded collector scenes: the Metrics panel stub of a workspace that enables nothing while a
// collector exists, the Show Mode tab of a collector that never reported, the no-hit metric search
// of one that did, the empty description line, and the no-hit search of the Panel metrics tab.
test('empties-metrics-disabled-10, empties-collector-noreport-11, empties-collector-search-12, empties-collector-desc-13, empties-wssetup-search-14: the collector scenes', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VP);
  const reported = fakeMetricCollector();
  await reported.approve(page);
  reported.set([{ id: 'load', label: 'Load', value: 5 }]); // the value is a number, or the schema drops the row
  const silent = fakeMetricCollector();
  await silent.approve(page);
  const bare = fakeMetricCollector(); // its description is cleared through the dialog below: the schema never allows a manifest without one
  await bare.approve(page);
  const name = uniq('empcoll');
  const ws = await createWs(page, name);
  made.push(ws);
  await metricsUiOn(page, ws);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: ['no-such-collector'] })).ok()).toBe(true); // a nonempty list names none of the approved ones: the workspace allows no collector, while approved ones exist (an empty or missing list would allow every approved collector)
  await open(page, name);
  // the panel stub: a collector exists, this workspace enables none of them
  const ms = page.locator('#panels section.pn[data-panel="metrics"]');
  const stub = ms.locator('.ms-empty');
  await expect(stub.locator('p')).toHaveText('No collector is enabled in this workspace.');
  await collect('metrics panel disabled stub', 'panel', stub.locator('p'));
  await shot(page, 'empties-metrics-disabled-10', ms);
  // the collectors dialog: three collectors, three empty surfaces
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  await dlg.locator('.md-row[data-name="' + silent.name + '"]').click();
  await dlg.getByRole('tab', { name: 'Show Mode' }).click();
  const norep = dlg.locator('.rd-empty', { hasText: 'This collector has not reported metrics yet.' });
  await expect(norep).toBeVisible();
  await collect('collector show-mode noreport', 'line', norep);
  await shot(page, 'empties-collector-noreport-11', dlg);
  // the reported collector only runs where it is enabled: enable it here and wait for the server's own poll, so the Show Mode tab finds rows
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [reported.name] })).ok()).toBe(true);
  await expect.poll(async () => ((await (await page.request.get(`/api/metric-collectors/metrics?name=${reported.name}`)).json()) as unknown[]).length, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(16_000); // the dialog's fetch caches a fresh empty list for 15 s: let it expire
  await dlg.locator('.md-row[data-name="' + reported.name + '"]').click();
  await dlg.getByRole('tab', { name: 'Show Mode' }).click();
  await expect(dlg.locator('.sm-row').first()).toBeVisible({ timeout: 20_000 }); // the poll is a second; this waits it out
  await dlg.getByLabel('Search metrics').fill('zzz-nope');
  const nomatch = dlg.locator('.sm-none');
  await expect(nomatch).toHaveText('No metrics match.');
  await expect(nomatch).toBeVisible();
  await collect('collector show-mode search', 'line', nomatch);
  await shot(page, 'empties-collector-search-12', dlg);
  await dlg.locator('.md-row[data-name="' + bare.name + '"]').click();
  await dlg.getByRole('tab', { name: 'Settings' }).click();
  const drow = dlg.locator('[data-field="description"]');
  await drow.getByRole('button', { name: 'Edit' }).click(); // the description row flips to its editor: clear it
  await dlg.locator('.coll-desc-edit textarea').fill('');
  await dlg.locator('.coll-desc-edit button').click(); // Done: the staged empty description flips the line
  const desc = dlg.locator('.coll-desc.empty');
  await expect(desc).toHaveText('No description yet.');
  await expect(desc).toHaveCSS('color', await tok(page, '--muted'));
  await shot(page, 'empties-collector-desc-13', dlg);
  // the empty description does not pass the config schema, so the staged edit is undone instead of saved
  await drow.getByRole('button', { name: 'Edit' }).click();
  await dlg.locator('.coll-desc-edit textarea').fill('Deterministic test metric collector: prints FAKE_METRICS_DIR/out.json');
  await dlg.locator('.coll-desc-edit button').click();
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  // the Panel metrics tab with the enabled collector: the no-hit search
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [reported.name] })).ok()).toBe(true);
  await openSetup(page, ws, 'metrics');
  const setup = page.locator('#wsSetup');
  await expect(setup).toBeVisible();
  await expect(setup.locator('.mt-crow', { hasText: reported.name })).toBeVisible();
  await setup.getByLabel('Find a metric').fill('zzz-nope');
  const nm = setup.locator('.mt-nomatch');
  await expect(nm.locator('p').first()).toHaveText('No metric matches');
  await expect(nm.locator('.mt-sub')).toHaveText('Clear the search to see all groups again');
  await collect('wssetup no-metric match', 'center', nm);
  expect(await sig(nm).then((s) => s.pad)).toBe('34px 24px');
  await shot(page, 'empties-wssetup-search-14', setup);
  await setup.getByRole('button', { name: 'Close' }).click(); // the search box keeps the focus: Escape only blurs it
  await expect(setup).not.toBeVisible();
});

// The seeded runner scenes: the Runners dialog's Jobs and Logs tabs of a runner with nothing in
// this workspace, and the Jobs panel filtered to a runner with no rows.
test('empties-runners-jobs-15, empties-runners-logs-16, empties-runner-files-17, empties-jobs-filtered-18: the runner scenes', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VP);
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  a.set('a1', { state: 'running', label: 'Job one' });
  await watchRunners(page, a.ws, a.name, ['a1']);
  await onlyRunnerSources(page, () => [a.name, b.name]);
  await page.evaluate(() => (window as unknown as { loadRunnerSources: () => void }).loadRunnerSources());
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(1, { timeout: 15_000 });
  // the Runners dialog in the workspace scope (the gear menu opens it global, without the Jobs tab)
  await page.evaluate(async (id) => {
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    (window as any).openRunnerSources(w);
  }, a.ws);
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  // the list re-renders on every poll, so a row click can be lost: select until the detail follows
  for (let i = 0; i < 5 && (await dlg.locator('.md-detail h4 .rd-name').textContent().catch(() => '')) !== b.name; i++) {
    await dlg.locator('.md-row[data-name="' + b.name + '"]').click().catch(() => {});
    await page.waitForTimeout(200);
  }
  await dlg.getByRole('tab', { name: 'Jobs' }).click();
  const jobs = dlg.locator('.rd-empty', { hasText: 'No jobs from ' + b.name + ' in this workspace yet.' });
  await expect(jobs).toBeVisible();
  await collect('runners jobs tab', 'line', jobs);
  await shot(page, 'empties-runners-jobs-15', dlg);
  await dlg.getByRole('tab', { name: 'Logs' }).click();
  const runs = dlg.locator('.runs-note');
  await expect(runs).toHaveText('No runs logged yet.'); // the note box carries the line: the message itself has no class (a proposal, not a fix)
  await shot(page, 'empties-runners-logs-16', dlg);
  // the Files tab of a source whose folder reads back empty: the code viewer's own no-files line
  await page.route(new RegExp(`runner-sources/files\\?name=${b.name}`), (r) => r.fulfill({ json: [] }));
  await dlg.getByRole('tab', { name: 'Files' }).click();
  const nofiles = dlg.locator('.code-empty');
  await expect(nofiles).toHaveText('No files.');
  await expect(nofiles).toHaveCSS('color', await tok(page, '--muted')); // the viewer chrome keeps its own surface, outside the message tiers
  await shot(page, 'empties-runner-files-17', dlg);
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  // the Jobs panel filtered to runner b: the wide layout first, the filter popover, the empty list
  await expect.poll(async () => {
    await page.evaluate((x) => document.documentElement.style.setProperty('--panel-w', `${x}px`), 1000);
    await page.waitForTimeout(120);
    return Math.abs((await page.locator('#panels').boundingBox())!.width - 1000);
  }).toBeLessThan(5);
  const jb = jobsBlock(page);
  for (let i = 0; i < 5 && !(await page.locator('.jf-pop').isVisible()); i++) { await jb.locator('button.jf').click().catch(() => {}); await page.waitForTimeout(200); }
  const pop = page.locator('.jf-pop');
  await expect(pop).toBeVisible();
  await pop.locator('.jf-it', { hasText: b.name }).click();
  const filtered = jb.locator('.pn-empty');
  await expect(filtered).toHaveText('No jobs from ' + b.name + ' yet.');
  await collect('jobs panel filtered', 'panel', filtered);
  await expect(filtered).toHaveCSS('color', await tok(page, '--muted'));
  await inFrame(jb, filtered); // a running row keeps this panel open, but the line must sit in the crop
  await shot(page, 'empties-jobs-filtered-18', jb);
});

// The seeded pipeline scene: both items hold the pool, so the queue section of the Pipelines dialog
// carries its empty line under a "Queued 0" head.
test('empties-pipeline-queue-19: the empty queue of a running pipeline', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VP);
  const name = uniq('empqueue');
  const ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const call = caller(page, ws);
  const HOLD = 'sleep 600000';
  const spec = (pid: string) => `pipeline: ${pid}
version: 2
source: {kind: list, items: [{id: q1, title: One}, {id: q2, title: Two}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    agent: {name: ${pid}w, role: coder}
    workdir: none
    prompt: ${HOLD}
    on: {verified: done, partial: a, failed: escalate}
`;
  expect(await call('pipeline_start', { spec: specFile('empqueue', spec('empqueue')) })).toContain('started empqueue');
  await expect.poll(async () => (await (await page.request.get(`/api/panels?ws=${ws}`)).json()).find((p: any) => p.panelId === 'pipeline:empqueue')?.data?.items?.length, { timeout: 20_000 }).toBe(2);
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m) => m.openPipelines()), '/js/pipelines-dialog.js');
  const dlg = page.locator('#pipelinesDlg');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.pl-sec-t', { hasText: 'Queued 0' })).toBeVisible();
  // the accordion folds the Queued section on the first open: unfold it, the empty line sits inside
  await dlg.getByRole('button', { name: 'Unfold the Queued section of pipeline empqueue' }).click();
  const q = dlg.locator('.pl-empty', { hasText: 'The queue is empty.' });
  await expect(q).toBeVisible();
  await expect(dlg.locator('.pl-empty', { hasText: 'No items in progress.' })).toHaveCount(0); // two items run: the Running section is not empty
  await dlg.getByRole('button', { name: 'Unfold the Skipped section of pipeline empqueue' }).click();
  await dlg.getByRole('button', { name: 'Unfold the Done section of pipeline empqueue' }).click();
  await expect(dlg.locator('.pl-empty', { hasText: 'No skipped items.' })).toBeVisible();
  await expect(dlg.locator('.pl-empty', { hasText: 'No done items.' })).toBeVisible();
  await collect('pipeline queue empty', 'line', q);
  await shot(page, 'empties-pipeline-queue-19', dlg);
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// The unfiltered Jobs stub: a pipeline watch step binds the runner row to its item (a parent), so the
// jobs panel exists with data but no row joins the list, the head chip says "no jobs".
test('empties-jobs-20: the Jobs panel of a workspace whose only rows belong to pipeline items', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VP);
  const src = fakeRunnerSource();
  await src.approve(page);
  const name = uniq('empjobs');
  const ws = await createWs(page, name);
  made.push(ws);
  // an all-quiet jobs panel folds to its head and the zone squeeze keeps it there: open it with a
  // fixed height up front, or the shot would show no line at all
  await page.addInitScript(([w, v]) => localStorage.setItem(`jarvis.panels.${w}`, v), [ws, JSON.stringify({ jobs: { collapsed: false, h: 120 } })]);
  await open(page, name);
  src.set('a1', { state: 'running' });
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('empw', `pipeline: empw
version: 2
source: {kind: list, items: [{id: x1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: empww, role: coder}
    workdir: none
    prompt: say started {{item.id}}
    on: {verified: wait, failed: escalate}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: escalate}
`) })).toContain('started empw');
  await expect.poll(() => agentOf(ws, 'x1'), { timeout: 20_000 }).toBeTruthy();
  const agent = agentOf(ws, 'x1')!;
  expect(await call('pipeline_advance', { pipeline: 'empw', item: 'x1', verdict: 'verified', agent, ref: 'a1' })).toContain('x1 go -> wait');
  const jb = jobsBlock(page);
  await expect(jb).toBeVisible({ timeout: 15_000 }); // the panel exists: the watched row is its data
  const stub = jb.locator('.pn-empty');
  await expect(stub).toHaveText('No jobs yet.'); // ...but the row carries a parent, so the list stays empty
  await collect('jobs panel unfiltered', 'panel', stub);
  await expect(jb.locator('.pn-tog')).toContainText('no jobs');
  await expect(jb).not.toHaveClass(/collapsed/);
  await expect(stub).toBeVisible();
  await inFrame(jb, stub);
  await shot(page, 'empties-jobs-20', jb);
});

// The empty pipeline panel: a list source with no items completes at once (done 0 of the goal), so
// the panel's stub is the ended "No items." line. The sibling branch "No items yet. Pipeline is
// idle." needs a running pipeline with zero items, which cannot be seeded: an empty source finishes
// at the start. The class and the tier are the same .pn-empty rule, pinned here.
test('empties-pipeline-idle-21: the pipeline panel with no items', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  const name = uniq('empidle');
  const ws = await createWs(page, name);
  made.push(ws);
  // an ended pipeline folds to its head and the zone squeeze keeps it there: open it with a fixed
  // height up front, or the shot would show no line at all
  await page.addInitScript(([w, v]) => localStorage.setItem(`jarvis.panels.${w}`, v), [ws, JSON.stringify({ 'pipeline:empidle': { collapsed: false, h: 120 } })]);
  await open(page, name);
  const call = caller(page, ws);
  const spec = `pipeline: empidle
version: 2
source: {kind: list, items: []}
goal: {done: 4}
pool: 2
start: a
steps:
  a:
    agent: {name: empidlew, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
  expect(await call('pipeline_start', { spec: specFile('empidle', spec) })).toContain('started empidle');
  const pp = page.locator('#panels section.pn[data-panel="pipeline:empidle"]');
  await expect(pp).toBeVisible({ timeout: 15_000 });
  const stub = pp.locator('.pn-empty');
  await expect(stub).toHaveText('No items.');
  await collect('pipeline panel no items', 'panel', stub);
  await expect(stub).toHaveCSS('color', await tok(page, '--muted'));
  // an ended pipeline folds to its head by default: open it, or the shot would show no line
  await expect(pp).not.toHaveClass(/collapsed/);
  await expect(stub).toBeVisible();
  await inFrame(pp, stub);
  await shot(page, 'empties-pipeline-idle-21', pp);
});

// The archived search: one archived workspace exists (so the dialog opens), the search matches
// nothing, the list carries the no-match line. The archive entry is deleted afterwards.
test('empties-archived-search-22: the no-hit search of the Archived dialog', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  const name = uniq('emparch');
  const ws = await createWs(page, name);
  await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Archived workspaces…' }).click();
  const dlg = page.locator('#archived');
  await expect(dlg).toBeVisible();
  // the note and the search carry the side air themselves: the body column has no padding (the list does)
  expect(await dlg.locator('.dlg-body > p').evaluate((el) => getComputedStyle(el).margin)).toBe('0px 14px 10px');
  expect(await dlg.locator('#archSearch').evaluate((el) => getComputedStyle(el).margin)).toBe('0px 14px 10px');
  const body = await dlg.locator('.dlg-body').boundingBox();
  const search = await dlg.locator('#archSearch').boundingBox();
  expect(Math.round(search!.x - body!.x)).toBe(14); // the search sits 14px inside the frame, edge to edge with nothing
  await page.locator('#archSearch').fill('zzz-nope');
  const are = dlg.locator('#archivedList .are');
  await expect(are).toHaveText('No archived workspace matches "zzz-nope".');
  await expect(are).toHaveCSS('color', await tok(page, '--muted')); // the line tier color, in place of the old .7 opacity over --text
  expect(await sig(are).then((s) => s.pad)).toBe('16px 4px');
  await collect('archived no-match', 'line', are);
  await shot(page, 'empties-archived-search-22', dlg);
  await dlg.getByRole('button', { name: 'Close' }).click(); // the search box keeps the focus: Escape only blurs it
  await expect(dlg).not.toBeVisible();
  await post(page, '/api/workspaces/archived/delete', { id: ws, name }).catch(() => {}); // leave no archived entry behind
});

// A stored connection with an empty model list: the Models section of its detail pane carries its
// own empty line. Runs last: writeConnections replaces the store for the whole server.
test('empties-connection-models-23: the connection with no models', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(VP);
  writeConnections([{ id: 'shots-gw', name: 'Shots gateway', baseUrl: 'https://llm.example.com', apiKey: 'sk-shots-empties-0123456789abcd', harness: 'claude-code', models: [] }]);
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  await dlg.locator('.cd-row', { hasText: 'Shots gateway' }).click();
  const models = dlg.locator('.cd-empty', { hasText: 'No models yet.' });
  await expect(models).toBeVisible();
  await expect(models).toContainText('ADD MODEL and enter an id your gateway serves.');
  await collect('connection models empty', 'line', models);
  await shot(page, 'empties-connection-models-23', dlg);
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// The rule sweep: no raw hex and no raw font-size inside the empty-state selector families (the
// .es-title keeps its own 18px display size; the `font:` shorthand counts too). Spacing is recorded
// into the report, not failed on: the app does not tokenize spacing and each empty keeps its own air.
const RAW_SPACING: string[] = [];
test('the empty-state rules carry no raw hex colors and no raw font sizes', async ({ page }) => {
  const files = ['empty.css', 'dlgkit.css', 'connections.css', 'squads.css', 'pipelines-dialog.css', 'pipeline.css', 'metrics.css', 'metric-collectors.css', 'wssetup.css', 'archived.css', 'runners.css'];
  const fam = /(^|[\s,>~])(#empty|\.empty-state|\.es-title|\.es-line|\.es-steps|\.es-step|\.es-chip|\.es-path|\.es-acts|\.cd-empty|\.pl-empty|\.pn-empty|\.ms-empty|\.sm-none|\.rd-empty|\.mt-none|\.mt-nomatch|\.mt-sub|\.are|\.coll-empty|\.coll-desc|\.code-empty|\.se-pop-empty)([\s-]|$|[,:\[.])/;
  const bad: string[] = [];
  for (const f of files) {
    const css = await (await page.request.get(`/css/${f}`)).text();
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!fam.test(m[1])) continue;
      const sel = m[1].trim().split('\n').at(-1)!.trim();
      for (const h of m[2].matchAll(/#[0-9a-fA-F]{3,8}\b/g)) bad.push(`${f}: ${sel} carries ${h[0]}`);
      for (const sz of m[2].matchAll(/font-size:\s*([^;]+);/g)) {
        const v = sz[1].trim();
        if (!v.startsWith('var(') && sel !== '.es-title') bad.push(`${f}: ${sel} has raw font-size ${v}`); // the display size of the big empty titles, this rule only
      }
      for (const sh of m[2].matchAll(/font:\s*([^;]+);/g)) {
        if (/[\d.]+px/.test(sh[1]) && !sh[1].startsWith('var(') && sel !== '.es-title') bad.push(`${f}: ${sel} has raw font shorthand ${sh[1].trim()}`);
      }
      for (const sp of m[2].matchAll(/(?:padding|margin|gap)(?:-\w+)?:\s*([^;]+);/g)) {
        const v = sp[1].trim();
        if (/\d+px/.test(v) && !v.startsWith('var(')) RAW_SPACING.push(`${f}: ${sel} ${sp[0].split(':')[0]} ${v}`);
      }
    }
  }
  expect(bad).toEqual([]);
});

// The tier consistency: one size, one weight, one color per tier, collected across every surface.
test('the report: one font-size, weight and color per empty tier', () => {
  const offences: string[] = [];
  for (const [tier, list] of Object.entries(tiers)) {
    if (tier !== 'page' && list.length < 2) offences.push(`${tier} tier collected on fewer than two surfaces`);
    for (const k of ['size', 'weight', 'color'] as const) {
      const vals = [...new Set(list.map((s) => s[k]))];
      if (vals.length > 1) offences.push(`${tier} tier mixes ${k}: ${vals.join(' vs ')} (${list.map((s) => s.surface).join(', ')})`);
    }
  }
  expect(offences).toEqual([]);
});

// The self-check: every gallery png exists and is non-trivially sized; the mapping lands in manifest-empties.json.
const SHOTS = [
  'empties-page-1', 'empties-menu-archived-2', 'empties-runners-3', 'empties-collectors-4', 'empties-squads-5',
  'empties-connections-6', 'empties-pipelines-7', 'empties-metrics-panel-8', 'empties-wssetup-9',
  'empties-metrics-disabled-10', 'empties-collector-noreport-11', 'empties-collector-search-12',
  'empties-collector-desc-13', 'empties-wssetup-search-14', 'empties-runners-jobs-15', 'empties-runners-logs-16',
  'empties-runner-files-17', 'empties-jobs-filtered-18', 'empties-pipeline-queue-19', 'empties-jobs-20',
  'empties-pipeline-idle-21', 'empties-archived-search-22', 'empties-connection-models-23',
];
test('the report: every shot exists', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
});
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
  writeFileSync(join(dir, 'manifest-empties.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'empties-report.json'), `${JSON.stringify({ shots: [...new Set(taken)].sort(), tiers, rawSpacing: RAW_SPACING.sort() }, null, 2)}\n`);
});
