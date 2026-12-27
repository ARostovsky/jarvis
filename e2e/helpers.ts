import { test as base, expect, type Page } from '@playwright/test';
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CONFIG_HOME, DATA_HOME, ORIGIN, RUNNER_SOURCES_DIR } from '../playwright.config.ts';

export { expect, ORIGIN, type Page };
export const DATA = join(DATA_HOME, 'jarvis');
// The metric collectors folder of the server under test ($XDG_CONFIG_HOME/jarvis/metric-collectors).
export const COLLECTOR_SOURCES_DIR = join(CONFIG_HOME, 'jarvis', 'metric-collectors');

// Every test fails on an uncaught page error or a console error.
export const test = base.extend<{ errors: string[]; cutStream: boolean }>({
  // A spec that stops its server on purpose while the page is open (resume.spec) sets `test.use({ cutStream: true })`: the browser then logs the cut event stream.
  cutStream: [false, { option: true }],
  errors: [async ({ page, cutStream }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    // The browser logs every refused (4xx) request itself (and a host network change, which is not the app); the app shows it as a toast, which the tests check.
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d|ERR_NETWORK_CHANGED/.test(m.text()) && !(cutStream && /ERR_INCOMPLETE_CHUNKED_ENCODING/.test(m.text()))) errors.push(`console: ${m.text()}`); });
    await use(errors);
    expect(errors).toEqual([]);
  }, { auto: true }],
});

let n = 0;
export const uniq = (prefix: string) => `${prefix}${Date.now().toString(36)}${++n}`;
export const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), `jarvis-e2e-${prefix}-`));

// Origin and content-type are required by the server on POST.
export const post = (page: Page, path: string, data: object) =>
  page.request.post(path, { headers: { origin: ORIGIN }, data });
export const patch = (page: Page, path: string, data: object) =>
  page.request.patch(path, { headers: { origin: ORIGIN }, data });

// Persisted events of a workspace, oldest first. The server appends while a spec polls, so the text after the last newline may be a half-written line: skip it.
export const events = (ws: string): any[] => readFileSync(join(DATA, 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

// Lines of a script for the fake SDK (e2e/fake-sdk.ts), sent to the arbiter.
export const say = (page: Page, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });

export async function createWs(page: Page, name: string, extra: object = {}): Promise<string> {
  const r = await post(page, '/api/workspaces', { name, ...extra });
  expect(r.ok()).toBe(true);
  return (await r.json()).id;
}

// A tab may also carry badges after its name (jobs, unread mail).
// The archive dialog lives in the Settings menu. Groups start collapsed; `find` searches, which opens every matching group.
export async function openArchive(page: Page, find?: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archived workspaces…' }).click();
  if (find) await page.locator('#archSearch').fill(find);
}
export const tab = (page: Page, name: string) => page.locator('#tabs button').filter({ has: page.locator('.tn', { hasText: new RegExp(`^${name}$`) }) });

// Opens the page on workspace `name` and waits until its tab is the active one and its event log is replayed.
export async function open(page: Page, name: string) {
  await page.goto('/');
  await tab(page, name).click();
  await expect(tab(page, name)).toHaveClass('active');
  // A stream that opens late clears and rebuilds the agent nodes; acting on a node before that loses the click or key press.
  await page.waitForFunction('es.readyState === 1 && !replaying');
}

// The SDK is never started: a second selectable agent is written into an archived log, which restore replays.
export async function addFakeAgent(page: Page, ws: string, agentId: string) {
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const agent = { id: agentId, name: agentId, task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
}

// A copy of e2e/fake-runner-source under a unique name, placed in the runner sources folder. `manifest` overrides fields of manifest.json (e.g. slow_fields, notify).
// Not approved yet: `approve()` does what the Approve button does. `set(id, row)` is the state of a job: the runner source prints the row in <jobs dir>/<id>.json.
export function fakeRunnerSource(manifest: object = {}, into = RUNNER_SOURCES_DIR, name = uniq('fp')) {
  const dir = join(into, name), jobs = tmp('jobs');
  cpSync(join(import.meta.dirname, 'fake-runner-source'), dir, { recursive: true });
  const base = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  // env.set values merge (a manifest may add one, e.g. API_TOKEN for the run log redaction spec); FAKE_JOBS_DIR always points at the jobs dir.
  const envSet = { ...(base.env?.set ?? {}), FAKE_JOBS_DIR: jobs, ...((manifest as { env?: { set?: object } })?.env?.set ?? {}) };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...base, ...manifest, name, env: { set: envSet } }));
  const set = (id: string, row: object) => writeFileSync(join(jobs, `${id}.json`), JSON.stringify(row));
  const info = async (page: Page) => (await (await page.request.get('/api/runner-sources')).json()).runnerSources.find((p: any) => p.name === name);
  const approve = async (page: Page) => {
    const p = await info(page);
    expect(p?.status, p?.error).toBe('not-approved');
    expect((await post(page, '/api/runner-sources/approve', { name, hash: p.hash })).ok()).toBe(true);
  };
  return { name, dir, jobs, set, info, approve };
}

