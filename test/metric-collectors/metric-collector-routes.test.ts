// The metric collector endpoints under /api/: same shape and rules as the runner source ones (GET lists, POST decides, PATCH sets the per-workspace choice with the Origin check).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeCollectorConfig, writeRunnersConfig } from '../../e2e/runners-config-file.ts';

const probe = createServer();
const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as any).port)));
probe.close();
const tmp = mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-collector-routes-'));
Object.assign(process.env, {
  PORT: String(port),
  XDG_DATA_HOME: join(tmp, 'data'), // the collector approval records live here
  XDG_CONFIG_HOME: join(tmp, 'config'), // the metric collectors folder lives here
  JARVIS_FAKE_SDK: resolve('e2e/fake-sdk.ts'), JARVIS_PLAYWRIGHT: '0', JARVIS_TMPGUARD: '0', JARVIS_HEALTH_PROBE: '0', JARVIS_STATUS_URL: 'http://127.0.0.1:1/',
});
writeRunnersConfig(join(tmp, 'data'), join(tmp, 'runner-sources'));
writeCollectorConfig(join(tmp, 'data'), join(tmp, 'config', 'jarvis', 'metric-collectors'));
process.env.JARVIS_ENV_FILE ??= '/dev/null';
delete process.env.JARVIS_VOICE;
const { addWorkspace } = await import('../../src/agents/agents.ts');
const { activeIn } = await import('../../src/metric-collectors/metric-collectors.ts');
await import('../../src/server/server.ts'); // listens on PORT at import
after(() => { setTimeout(() => process.exit(0), 100); });
const base = `http://127.0.0.1:${port}`, origin = base;
const json = { 'content-type': 'application/json', origin };
const call = (method: string, path: string, body?: object, headers: Record<string, string> = json) => fetch(base + path, { method, headers, body: body && JSON.stringify(body) });

test('the metric collector endpoints answer under /api/', async () => {
  for (const p of ['/api/metric-collectors', '/api/metric-collectors/files?name=nope&hash=x', '/api/metric-collectors/details?name=nope', '/api/metric-collectors/screenshot?name=nope']) {
    const r = await fetch(base + p);
    assert.ok([200, 400, 404].includes(r.status), `${p}: ${r.status}`);
  }
  const list = await fetch(base + '/api/metric-collectors');
  assert.equal(list.status, 200);
  assert.deepEqual(Object.keys(await list.json()).sort(), ['metricCollectors', 'proposals', 'sourcesDir']);
  assert.equal((await call('POST', '/api/metric-collectors/approve', { name: 'nope', hash: 'x' })).status, 400); // a command: refused by the handler, not by routing
  assert.equal((await call('POST', '/api/metric-collectors/reject', { name: 'nope', hash: 'x' })).status, 400);
});

test('PATCH /api/metric-collectors/enabled sets the choice; GET and POST on it are 404; a foreign Origin is refused', async () => {
  const ws = addWorkspace('routes').meta.id;
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] })).status, 204);
  assert.deepEqual((await (await fetch(base + '/workspaces')).json()).workspaces.find((w: any) => w.id === ws).metricCollectors, ['demo']);
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: [] })).status, 204);
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['Bad Name'] })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws: 'nope' })).status, 404); // like every ws endpoint
  assert.equal((await fetch(base + '/api/metric-collectors/enabled')).status, 404);
  assert.equal((await call('POST', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] })).status, 404);
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] }, { origin })).status, 403); // no JSON content type
});

