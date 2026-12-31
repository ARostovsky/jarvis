// The loading corpus gallery: every loading and busy surface of the web UI shot side by side, with
// its deterministic driver and its tier invariants asserted in the DOM before each png: the chat log
// placeholders, the health probe spinner, the in-flight pin, the Loading files and Loading lists of
// the Runners and Metric collectors dialogs (their file, run and fact lists), the busy rings of the
// graph nodes and the Jarvis core, the tab run and wait dots, the pipeline controls locked
// mid-request, the Archiving menu item and the transcribing voice strip. The Pipelines dialog's
// Loading detail is pinned by its shared tier without a png: its trigger window rides the event
// stream, no route can hold it. Every in-flight state that answers a request is held open by a
// gated route, so no assertion races the network. Not part of
// `npm run e2e`; the pngs are never referenced by docs prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4782 npm run shots:loading
// Writes the shots, manifest-loading.json and loading-report.json into SHOTS_DIR.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Route } from '@playwright/test';
import { test, expect, createWs, open, post, patch, say, uniq, tmp, events, tab, fakeRunnerSource, fakeMetricCollector, metricsCleanup, jobsBlock, jobRow, watchRunners, archivePolling, type Page } from '../../e2e/helpers.ts';
import { caller, specFile, block } from '../../e2e/pipeline/panel-support.ts';
import { writeServerConfigs, writeVoiceConfig } from '../../e2e/runners-config-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4782 npm run shots:loading');

// One server for the whole file: the tests run one after another and every test cleans up its
// workspaces, runner sources and metric collectors (the shared-server pattern of the shots specs).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // spinners and dots are small: every shot of this spec is 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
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
// A page.screenshot of one region of the map with air around it (the graph-shots pattern).
const shotBox = async (page: Page, loc: Locator, name: string, pad = 24) => {
  const b = (await loc.boundingBox())!;
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, `${name}.png`), clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + pad * 2, height: b.height + pad * 2 } });
  taken.push(name);
};

// The deterministic driver of every in-flight state: a route that holds the matching request until the
// test releases it. No poll, no sleep, no race: the surface stays in its loading state for as long as
// the gate is closed (the collectors spec's slow-files pattern, generalized). The continue is guarded:
// a request the browser retried while the gate was shut can reach a route already handled, and the
// delay (the point of the gate) has been served by then.
const hold = (page: Page, pattern: string) => {
  const s = { slow: true };
  const handler = async (route: Route) => {
    // the loop is capped at one minute: an assertion that fails mid-gate never frees it, and an open
    // loop would hold the worker forever, turning one flaky failure into a whole-run hang
    for (let i = 0; s.slow && i < 400; i++) await new Promise((r) => setTimeout(r, 150));
    await route.continue().catch(() => {});
  };
  void page.route(pattern, handler);
  return { free: async () => { s.slow = false; await page.unroute(pattern, handler); } };
};

const spawnedId = (ws: string, name: string) => () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;
const spawnAgent = (page: Page, ws: string, name: string, task: string) => say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
const node = (page: Page, name: string) => page.locator('#nodes .node', { hasText: name });
// The arbiter back at rest: every wake turn (a report, a note) is over.
const arbiterIdle = (ws: string) => expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle');

