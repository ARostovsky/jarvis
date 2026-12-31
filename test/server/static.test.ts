// Static UI files: exact types, ETag with 304, nosniff, and a plain 404 for traversal, directories and unknown paths (never index.html).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const probe = createServer();
const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as any).port)));
probe.close();
const tmp = mkdtempSync(join(tmpdir(), 'jarvis-static-test-'));
Object.assign(process.env, { PORT: String(port), XDG_DATA_HOME: join(tmp, 'data'), JARVIS_FAKE_SDK: resolve('e2e/fake-sdk.ts'), JARVIS_TMPGUARD: '0', JARVIS_HEALTH_PROBE: '0', JARVIS_STATUS_URL: 'http://127.0.0.1:1/' });
process.env.JARVIS_ENV_FILE ??= '/dev/null';
await import('../../src/server/server.ts'); // listens on PORT at import
after(() => { setTimeout(() => process.exit(0), 100); });

// A raw request: fetch would normalize `..` away before it is sent.
const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: Record<string, any>; body: string }>((ok, bad) => {
  request({ host: '127.0.0.1', port, path, headers, setHost: false }, (res) => { let body = ''; res.setEncoding('utf8').on('data', (c) => { body += c; }).on('end', () => ok({ status: res.statusCode!, headers: res.headers, body })); }).on('error', bad).setHeader('host', `127.0.0.1:${port}`).end();
});

test('the page and its modules and styles have exact types, nosniff and no-cache', async () => {
  for (const [path, type] of [['/', 'text/html'], ['/js/main.js', 'text/javascript'], ['/css/tokens.css', 'text/css']]) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['content-type'], `${type}; charset=utf-8`);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.ok(r.headers.etag);
  }
});

test('a matching If-None-Match gets 304 without a body, a stale one gets the file', async () => {
  const first = await get('/js/main.js');
  const hit = await get('/js/main.js', { 'if-none-match': first.headers.etag });
  assert.equal(hit.status, 304);
  assert.equal(hit.body, '');
  assert.equal(hit.headers.etag, first.headers.etag);
  assert.equal((await get('/js/main.js', { 'if-none-match': 'W/"stale"' })).status, 200);
});

test('the favicon is served with its exact type', async () => {
  const r = await get('/favicon.svg');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'image/svg+xml; charset=utf-8');
  assert.ok(r.body.includes('<svg'));
});

test('traversal, directories, other types and unknown paths are 404', async () => {
  for (const path of ['/js/../../package.json', '/js/%2e%2e/%2e%2e/package.json', '/css/../index.html', '/js/', '/js', '/js/nope.js', '/css/../../src/server/server.ts', '/js/panels', '/index.html', '/js/main.js/x', '/nope', '/../../etc/passwd.json', '/favicon.svg/', '/app.ico', '/package.json', '/secret.svg.css']) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.ok(!r.body.includes('<!doctype'), path);
  }
});
