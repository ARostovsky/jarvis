// The bundled host-metrics collector over real server starts: seeded and approved on a fresh data dir, five
// always-on tiles, the Metrics panel on by default; a manifest edit keeps the approval, a script edit loses it;
// a deleted folder stays deleted, a disabled collector stays disabled; an untouched folder upgrades silently,
// a user-modified one is never touched. Each case starts its own server on MAIN_PORT + 2300 with a throwaway
// data dir (seeding on: the worker servers run with JARVIS_SEED_COLLECTORS=0) and stops it with SIGTERM.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { hashCollectorFolder } from '../../src/metric-collectors/metric-collector-sources.ts';
import { test, expect, tmp, uniq } from '../helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../runners-config-file.ts';

const PORT = MAIN_PORT + 2300, URL = `http://127.0.0.1:${PORT}`, ORIGIN = URL;
const NAME = 'host-metrics';
const SCRIPT = join(import.meta.dirname, '..', '..', 'templates', 'metric-collector', 'host-metrics', 'host_metrics.py');
test.describe.configure({ mode: 'serial' });

let server: ChildProcess | undefined;
const up = () => fetch(`${URL}/api/health`).then((r) => r.ok, () => false);
const send = (path: string, data?: object, method = 'GET') => fetch(`${URL}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: data && JSON.stringify(data) });
function start(data: string) {
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(data, 'cfg'), JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_HEALTH_PROBE: '0', JARVIS_SEED_COLLECTORS: '1' }, stdio: 'ignore' }); // this spec tests the seed: the only test server with it on
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exit = once(server, 'exit'); server.kill('SIGTERM'); await exit;
}
test.afterEach(async () => {
  if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill('SIGKILL'); await exit; }
  server = undefined;
});

// One throwaway install: runners and collectors configs with their own sources folders, then the server on it.
// `data` given: the same install again (a restart).
async function boot(data?: string) {
  const d = data ?? tmp('host-metrics');
  if (!data) {
    writeRunnersConfig(d, join(d, 'runner-sources'));
    writeCollectorConfig(d, join(d, 'collector-sources'));
  }
  start(d);
  await expect.poll(up, { timeout: 15_000 }).toBe(true);
  return { data: d, folder: join(d, 'collector-sources', NAME) };
}
const list = async () => (await (await fetch(`${URL}/api/metric-collectors`)).json()).metricCollectors;
const row = async () => (await list()).find((p: any) => p.name === NAME);
const live = async (wsId: string) => (await (await fetch(`${URL}/api/metric-collectors?ws=${wsId}`)).json()).metricCollectors.find((p: any) => p.name === NAME)?.live;
const panelOf = async (wsId: string) => (await (await fetch(`${URL}/api/panels?ws=${wsId}`)).json()).find((p: any) => p.panelId === 'metrics');
const ws = async () => (await (await send('/api/workspaces', { name: uniq('hm') }, 'POST')).json()).id as string;
const seeds = (data: string) => JSON.parse(readFileSync(join(data, 'jarvis', 'metric-collector-seeds.json'), 'utf8'));

test('a fresh data dir seeds host-metrics: approved, five always-on tiles, the Metrics panel on by default, null GPU tiles are no error', async () => {
  const { data, folder } = await boot();
  const r = await row();
  expect(r, JSON.stringify(await list())).toBeTruthy();
  expect([r.status, r.error]).toEqual(['approved', undefined]);
  expect(readFileSync(join(folder, 'host_metrics.py'), 'utf8')).toBe(readFileSync(SCRIPT, 'utf8'));
  expect(seeds(data)).toEqual({ [NAME]: r.hash }); // the marker lives outside the folder, next to the approvals
  const w = await ws();
  expect((await (await fetch(`${URL}/api/metric-collectors/ui?ws=${w}`)).json()).panel).toBe(true); // on by default
  await expect.poll(() => live(w), { timeout: 20_000 }).toMatchObject({ state: 'ok' });
  const card = (await panelOf(w)).data.sources.find((s: any) => s.name === NAME);
  expect(card.state).toBe('ok');
  expect(card.metrics.filter((m: any) => m.always).map((m: any) => m.id)).toEqual(['verdict', 'load1', 'ram_used_pct', 'disk_free_pct', 'swap_used_pct']);
  // nvidia-smi is optional: a missing card or tool is a null value, never a failed state
  const by = Object.fromEntries(card.metrics.map((m: any) => [m.id, m]));
  for (const id of ['gpu_name', 'vram_used_pct', 'gpu_util']) expect(by[id].value === null || typeof by[id].value === 'number' || typeof by[id].value === 'string').toBe(true);
  expect(['ok', 'hold', 'bad']).toContain(by.verdict.value);
  // a restart on the same data dir keeps the seeded, approved collector and the marker
  const marker = readFileSync(join(data, 'jarvis', 'metric-collector-seeds.json'), 'utf8');
  await stop();
  await boot(data);
  expect((await row()).status).toBe('approved');
  expect(readFileSync(join(data, 'jarvis', 'metric-collector-seeds.json'), 'utf8')).toBe(marker);
  await stop();
});

test('a manifest edit keeps the approval and the polling; a script edit loses it until approved again', async () => {
  const { folder } = await boot();
  // poll every 5 s from the first poll on, so the spec sees several polls (the cadence of a source is fixed by the poll that scheduled it)
  expect((await send('/api/metric-collectors/config', { name: NAME, pollS: 5 }, 'PATCH')).status).toBe(204);
  expect((await row()).status).toBe('approved');
  const w = await ws();
  await expect.poll(() => live(w), { timeout: 20_000 }).toMatchObject({ state: 'ok' });
  const at0 = (await live(w))!.at;
  // a hand edit of the thresholds: the pin is the script, the collector stays approved and the hub keeps polling it
  const file = join(folder, 'manifest.json'), raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, thresholds: { ...raw.thresholds, load_pct: { warn: 150, warn_exit: 120, bad: 250, bad_exit: 200 } } }, null, 2));
  expect((await row()).status).toBe('approved');
  await expect.poll(async () => (await live(w))?.at, { timeout: 20_000 }).toBeGreaterThan(at0); // it polled again with the tuned manifest
  expect((await row()).status).toBe('approved');
  // a script edit unapproves: the card goes stale, the row is changed, approve pins the edit
  writeFileSync(join(folder, 'host_metrics.py'), readFileSync(join(folder, 'host_metrics.py'), 'utf8') + '\n# edited\n');
  await expect.poll(async () => (await row()).status, { timeout: 20_000 }).toBe('changed');
  await expect.poll(() => live(w), { timeout: 20_000 }).toMatchObject({ state: 'stale' });
  const edited = await row();
  expect((await send('/api/metric-collectors/approve', { name: NAME, hash: edited.hash }, 'POST')).status).toBe(200);
  await expect.poll(() => live(w), { timeout: 20_000 }).toMatchObject({ state: 'ok' });
  await stop();
});

test('a deleted folder stays deleted and a disabled collector stays disabled over a restart', async () => {
  const { data, folder } = await boot();
  expect((await send('/api/metric-collectors/settings', { name: NAME, globalEnabled: false }, 'PATCH')).status).toBe(204);
  const w = await ws();
  expect(await live(w)).toBe(null); // off everywhere: no card
  await stop();
  await boot(data);
  expect((await row()).runs).toBe('nowhere'); // the choice survived the restart
  expect(await live(w)).toBe(null);
  await stop();
  rmSync(folder, { recursive: true, force: true });
  await boot(data);
  expect(await row()).toBeUndefined(); // no reseed of a deleted folder
  expect(existsSync(join(data, 'jarvis', 'metric-collector-seeds.json'))).toBe(true); // the marker survived the folder
  await stop();
});

test('an untouched folder upgrades silently and keeps the user manifest; a user-modified script is never overwritten', async () => {
  const { data, folder } = await boot();
  // the user tuned only the manifest, the script is still byte-identical to the shipped one
  const file = join(folder, 'manifest.json'), raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, pollS: 45 }, null, 2));
  await stop();
  // an old release: the shipped script of the past, still at its shipped hash
  const script = join(folder, 'host_metrics.py');
  writeFileSync(script, readFileSync(script, 'utf8') + '\n# old release\n');
  writeFileSync(join(data, 'jarvis', 'metric-collector-seeds.json'), JSON.stringify({ [NAME]: hashCollectorFolder(folder).sha256 }, null, 2));
  await boot(data);
  expect(readFileSync(script, 'utf8')).toBe(readFileSync(SCRIPT, 'utf8')); // silently replaced
  expect(JSON.parse(readFileSync(file, 'utf8')).pollS).toBe(45); // the tuning survives the upgrade
  expect((await row()).status).toBe('approved');
  expect(seeds(data)[NAME]).toBe(hashCollectorFolder(folder).sha256);
  // a user-modified script is never touched: the shipped hash in the marker no longer matches the folder, so the
  // seed leaves it alone and the change surfaces as changed
  await stop();
  writeFileSync(script, readFileSync(script, 'utf8') + '\n# my tweak\n');
  const mine = readFileSync(script, 'utf8');
  await boot(data);
  expect(readFileSync(script, 'utf8')).toBe(mine);
  expect((await row()).status).toBe('changed');
  await stop();
});