const made: string[] = [], srcs: string[] = [];
test.afterEach(async ({ page }) => {
  await page.keyboard.press('Escape');
  for (const ws of made.splice(0)) {
    await post(page, '/api/stopall', { ws }).catch(() => {});
    await expect.poll(async () => (await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  }
  await archivePolling(page);
  for (const d of srcs.splice(0)) rmSync(d, { recursive: true, force: true });
  await metricsCleanup(page);
});

// loading-log-1: the chat pane while the selected agent's log is on its way. The fetch is held by the
// gate, so the meta placeholder is pinned exactly: the muted meta tier, the pane's own padding tier.
test('loading-log-1: the log pane shows "loading the log…" while the agent log is in flight', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('loadlog'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawnAgent(page, ws, 'sleeper', 'sleep 90000');
  await expect.poll(spawnedId(ws, 'sleeper')).toBeTruthy();
  // a live spawn starts with loaded=true (its lines arrive live): the placeholder belongs to the
  // snapshot's agents, so reload and let the replay hand the agent over with its log unfetched
  await open(page, name);
  const gate = hold(page, '**/api/agent-log*');
  // selecting the agent fetches its log, which the gate holds (the node's plain click makes this select
  // call, mapinput.js)
  await page.evaluate((id) => (window as any).select(id), spawnedId(ws, 'sleeper')()!);
  const meta = page.locator('#log .meta', { hasText: 'loading the log…' });
  await expect(meta).toBeVisible();
  await expect(meta).toHaveCSS('color', await tok(page, '--muted')); // the meta tier is the muted label color
  const pad = await page.locator('#log').evaluate((e) => getComputedStyle(e).padding);
  expect(pad).toBe('12px 16px'); // the log pane's air, the tier every log line sits in
  await shot(page, 'loading-log-1', page.locator('#log'));
  await gate.free();
  await expect(meta).toHaveCount(0); // the loaded log replaces the placeholder
  await expect.poll(() => page.locator('#log div').count()).toBeGreaterThan(0); // the log holds real lines
  await arbiterIdle(ws);
});

// loading-switch-2: the chat pane right after a workspace switch. The new event stream is held by the
// gate, so the switch's own placeholder ("loading…", the snapshot may take seconds) is on screen.
test('loading-switch-2: a workspace switch opens at once with the "loading…" placeholder', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const a = uniq('loadswa'), b = uniq('loadswb');
  made.push(await createWs(page, a), await createWs(page, b));
  await open(page, a);
  const gate = hold(page, '**/api/events*'); // the new stream the switch opens
  await tab(page, b).click();
  const meta = page.locator('#log .meta', { hasText: 'loading…' });
  await expect(meta).toBeVisible();
  await expect(meta).toHaveCSS('color', await tok(page, '--muted'));
  await shot(page, 'loading-switch-2', page.locator('#log'));
  await gate.free();
  await page.waitForFunction('es.readyState === 1 && !replaying'); // the snapshot replayed, the placeholder cleared
  await expect(meta).toHaveCount(0);
});

// loading-health-3: the health dot during an explicit probe. The probe request is held by the gate,
// so the spinner tier is on screen: 10px round, the gray base, the health-probe pulse, no padding.
test('loading-health-3: the health dot pulses gray while the probe is in flight', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('loadprobe'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  // the legend of the dot popover carries the probe row: the 2px mockup ring with its rotating head
  await page.locator('#health').hover();
  const ring = page.locator('.hpop .hdot.probe');
  await expect(ring).toBeVisible();
  await expect(ring).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)'); // the open head of the spinner ring
  expect(await ring.evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe('2px');
  expect(await ring.evaluate((e) => getComputedStyle(e).animationName)).toBe('spin');
  await page.mouse.move(1, 1);
  const gate = hold(page, '**/api/connections/probe*');
  await page.locator('#health').click();
  await expect(page.locator('#health')).toHaveClass('probe');
  const dot = page.locator('#health');
  expect(await dot.evaluate((e) => { const s = getComputedStyle(e); return `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)} ${s.borderRadius} ${s.padding} ${s.animationName} ${s.animationDuration} ${s.animationIterationCount}`; }))
    .toBe('10x10 50% 0px health-probe 1s infinite');
  await expect(dot).toHaveCSS('background-color', await tok(page, '--gray'));
  await shot(page, 'loading-health-3', page.locator('#status'));
  await gate.free();
  await expect.poll(() => dot.evaluate((e) => e.className)).not.toBe('probe'); // the answer recolors the dot
});

// loading-pins-4: a pin tag with its send in flight. The /api/send of the click is held by the gate,
// so the busy tier is on screen: below the resting opacity, pulsing to dimmer, the wait cursor.
test('loading-pins-4: a sent pin pulses below its resting opacity while /api/send is in flight', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('loadpin'), ws = await createWs(page, name, { project: tmp('loadpin-project') });
  made.push(ws);
  expect((await post(page, '/api/pins/add', { ws, label: 'Status', text: 'say Status green, nothing burning', side: 'right' })).ok()).toBe(true);
  await open(page, name);
  const sat = page.locator('#orbit .sat:not(.add)');
  await expect(sat).toHaveCount(1);
  const gate = hold(page, '**/api/send*');
  await sat.click();
  await expect(sat).toHaveAttribute('aria-busy', 'true');
  const satTier = await sat.evaluate((e) => { const s = getComputedStyle(e); return { cursor: s.cursor, opacity: parseFloat(s.opacity), anim: `${s.animationName} ${s.animationDuration} ${s.animationDirection}` }; });
  expect(satTier.cursor).toBe('wait');
  expect(satTier.anim).toBe('busy 0.8s alternate');
  expect(satTier.opacity, 'the busy pulse dims below the resting 0.4, between 0.1 and 0.25 mid-animation').toBeGreaterThanOrEqual(0.1);
  expect(satTier.opacity).toBeLessThanOrEqual(0.25);
  await shotBox(page, sat, 'loading-pins-4');
  await gate.free();
  await expect(sat).not.toHaveAttribute('aria-busy', 'true');
  await expect(sat).toHaveClass(/sent/); // the flash of the delivered tag
  await expect.poll(() => sat.evaluate((e) => e.getAttribute('class') ?? '')).not.toMatch(/sent/); // the flash clears after 700 ms
  await arbiterIdle(ws);
});

