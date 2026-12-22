// The metric collector endpoints under /api/: same shape and rules as the runner source ones (GET lists, POST decides, PATCH sets the per-workspace choice with the Origin check).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
  JARVIS_FAKE_SDK: resolve('e2e/fake-sdk.ts'), JARVIS_TMPGUARD: '0', JARVIS_HEALTH_PROBE: '0', JARVIS_STATUS_URL: 'http://127.0.0.1:1/',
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
  assert.deepEqual(Object.keys(await list.json()).sort(), ['limits', 'metricCollectors', 'proposals', 'sourcesDir']);
  assert.equal((await call('POST', '/api/metric-collectors/approve', { name: 'nope', hash: 'x' })).status, 400); // a command: refused by the handler, not by routing
  assert.equal((await call('POST', '/api/metric-collectors/reject', { name: 'nope', hash: 'x' })).status, 400);
});

test('PATCH /api/metric-collectors/enabled sets the choice; GET and POST on it are 404; a foreign Origin is refused', async () => {
  const ws = addWorkspace('routes').meta.id;
  assert.equal((await call('PATCH', '/api/metric-collectors/enabled', { ws, metricCollectors: ['demo'] })).status, 204);
  assert.deepEqual((await (await fetch(base + '/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).metricCollectors, ['demo']);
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
  assert.deepEqual(await r.json(), { panel: true, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true }); // no sibling: the defaults, written at the first open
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
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: 'per-workspace' })).status, 204); // the tri-state clears the override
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

  // the hist route: 400 a bad name or id, 404 an unknown workspace or collector, [] until the collector ran
  assert.equal((await fetch(base + `/api/metric-collectors/hist?ws=${ws}&name=demo&id=up`)).status, 200);
  assert.deepEqual(await (await fetch(base + `/api/metric-collectors/hist?ws=${ws}&name=demo&id=up`)).json(), []);
  assert.equal((await fetch(base + `/api/metric-collectors/hist?ws=${ws}&name=Bad Name&id=up`)).status, 400);
  assert.equal((await fetch(base + `/api/metric-collectors/hist?ws=${ws}&name=demo&id=bad id`)).status, 400);
  assert.equal((await fetch(base + `/api/metric-collectors/hist?ws=${ws}&name=nope&id=up`)).status, 404);
  assert.equal((await fetch(base + `/api/metric-collectors/hist?ws=nope&name=demo&id=up`)).status, 404);
  assert.equal((await fetch(base + '/api/metric-collectors/hist?name=demo&id=up')).status, 400);

  // the Runs choice: stored as the tri-state, every row reports it, the gate follows it live, the workspace list is kept
  assert.equal(activeIn('demo', ['demo']), true);
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: false })).status, 204); // Nowhere
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { globalEnabled: { demo: false } });
  const rows = async () => (await (await fetch(base + '/api/metric-collectors')).json()).metricCollectors as any[];
  assert.equal((await rows()).find((p) => p.name === 'demo')?.globalEnabled, false);
  assert.equal((await rows()).find((p) => p.name === 'demo')?.runs, 'nowhere');
  assert.equal((await (await fetch(base + `/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === 'demo')?.fail, null);
  assert.equal((await (await fetch(base + `/api/metric-collectors?ws=${ws}`)).json()).metricCollectors.find((p: any) => p.name === 'demo')?.live, null); // not shown here, so no live view
  assert.equal(activeIn('demo', ['demo']), false); // disabled everywhere, whatever the workspace says
  assert.equal(activeIn('demo'), false);
  assert.deepEqual((await (await fetch(base + '/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).metricCollectors, ['demo']); // unchanged
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: true })).status, 204); // Everywhere: stored, not a removal
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { globalEnabled: { demo: true } });
  assert.equal(activeIn('demo', ['demo']), true);
  assert.equal(activeIn('demo', []), true); // Everywhere wins over a workspace list that allows nothing
  assert.equal((await rows()).find((p) => p.name === 'demo')?.runs, 'everywhere');
  assert.equal((await call('PATCH', '/api/metric-collectors/settings', { name: 'demo', globalEnabled: 'per-workspace' })).status, 204);
  assert.equal(activeIn('demo', ['demo']), true);
  assert.equal(activeIn('demo', []), false); // back to the workspace list
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {}); // the override is cleared
  assert.equal((await rows()).find((p) => p.name === 'demo')?.runs, 'per-workspace');
});

test('PATCH /api/metric-collectors/config edits manifest.json, re-pins the approval, refuses bad values; polling continues', async () => {
  const dir = join(tmp, 'config', 'jarvis', 'metric-collectors', 'cfgdemo');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'manifest.json');
  const raw = { schema: 1, name: 'cfgdemo', description: 'before', command: ['node', 'x.mjs'], pollS: 1, timeoutS: 10, env: { set: { TOKEN: 'a', PLACE: '/tmp' } }, needs: ['vpn'] };
  writeFileSync(file, JSON.stringify(raw, null, 2));
  writeFileSync(join(dir, 'x.mjs'), 'console.log(\'{"schema":1,"metrics":[{"id":"m1","label":"M1","value":1}]}\');\n');
  writeFileSync(join(dir, 'big.log'), Array.from({ length: 401 }, (_, i) => `line ${i}`).join('\n')); // more lines than the 400 the files endpoint shows
  const row = async () => (await (await fetch(base + '/api/metric-collectors')).json()).metricCollectors.find((p: any) => p.name === 'cfgdemo');
  const approvals = () => JSON.parse(readFileSync(join(tmp, 'data', 'jarvis', 'metric-collector-sources.json'), 'utf8'));
  const noTempLeft = () => readdirSync(dir).every((f) => !f.endsWith('.tmp'));

  // the shape of the body and the read-only fields of the list
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'nope', pollS: 2 })).status, 404);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo' })).status, 400); // nothing to set
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'Bad Name', pollS: 2 })).status, 400);
  const range = await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 0 });
  assert.equal(range.status, 400); // below limits.minPollS
  assert.match(await range.text(), /^metric collector config: Poll every is 0\. Allowed: a number of seconds from 1 to \d+\.$/); // plain words, no raw key
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 999999 })).status, 400); // above limits.maxPollS
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', timeoutS: 'soon' })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', description: 'two\nlines' })).status, 400);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', label: 5 })).status, 400); // values are text
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', label: 'two\nlines' })).status, 400); // one line
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', env: { NEW: 'x' } })).status, 400); // only existing keys
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', env: { TOKEN: 5 } })).status, 400); // values are text
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 2 }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 2 }, { origin })).status, 403); // no JSON content type
  assert.equal((await fetch(base + '/api/metric-collectors/config')).status, 404);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 2 })).status, 204); // an unapproved folder is editable too
  let r = await row();
  assert.deepEqual({ command: r.command, args: r.args, envSet: r.envSet, needs: r.needs }, { command: ['node', 'x.mjs'], args: [], envSet: { TOKEN: 'a', PLACE: '/tmp' }, needs: ['vpn'] });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pollS, 2); // the edit reached the file
  assert.equal(r.status, 'not-approved'); // no approval record yet: the edit pins nothing
  assert.ok(noTempLeft());

  // a stale temp file of a crashed save is cleaned up by the next save, so it alone cannot flip the folder off its pin
  writeFileSync(join(dir, 'manifest.json.deadbeef.tmp'), '{}');
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', timeoutS: 11 })).status, 204);
  assert.ok(noTempLeft());

  // approve, then edit: the manifest changes on disk and the approval is re-pinned at the new hash
  r = await row();
  assert.equal((await call('POST', '/api/metric-collectors/approve', { name: 'cfgdemo', hash: r.hash })).status, 200);
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', description: 'after', timeoutS: 12, env: { TOKEN: 'b' } })).status, 204);
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk, { ...raw, description: 'after', pollS: 2, timeoutS: 12, env: { set: { TOKEN: 'b', PLACE: '/tmp' } } }); // only the asked fields moved
  r = await row();
  assert.equal(r.status, 'approved');
  assert.equal(r.pollS, 2);
  assert.equal(r.timeoutS, 12);
  assert.equal(r.approvedHash, r.hash);
  assert.equal(approvals().cfgdemo.sha256, r.hash); // the registry record follows the new manifest
  assert.ok(noTempLeft()); // the write was atomic: no temp file stayed behind
  assert.deepEqual((await (await fetch(base + '/api/metric-collectors/details?name=cfgdemo')).json()).status, 'approved');

  // the display label: a label-only edit rewrites the manifest, the approval is re-pinned and stays; an empty label removes the field
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', label: 'Cfg Demo' })).status, 204);
  r = await row();
  assert.deepEqual([r.label, r.status], ['Cfg Demo', 'approved']);
  assert.equal(r.approvedHash, r.hash);
  assert.equal(approvals().cfgdemo.sha256, r.hash);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).label, 'Cfg Demo');
  assert.equal((await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', label: '  ' })).status, 204); // whitespace only: removed
  r = await row();
  assert.equal(r.label, undefined);
  assert.equal('label' in JSON.parse(readFileSync(file, 'utf8')), false);
  assert.deepEqual([r.status, r.approvedHash === r.hash], ['approved', true]);

  // the files endpoint: a truncated entry says how many lines the file has in all
  const files: any[] = await (await fetch(base + `/api/metric-collectors/files?name=cfgdemo&hash=${r.hash}`)).json();
  const big = files.find((f) => f.path === 'big.log');
  assert.deepEqual([big.truncated, big.totalLines], [true, 401]);
  const small = files.find((f) => f.path === 'manifest.json');
  assert.equal(small.truncated, false);
  assert.equal(small.totalLines, undefined);

  // an out-of-band edit of the manifest only (the user's tuning) leaves the collector approved: the pin covers
  // the program, not the manifest
  writeFileSync(file, JSON.stringify({ ...onDisk, label: 'Hand tuned' }, null, 2));
  assert.equal((await row()).status, 'approved');
  // an out-of-band edit of the script marks the collector changed; the config save refuses to re-pin that (it would
  // silently approve the modified program, past the review gate): the user must approve or reject the change first
  writeFileSync(join(dir, 'x.mjs'), 'console.log(\'{"schema":1,"metrics":[{"id":"m1","label":"M1","value":1}]}\');\n// hand-edited\n');
  assert.equal((await row()).status, 'changed');
  const pin = approvals().cfgdemo.sha256;
  const refuse = await call('PATCH', '/api/metric-collectors/config', { name: 'cfgdemo', pollS: 3 });
  assert.equal(refuse.status, 400);
  assert.equal(await refuse.text(), 'metric collector config: cfgdemo changed since approval, approve or reject that change first');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pollS, 2); // nothing was written
  r = await row();
  assert.equal(r.status, 'changed');
  assert.equal(approvals().cfgdemo.sha256, pin); // the pin did not move
  assert.equal(r.approvedHash, pin);

  // the user approves the hand edit (the review gate the refusal protected), the collector polls again
  assert.equal((await call('POST', '/api/metric-collectors/approve', { name: 'cfgdemo', hash: r.hash })).status, 200);
  assert.equal((await row()).status, 'approved');

  // the hub kept polling the collector through the edits: the metrics route answers with the current values
  const until = Date.now() + 10_000;
  let metrics: any[] = [];
  while (Date.now() < until) {
    metrics = await (await fetch(base + '/api/metric-collectors/metrics?name=cfgdemo')).json();
    if (metrics.length > 0) break;
    await new Promise((res) => setTimeout(res, 200));
  }
  assert.ok(metrics.length > 0, 'the collector still polls after the config edits');
  // the metrics entries carry the newest value next to the descriptors, and the hist route answers [at, value] pairs
  const m1 = metrics.find((m: any) => m.id === 'm1');
  assert.equal(m1.value, 1);
  assert.deepEqual([m1.label, m1.collectorDefault, m1.showMode], ['M1', 'on', 'default']);
  const histWs = addWorkspace('hist').meta.id;
  const hist = await (await fetch(base + `/api/metric-collectors/hist?ws=${histWs}&name=cfgdemo&id=m1`)).json();
  assert.ok(Array.isArray(hist) && hist.every((p: any) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number'), JSON.stringify(hist));
  assert.ok(hist.length > 0 && hist.at(-1)[1] === 1, 'the newest sample is there, oldest first');
  // the list row of a workspace carries the compact live block of the collector in it
  const liveRow = (await (await fetch(base + `/api/metric-collectors?ws=${histWs}`)).json()).metricCollectors.find((p: any) => p.name === 'cfgdemo');
  assert.deepEqual([liveRow.live?.state, liveRow.live?.script, typeof liveRow.live?.at], ['ok', 'x.mjs', 'number']);
  assert.equal(liveRow.live?.err, undefined);
  assert.equal(liveRow.live?.failAt, undefined);
  assert.equal(liveRow.live?.restored, undefined);
  // the live block carries every metric row and the verdict, the reading pool autoscale takes: the picker needs no per-collector fetch
  assert.deepEqual(liveRow.live?.rows, [{ id: 'm1', label: 'M1', value: 1, state: 'ok' }]); // a row without an explicit state counts as ok
  assert.equal(liveRow.live?.verdict, 'ok');
});