const metricMade: { name: string; dir: string; ws: string[] }[] = [];
// A copy of e2e/fake-metric-collector under a unique name in the metric collectors folder. `set(metrics)` is what it prints, `mode(m)` makes it fail (exit, badjson, nometrics) or work again ('ok').
// `envKey` names the env var that carries the samples dir (the docs shots pass a product-plausible name, so no FAKE_* key lands in a screenshot; fake.ts reads both).
export function fakeMetricCollector(manifest: object = {}, into = COLLECTOR_SOURCES_DIR, name = uniq('fm'), envKey = 'FAKE_METRICS_DIR') {
  const dir = join(into, name), data = tmp('metrics');
  cpSync(join(import.meta.dirname, 'fake-metric-collector'), dir, { recursive: true });
  // The docs shots pass their own env key: rename the script with it, so the dialog's Command row shows a
  // product-plausible file, never fake.ts (the e2e default keeps the plain copy).
  const script = envKey === 'FAKE_METRICS_DIR' ? 'fake.ts' : 'sample.ts';
  if (script !== 'fake.ts') renameSync(join(dir, 'fake.ts'), join(dir, script));
  const base = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...base, command: ['node', script], name, env: { set: { [envKey]: data } }, ...manifest }));
  // written to a temp file and renamed, so the collector (polling every second) never reads half a file
  const put = (f: string, text: string) => { writeFileSync(join(data, `${f}.tmp`), text); renameSync(join(data, `${f}.tmp`), join(data, f)); };
  const set = (metrics: object[]) => put('out.json', JSON.stringify({ schema: 1, metrics }));
  const mode = (m: string) => put('mode', m);
  const info = async (page: Page) => (await (await page.request.get('/api/metric-collectors')).json()).metricCollectors.find((p: any) => p.name === name);
  const approve = async (page: Page) => {
    const p = await info(page);
    expect(p?.status, p?.error).toBe('not-approved');
    expect((await post(page, '/api/metric-collectors/approve', { name, hash: p.hash })).ok()).toBe(true);
  };
  metricMade.push({ name, dir, ws: [] });
  return { name, dir, data, set, mode, info, approve };
}
// The Metrics panel layout of a workspace: metrics-ui.json in its data folder, read from the server (the client PATCHes it debounced, so poll after a UI action).
// Writes $XDG_CONFIG_HOME/jarvis/connections.json (the config home of the server under test) in the format of
// src/agents/connections.schema.json, mode 0600 like the store keeps it. Replaces the whole file; never the real ~/.config.
// The login record defaults to the boot-seeded catalog: a spec that rewrites the file must not erase it, or
// later spawns under no connection on the shared server are refused. An explicit extra.login wins.
const LOGIN_CATALOG = ['haiku', 'sonnet', 'opus'].map((id) => ({ id, capabilities: { vision: true, websearch: true } }));
export function writeConnections(connections: object[], extra: { claudePath?: string; login?: object } = {}) {
  const dir = join(CONFIG_HOME, 'jarvis');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'connections.json');
  const { login, ...rest } = extra;
  writeFileSync(file, JSON.stringify({ version: 1, connections, login: { models: LOGIN_CATALOG, ...login }, ...rest }, null, 2));
  chmodSync(file, 0o600);
  return file;
}