// loading-runners-5 and loading-runners-6: the Runners dialog with its two in-flight lists: the files
// of a not-approved source (the code review cannot start without them, Approve stays off) and the run
// history of an approved one. Both fetches are held by gates.
test('loading-runners-5, loading-runners-6: the Runners dialog holds "Loading files…" and "Loading…" while its fetches are in flight', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const pend = fakeRunnerSource({ description: 'Runs of the release pipeline' });
  srcs.push(pend.dir);
  const ok = fakeRunnerSource({ description: 'Runs already approved' });
  srcs.push(ok.dir);
  await ok.approve(page);
  const name = uniq('loadrun'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const filesGate = hold(page, '**/api/runner-sources/files*');
  const runsGate = hold(page, '**/api/runner-sources/runs*');
  await page.evaluate(() => (window as unknown as { openRunnerSources: () => void }).openRunnerSources());
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  const detail = () => dlg.locator('.md-detail');
  // the not-approved source: its files are held back, the code area shows the empty tier
  for (let i = 0; i < 10 && (await detail().locator('h4 .rd-name').textContent().catch(() => '')) !== pend.name; i++) {
    await dlg.locator(`.md-row[data-name="${pend.name}"]`).click().catch(() => {});
    await page.waitForTimeout(300);
  }
  await expect(detail().locator('h4 .rd-name')).toHaveText(pend.name);
  await expect(detail().getByRole('button', { name: 'Approve' })).toBeDisabled(); // the review waits for the files
  // the Files tab carries the empty-code tier while the gate holds the fetch (the detail opens on Settings)
  for (let i = 0; i < 5; i++) {
    await detail().getByRole('tab', { name: 'Files' }).click().catch(() => {});
    if ((await detail().getByRole('tab', { name: 'Files' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
  }
  const empty = detail().locator('.code-empty', { hasText: 'Loading files…' });
  await expect(empty).toBeVisible();
  await expect(empty).toHaveCSS('color', await tok(page, '--muted'));
  await expect(empty).toHaveCSS('padding', '24px'); // the empty-code tier carries its own air
  await shot(page, 'loading-runners-5', dlg);
  // the approved source: its run history is held back, the Logs tab shows the loading note
  for (let i = 0; i < 10 && (await detail().locator('h4 .rd-name').textContent().catch(() => '')) !== ok.name; i++) {
    await dlg.locator(`.md-row[data-name="${ok.name}"]`).click().catch(() => {});
    await page.waitForTimeout(300);
  }
  await expect(detail().locator('h4 .rd-name')).toHaveText(ok.name);
  for (let i = 0; i < 5; i++) {
    await detail().getByRole('tab', { name: 'Logs' }).click().catch(() => {});
    if ((await detail().getByRole('tab', { name: 'Logs' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
  }
  const note = detail().locator('.runs-note', { hasText: 'Loading…' });
  await expect(note).toBeVisible();
  await expect(note).toHaveCSS('color', await tok(page, '--muted'));
  const fs = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-small').trim());
  expect(await note.evaluate((e) => getComputedStyle(e).fontSize)).toBe(fs); // the run list's own small tier
  await shot(page, 'loading-runners-6', detail());
  // the Settings detail of the approved source: its facts are held back the same way, a third tier
  const detGate = hold(page, '**/api/runner-sources/details*');
  for (let i = 0; i < 5; i++) {
    await detail().getByRole('tab', { name: 'Settings' }).click().catch(() => {});
    if ((await detail().getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
  }
  const set = detail().locator('.rd-empty', { hasText: 'Loading…' });
  await expect(set).toBeVisible();
  await expect(set).toHaveCSS('color', await tok(page, '--muted'));
  await expect(set).toHaveCSS('margin', '0px'); // the rd-empty tier sits flush in the pane
  await shot(page, 'loading-runners-7', detail());
  await detGate.free();
  await expect(set).toHaveCount(0); // the facts landed
  await filesGate.free();
  await runsGate.free();
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// loading-collectors-7 and loading-collectors-8: the Metric collectors dialog with its two in-flight
// lists: the files of a not-approved collector (Approve stays off until both are seen) and the Show
// Mode metric list of an approved one. Both fetches are held by gates.
test('loading-collectors-7, loading-collectors-8: the collectors dialog holds "Loading files…" and "Loading…" while its fetches are in flight', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const pend = fakeMetricCollector({ description: 'Deterministic test metric collector' });
  const ok = fakeMetricCollector({ description: 'Already reporting collector' });
  await ok.approve(page);
  ok.set([{ id: 'cpu', label: 'CPU', value: 42 }]);
  const name = uniq('loadcoll'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const filesGate = hold(page, '**/api/metric-collectors/files*');
  const metricsGate = hold(page, '**/api/metric-collectors/metrics*');
  await page.evaluate(() => (window as unknown as { openMetricCollectors: () => void }).openMetricCollectors());
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  const detail = () => dlg.locator('.md-detail');
  for (let i = 0; i < 10 && (await detail().locator('.coll-name').textContent().catch(() => '')) !== pend.name; i++) {
    await dlg.locator(`.md-row[data-name="${pend.name}"]`).click().catch(() => {});
    await page.waitForTimeout(300);
  }
  await expect(detail().locator('.coll-name')).toHaveText(pend.name);
  await expect(detail().getByRole('button', { name: 'Approve' })).toBeDisabled();
  await expect(detail().locator('.rd-apwhy')).toHaveText('Loading files…'); // the reason sits next to the button
  const empty = detail().locator('.code-empty', { hasText: 'Loading files…' });
  await expect(empty).toBeVisible();
  await expect(empty).toHaveCSS('padding', '24px'); // the same empty-code tier as the Runners dialog
  await shot(page, 'loading-collectors-7', dlg);
  for (let i = 0; i < 10 && (await detail().locator('.coll-name').textContent().catch(() => '')) !== ok.name; i++) {
    await dlg.locator(`.md-row[data-name="${ok.name}"]`).click().catch(() => {});
    await page.waitForTimeout(300);
  }
  await expect(detail().locator('.coll-name')).toHaveText(ok.name);
  for (let i = 0; i < 5; i++) {
    await detail().getByRole('tab', { name: 'Show Mode' }).click().catch(() => {});
    if ((await detail().getByRole('tab', { name: 'Show Mode' }).getAttribute('aria-selected').catch(() => null)) === 'true') { await page.waitForTimeout(150); break; }
  }
  const empty2 = detail().locator('.rd-empty', { hasText: 'Loading…' });
  await expect(empty2).toBeVisible();
  await expect(empty2).toHaveCSS('color', await tok(page, '--muted'));
  await expect(empty2).toHaveCSS('margin', '0px'); // the rd-empty tier sits flush in the pane
  const fs = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-small').trim());
  expect(await empty2.evaluate((e) => getComputedStyle(e).fontSize)).toBe(fs); // the empties tier fix moved .rd-empty to the small token
  await shot(page, 'loading-collectors-8', detail());
  await filesGate.free();
  await metricsGate.free();
  await expect(detail().locator('.rd-empty', { hasText: 'Loading…' })).toHaveCount(0); // the metric list landed
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// loading-nodes-9: the busy indicators of the map: a running agent node (its ring breathes, its halo
// rotates), the Jarvis core mid-turn (its arcs spin fast and the disc pulses) and the flow of the
// links. The running ring, the halo and the core arcs are SVG geometry: their radii and animation
// names are the tier, asserted in the DOM.
test('loading-nodes-9: a running node breathes, its halo rotates and the Jarvis core spins fast mid-turn', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('loadnode'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await spawnAgent(page, ws, 'worker', 'sleep 90000');
  await expect.poll(spawnedId(ws, 'worker')).toBeTruthy();
  const n = node(page, 'worker');
  await expect(n).toHaveClass(/running/);
  // the node's busy tier: the ring r38 stays put, its stroke-4 .breath twin fades in and out (the
  // compositor-friendly breathe), the halo r50 rotates
  const nodeTier = await n.evaluate((e) => {
    const ring = e.querySelector('.ring')!, breath = e.querySelector('.breath')!, halo = e.querySelector('.halo')!;
    const rs = getComputedStyle(ring), bs = getComputedStyle(breath), hs = getComputedStyle(halo);
    return { ringR: ring.getAttribute('r'), ringAnim: rs.animationName, breathR: breath.getAttribute('r'), breathAnim: bs.animationName, breathDur: bs.animationDuration, haloR: halo.getAttribute('r'), haloAnim: hs.animationName, haloDur: hs.animationDuration };
  });
  expect(nodeTier).toEqual({ ringR: '38', ringAnim: 'none', breathR: '38', breathAnim: 'breathe', breathDur: '1.6s', haloR: '50', haloAnim: 'spin', haloDur: '12s' });
  // the core mid-turn: the arbiter runs a paced say, so the arcs speed up and the disc pulses
  expect((await post(page, '/api/send', { ws, id: 'arbiter', text: 'pace 400\nsay the deploy window is open and the release branch is ready\nsleep 12000' })).ok()).toBe(true);
  const core = page.locator('#core');
  await expect(core).toHaveClass(/running/);
  const coreTier = await core.evaluate((e) => {
    const disc = e.querySelector('.disc')!, a1 = e.querySelector('.a1')!, a2 = e.querySelector('.a2')!, a3 = e.querySelector('.a3')!;
    const ds = getComputedStyle(disc), s1 = getComputedStyle(a1), s2 = getComputedStyle(a2), s3 = getComputedStyle(a3);
    return { discR: disc.getAttribute('r'), discAnim: ds.animationName, a1: `${a1.getAttribute('r')} ${s1.animationDuration}`, a2: `${a2.getAttribute('r')} ${s2.animationDuration}`, a3: `${a3.getAttribute('r')} ${s3.animationDuration}` };
  });
  expect(coreTier).toEqual({ discR: '44', discAnim: 'corepulse', a1: '80 4s', a2: '96 30s', a3: '64 2s' }); // running fast: a1 18s -> 4s, a3 9s -> 2s
  await shotBox(page, page.locator('#view'), 'loading-nodes-9', 0);
});

// loading-tabs-10: the tab badges of busy workspaces: the cyan run dot with its glow, the amber wait
// dot with its blink. Both are the 7px round tier, asserted in the DOM.
test('loading-tabs-10: a running workspace carries the cyan dot, a waiting one the blinking amber dot', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const rn = uniq('loadrun'), wn = uniq('loadwait');
  const rws = await createWs(page, rn), wws = await createWs(page, wn);
  made.push(rws, wws);
  await open(page, rn);
  await spawnAgent(page, rws, 'worker', 'sleep 90000');
  await expect.poll(spawnedId(rws, 'worker')).toBeTruthy();
  await open(page, wn);
  await spawnAgent(page, wws, 'asker', 'perm Bash {"command":"rm -rf build"}');
  await expect.poll(spawnedId(wws, 'asker')).toBeTruthy();
  await expect(node(page, 'asker')).toHaveClass(/waiting/);
  const run = tab(page, rn).locator('.dot.run'), wait = tab(page, wn).locator('.dot.wait');
  await expect(run).toBeVisible();
  await expect(wait).toBeVisible();
  for (const d of [run, wait]) {
    expect(await d.evaluate((e) => { const s = getComputedStyle(e); return `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)} ${s.borderRadius}`; })).toBe('7x7 50%');
  }
  await expect(run).toHaveCSS('background-color', await tok(page, '--cyan'));
  expect(await run.evaluate((e) => getComputedStyle(e).boxShadow)).toContain('6px'); // the glow of the running dot
  await expect(wait).toHaveCSS('background-color', await tok(page, '--amber'));
  expect(await wait.evaluate((e) => { const s = getComputedStyle(e); return `${s.animationName} ${s.animationDuration}`; })).toBe('blink 0.8s');
  await page.keyboard.press('Escape'); // the ask of the waiting workspace auto-opened the dialog: collapse it, it paints over #tabs
  await expect(page.locator('#askDlg')).not.toBeVisible();
  await shot(page, 'loading-tabs-10', page.locator('#tabs'));
});

// loading-pipeline-11: a pipeline panel with its control request in flight: the Pause click is held by
// a gate, so the header controls sit disabled at the 24px tier. A job row that just changed state
// keeps its chg pulse, asserted through its ::before animation.
test('loading-pipeline-11: the pipeline controls lock at the 24px tier while the control request is in flight', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1500, height: 1100 });
  const ci = fakeRunnerSource({ description: 'Runs of the counter pipeline' }, undefined, uniq('loadpipe'));
  srcs.push(ci.dir);
  await ci.approve(page);
  const name = uniq('loadpipe'), ws = await createWs(page, name);
  made.push(ws);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [ci.name] })).ok()).toBe(true);
  ci.set('run-1', { state: 'running', label: 'Build one', startedAt: new Date(Date.now() - 120_000).toISOString() });
  await watchRunners(page, ws, ci.name, ['run-1']);
  const PIPE = `pipeline: cnt
version: 2
source: {kind: counter, title: "Build {{n}}"}
goal: {done: 2}
pool: 2
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: |
      sleep 60000
      say started {{item.id}}
    on: {verified: done}
`;
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('cnt', PIPE) })).toContain('started cnt');
  const P = block(page, 'cnt');
  await expect(P.locator('li.pi').first()).toBeVisible();
  const J = jobsBlock(page);
  await expect(J.locator('li.jr')).toHaveCount(1, { timeout: 15_000 });
  // a state change lights the row's edge pulse: the chg tier of the jobs rows (the window is the
  // 1.5 s after the change first renders, so the poll starts before the change and catches it)
  ci.set('run-1', { state: 'done', label: 'Build one', startedAt: new Date(Date.now() - 120_000).toISOString(), finishedAt: new Date().toISOString() });
  await expect.poll(() => jobRow(page, ci.name, 'run-1').evaluate((e) => getComputedStyle(e, '::after').animationName), { timeout: 30_000 }).toBe('pnpulse');
  // the control request in flight: the gate holds the pause, the header controls sit disabled
  const gate = hold(page, '**/api/pipelines/cnt/pause*');
  await P.getByRole('button', { name: /pause pipeline cnt/i }).click();
  const btns = P.locator('.pn-h .pn-btn');
  await expect(P.getByRole('button', { name: /pause pipeline cnt/i })).toBeDisabled();
  await expect(P.locator('.pn-step button').first()).toBeDisabled();
  const tier = await btns.evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)));
  expect(tier.length).toBeGreaterThanOrEqual(2);
  for (const h of tier) expect(h).toBe(24); // the --ctl-min tier of every header control, also disabled
  await shot(page, 'loading-pipeline-11', P.locator('.pn-h'));
  await gate.free();
  await expect(P.getByRole('button', { name: /resume pipeline cnt/i })).toBeEnabled({ timeout: 15_000 }); // the request landed, the panel unlocked
  await page.keyboard.press('Escape');
});

