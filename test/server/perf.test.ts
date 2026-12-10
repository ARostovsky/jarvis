// Slow-call logging helpers: threshold, rate limit, pass-through of results and errors, event-loop lag line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allow, timed, startLagMonitor } from '../../src/server/perf.ts';

const capture = async (fn: () => Promise<unknown>) => {
  const lines: string[] = [], warn = console.warn;
  console.warn = (m: string) => { lines.push(m); };
  try { await fn(); } finally { console.warn = warn; }
  return lines;
};

test('allow lets one call per window through, per key', () => {
  assert.equal(allow('k1', 1000, 0), true);
  assert.equal(allow('k1', 1000, 500), false);
  assert.equal(allow('k2', 1000, 500), true);
  assert.equal(allow('k1', 1000, 1000), true);
});

test('timed logs a slow call with its context and outcome, a fast one not, and passes result and error through', async () => {
  process.env.JARVIS_SLOW_EXEC_MS = '20';
  try {
    let out: unknown;
    let lines = await capture(async () => { out = await timed('git status', 'ws-1', () => new Promise((r) => setTimeout(() => r(7), 40))); });
    assert.equal(out, 7);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /slow git status ws-1 \d+ms ok$/);
    lines = await capture(async () => { await assert.rejects(timed('git diff', 'ws-2', async () => { await new Promise((r) => setTimeout(r, 40)); throw new Error('boom'); }), /boom/); });
    assert.match(lines[0], /slow git diff ws-2 \d+ms fail$/);
    assert.deepEqual(await capture(() => timed('git fast', 'ws-3', async () => 1)), []);
  } finally { delete process.env.JARVIS_SLOW_EXEC_MS; }
});

test('the lag monitor reports a blocked event loop with max and p99', async () => {
  process.env.JARVIS_LAG_MS = '50';
  const stop = startLagMonitor();
  try {
    const lines = await capture(async () => {
      await new Promise((r) => setTimeout(r, 50));
      const end = Date.now() + 150;
      while (Date.now() < end); // block the loop
      await new Promise((r) => setTimeout(r, 1200));
    });
    assert.equal(lines.filter((l) => /event loop lag max \d+ms p99 \d+ms/.test(l)).length, 1);
  } finally { stop(); delete process.env.JARVIS_LAG_MS; }
});
