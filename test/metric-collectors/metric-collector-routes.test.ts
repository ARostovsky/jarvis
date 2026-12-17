// The metric collector endpoints under /api/: same shape and rules as the runner source ones (GET lists, POST decides, PATCH sets the per-workspace choice with the Origin check).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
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
  assert.deepEqual(Object.keys(await list.json()).sort(), ['metricCollectors', 'proposals']);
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
