// Runner endpoints live under /api/ (PATCH for the per-workspace choice); the old paths are gone; PATCH passes the same Origin check as POST.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeCollectorConfig, writeRunnersConfig } from '../../e2e/runners-config-file.ts';

const probe = createServer();
const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as any).port)));
probe.close();
const tmp = mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-routes-'));
Object.assign(process.env, { PORT: String(port), XDG_DATA_HOME: join(tmp, 'data'), JARVIS_FAKE_SDK: resolve('e2e/fake-sdk.ts'), JARVIS_TMPGUARD: '0', JARVIS_HEALTH_PROBE: '0', JARVIS_STATUS_URL: 'http://127.0.0.1:1/', });
writeRunnersConfig(join(tmp, 'data'), join(tmp, 'runner-sources'));
writeCollectorConfig(join(tmp, 'data'), join(tmp, 'collector-sources'));
process.env.JARVIS_ENV_FILE ??= '/dev/null';
delete process.env.JARVIS_VOICE;
const { addWorkspace, approveRunnerSource } = await import('../../src/agents/agents.ts');
const { hashFolder } = await import('../../src/runners/runner-sources.ts');
await import('../../src/server/server.ts'); // listens on PORT at import
after(() => { setTimeout(() => process.exit(0), 100); });
const base = `http://127.0.0.1:${port}`, origin = base;
const json = { 'content-type': 'application/json', origin };
const call = (method: string, path: string, body?: object, headers: Record<string, string> = json) => fetch(base + path, { method, headers, body: body && JSON.stringify(body) });

test('the runner source endpoints answer under /api/', async () => {
  for (const p of ['/api/runner-sources', '/api/runner-sources/files?name=nope&hash=x', '/api/runner-sources/details?name=nope', '/api/runner-sources/screenshot?name=nope']) {
    const r = await fetch(base + p);
    assert.ok([200, 400, 404].includes(r.status), `${p}: ${r.status}`);
  }
  const list = await fetch(base + '/api/runner-sources');
  assert.equal(list.status, 200);
  const answer = await list.json();
  assert.deepEqual(Object.keys(answer).sort(), ['limits', 'proposals', 'runnerSources', 'sourcesDir']);
  assert.deepEqual(answer.limits, { minPollS: 1, maxPollS: 3600 }); // limits.minPollS of the test runners.json and the schema default maxPollS, the bounds the dialog's Poll every check quotes
  assert.equal((await call('POST', '/api/runner-sources/approve', { name: 'nope', hash: 'x' })).status, 400); // a command: refused by the handler, not by routing
  assert.equal((await call('POST', '/api/runner-sources/reject', { name: 'nope', hash: 'x' })).status, 400);
});

test('every old runner route is 404', async () => {
  for (const p of ['/job-sources', '/job-sources/files', '/job-sources/details', '/job-sources/screenshot', '/runner-sources', '/api/job-sources']) assert.equal((await fetch(base + p)).status, 404, p);
  for (const p of ['/job-sources/approve', '/job-sources/reject', '/api/workspaces/job-sources', '/api/workspaces/runner-sources']) assert.equal((await call('POST', p, {})).status, 404, p);
});

test('PATCH /api/runner-sources/enabled sets the choice; GET and POST on it are 404; a foreign Origin is refused', async () => {
  const ws = addWorkspace('routes').meta.id;
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws, runnerSources: ['demo'] })).status, 204);
  assert.deepEqual((await (await fetch(base + '/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws).runnerSources, ['demo']);
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws, runnerSources: [] })).status, 204);
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws, runnerSources: ['Bad Name'] })).status, 400);
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws: 'nope' })).status, 404);
  assert.equal((await fetch(base + '/api/runner-sources/enabled')).status, 404);
  assert.equal((await call('POST', '/api/runner-sources/enabled', { ws, runnerSources: ['demo'] })).status, 404);
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws, runnerSources: ['demo'] }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/runner-sources/enabled', { ws, runnerSources: ['demo'] }, { origin })).status, 403); // no JSON content type
});

test('untouched endpoints still answer', async () => {
  assert.equal((await fetch(base + '/api/workspaces')).status, 200);
  const ws = addWorkspace('smoke').meta.id;
  assert.equal((await fetch(`${base}/api/panels?ws=${ws}`)).status, 200);
  const ev = await fetch(`${base}/api/events?ws=${ws}`);
  assert.equal(ev.status, 200);
  await ev.body?.cancel();
});

