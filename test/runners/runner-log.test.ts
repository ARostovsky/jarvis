import { test, mock, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { logCancel, logDispatch, logDrop, logEnqueue, logExit, logReattach, logSignal, logSkipDuplicate, logStart, logTimeout, redactArgv } from '../../src/runners/runner-log.ts';
import { createRunnerQueue } from '../../src/runners/runner-queue.ts';
import { buildEnv } from '../../src/runners/runner-process.ts';
import { getRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';

const quiet = getRunnersConfig(), base = { ...quiet, log: { ...quiet.log, dispatch: true } };
beforeEach(() => { setRunnersConfig(base); });
afterEach(() => { setRunnersConfig(quiet); mock.restoreAll(); });
// logLine writes through console.warn: capture it.
const capture = () => { const lines: string[] = []; mock.method(console, 'warn', (s: string) => { lines.push(String(s).replace(/^\S+ /, '')); }); return lines; };
const e = { type: 'github-prs', runnerId: '3f9a0c1d2e4b5a69' };

test('every event is one key=value line', () => {
  const lines = capture();
  logEnqueue({ ...e, item: 'org/repo#42', kind: 'fast', queued: 3 });
  logSkipDuplicate({ ...e, kind: 'fast' });
  logDispatch({ ...e, kind: 'fast', waitMs: 1840, argv: ['python3', '/h/github_prs.py', 'org/repo#42'] });
  logExit({ ...e, kind: 'fast', code: 0, durationMs: 412 });
  logExit({ ...e, kind: 'fast', code: 1, durationMs: 95, error: 'backend refused the request' });
  logTimeout({ ...e, kind: 'fast', afterMs: 60000 });
  logCancel({ ...e, ok: true, durationMs: 300 });
  logSignal({ ...e, waitMs: 900, pid: 12345 });
  logStart({ ...e, pid: 12345, mode: 'daemon' });
  logReattach({ ...e, pid: 12345 });
  logDrop({ ...e, kind: 'slow' });
  assert.deepEqual(lines, [
    'runner enqueue type=github-prs runner=3f9a0c1d2e4b5a69 item="org/repo#42" kind=fast queued=3',
    'runner skip-duplicate type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast',
    'runner dispatch type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast wait_ms=1840 argv=["python3","/h/github_prs.py","org/repo#42"]',
    'runner exit type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast code=0 duration_ms=412',
    'runner exit type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast code=1 duration_ms=95 error="backend refused the request"',
    'runner timeout type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast after_ms=60000',
    'runner cancel type=github-prs runner=3f9a0c1d2e4b5a69 ok=true duration_ms=300',
    'runner signal type=github-prs runner=3f9a0c1d2e4b5a69 kind=signal wait_ms=900 pid=12345',
    'runner start type=github-prs runner=3f9a0c1d2e4b5a69 pid=12345 mode=daemon',
    'runner reattach type=github-prs runner=3f9a0c1d2e4b5a69 pid=12345',
    'runner drop type=github-prs runner=3f9a0c1d2e4b5a69 kind=slow',
  ]);
});

test('a token never reaches the log: --token=abc, the value after --token, an env.pass name; env values are not an input at all', () => {
  const lines = capture();
  logDispatch({ ...e, kind: 'fast', waitMs: 0, argv: ['curl', '--token=abc', '--password', 'hunter2', '--key=k1', 'GH_TOKEN', '--user=bob'], pass: ['GH_TOKEN'] });
  const all = lines.join('\n');
  for (const secret of ['abc', 'hunter2', 'k1', 'GH_TOKEN']) assert.ok(!all.includes(secret), secret);
  assert.match(all, /argv=\["curl","\*\*\*","\*\*\*","\*\*\*","\*\*\*","\*\*\*","--user=bob"\]/);
  assert.deepEqual(redactArgv(['x', '--secret-id=1', 'ok'], [], ['--secret']), ['x', '***', 'ok']);
  // the log module takes no env; the child env is built elsewhere and holds the set value
  assert.equal(buildEnv({ env: { pass: [], set: { API: 'tok-123' } } }, 'a').API, 'tok-123');
  assert.ok(!all.includes('tok-123'));
});

test('through the queue: enqueue, skip-duplicate and dispatch are logged with the redacted argv', () => {
  const lines = capture();
  const q = createRunnerQueue({ tickS: () => 60, maxActive: () => 1 });
  // r0 holds the cap with a run that never settles, so r1 waits and the duplicate is skipped.
  const entry = { type: 'q-test', runnerId: 'r1', kind: 'fast' as const, item: 'x', argv: ['run', '--token=abc'], run: () => {} };
  q.enqueue({ ...entry, runnerId: 'r0', run: () => new Promise(() => {}) }); q.enqueue(entry); q.enqueue(entry); q.setTick('q-test', 5);
  assert.deepEqual(lines.map((l) => l.split(' ').slice(0, 2).join(' ')), ['runner enqueue', 'runner dispatch', 'runner enqueue', 'runner skip-duplicate', 'runner tick']);
  assert.ok(lines.every((l) => !l.includes('abc')));
  assert.match(lines[1], /wait_ms=[0-9]{1,2} argv=\["run","\*\*\*"\]/); // a dispatch that beats the tick waits under a moment of load
});

test('log.dispatch false writes nothing', () => {
  const lines = capture();
  setRunnersConfig({ ...base, log: { ...base.log, dispatch: false } });
  logEnqueue({ ...e, kind: 'fast', queued: 1 });
  logDispatch({ ...e, kind: 'fast', waitMs: 1, argv: ['a'] });
  logExit({ ...e, kind: 'fast', code: 0, durationMs: 1 });
  const q = createRunnerQueue({ tickS: () => 1, maxActive: () => 9 });
  q.enqueue({ type: 'q-off', runnerId: 'r', kind: 'fast', run: () => {} });
  assert.deepEqual(lines, []);
});