test('GET /api/metric-collectors/ui answers the workspace layout, seeds a sibling of the same project; PATCH stores it behind the Origin check', async () => {
  const proj = mkdtempSync(join(tmpdir(), 'jarvis-proj-')); // addWorkspace resolves the project folder, so two workspaces share it only by the same real path
  const a = addWorkspace('ui-a', proj).meta.id, b = addWorkspace('ui-b', proj).meta.id, lone = addWorkspace('ui-lone').meta.id;
  const file = (ws: string) => join(tmp, 'data', 'jarvis', 'workspaces', ws, 'metrics-ui.json');
  assert.equal((await fetch(base + '/api/metric-collectors/ui?ws=nope')).status, 404); // an unknown workspace is a 404, like every ws endpoint
  assert.equal((await fetch(base + '/api/metric-collectors/ui')).status, 404);
  let r = await fetch(base + `/api/metric-collectors/ui?ws=${lone}`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { panel: false, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true }); // no sibling: the defaults, written at the first open
  assert.equal(existsSync(file(lone)), true);
  assert.equal((await call('PATCH', '/api/metric-collectors/ui', { ws: a, ui: { panel: true, hidden: ['x'] } }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/metric-collectors/ui', { ws: a, ui: { panel: true } }, { origin })).status, 403); // no JSON content type
  assert.equal((await call('PATCH', '/api/metric-collectors/ui', { ws: 'nope', ui: {} })).status, 404);
  assert.equal((await call('PATCH', '/api/metric-collectors/ui', { ws: a, ui: { panel: true, hidden: ['x'] } })).status, 204);
  r = await fetch(base + `/api/metric-collectors/ui?ws=${b}`);
  const seeded = await r.json();
  assert.deepEqual(seeded, { panel: true, hidden: ['x'], over: {}, order: { s: [], m: {} }, groups: false, graphs: true }); // seeded from the sibling of the same project
  assert.deepEqual(JSON.parse(readFileSync(file(b), 'utf8')), seeded);
});

test('PATCH /api/metric-collectors/settings stores the show mode and the flag; activeIn follows the flag, the workspace list is unchanged (C10)', async () => {
  // a hand-placed folder the registry knows (not approved): the settings route serves every known collector
  const dir = join(tmp, 'config', 'jarvis', 'metric-collectors', 'demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, name: 'demo', description: 'demo', command: ['node', 'x.mjs'], pollS: 60, timeoutS: 5 }));
  writeFileSync(join(dir, 'x.mjs'), 'console.log(\'{"schema":1,"metrics":[{"id":"m1","label":"M1","value":1}]}\');\n');
  const ws = addWorkspace('settings').meta.id;
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] })).status, 204);
  const settingsFile = join(tmp, 'data', 'jarvis', 'metric-collector-settings.json');

  // the shape of the body: 400 bad values, 404 an unknown collector, 204 stores
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'nope', globalEnabled: false })).status, 404);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo' })).status, 400); // nothing to set
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { m1: 'sometimes' } })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { 'bad id': 'always' } })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: 'yes' })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { m1: 'always' } }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { m1: 'always' } }, { origin })).status, 403); // no JSON content type
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { m1: 'always' } })).status, 204);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { showMode: { demo: { m1: 'always' } } });
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', showMode: { m1: 'default' } })).status, 204);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {}); // an empty map is left out

  // the metrics route answers the known shape; empty until the collector ran
  const metrics = await fetch(base + '/api/metric-collectors/metrics?name=demo');
  assert.equal(metrics.status, 200);
  assert.ok(Array.isArray(await metrics.json()));
  assert.equal((await fetch(base + '/api/metric-collectors/metrics?name=nope')).status, 404);

  // the flag: stored as false, every row reports it, the gate follows it live, the workspace list is kept
  assert.equal(activeIn('demo', ['demo']), true);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: false })).status, 204);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { globalEnabled: { demo: false } });
  const rows = async () => (await (await fetch(base + '/api/metric-collectors')).json()).metricCollectors as any[];
  assert.equal((await rows()).find((p) => p.name === 'demo')?.globalEnabled, false);
  assert.equal((await (await fetch(base + `/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === 'demo')?.fail, null);
  assert.equal(activeIn('demo', ['demo']), false); // disabled everywhere, whatever the workspace says
  assert.equal(activeIn('demo'), false);
  assert.deepEqual((await (await fetch(base + '/workspaces')).json()).workspaces.find((w: any) => w.id === ws).metricCollectors, ['demo']); // unchanged
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: true })).status, 204);
  assert.equal(activeIn('demo', ['demo']), true);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {}); // true removes the key
});
