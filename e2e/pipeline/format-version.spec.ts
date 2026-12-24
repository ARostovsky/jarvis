import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, open, tmp, uniq, fakeRunnerSource } from '../helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../runners-config-file.ts';
import { block, specFile, tool } from './panel-support.ts';

// Format versions: a server whose format table (JARVIS_FORMATS_FILE, tests only) says both formats are at version 2 and still reads version 1, so a version 1 file counts as older.
const PORT = MAIN_PORT + 1600, URL = `http://127.0.0.1:${PORT}`;
const TABLE = { current: 2, supported: [1, 2], changes: { 2: { summary: 'step prompts moved to a prompt file', migrate: ['move each prompt into the step', 'set the version to 2'] } } };
const spec = (pid: string, version: number) => `pipeline: ${pid}
version: ${version}
source: {kind: list, items: [{id: c1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: coder, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`;

let server: ChildProcess | undefined;
const data = tmp('fmt-data'), runnerSources = tmp('fmt-jobsrc'), cfg = tmp('fmt-cfg'), formatsFile = join(tmp('fmt-table'), 'formats.json');
test.use({ baseURL: URL });
test.beforeAll(async () => {
  writeFileSync(formatsFile, JSON.stringify({ spec: TABLE, manifest: TABLE }));
  writeRunnersConfig(data, runnerSources);
  writeCollectorConfig(data, join(data, 'collector-sources'));
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_FORMATS_FILE: formatsFile, JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });

const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const send = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
// Runs one tool as the arbiter through the fake SDK and returns its result text.
async function call(ws: string, name: string, input: object): Promise<string> {
  const mark = uniq('mk');
  await send('/api/say', { ws, text: [tool(name, input), 'result', `say ${mark}`].join('\n') });
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
}

test('an older spec starts with the changes as a warning and a chip, a current one has no chip, a newer one is refused', async ({ page }) => {
  const name = uniq('fmtspec'), ws = (await (await send('/api/workspaces', { name })).json()).id as string;
  await open(page, name);
  const old = await call(ws, 'pipeline_start', { spec: specFile('fmtold', spec('fmtold', 1)) });
  expect(old).toContain('warning: pipeline spec is version 1, Jarvis writes 2. Changes since:');
  expect(old).toContain('version 2: step prompts moved to a prompt file');
  expect(old).toContain('- set the version to 2');
  expect(old).toContain('[spec v1, outdated]');
  expect(await call(ws, 'pipeline_start', { spec: specFile('fmtcur', spec('fmtcur', 2)) })).not.toContain('Changes since');
  expect(await call(ws, 'pipeline_start', { spec: specFile('fmtnew', spec('fmtnew', 3)) })).toContain('version: pipeline spec is version 3, this Jarvis knows up to 2: update Jarvis');
  const chip = block(page, 'fmtold').locator('.pn-ver');
  await expect(chip).toHaveText('spec v1');
  await expect(chip).toHaveAttribute('title', 'started with spec version 1; current is 2; see docs/FORMAT-CHANGES.md');
  await expect(block(page, 'fmtcur')).toBeVisible();
  await expect(block(page, 'fmtcur').locator('.pn-ver')).toHaveCount(0);
  await expect(block(page, 'fmtnew')).toHaveCount(0);
  const started = events(ws).filter((e) => e.type === 'pipeline_started').map((e) => [e.pid, e.specVersion]);
  expect(started).toEqual([['fmtold', 1], ['fmtcur', 2]]);
  await send('/api/workspaces/archive', { ws });
});

test('a runner source with an older manifest is marked in the dialog, keeps its version in the approval record, and still approves', async ({ page }) => {
  const src = uniq('fmtsrc'), dir = join(runnerSources, src);
  cpSync(join(import.meta.dirname, '..', 'fake-runner-source'), dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, schema: 1, name: src, env: { set: { FAKE_JOBS_DIR: tmp('fmt-jobs') } } }));
  const info = async () => ((await (await fetch(`${URL}/api/runner-sources`)).json()).runnerSources as any[]).find((p) => p.name === src);
  await expect.poll(info).toMatchObject({ manifestVersion: 1, outdated: true, status: 'not-approved' });
  expect((await info()).warnings.join('\n')).toContain('manifest: runner manifest is version 1, Jarvis writes 2. Changes since:');
  const name = uniq('fmtdlg'), ws = (await (await send('/api/workspaces', { name })).json()).id as string;
  await open(page, name);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Runners…' }).click();
  const row = page.locator(`#runners .md-row[data-name="${src}"]`);
  await row.click();
  await expect(page.locator('#runners .md-detail')).toContainText('v1, outdated');
  expect((await send('/api/runner-sources/approve', { name: src, hash: (await info()).hash })).ok).toBe(true);
  expect(JSON.parse(readFileSync(join(data, 'jarvis', 'runner-sources.json'), 'utf8'))[src].manifestVersion).toBe(1);
  expect(await info()).toMatchObject({ status: 'approved', outdated: true });
  // it keeps running; the Jobs panel says so (the runner filter carries an outdated chip for it) and the arbiter gets no [runners] message for it
  await page.keyboard.press('Escape');
  await call(ws, 'watch_runners', { source: src, ids: ['x1'] });
  await expect(page.locator('#panels section.pn[data-panel="jobs"] li.jr', { hasText: 'x1' })).toBeVisible();
  const b = fakeRunnerSource({}, runnerSources); // a second runner with a row: the filter button needs two occupied runners
  const binfo = async () => ((await (await fetch(`${URL}/api/runner-sources`)).json()).runnerSources as any[]).find((p) => p.name === b.name);
  expect((await send('/api/runner-sources/approve', { name: b.name, hash: (await binfo()).hash })).ok).toBe(true);
  b.set('b1', { state: 'running', label: 'Healthy' });
  await call(ws, 'watch_runners', { source: b.name, ids: ['b1'] });
  await expect(page.locator('#panels section.pn[data-panel="jobs"] li.jr')).toHaveCount(2);
  await page.locator('#panels section.pn[data-panel="jobs"] button.jf').click();
  await expect(page.locator('.jf-pop button.jf-it', { hasText: src }).locator('.chip', { hasText: 'outdated' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && /format version/.test(e.text))).toEqual([]);
});