export const metricsUiFile = (ws: string) => join(DATA, 'workspaces', ws, 'metrics-ui.json');
export const metricsUiOf = (ws: string) => JSON.parse(readFileSync(metricsUiFile(ws), 'utf8'));
// Switches the Metrics panel on (and the group headers with `opts.groups`) in the workspace's server-side layout, before the page loads it.
export async function metricsUiOn(page: Page, ws: string, opts: { groups?: boolean } = {}) {
  const r = await page.request.get(`/api/metric-collectors/ui?ws=${ws}`);
  expect(r.ok(), await r.text()).toBe(true);
  const ui = await r.json();
  expect((await patch(page, '/api/metric-collectors/ui', { ws, ui: { ...ui, panel: true, ...(opts.groups ? { groups: true } : {}) } })).ok()).toBe(true);
}
// Switches the Metrics panel off in the workspace's server-side layout: for the specs that measure the geometry of the other panels (the panel is on by default now). `o.url` targets another server of the run (a spec's extra server).
export async function metricsUiOff(page: Page, ws: string, o: { url?: string } = {}) {
  const base = o.url ?? '', origin = o.url ?? ORIGIN;
  const r = await page.request.get(`${base}/api/metric-collectors/ui?ws=${ws}`, { headers: { origin } });
  expect(r.ok(), await r.text()).toBe(true);
  const ui = await r.json();
  const p = await page.request.patch(`${base}/api/metric-collectors/ui`, { headers: { origin }, data: { ws, ui: { ...ui, panel: false } } });
  expect(p.ok(), await p.text()).toBe(true);
}
// A workspace that shows only that metric collector (the specs on one server share the approved collectors), opened on the arbiter.
export async function metricsWorkspace(page: Page, src: ReturnType<typeof fakeMetricCollector>, opts: { groups?: boolean } = {}) {
  await src.approve(page);
  const wsName = uniq('mx'), ws = await createWs(page, wsName);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [src.name] })).ok()).toBe(true);
  metricMade.find((m) => m.name === src.name)?.ws.push(ws);
  await metricsUiOn(page, ws, opts); // the Metrics panel is on by default: this also loads the layout before the page reads it
  await open(page, wsName);
  return { ws, wsName };
}
// Leaves nothing for the specs after it on the same server: an approved metric collector is allowed in every workspace that has no collector list, and would put a Metrics panel there. Removes the folders (the hub notices at its next poll of them and lists the folders again) and waits until no made collector is on the panel of the workspaces of the spec. The panel itself stays with empty sources now: with the feature on it is always published (the no-collectors stub basis). Use in test.afterEach.
export async function metricsCleanup(page: Page) {
  const made = metricMade.splice(0);
  // Approve installs a draft into the sources folder: remove that copy too, or it stays approved for the next specs on this server.
  for (const m of made) { rmSync(m.dir, { recursive: true, force: true }); rmSync(join(COLLECTOR_SOURCES_DIR, m.name), { recursive: true, force: true }); }
  const names = new Set(made.map((m) => m.name));
  // A proposal the spec never decided stays in the server's proposals map and shows in every later spec's dialog: reject the made ones.
  // The request can hit a server the spec already stopped (its own extra server of a restart spec): nothing is left to decide there.
  let proposals: any[] = [];
  try { proposals = (await (await page.request.get('/api/metric-collectors')).json()).proposals ?? []; } catch { /* the server is gone: no state outlives it */ }
  for (const p of proposals.filter((x: any) => names.has(x.name)))
    await post(page, '/api/metric-collectors/reject', { name: p.name, hash: p.hash });
  for (const ws of made.flatMap((m) => m.ws)) await expect.poll(async () => (await panelsOf(page, ws)).filter((p) => p.panelId === 'metrics').flatMap((p) => (p as any).data?.sources ?? []).some((s) => names.has(s.name)), { timeout: 15_000 }).toBe(false);
}
export const metricsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="metrics"]');
export const metricCard = (page: Page, source: string) => metricsBlock(page).locator(`.ms[data-src="${source}"]`);

