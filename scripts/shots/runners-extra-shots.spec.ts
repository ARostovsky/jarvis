// Screenshots of the extra Runners dialog and Metric collectors states the other specs do not cover:
// the full Settings Facts rows (with the Manifest-outdated fact of a format-table bump), the Keep logs
// control, a 40-char display label, end-cut long job ids, the log Search with its marks, the live Follow
// tail, a long log scrolled to its first error, the propose_runner_source card, the 900x700 narrow
// collectors dialog, the Manifests tab, the env row, the empty Show Mode search, the description
// textarea and the never-polled strip. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4755 npm run shots:runners-extra
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run
// unless every png exists and is non-trivially sized (the spec writes manifest.json into SHOTS_DIR).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, uniq, tmp, callTool, fakeRunnerSource, fakeMetricCollector, metricCard, metricsCleanup, metricsWorkspace, jobsWorkspace, watchRunners, jobRow, jobsBlock, onlyRunnerSources, archivePolling, type Page } from '../../e2e/helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../../e2e/runners-config-file.ts';
import { PORT } from '../../playwright.config.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4755 npm run shots:runners-extra');
// The whole file shares one server, so its tests run one after another and every test cleans up its
// workspaces and collectors (the shared-server pattern of scripts/shots/metrics-dialog-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true });

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered
// frame (the shot() of scripts/shots/ux-shots.spec.ts).
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
};

const madeWs: string[] = [];
test.afterEach(async ({ page }) => {
  await metricsCleanup(page);
  await archivePolling(page);
  for (const ws of madeWs.splice(0)) await post(page, '/api/workspaces/archive', { ws });
});

// ---- the Runners dialog ----
const dlg = (page: Page) => page.locator('#runners');
const rrow = (page: Page, name: string) => dlg(page).locator(`.md-list .md-row[data-name="${name}"]`);
const rdetail = (page: Page) => dlg(page).locator('.md-detail');
const fact = (page: Page, label: string) => rdetail(page).locator('.se-sec', { hasText: 'Facts' }).locator('.se-row', { hasText: label });
const openRunnersGlobal = async (page: Page) => {
  const name = uniq('shotrg'), ws = await createWs(page, name);
  madeWs.push(ws);
  await open(page, name); // the page must be on a workspace: the event stream is what makes the app live
  await page.evaluate(() => (window as any).openRunnerSources());
};
const openRunnersWs = (page: Page, ws: string) => page.evaluate(async (id) => {
  const W = window as any;
  const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
  W.openRunnerSources(w);
}, ws);

// ---- the Metric collectors dialog ----
const cdlg = (page: Page) => page.locator('#collectors');
const crow = (page: Page, name: string) => cdlg(page).locator(`.md-list .md-row[data-name="${name}"]`);
const cdetail = (page: Page) => cdlg(page).locator('.md-detail');
const openCollectorsGlobal = async (page: Page) => {
  const name = uniq('shotcg'), ws = await createWs(page, name);
  madeWs.push(ws);
  await open(page, name);
  await page.evaluate(() => (window as any).openMetricCollectors());
};
const openCollectorsWs = (page: Page, ws: string) => page.evaluate(async (id) => {
  const W = window as any;
  const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
  W.openMetricCollectors(w);
}, ws);

