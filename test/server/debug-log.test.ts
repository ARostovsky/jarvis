// The JARVIS_DEBUG_LOGS flag: off unless it is 1, extended logs of the HTTP requests Jarvis itself sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { debugLogsOn, debugRequest, debugResponse } from '../../src/server/debug-log.ts';

// Both sinks: logLine writes to console.warn, the flag resolver warns about a garbage value on console.error.
const capture = async (fn: () => unknown) => {
  const lines: string[] = [], warn = console.warn, err = console.error;
  console.warn = (m: string) => { lines.push(m); };
  console.error = (m: string) => { lines.push(m); };
  try { await fn(); } finally { console.warn = warn; console.error = err; }
  return lines;
};

const off = () => { delete process.env.JARVIS_DEBUG_LOGS; };

test('the flag is off unless it is 1: unset, 0 and a garbage value (one warning) stay off', async () => {
  off();
  assert.equal(debugLogsOn(), false);
  process.env.JARVIS_DEBUG_LOGS = '0';
  assert.equal(debugLogsOn(), false);
  process.env.JARVIS_DEBUG_LOGS = 'x';
  let v: boolean | undefined;
  const lines = await capture(() => { v = debugLogsOn(); });
  assert.equal(v, false);
  assert.equal(lines.length, 1); // one warning per name and source, not per call
  assert.match(lines[0], /JARVIS_DEBUG_LOGS: unknown value "x" in shell/);
  off();
});

test('a request and its answer are logged with method, URL, status and bodies when the flag is on, not when it is off', async () => {
  off();
  assert.deepEqual(await capture(() => debugRequest('POST', 'http://127.0.0.1:1/v1/messages', '{"model":"m"}')), []);
  assert.deepEqual(await capture(() => debugResponse(new Response('{"ok":true}', { status: 201 }), 'http://127.0.0.1:1/v1/messages')), []);
  process.env.JARVIS_DEBUG_LOGS = '1';
  try {
    const lines = await capture(async () => {
      debugRequest('POST', 'http://127.0.0.1:1/v1/messages', '{"model":"m"}');
      await debugResponse(new Response('{"ok":true}', { status: 201 }), 'http://127.0.0.1:1/v1/messages');
    });
    assert.equal(lines.length, 2);
    assert.ok(lines[0].endsWith(`debug -> POST http://127.0.0.1:1/v1/messages ${JSON.stringify('{"model":"m"}')}`), lines[0]);
    assert.ok(lines[1].endsWith(`debug <- 201 http://127.0.0.1:1/v1/messages ${JSON.stringify('{"ok":true}')}`), lines[1]);
  } finally { off(); }
});

test('a huge answer body is logged as an excerpt that says how much was left out', async () => {
  process.env.JARVIS_DEBUG_LOGS = '1';
  try {
    const lines = await capture(() => debugResponse(new Response('y'.repeat(9000)), 'http://127.0.0.1:1/big'));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /\[\+808 more chars\]/);
    assert.ok(!lines[0].includes('y'.repeat(8193)));
  } finally { off(); }
});

test('a streamed answer logs its line without blocking the caller, once the stream has ended, and the caller keeps its body', async () => {
  process.env.JARVIS_DEBUG_LOGS = '1';
  try {
    let close!: () => void;
    const r = new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('stream data')); close = () => c.close(); } }), { status: 200 });
    const lines: string[] = [], warn = console.warn;
    console.warn = (m: string) => { lines.push(m); };
    let done: string | undefined;
    try {
      const p = debugResponse(r, 'http://127.0.0.1:1/stream'); // the bridge's SSE readers do not await this
      p.then(() => { done = 'settled'; }, () => { done = 'rejected'; });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(lines.length, 0); // the open stream holds the excerpt back; the caller never waited for it
      close();
      await p;
      assert.equal(done, 'settled');
      assert.equal(lines.length, 1);
      assert.ok(lines[0].includes('stream data'));
      assert.equal(await r.text(), 'stream data'); // read from a clone: the caller's body is untouched
    } finally { console.warn = warn; }
  } finally { off(); }
});
