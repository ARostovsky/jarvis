import { test } from 'node:test';
import assert from 'node:assert/strict';

const H = await import('../../src/server/health.ts');
const { classify, localLevel, verdict, recordOutcome, runProbe, setProbe, resetOutcome } = H;

test('classify: auth, network and 5xx are red, rate limit yellow, the rest ignored', () => {
  for (const e of ['authentication_failed', 'API Error: 401 Unauthorized', 'oauth_org_not_allowed', 'Claude Code returned an error result: Invalid API key · Fix external API key']) assert.equal(classify(e), 'auth');
  for (const e of ['server_error', 'overloaded', 'API Error: 529', 'API Error: 503 upstream']) assert.equal(classify(e), 'server');
  for (const e of ['rate_limit', 'API Error: 429']) assert.equal(classify(e), 'rate');
  for (const e of ['fetch failed ECONNREFUSED', 'API Error: Connection error.', 'ETIMEDOUT: probe timed out', 'API Error: Request timed out.']) assert.equal(classify(e), 'network');
  for (const e of ['invalid_request', 'unknown', 'error_during_execution', 'billing_error', 'aborted by user', 'read 5000 lines, 401 files', 'exit code 403', undefined]) assert.equal(classify(e), undefined);
});

test('verdict: gray while nothing ran through the connection, then green, yellow for slow and rate, red for the rest', () => {
  const at = Date.now();
  assert.equal(verdict(undefined), 'unknown'); // gray: no run through this connection yet
  assert.equal(localLevel({ ok: true, at, latencyMs: 1 }), 'ok');
  assert.equal(localLevel({ ok: false, kind: 'rate', at, latencyMs: 1 }), 'minor');
  assert.equal(localLevel({ ok: false, kind: 'slow', at, latencyMs: 1 }), 'minor');
  for (const kind of ['auth', 'network', 'server'] as const) assert.equal(localLevel({ ok: false, kind, at, latencyMs: 1 }), 'major');
});

test('recordOutcome: outcomes are keyed by connection, a run through A never colors B', () => {
  resetOutcome();
  recordOutcome(undefined, 100, 2000, 'gateway-a');
  assert.deepEqual(H.current.outcomes['gateway-a'], { ok: true, kind: undefined, at: 2000, latencyMs: 100 });
  assert.equal(H.current.outcomes['gateway-b'], undefined); // B stays gray
  assert.equal(verdict(H.current.outcomes['gateway-b']), 'unknown');
  assert.equal(H.current.level, 'unknown'); // the payload level is the '' key: a gateway run does not color the default dot
  recordOutcome('authentication_failed', 5, 3000, 'gateway-b');
  assert.equal(verdict(H.current.outcomes['gateway-b']), 'major');
  assert.equal(verdict(H.current.outcomes['gateway-a']), 'ok'); // A keeps its own outcome
  recordOutcome(undefined, 1, 4000); // no key: the runs that did not name a connection
  assert.equal(H.current.level, 'ok');
  assert.deepEqual(H.current.local, { ok: true, kind: undefined, at: 4000, latencyMs: 1 });
});

test('recordOutcome: ignored errors and nothing else do not move a key, slow runs turn it yellow', () => {
  resetOutcome();
  recordOutcome(undefined, 100, 1000, 'a');
  recordOutcome('error_during_execution', 0, 1001, 'a');
  recordOutcome('billing_error', 0, 1002, 'a');
  assert.deepEqual(H.current.outcomes['a'], { ok: true, kind: undefined, at: 1000, latencyMs: 100 }); // unchanged
  recordOutcome(undefined, 31_000, 1003, 'a');
  assert.equal(verdict(H.current.outcomes['a']), 'minor');
  recordOutcome('rate_limit', 5, 1004, 'a');
  assert.equal(verdict(H.current.outcomes['a']), 'minor');
});

test('recordOutcome: an outcome older than the stored one never overwrites it, per key', () => {
  resetOutcome();
  recordOutcome('authentication_failed', 0, 2000, 'a');
  recordOutcome(undefined, 1, 1000, 'a'); // started before the red outcome: dropped
  assert.equal(verdict(H.current.outcomes['a']), 'major');
  recordOutcome(undefined, 1, 1000, 'b'); // another key takes its own outcomes
  assert.equal(verdict(H.current.outcomes['b']), 'ok');
});

test('runProbe: no probe without an explicit call, a running probe is not started twice', async () => {
  resetOutcome();
  let runs = 0, release = () => {};
  setProbe(() => (runs++, new Promise<void>((r) => (release = r))));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs, 0, 'nothing runs the probe on its own: no poll, no client check');
  const first = runProbe(1000);
  await runProbe(1000);
  assert.equal(runs, 1, 'a running probe is not started twice');
  release(); await first;
  resetOutcome();
  setProbe(() => new Promise(() => {})); // hangs: the timeout records a network failure and frees the slot
  await runProbe(50);
  assert.equal(verdict(H.current.outcomes['']), 'major');
  assert.equal(H.current.outcomes[''].kind, 'network');
  assert.equal(verdict(H.current.outcomes['other']), 'unknown'); // the probe of the default key does not color another connection
  resetOutcome();
  setProbe(async () => { runs++; });
  await runProbe(50);
  assert.equal(runs, 2, 'the slot is free again');
});

test('runProbe: a timed-out probe never overwrites a newer outcome', async () => {
  resetOutcome();
  let aborted = false;
  setProbe(async (ac) => { await new Promise((r) => ac.signal.addEventListener('abort', r)); aborted = true; }); // ends cleanly once aborted
  const hanging = runProbe(60);
  const newer = Date.now() + 1;
  recordOutcome('authentication_failed', 0, newer, ''); // a real run finished while the probe hung
  await hanging;
  assert.ok(aborted);
  assert.equal(verdict(H.current.outcomes['']), 'major', 'the timeout is not the outcome, the newer red stays');
  assert.equal(H.current.outcomes[''].kind, 'auth');
});