// ---- the facts grid needs a Manifest the format table counts as older: a second server with
// JARVIS_FORMATS_FILE (the pattern of e2e/pipeline/format-version.spec.ts) turns the Manifest fact on.
const FMT_PORT = PORT + 1000, FMT_URL = `http://127.0.0.1:${FMT_PORT}`;
const TABLE = { current: 2, supported: [1, 2], changes: { 2: { summary: 'test bump', migrate: ['set the version to 2'] } } };
test.describe(`format table v2 on port ${FMT_PORT}`, () => {
  test.use({ baseURL: FMT_URL });
  let server: ChildProcess | undefined;
  const data = tmp('rxf-data'), sources = tmp('rxf-src'), cfg = tmp('rxf-cfg');
  const formatsFile = join(tmp('rxf-table'), 'formats.json');
  test.beforeAll(async () => {
    writeFileSync(formatsFile, JSON.stringify({ spec: TABLE, manifest: TABLE }));
    writeRunnersConfig(data, sources);
    writeCollectorConfig(data, join(data, 'collector-sources'));
    server = spawn(process.execPath, ['src/server/server.ts'], {
      cwd: join(import.meta.dirname, '..', '..'),
      env: { ...process.env, PORT: String(FMT_PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_FORMATS_FILE: formatsFile, JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', '..', 'e2e', 'fake-sdk.ts') },
      stdio: 'ignore',
    });
    await expect.poll(() => fetch(`${FMT_URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });
  // The helpers post with the main server's Origin, which this server's check refuses: POST with this
  // server's own origin instead (the send() of e2e/pipeline/format-version.spec.ts).
  const send = (path: string, body: object) => fetch(`${FMT_URL}${path}`, { method: 'POST', headers: { origin: FMT_URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // runners-extra-facts: the Settings tab with the full facts grid: Mode, Timeout, Restart, Can cancel,
  // Approved and the Manifest-outdated fact that only a bumped format table produces.
  test('runners-extra-facts: the full facts grid with the Manifest-outdated fact', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1400, height: 1000 });
    const src = fakeRunnerSource({ mode: 'daemon', restart_policy: 'survive', cancel: { args: ['--cancel', '{id}'] }, timeoutS: 5 }, sources);
    const info = async () => (await (await fetch(`${FMT_URL}/api/runner-sources`)).json()).runnerSources.find((p: any) => p.name === src.name);
    await expect.poll(async () => (await info())?.status ?? '').toBe('not-approved');
    expect((await send('/api/runner-sources/approve', { name: src.name, hash: (await info())?.hash })).ok).toBe(true);
    const name = uniq('shotf');
    await send('/api/workspaces', { name }); // the server is thrown away with the test: no archive
    await open(page, name);
    await page.evaluate(() => (window as any).openRunnerSources());
    await rrow(page, src.name).click();
    await expect(fact(page, 'Mode').locator('.se-l')).toBeVisible({ timeout: 30_000 }); // the details fetch lands
    await expect(fact(page, 'Mode').locator('.se-v')).toHaveText('daemon');
    await expect(fact(page, 'Timeout').locator('.se-v')).toHaveText('5 s');
    await expect(fact(page, 'Restart').locator('.se-v')).toHaveText('survives a restart');
    await expect(fact(page, 'Can cancel').locator('.se-v')).toHaveText('yes');
    await expect(fact(page, 'Approved').locator('.se-v')).toHaveText(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);
    await expect(fact(page, 'Approved')).toHaveAttribute('title', /\d\d:\d\d:\d\d/); // fmtFull in the tooltip
    await expect(fact(page, 'Manifest').locator('.se-v')).toHaveText('v1, outdated');
    await expect(fact(page, 'Folder').locator('.se-v')).toContainText(src.dir);
    await page.mouse.move(1, 1);
    await shot(page, 'runners-extra-facts', rdetail(page));
  });
});

// runners-extra-label-long: a manifest label of 40 chars: the row and the detail head show it, the raw
// id sits in the head tooltip. runners-extra-keep-logs: the Keep logs control with its three options
// (a native select: headless Chromium cannot paint its popup, the shot shows the control and the DOM
// holds the options 10/50/200 runs).
test('runners-extra-label-long and runners-extra-keep-logs: a 40-char label and the Keep logs control', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const label = `long display label ${'x'.repeat(21)}`; // 40 chars
  const src = fakeRunnerSource({ label });
  await src.approve(page);
  await openRunnersGlobal(page);
  await expect(dlg(page)).toHaveClass('dlg wide');
  await rrow(page, src.name).click();
  await expect(rrow(page, src.name).locator('.md-name')).toHaveText(label);
  const d = rdetail(page);
  await expect(d.locator('.rd-name')).toHaveText(label);
  await expect(d.locator('.rd-name')).toHaveAttribute('title', src.name); // the id sits in the tooltip
  await expect(d.locator('.chip').first()).toHaveText('Approved');
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-label-long', dlg(page));
  const sel = d.locator('select[aria-label="Keep logs"]');
  await expect(sel).toBeVisible();
  await expect(sel.locator('option')).toHaveText(['10 runs', '50 runs', '200 runs']);
  await expect(sel).toHaveValue('50'); // the default
  await shot(page, 'runners-extra-keep-logs', d.locator('.se-sec', { hasText: 'Runner settings' })); // the whole section: the row alone is too small for the non-trivial-png floor
});

// runners-extra-id-long-prefix: two watched job ids sharing a 30-char prefix: the Jobs panel cuts each
// id with an ellipsis at the end of the name column and keeps the full id in the title.
test('runners-extra-id-long-prefix: end-cut job ids sharing a 30-char prefix', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  // The end-cut lives in the wide grid layout of the Jobs panel (>= 640 px container): the aside is a
  // geometry preference, so the page sits at the width a user who widened it gets (setPanel, the app's own path).
  const p = await jobsWorkspace(page);
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 700 }));
  onlyRunnerSources(page, () => [p.name]); // the shared server also holds the sources of the other tests
  const pre = `long-shared-job-id-prefix-${'x'.repeat(4)}`; // exactly 30 chars
  const ids = [`${pre}-${'a'.repeat(44)}-0001`, `${pre}-${'a'.repeat(44)}-0002`]; // 80 chars: wider than the name column
  await watchRunners(page, p.ws, p.name, ids);
  for (const id of ids) await expect(jobRow(page, p.name, id)).toBeVisible({ timeout: 30_000 });
  for (const id of ids) {
    const lab = jobRow(page, p.name, id).locator('.l1 .lab');
    await expect(lab).toHaveCSS('text-overflow', 'ellipsis'); // the end-cut of the wide grid layout
    // an ellipsised cell keeps scrollWidth == clientWidth in Chromium: measure the laid-out text instead
    const cut = async () => lab.evaluate((e: HTMLElement) => {
      const r = document.createRange(); r.selectNodeContents(e);
      return r.getBoundingClientRect().width - e.clientWidth;
    });
    await expect.poll(cut).toBeGreaterThan(1);
    await expect(lab.locator('.id')).toHaveAttribute('title', id); // the full id in the title
  }
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-id-long-prefix', jobsBlock(page));
});

// runners-extra-log-follow: the live log with the Follow tail on (the default for a live run), the
// status line saying live and counting the lines. runners-extra-log-search: the log of the failed run
// with the Search filled: the match count and every hit wrapped in a mark.
test('runners-extra-log-follow and runners-extra-log-search: the live Follow tail and the Search with its marks', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const p = await jobsWorkspace(page);
  const liveId = 'e2e-live-one', errId = 'e2e-err-one';
  p.set(errId, { state: 'failed', error: 'backend refused the request', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() });
  await watchRunners(page, p.ws, p.name, [liveId, errId]);
  await expect(jobRow(page, p.name, liveId)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await (await page.request.get(`/api/panels?ws=${p.ws}`)).json()).find((x: any) => x.panelId === 'jobs')?.data?.rows?.find((r: any) => r.id === errId)?.state ?? '', { timeout: 30_000 }).toBe('failed');
  await openRunnersWs(page, p.ws);
  await rrow(page, p.name).click();
  const d = rdetail(page);
  await d.locator('.dtab[data-tab="jobs"]').click();
  const liveRow = d.locator(`.jr-tab[data-job="${liveId}"]`);
  await expect(liveRow).toBeVisible({ timeout: 30_000 });
  await liveRow.getByRole('button', { name: 'Open log' }).click();
  const view = d.locator('.log-view');
  await expect(view).toBeVisible();
  await expect(d.locator('.log-follow')).toHaveAttribute('aria-pressed', 'true'); // follow is on by default for a live run
  await expect(d.locator('.log-status')).toHaveText(/live, \d+ lines/, { timeout: 30_000 });
  // the Download anchor reads as the framed button its Copy neighbour is: the UA link underline and
  // the inherited 400 weight are gone (the a.btn rule of composer.css), one pair look.
  // The mouse moves away first: the last click's pointer can rest on the Copy button and hover it.
  await page.mouse.move(1, 1);
  const dlBtn = d.locator('.log-tools a.btn');
  await expect(dlBtn).toHaveText('Download');
  await expect(dlBtn).toHaveCSS('text-decoration-line', 'none');
  await expect(dlBtn).toHaveCSS('font-weight', '600');
  const pair = await d.locator('.log-tools').evaluate((t) => {
    const a = t.querySelector('a.btn')!;
    const b = [...t.querySelectorAll('button.btn')].find((x) => (x.textContent ?? '').trim().toUpperCase() === 'COPY')!; // not the pressed Follow toggle
    const s = (e: Element) => { const c = getComputedStyle(e); return `${c.borderTopWidth} ${c.borderTopColor} ${c.backgroundColor} ${c.height} ${c.textTransform}`; };
    return { a: s(a), b: s(b) };
  });
  expect(pair.a, 'the Download anchor wears the same frame as the Copy button').toBe(pair.b);
  // geometry: the label sits vertically centered in every tool control, the anchor Download and the
  // Copy and Follow buttons alike, and the padding around it is symmetric. The frame check above
  // passed while DOWNLOAD's text rode the top of its box: an anchor in the flex row is a block,
  // and only a real button centers its label, so the boxes need their own assert.
  const geo = await d.locator('.log-tools').evaluate((t) => {
    const one = (e: Element) => {
      const r = e.getBoundingClientRect();
      const q = document.createRange();
      q.selectNodeContents(e);
      const tr = q.getBoundingClientRect();
      return { h: Math.round(r.height), dy: Math.abs((tr.top + tr.height / 2) - (r.top + r.height / 2)), pad: Math.abs((tr.top - r.top) - (r.bottom - tr.bottom)) };
    };
    return {
      dl: one(t.querySelector('a.btn')!),
      copy: one([...t.querySelectorAll('button.btn')].find((x) => (x.textContent ?? '').trim().toUpperCase() === 'COPY')!),
      follow: one(t.querySelector('button.log-follow')!),
    };
  });
  for (const [name, g] of Object.entries(geo)) {
    expect(g.dy, `${name}: the label is vertically centered in its box`).toBeLessThanOrEqual(2);
    expect(g.pad, `${name}: the padding above and below the label is symmetric`).toBeLessThanOrEqual(2);
  }
  expect(new Set([geo.dl.h, geo.copy.h, geo.follow.h]).size, 'the Download anchor is as tall as its button siblings').toBe(1);
  await shot(page, 'runners-extra-log-follow', view);
  await d.locator('.log-back').click(); // back to the run history
  const errRun = d.locator('.runs-row', { hasText: errId });
  await expect(errRun).toBeVisible({ timeout: 30_000 });
  await errRun.click();
  await expect(d.locator('.log-title')).toHaveText(`Log of ${errId}`);
  await expect(d.locator('.log-pre')).toContainText('backend refused the request', { timeout: 30_000 }); // the log of the failed run
  await expect(d.locator('.log-line.e').first()).toBeVisible(); // the error line of the row answer
  await d.locator('.log-search').fill('backend refused');
  const m = d.locator('.log-matches');
  await expect(m).toHaveText(/^\d+ match(es)?$/, { timeout: 10_000 });
  const n = Number((await m.textContent())!.split(' ')[0]);
  expect(n).toBeGreaterThan(0);
  await expect(view.locator('mark')).toHaveCount(n); // every match is wrapped in a mark
  await expect(view.locator('mark').first()).toBeVisible();
  await shot(page, 'runners-extra-log-search', view);
});

// runners-extra-log-long: a 300-line log of a failed run: the view opens with the first error line
// scrolled into view, the .log-pre keeps its own scroll.
test('runners-extra-log-long: a 300-line log opened at its first error line', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const p = await jobsWorkspace(page);
  const id = 'e2e-big-one';
  const fields = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field_${String(i).padStart(2, '0')}`, `value-${String(i).padStart(2, '0')}`]));
  p.set(id, { state: 'running', ...fields }); // a wide row: every tick prints about 40 lines of pretty JSON
  await watchRunners(page, p.ws, p.name, [id]);
  await expect(jobRow(page, p.name, id)).toBeVisible({ timeout: 30_000 });
  const runs = async () => (await (await page.request.get(`/api/runner-sources/runs?name=${encodeURIComponent(p.name)}&ws=${p.ws}`)).json()).runs as any[];
  await expect.poll(async () => (await runs()).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const logLines = async () => {
    const rid = (await runs())[0]?.runId ?? '';
    if (!rid) return 0;
    const j = await (await page.request.get(`/api/runner-sources/runs/log?name=${encodeURIComponent(p.name)}&run=${encodeURIComponent(rid)}`)).json();
    return String(j.text ?? '').split('\n').filter(Boolean).length;
  };
  await expect.poll(logLines, { timeout: 60_000 }).toBeGreaterThan(300);
  p.set(id, { state: 'failed', error: 'backend refused the request', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), ...fields });
  await expect.poll(async () => (await runs())[0]?.state ?? '', { timeout: 30_000 }).toBe('failed');
  await openRunnersWs(page, p.ws);
  await rrow(page, p.name).click();
  const d = rdetail(page);
  await d.locator('.dtab[data-tab="logs"]').click();
  await expect(d.locator('.runs-row').first()).toBeVisible({ timeout: 30_000 });
  // the runs row hovers with the one --cyan-a08 wash of every row list, not the old --raised fill
  // (before the click: the click swaps the list for the log view and the row is gone)
  await d.locator('.runs-row').first().hover();
  {
    const wash = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.backgroundColor = 'var(--cyan-a08)';
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(d.locator('.runs-row').first()).toHaveCSS('background-color', wash);
  }
  await d.locator('.runs-row').first().click();
  const view = d.locator('.log-view');
  await expect(view).toBeVisible();
  const pre = d.locator('.log-pre');
  await expect(d.locator('.log-line').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => d.locator('.log-line').count(), { timeout: 30_000 }).toBeGreaterThan(300);
  await expect(d.locator('.log-status')).toHaveText(/^\d{3,} lines?, \d+ KB$/);
  const firstErr = d.locator('.log-line.e').first();
  await expect(firstErr).toBeVisible();
  // the failed run opens with its first error line scrolled into view, not at the top of the log
  const errInView = async () => {
    const r = await firstErr.boundingBox(), b = await pre.boundingBox();
    return r && b ? r.y >= b.y - 2 && r.y + r.height <= b.y + b.height + 2 : false;
  };
  await expect.poll(errInView).toBe(true);
  await expect.poll(() => pre.evaluate((e: HTMLElement) => e.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => pre.evaluate((e: HTMLElement) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-log-long', view);
});

// runners-extra-proposal-card: the propose_runner_source ask card with its warning lines and the files
// pre; the card is settled with Reject, so the runner never installs on the shared server.
test('runners-extra-proposal-card: the propose_runner_source card in #asks', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const notes = tmp('notes');
  const name = uniq('shotask'), ws = await createWs(page, name, { notes }); // the tool exists only on a workspace with a notes folder
  madeWs.push(ws);
  await open(page, name);
  const draft = fakeRunnerSource({ cancel: { args: ['--cancel', '{id}'] }, cwd: '/tmp', description: 'A draft runner source proposed from the chat' }, tmp('drafts'));
  await callTool(page, ws, 'propose_runner_source', { name: draft.name, dir: draft.dir, report: 'watches the deploy queue' });
  const card = page.locator('#asks .ask.runner-source');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText(`New runner: ${draft.name}`);
  await expect(card.locator('.warn', { hasText: 'with your rights, outside any sandbox' })).toHaveCount(1);
  await expect(card.locator('.warn', { hasText: 'Runs in /tmp' })).toHaveCount(1);
  await expect(card.locator('.warn', { hasText: 'Can cancel jobs' })).toContainText('fake.ts --cancel {id}');
  const filesPre = card.locator('pre').filter({ hasText: '──' });
  await expect(filesPre).toBeVisible();
  await expect(filesPre).not.toHaveText('Loading files…');
  await expect(filesPre).toContainText('manifest.json');
  await expect(card.locator('small.hash')).toContainText('Folder hash');
  await expect(card.getByRole('button', { name: 'Approve' })).toBeEnabled({ timeout: 15_000 }); // the files are on screen
  await expect(card.getByRole('button', { name: 'Reject' })).toBeVisible();
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-proposal-card', page.locator('#asks'));
  await card.getByRole('button', { name: 'Reject' }).click(); // settle the ask
  await expect(card).toHaveCount(0, { timeout: 15_000 });
});

// runners-extra-collectors-900: the Metric collectors dialog at a 900x700 viewport: the container query
// stacks the master-detail (the list a horizontal strip above the detail).
test('runners-extra-collectors-900: the narrow strip layout of the dialog', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 900, height: 700 });
  const src = fakeMetricCollector();
  await src.approve(page);
  await openCollectorsGlobal(page);
  await expect(cdlg(page)).toHaveClass('dlg wide');
  await crow(page, src.name).click();
  const list = cdlg(page).locator('.md-list');
  await expect(list).toHaveCSS('flex-direction', 'row'); // the container query turns the list into a strip
  await expect.poll(async () => { // the strip sits above the detail
    const l = await list.boundingBox(), d = await cdetail(page).boundingBox();
    return l && d ? d.y - (l.y + l.height) : NaN;
  }).toBeGreaterThanOrEqual(0);
  await expect(cdetail(page).locator('.coll-name')).toHaveText(src.name);
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-collectors-900', cdlg(page));
});

// The collectors detail states: the env value row with its hint under the input, the Manifests tab with
// its dimmed keys, the description Edit with its auto-sized textarea, the Show Mode search with no hit,
// and the never-polled strip of a collector that does not run in this workspace (a strip closeup only:
// the whole-dialog view of the state is dialog-never-polled of metrics-dialog-shots.spec.ts).
test('runners-extra env row, Manifests tab, description edit, Show Mode search, never-polled strip', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const src = fakeMetricCollector();
  const mf = join(src.dir, 'manifest.json');
  const m = JSON.parse(readFileSync(mf, 'utf8'));
  m.env.set.EXTRA = 'a-long-environment-value-123'; // an extra env var of the Run settings zone
  writeFileSync(mf, JSON.stringify(m));
  const { ws } = await metricsWorkspace(page, src);
  madeWs.push(ws);
  src.set([{ id: 'up', label: 'Up', value: 1 }]);
  await expect(metricCard(page, src.name).locator('.mt', { hasText: 'Up' })).toBeVisible({ timeout: 15_000 }); // the metrics cache fills only after the first good poll
  const other = fakeMetricCollector(); // approved, but not enabled in this workspace: the never-polled strip
  await other.approve(page);
  await openCollectorsWs(page, ws);
  await crow(page, src.name).click();
  const d = cdetail(page);
  // the env value row: the shared secret/token field, the stored value never prefilled, the dim
  // placeholder is the only hint, no Copy button
  const envRow = d.locator('.se-row[data-field="env:EXTRA"]');
  await expect(envRow).toBeVisible({ timeout: 30_000 });
  await expect(envRow.locator('input')).toHaveValue('');
  await expect(envRow.locator('input')).toHaveAttribute('type', 'password');
  await expect(envRow.locator('input')).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  await expect(envRow.getByRole('button')).toHaveCount(0);
  await page.mouse.move(1, 1); // parked: the row keeps its resting look
  await shot(page, 'runners-extra-env-row', envRow);
  // the Manifests tab: the pretty-printed manifest with its dimmed keys
  await d.getByRole('tab', { name: 'Manifests' }).click();
  await expect(d.locator('.code-tab', { hasText: 'manifest.json' })).toBeVisible({ timeout: 30_000 });
  await expect(d.locator('.code .code-key', { hasText: '"pollS"' })).toBeVisible(); // a dimmed key of the formatted JSON
  await page.mouse.move(1, 1);
  await shot(page, 'runners-extra-manifests-tab', d);
  // the description Edit: the auto-sized textarea with its Done (nothing is typed, the row stays clean)
  await d.getByRole('tab', { name: 'Settings' }).click();
  await d.locator('.se-row[data-field="description"]').getByRole('button', { name: 'Edit', exact: true }).click();
  const ta = d.locator('.coll-desc-edit textarea');
  await expect(ta).toBeVisible();
  await expect(ta).toHaveAttribute('rows', '1');
  await expect.poll(async () => ta.evaluate((e: HTMLElement) => e.style.height)).toMatch(/px$/); // auto-sized from scrollHeight
  await page.mouse.move(1, 1); // parked: the Edit button keeps its resting look
  await shot(page, 'runners-extra-desc-edit', d.locator('.coll-desc-edit'));
  await d.locator('.coll-desc-edit').getByRole('button', { name: 'Done', exact: true }).click();
  await expect(d.locator('.coll-desc')).toBeVisible();
  await expect(d.locator('.se-row[data-field="description"]')).not.toHaveClass(/chg/);
  // the Show Mode search with no hit
  await d.getByRole('tab', { name: 'Show Mode' }).click();
  await expect(d.locator('.sm-row').first()).toBeVisible({ timeout: 30_000 });
  await d.locator('.sm-search').fill('zzz');
  await expect(d.locator('.sm-none')).toHaveText('No metrics match.');
  await shot(page, 'runners-extra-showmode-search', d.locator('.sm-tab'));
  // the never-polled strip
  await crow(page, other.name).click();
  await expect(d.locator('.coll-verdict')).toHaveText('never polled');
  await expect(d.locator('.coll-verdict')).toHaveClass(/chip n/);
  await expect(d.locator('.coll-live').locator('.coll-lastpoll')).toHaveCount(0); // the strip is the verdict alone
  // the fixed head with its strip: a closeup, the whole-dialog view is dialog-never-polled of the metrics spec
  await shot(page, 'runners-extra-never-polled-strip', d.locator('.coll-head'));
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json
// (merged with the ones of other specs that run into the same folder).
const SHOTS = [
  'runners-extra-facts', 'runners-extra-keep-logs', 'runners-extra-label-long', 'runners-extra-id-long-prefix',
  'runners-extra-log-search', 'runners-extra-log-follow', 'runners-extra-log-long', 'runners-extra-proposal-card',
  'runners-extra-collectors-900', 'runners-extra-manifests-tab', 'runners-extra-env-row',
  'runners-extra-showmode-search', 'runners-extra-desc-edit', 'runners-extra-never-polled-strip',
];
test.afterAll(() => {
  if (!dir) return;
  const mf = join(dir, 'manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