// ---- tick settings and cancel ----
const srcRoot = join(tmp, 'runner-sources');
function source(name: string, over: object = {}, approve = true) {
  const d = join(srcRoot, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ schema: 1, name, description: name, mode: 'oneshot', command: [process.execPath, 'run.mjs'], pollS: 30, env: { set: { MARK: join(tmp, `${name}.cancelled`) } }, cancel: { args: ['--cancel', '{id}'] }, ...over }));
  writeFileSync(join(d, 'run.mjs'), `import {appendFileSync} from 'node:fs';const a=process.argv.slice(2);
if(a[0]==='--cancel'){appendFileSync(process.env.MARK,a[1]+'\\n');console.log(JSON.stringify({schema:1,id:a[1],ok:true,state:'stopped'}));process.exit(0);}
console.log(JSON.stringify({schema:1,rows:a.map(id=>({id,state:'running'}))}));\n`);
  if (approve) approveRunnerSource(name, hashFolder(d).sha256);
}
const watchRows = async (ws: string, src: string, ids: string[]) => { const w = (await import('../../src/agents/agents.ts')).workspaces.get(ws)!; await w.jobs.watch(src, ids); };

test('PATCH /api/runner-sources/settings: 204 and visible in GET, null resets, 400 bad value, 404 unknown, 409 not approved, foreign Origin refused', async () => {
  source('tk');
  source('tkoff', {}, false);
  const ws = addWorkspace('ticks').meta.id;
  const entry = async () => (await (await fetch(base + '/api/runner-sources')).json()).runnerSources.find((x: any) => x.name === 'tk');
  assert.deepEqual([(await entry()).queueTickS, (await entry()).queueTickOverride], [0.1, null]); // the test config sets defaults.queueTickS
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tk', queueTickS: 5 })).status, 204);
  assert.deepEqual([(await entry()).queueTickS, (await entry()).queueTickOverride], [5, 5]);
  assert.deepEqual(JSON.parse(readFileSync(join(tmp, 'data', 'jarvis', 'runner-settings.json'), 'utf8')), { queueTickS: { tk: 5 } });
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tk', queueTickS: null })).status, 204);
  assert.deepEqual([(await entry()).queueTickS, (await entry()).queueTickOverride], [0.1, null]);
  for (const v of [0, 0.01, 4000, 'fast']) {
    const r = await call('PATCH', '/api/runner-sources/settings', { name: 'tk', queueTickS: v });
    assert.equal(r.status, 400, String(v));
    assert.match(await r.text(), /^runner settings: queueTickS \(queue tick\) is .*Allowed: a number of seconds from 0\.1 to 3600\.$/);
  }
  const bare = await call('PATCH', '/api/runner-sources/settings', { name: 'tk', queueTickS: undefined });
  assert.equal(bare.status, 400, 'no key to set');
  assert.match(await bare.text(), /^runner settings: nothing to set\. Allowed: queueTickS, pollS, keepLogs, globalEnabled\.$/);
  // the new keys: pollS ("Poll every"), keepLogs and globalEnabled ("Disabled everywhere"), through the same route
  const rowOf = async (n: string) => (await (await fetch(base + '/api/runner-sources')).json()).runnerSources.find((x: any) => x.name === n);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tk', pollS: 45, keepLogs: 200 })).status, 204);
  assert.deepEqual([(await rowOf('tk')).pollS, (await rowOf('tk')).pollSOverride, (await rowOf('tk')).pollSEffective, (await rowOf('tk')).keepLogs, (await rowOf('tk')).globalEnabled], [30, 45, 45, 200, true]);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tk', pollS: null, keepLogs: null })).status, 204);
  assert.deepEqual([(await rowOf('tk')).pollSOverride, (await rowOf('tk')).pollSEffective, (await rowOf('tk')).keepLogs], [null, 30, 50]);
  for (const b of [{ pollS: 0.5 }, { keepLogs: 30 }, { globalEnabled: 'no' }]) {
    const r = await call('PATCH', '/api/runner-sources/settings', { name: 'tk', ...b });
    assert.equal(r.status, 400, JSON.stringify(b));
  }
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tkoff', globalEnabled: false })).status, 204); // the only key: allowed for a source that is not approved
  assert.equal((await rowOf('tkoff')).globalEnabled, false);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'nope', queueTickS: 2 })).status, 404);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tkoff', queueTickS: 2 })).status, 409);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'Bad Name', queueTickS: 2 })).status, 400);
  assert.equal((await call('PATCH', '/api/runner-sources/settings', { name: 'tk', queueTickS: 2 }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/runner-sources/settings', { name: 'tk', queueTickS: 2 })).status, 404);
  assert.ok(ws);
});

test('GET /api/runners lists the runners of one workspace; PATCH sets and resets the tick of one runner', async () => {
  source('rt');
  const ws = addWorkspace('runners').meta.id;
  assert.equal((await fetch(`${base}/api/runners?ws=nope`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/api/runners?ws=${ws}`)).json(), []);
  await watchRows(ws, 'rt', ['a']);
  const list = async () => (await (await fetch(`${base}/api/runners?ws=${ws}`)).json());
  const [row] = await list();
  assert.deepEqual(Object.keys(row).sort(), ['id', 'mode', 'pid', 'pollS', 'pollSOverride', 'queued', 'runnerId', 'source', 'state']);
  assert.match(row.runnerId, /^[0-9a-f]{16}$/);
  assert.deepEqual([row.source, row.id, row.mode, row.pid, row.pollS, row.pollSOverride], ['rt', 'a', 'oneshot', null, 30, null]);
  assert.equal((await call('PATCH', '/api/runners', { ws, runnerId: row.runnerId, pollS: 12 })).status, 204);
  assert.deepEqual([(await list())[0].pollS, (await list())[0].pollSOverride], [12, 12]);
  assert.equal((await call('PATCH', '/api/runners', { ws, runnerId: row.runnerId, pollS: null })).status, 204);
  assert.deepEqual([(await list())[0].pollS, (await list())[0].pollSOverride], [30, null]);
  for (const v of [0, 'x', 99999]) {
    const r = await call('PATCH', '/api/runners', { ws, runnerId: row.runnerId, pollS: v });
    assert.equal(r.status, 400, String(v));
    assert.match(await r.text(), /^runner settings: pollS \(runner tick\) is .*Allowed: a number of seconds from 1 to 3600\.$/);
  }
  assert.equal((await call('PATCH', '/api/runners', { ws, runnerId: row.runnerId })).status, 400);
  assert.equal((await call('PATCH', '/api/runners', { ws, runnerId: 'ffffffffffffffff', pollS: 5 })).status, 404);
  assert.equal((await call('PATCH', '/api/runners', { ws: 'nope', runnerId: row.runnerId, pollS: 5 })).status, 404);
  assert.equal((await call('PATCH', '/api/runners', { ws, runnerId: row.runnerId, pollS: 5 }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/runners', { ws, runnerId: row.runnerId, pollS: 5 })).status, 404);
});

test('POST /api/runners/cancel runs the cancel command for that runner only; a foreign runnerId or workspace is refused and nothing runs', async () => {
  source('cn');
  source('cn2');
  const ws = addWorkspace('cancel a').meta.id, other = addWorkspace('cancel b').meta.id;
  await watchRows(ws, 'cn', ['x1', 'x2']);
  await watchRows(other, 'cn', ['x1']);
  await watchRows(ws, 'cn2', ['x1']);
  const rows = async (w: string) => (await (await fetch(`${base}/api/runners?ws=${w}`)).json());
  const id = async (w: string, src: string, item: string) => (await rows(w)).find((r: any) => r.source === src && r.id === item).runnerId;
  const marks = (n: string) => (existsSync(join(tmp, `${n}.cancelled`)) ? readFileSync(join(tmp, `${n}.cancelled`), 'utf8') : '');
  const x1 = await id(ws, 'cn', 'x1'), otherX1 = await id(other, 'cn', 'x1'), cn2X1 = await id(ws, 'cn2', 'x1');
  for (const body of [{ ws, source: 'cn', runnerId: otherX1 }, { ws, source: 'cn', runnerId: cn2X1 }, { ws, source: 'cn', runnerId: 'ffffffffffffffff' }]) {
    const r = await call('POST', '/api/runners/cancel', body);
    assert.equal(r.status, 404);
    assert.match(await r.text(), /is not a runner of runner source cn in this workspace/);
  }
  assert.equal((await call('POST', '/api/runners/cancel', { ws: 'nope', source: 'cn', runnerId: x1 })).status, 404);
  assert.equal((await call('POST', '/api/runners/cancel', { ws, source: 'nope', runnerId: x1 })).status, 409);
  assert.equal(marks('cn') + marks('cn2'), '', 'nothing ran');
  const r = await call('POST', '/api/runners/cancel', { ws, source: 'cn', runnerId: x1 });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, state: 'stopped' });
  assert.equal(marks('cn'), 'x1\n', 'the item of that runner only');
  assert.equal((await call('POST', '/api/runners/cancel', { ws, source: 'cn', runnerId: x1 }, { ...json, origin: 'http://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/runners/cancel`)).status, 404);
  source('nocancel', { cancel: undefined });
  await watchRows(ws, 'nocancel', ['q']);
  const rr = await call('POST', '/api/runners/cancel', { ws, source: 'nocancel', runnerId: await id(ws, 'nocancel', 'q') });
  assert.equal(rr.status, 400);
  assert.match(await rr.text(), /cannot cancel jobs/);
});