// Rows of the jobs panel as the server holds them.
export const panelsOf = async (page: Page, ws: string): Promise<any[]> => (await page.request.get(`/api/panels?ws=${ws}`)).json();
export const jobRows = async (page: Page, ws: string): Promise<any[]> => (await panelsOf(page, ws)).find((p) => p.panelId === 'jobs')?.data.rows ?? [];

// Tool call through the fake SDK; resolves with the text of the tool result (the arbiter says it with `result`).
export async function callTool(page: Page, ws: string, name: string, input: object) {
  const before = events(ws).filter((e) => e.type === 'result').length;
  await say(page, ws, `tool mcp__jarvis__${name} ${JSON.stringify(input)}`, 'result');
  await expect.poll(() => events(ws).filter((e) => e.type === 'result').length).toBeGreaterThan(before);
  return events(ws).filter((e) => e.type === 'result').at(-1).text as string;
}

// The worker server is shared with parallel specs: show one page only the runner sources its own test created
// (the Jobs runner filter lists every runner the workspace may use, which is every approved source on the server).
export const onlyRunnerSources = (page: Page, names: () => string[]) => page.route(/\/runner-sources$/, async (route) => {
  const res = await route.fetch(), j = await res.json();
  await route.fulfill({ response: res, json: { ...j, runnerSources: j.runnerSources.filter((p: any) => names().includes(p.name)) } });
});

// Selectors of the jobs panel and its rows (a row's key is `<runner source>:<id>`).
export const jobsBlock = (page: Page) => page.locator('#panels section.pn[data-panel="jobs"]');
export const jobRow = (page: Page, source: string, id: string) => jobsBlock(page).locator(`li.jr[data-key="${source}:${id}"]`);
export const watchRunners = (page: Page, ws: string, source: string, ids: string[], labels: object = {}) => callTool(page, ws, 'watch_runners', { source, ids, labels });

// Opens the Workspace setup dialog of a workspace by id, on one of its tabs (workspace | members | runners | collectors | metrics).
export const openSetup = (page: Page, ws: string, tab = 'members') => page.evaluate(async ([id, t]) => {
  const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
  (window as any).openWsSetup(w, t);
}, [ws, tab]);

// Workspaces with watched jobs keep polling and their badges keep changing, which would shift the tabs of later specs on the same server: archive them after each test.
const polling: string[] = [];
export const archivePolling = async (page: Page) => { for (const ws of polling.splice(0)) await post(page, '/api/workspaces/archive', { ws }); };

// A workspace with an approved fake runner source, opened on the arbiter.
export async function jobsWorkspace(page: Page, manifest: object = {}, extra: object = {}, sourceName?: string) {
  const p = fakeRunnerSource(manifest, undefined, sourceName);
  await p.approve(page);
  const name = uniq('jobs');
  const ws = await createWs(page, name, extra);
  polling.push(ws);
  await open(page, name);
  return { ...p, ws, wsName: name };
}

// For specs about column layout that expect every column on screen: a panel nobody has touched hides its empty columns, so the page reads a missing hidden-columns key of a Jobs or pipeline panel as an explicit "none hidden" (`in localStorage` still says untouched). Call before the page loads. `__rawGet` is the real getItem, for asserting on storage.
export const showAllColumns = (page: Page) => page.addInitScript(() => {
  const get = Storage.prototype.getItem; (window as any).__rawGet = get;
  Storage.prototype.getItem = function (k: string) { const v = get.call(this, k); return v === null && /^jarvis\.colhidden\..*\.(pipeline:|jobs)/.test(k) ? '[]' : v; };
});