// The Pipelines dialog's "Loading <pid>..." detail (pipelines-dialog.js, emptyDetail): the one
// in-flight surface of this corpus a request gate cannot hold, because its trigger is the gap between
// the overview naming a fresh pid and the panel data arriving on the event stream - the server ticks
// the panel data before the start request answers, so the window is not observable end to end. The
// state reuses the .pl-empty emptyDetail tier one to one, so this pins that tier in the DOM on the
// deterministic sibling state of the same dialog (nothing picked), and the sweep family holds its
// rules: any drift of the Loading state's look fails here too. No png: the state itself cannot be
// stood up for a shot without a race, and a raced png would show a different state than its name.
test('the Pipelines dialog Loading tier: the emptyDetail rule the Loading pid state renders with', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const name = uniq('loadpl'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  await page.evaluate((mod) => import(/* @vite-ignore */ mod).then((m: { openPipelines: () => void }) => m.openPipelines()), '/js/pipelines-dialog.js');
  const dlg = page.locator('#pipelinesDlg');
  await expect(dlg).toBeVisible();
  const empty = dlg.locator('.md-detail .pl-empty'); // the rail carries its own pl-empty tiers ("No pipeline is running.")
  await expect(empty).toHaveText('Pick a pipeline or a spec on the left.');
  await expect(empty).toHaveCSS('color', await tok(page, '--muted'));
  expect(await empty.evaluate((e) => getComputedStyle(e).fontSize)).toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-small').trim())); // the empties tier fix moved .pl-empty to the small token
  expect(await empty.evaluate((e) => getComputedStyle(e).padding)).toBe('8px 14px'); // var(--gap) var(--pad), the tier the sweep pins
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// loading-archiving-12: the tab menu while an archive runs. The preview request is held by a gate, so
// the menu reopens with the disabled "Archiving…" item and its hint line.
test('loading-archiving-12: the tab menu shows the disabled "Archiving…" item while the archive is in flight', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('loadarch'), ws = await createWs(page, name);
  made.push(ws);
  await open(page, name);
  const gate = hold(page, '**/api/workspaces/archive/preview*');
  await tab(page, name).dispatchEvent('contextmenu');
  await page.locator('#menu').getByRole('menuitem', { name: 'Archive workspace' }).click();
  // the archive is marked in flight at once (a second click must not start another): the menu says so
  await tab(page, name).dispatchEvent('contextmenu');
  const item = page.locator('#menu').getByRole('menuitem', { name: 'Archiving…' });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  const hint = item.locator('.sub');
  await expect(hint).toHaveText('an archive of this workspace is running'); // the visible hint line, the gear menu's disabled pattern
  await expect(hint).toHaveCSS('color', await tok(page, '--muted')); // the menu sub tier
  await expect(item).toHaveAttribute('title', 'an archive of this workspace is running'); // the title stays, the gear menu keeps both
  await shot(page, 'loading-archiving-12', page.locator('#menu'));
  await gate.free();
  const choice = page.locator('#choice'); // the preview answered, the confirm opens
  await expect(choice).toBeVisible({ timeout: 10_000 });
  await choice.getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#menu')).not.toHaveClass(/open/);
});

// The voice strip: voice is off on the shared shots server, so this part starts its own server with
// the flag on and the stub sidecar, the stub mute and the stub capture command, like scripts/shots/voice-shots.spec.ts.
const VPORT = MAIN_PORT + 1000; // the shots server owns MAIN_PORT; the voice server its own slot
const VURL = `http://127.0.0.1:${VPORT}`;
test.describe('the voice server', () => {
  test.use({ baseURL: VURL });
  let server: ChildProcess | undefined;
  test.beforeAll(() => {
    const data = tmp('loadvoiceshots');
    writeServerConfigs(data);
    writeVoiceConfig(data, {
      autosend: false,
      command: [process.execPath, join(import.meta.dirname, '..', '..', 'e2e', 'fake-voice.ts')],
      muteCommand: [process.execPath, join(import.meta.dirname, '..', '..', 'e2e', 'fake-mute.ts'), join(tmp('loadvoicesink'), 'sink')],
      muteOutput: false,
      captureCommand: [process.execPath, join(import.meta.dirname, '..', '..', 'e2e', 'fake-capture.ts')],
    });
    server = spawn(process.execPath, ['src/server/server.ts'], {
      cwd: join(import.meta.dirname, '..', '..'),
      env: {
        ...process.env, PORT: String(VPORT), XDG_DATA_HOME: data, JARVIS_VOICE: '1',
        JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', 'e2e', 'fake-sdk.ts'),
        JARVIS_STATUS_URL: 'http://127.0.0.1:1/',
      },
      stdio: 'ignore',
    });
    return expect.poll(() => fetch(`${VURL}/api/workspaces`).then((r) => r.json()).then((b) => b.voice, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

  // loading-voice-13: the composer strip while the recording is transcribed. The stop request of the
  // release is held by a gate, so the wait tier of the strip is on screen: the cyan text, the strong
  // border, the 49px height of the recording bar.
  test('loading-voice-13: the strip shows "transcribing…" while the recording is being transcribed', async ({ page }) => {
    test.setTimeout(120_000);
    // this workspace lives on the voice server: the shared afterEach cleans the shots server, so this
    // test archives its own workspace before it ends
    const vname = uniq('loadvoice');
    const r = await page.request.post('/api/workspaces', { headers: { origin: VURL }, data: { name: vname } });
    expect(r.ok()).toBe(true);
    const ws = (await r.json()).id;
    await page.goto('/');
    await tab(page, vname).click();
    await page.waitForFunction('es.readyState === 1 && !replaying');
    await expect(page.locator('#mic')).toBeVisible();
    const gate = hold(page, '**/api/voice/stop*');
    await page.locator('#mic').hover();
    await page.mouse.down();
    await expect(page.locator('#mic')).toHaveClass('rec');
    await expect.poll(() => page.locator('#mic').evaluate((b) => getComputedStyle(b).getPropertyValue('--lvl'))).not.toBe('');
    // pointer dragged off the button: the strip flips to the away tier, pinned to the --away-soft token
    const mic = (await page.locator('#mic').boundingBox())!;
    await page.mouse.move(mic.x + mic.width / 2 + 300, mic.y);
    const abar = page.locator('#recbar');
    await expect(abar).toHaveClass('away');
    await expect(abar).toHaveCSS('color', await tok(page, '--away-soft'));
    await page.mouse.move(mic.x + mic.width / 2, mic.y + mic.height / 2);
    await page.waitForTimeout(600); // past the 400 ms tap threshold: a quick release would cancel instead
    await page.mouse.up(); // the release sends the recording to the transcriber, which the gate holds
    await expect(page.locator('#mic')).toHaveClass('busy');
    const bar = page.locator('#recbar');
    await expect(bar).toHaveClass('wait');
    await expect(bar).toHaveText('transcribing… Esc discards');
    await expect(bar).toHaveCSS('color', await tok(page, '--cyan'));
    await expect(bar).toHaveCSS('border-top-color', await tok(page, '--line-strong'));
    expect(await bar.evaluate((e) => Math.round(e.getBoundingClientRect().height))).toBe(49); // the strip's own tier
    await shot(page, 'loading-voice-13', page.locator('#direct'));
    await gate.free();
    await expect(page.locator('#dinput')).toHaveValue('hello from voice'); // the stub transcript lands in the box
    await expect(page.locator('#mic')).not.toHaveClass(/rec|busy/);
    expect((await page.request.post('/api/workspaces/archive', { headers: { origin: VURL }, data: { ws } })).ok()).toBe(true);
  });
});

// The rule sweep: the loading and busy selector families carry no raw hex and no geometry outside
// their documented tiers. The two mockup colors are pinned by name: the probe ring and the live caret.
test('the loading rules carry no raw hex colors outside the two documented mockup values', async ({ page }) => {
  const fams: [string, RegExp][] = [
    ['status.css', /(^|[\s,>~])(#health|\.hdot\.probe)([\s,:.[-]|$)/],
    ['pins.css', /(^|[\s,>~])(#orbit \.sat|#orbit \.beam)([\s,:.[-]|$)/],
    ['graph.css', /(^|[\s,>~])(\.node \.ring|\.node \.halo|\.node \.breath|\.running \.breath|\.waiting \.ring|#core \.arc|#core \.disc|#core\.running|\.link|#log \.live)([\s,:.[-]|$)/],
    ['tabs.css', /(^|[\s,>~])(#tabs \.dot)([\s,:.[-]|$)/],
    ['pipeline.css', /(^|[\s,>~])(\.jr\.new|\.jr\.chg|\.jr\.st-waiting\.chg)([\s,:.[-]|$)/],
    ['pipelines-dialog.css', /(^|[\s,>~])(\.pl-empty)([\s,:.[-]|$)/],
    ['metrics.css', /(^|[\s,>~])(\.st-ok \.sp \.dot)([\s,:.[-]|$)/],
    ['panel.css', /(^|[\s,>~])(#log \.meta)([\s,:.[-]|$)/],
    ['dlgkit.css', /(^|[\s,>~])(\.code-empty)([\s,:.[-]|$)/],
    ['runners.css', /(^|[\s,>~])(\.rd-empty|\.runs-note)([\s,:.[-]|$)/],
    ['composer.css', /(^|[\s,>~])(#recbar|#mic)([\s,:.[-]|$)/],
    ['blocks.css', /(^|[\s,>~])(\.pn-btn)([\s,:.[-]|$)/],
  ];
  // The documented exceptions: the mockup's probe ring colour (brighter than --cyan-dim, no token
  // holds it) and the live stream caret (a cyan-white the token set does not carry). The away-grey
  // of the voice strip is the --away-soft token since the token fold.
  const HEX_OK = new Set(['status.css .hdot.probe #2f8fb3', 'graph.css #log .live #e6f8ff']);
  const GEOM_OK = new Set([
    'status.css #health width 10px', 'status.css #health height 10px', 'status.css #health padding 0',
    'tabs.css #tabs .dot width 7px', 'tabs.css #tabs .dot height 7px',
    'pipelines-dialog.css .pl-empty padding var(--gap) var(--pad)', 'pipelines-dialog.css .pl-empty font-size var(--fs-small)',
    'dlgkit.css .code-empty padding 24px',
    'runners.css .rd-empty margin 0', 'runners.css .rd-empty font-size var(--fs-small)',
    'runners.css .runs-note font-size var(--fs-small)',
    'composer.css #recbar height 49px', 'composer.css #recbar min-width 0', 'composer.css #recbar padding 0 10px',
    'composer.css #recbar b margin-right .4em', 'composer.css #recbar span min-width 0',
    'composer.css #mic width 74px', 'composer.css #mic padding 0 0 0 .15em',
    'composer.css #mic i height 3px', 'composer.css #mic i width calc(var(--lvl, 0) * 100%)',
    'blocks.css .pn-btn height var(--ctl-min)', 'blocks.css .pn-btn min-height var(--ctl-min)', 'blocks.css .pn-btn padding 0 var(--gap)',
    'blocks.css .pn[data-status] .pn-h .pn-btn margin-left 12px', 'blocks.css .pn[data-status] .pn-h .pn-btn + .pn-step margin-left 0',
    'pipeline.css .jr.chg::after width 3px', // the shadow-only pulse carrier copies the house row's 3px edge bar (jobs.css)
  ]);
  for (const [f, re] of fams) {
    const css = (await (await page.request.get(`/css/${f}`)).text()).replace(/\/\*[\s\S]*?\*\//g, ''); // comments carry no rules
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim().split('\n').at(-1)!.trim();
      if (!re.test(sel)) continue;
      for (const h of m[2].matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        const key = `${f} ${sel} ${h[0]}`;
        if (!HEX_OK.has(key)) offences.push({ screen: 'css-sweep', rule: 'no raw hex in the loading rules', path: key, detail: 'the value is not one of the two documented mockup colors' });
      }
      for (const d of m[2].split(';')) {
        const s = d.trim();
        const gm = s.match(/^(padding|margin|margin-left|margin-right|gap|width|height|min-width|min-height|font-size)\s*:\s*(.+)$/);
        if (!gm) continue;
        const key = `${f} ${sel} ${gm[1]} ${gm[2].trim()}`;
        if (!GEOM_OK.has(key)) offences.push({ screen: 'css-sweep', rule: 'the geometry of the loading rules stays in its tiers', path: key, detail: 'a hardcoded box value the tier list does not document' });
      }
    }
  }
});

// The report: the sweep is clean and the gallery is complete.
const SHOTS = [
  'loading-log-1', 'loading-switch-2', 'loading-health-3', 'loading-pins-4', 'loading-runners-5', 'loading-runners-6',
  'loading-runners-7', 'loading-collectors-7', 'loading-collectors-8', 'loading-nodes-9', 'loading-tabs-10',
  'loading-pipeline-11', 'loading-archiving-12', 'loading-voice-13',
];
test('the report: every shot exists and the sweep is clean', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
  expect(offences, `loading sweep offences:\n${JSON.stringify(offences, null, 2)}`).toEqual([]);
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
  writeFileSync(join(dir, 'manifest-loading.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'loading-report.json'), `${JSON.stringify({ shots: SHOTS, offenceCount: offences.length, offences }, null, 2)}\n`);
});
