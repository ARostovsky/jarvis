// Run logs: one file per run plus index.json, the 256 KB cap, retention by count and folder size, redaction,
// sources named like daemon state folders, and the run id check of the log read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testRunnersConfig } from '../../e2e/runners-config-file.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-runs-')));
process.env.XDG_DATA_HOME = join(tmp, 'data');
const { resolveRunnersConfig, setRunnersConfig } = await import('../../src/runners/runners-config.ts');
setRunnersConfig(resolveRunnersConfig(testRunnersConfig('/x'), [], tmp));
const { setKeepLogs } = await import('../../src/runners/runner-settings.ts');
const { MAX_RUN_BYTES, prune, pruneAllRuns, redactLine, runEnd, runIdOf, runLog, runOut, runSecrets, runsOf, runStart, runTick, runTickDone } = await import('../../src/runners/runner-runs.ts');

const state = (name: string) => join(tmp, 'runners', name, 'runs');
const logText = (name: string, runId: string) => readFileSync(join(state(name), `${runId}.log`), 'utf8');
const ctx = (source: string, job: string, ws = 'w1') => ({ source, runnerId: `r-${source}-${job}`, job, ws });
const big = (n: number) => 'x'.repeat(n);

test('the run id is the job id and the start time, sanitised', () => {
  assert.match(runIdOf('PR 409/a', 1234567890), /^pr-409-a-1234567890$/);
  assert.ok(runIdOf(big(120), 1234567890).length <= 80);
});

test('a run appends its lines and lands in the index; runEnd closes it and stamps the state', () => {
  const c = ctx('appender', 'pr-1');
  runStart(c);
  runTick(c, 'node fake.ts pr-1');
  runOut(c, 'stdout', '{"schema":1,"checked":"now","rows":[{"id":"pr-1","state":"running","detail":"deploying"}]}');
  runOut(c, 'stderr', 'a warning from the source');
  runTickDone(c, { ok: true, state: 'running', pollS: 30, timeoutS: 60 });
  runEnd(c, 'done', 123);
  const list = JSON.parse(readFileSync(join(state('appender'), 'index.json'), 'utf8')) as any[];
  assert.equal(list.length, 1);
  assert.equal(list[0].job, 'pr-1');
  assert.equal(list[0].ws, 'w1');
  assert.equal(list[0].state, 'done');
  assert.equal(list[0].endedAt, 123);
  const lines = logText('appender', list[0].runId).split('\n').filter(Boolean);
  assert.match(lines[0], /^\d\d:\d\d:\d\d job started, runner appender, job pr-1$/);
  assert.match(lines[1], /^\d\d:\d\d:\d\d poll every 30 s, timeout 60 s$/);
  assert.match(lines[2], /^\d\d:\d\d:\d\d tick 1: node fake.ts pr-1$/);
  assert.ok(lines.some((l) => l.includes('"state": "running"')), lines.join('\n')); // the answer, pretty
  assert.ok(lines.some((l) => l.includes('a warning from the source')));
  assert.ok(lines.some((l) => l.includes('tick ok, state running')));
  assert.ok(lines[lines.length - 1].includes('job ended: done'));
  assert.equal(runLog('appender', list[0].runId)?.live, false);
});

test('the 256 KB cap cuts the file to its newest half on a line boundary with the marker first', () => {
  const c = ctx('capped', 'big-1');
  runStart(c);
  for (let i = 0; i < 40; i++) { runTick(c, 'tick'); runTickDone(c, { ok: true, state: 'running' }); } // small lines first
  for (let i = 0; i < 40; i++) { runTick(c, 'tick'); runOut(c, 'stdout', JSON.stringify({ i, detail: big(10_000) })); runTickDone(c, { ok: true, state: 'running' }); }
  const runId = runsOf('capped').runs[0].runId;
  const file = join(state('capped'), `${runId}.log`);
  assert.ok(statSync(file).size <= MAX_RUN_BYTES + 20_000, String(statSync(file).size)); // the cut happens after the line that passed the cap
  const lines = logText('capped', runId).split('\n');
  assert.equal(lines[0], '(older lines dropped, 256 KB limit)');
  assert.ok(lines.some((l) => l.includes('"i": 39')), 'the newest lines are kept');
  assert.ok(!lines.some((l) => l.includes('"i": 5,')), 'the oldest half is gone');
});

test('retention keeps at most keepLogs ended runs and the folder at most 5 MB', () => {
  setKeepLogs('retent', 10);
  for (let i = 0; i < 12; i++) {
    const c = { source: 'retent', runnerId: `retent-${i}`, job: `job-${String(i).padStart(2, '0')}`, ws: 'w1' };
    runStart(c);
    runEnd(c, 'done');
  }
  let after = runsOf('retent').runs;
  assert.equal(after.length, 10);
  assert.equal(readdirSync(state('retent')).filter((f) => f.endsWith('.log')).length, 10);
  assert.ok(after.some((e) => e.job === 'job-11'));
  assert.ok(!after.some((e) => e.job === 'job-00' || e.job === 'job-01')); // the two oldest went

  // the 5 MB folder cap: big files over the small logs, the prune pass re-reads every size
  setKeepLogs('retent', 200);
  for (const e of after) writeFileSync(join(state('retent'), `${e.runId}.log`), big(1024 * 1024));
  for (let i = 0; i < 2; i++) { const c = { source: 'retent', runnerId: `retent-x${i}`, job: `late-${i}`, ws: 'w1' }; runStart(c); runEnd(c, 'done'); }
  after = runsOf('retent').runs;
  for (const e of after.filter((e) => e.job.startsWith('late'))) writeFileSync(join(state('retent'), `${e.runId}.log`), big(1024 * 1024));
  prune('retent');
  after = runsOf('retent').runs;
  const sum = after.reduce((n, e) => n + (e.bytes ?? 0), 0);
  assert.ok(sum <= 5 * 1024 * 1024, String(sum));
  assert.ok(after.some((e) => e.job === 'late-1'), 'the newest stayed');
  assert.ok(!after.some((e) => e.job === 'job-02'), 'the oldest went');
});

test('redaction: env values and the common secret shapes never reach the log', () => {
  assert.equal(redactLine('the key is abcdef123456 today', ['abcdef123456']), 'the key is •••• today');
  assert.equal(redactLine('short abc stays', ['abc']), 'short abc stays'); // under 6 characters: not a secret
  assert.equal(redactLine('token: hunter2secret', []), 'token: ••••');
  assert.equal(redactLine('api_key="sk-live-99999"', []), 'api_key="••••"');
  assert.equal(redactLine('Authorization: Basic dXNlcjpwYXNz', []), 'Authorization: •••• dXNlcjpwYXNz'); // group 3 after the key is masked
  assert.equal(redactLine('header Bearer ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ', []), 'header Bearer ••••');
  assert.equal(redactLine('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234', []), '••••');
  assert.equal(redactLine('sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', []), '••••');
  assert.equal(redactLine('xoxb-1234567890abcdef', []), '••••');
  const c = ctx('redactme', 'leak-1');
  runSecrets('redactme', ['abcdef123456']);
  runStart(c);
  runOut(c, 'stderr', 'leaked abcdef123456');
  runTickDone(c, { ok: true, state: 'running' });
  const text = logText('redactme', runsOf('redactme').runs[0].runId);
  assert.ok(text.includes('••••'));
  assert.ok(!text.includes('abcdef123456'));
});

test('a source named like a daemon state folder (16 hex chars) gets no logs', () => {
  const name = 'abcdef0123456789';
  const c = ctx(name, 'j-1');
  runStart(c);
  runOut(c, 'stdout', 'x');
  runTickDone(c, { ok: true, state: 'running' });
  runEnd(c, 'done');
  assert.equal(existsSync(join(tmp, 'runners', name)), false);
  assert.deepEqual(runsOf(name).runs, []);
});

test('a run id outside the pattern or the index is refused; the ws filter works', () => {
  runStart(ctx('guarded', 'g-1'));
  assert.equal(runLog('guarded', '../../etc/passwd'), undefined);
  assert.equal(runLog('guarded', 'no-such-run'), undefined);
  assert.equal(runLog('guarded', ''), undefined);
  const id = runsOf('guarded').runs[0].runId;
  assert.ok(runLog('guarded', id)?.text.includes('job started'));
  assert.deepEqual(runsOf('guarded', 'other-ws').runs, []);
  assert.equal(runsOf('guarded', 'w1').runs.length, 1);
});

test('a follow read from the byte offset of the last read keeps the first new line', () => {
  const c = ctx('guarded', 'g-2');
  runStart(c);
  runTick(c, 'node fake.ts g-2');
  runTickDone(c, { ok: true, state: 'running', pollS: 1, timeoutS: 5 });
  const first = runLog('guarded', runsOf('guarded').runs[0].runId)!;
  runTick(c, 'node fake.ts g-2');
  runTickDone(c, { ok: true, state: 'running', pollS: 1, timeoutS: 5 }); // appends the "tick 2" block
  const next = runLog('guarded', runsOf('guarded').runs[0].runId, first.size)!;
  assert.ok(next.text.includes('tick 2:'), next.text); // the offset sat at a line boundary: nothing may be dropped
});

test('a skipped tick (the request was dropped) is logged as skipped, not as ok', () => {
  const c = ctx('skipme', 's-1');
  runStart(c);
  runTick(c, 'node fake.ts s-1');
  runTickDone(c, { ok: true, skipped: true });
  const text = logText('skipme', runsOf('skipme').runs[0].runId);
  assert.ok(text.includes('tick skipped: the request was dropped'), text);
  assert.ok(!text.includes('tick ok'), text);
});

test('a server start closes the runs a crash left open, so no run stays live forever', () => {
  const c = ctx('swept', 's-1');
  runStart(c);
  runOut(c, 'stdout', 'x');
  runTickDone(c, { ok: true, state: 'running' });
  assert.equal(runsOf('swept').runs[0].endedAt, undefined); // still open before the sweep
  pruneAllRuns();
  const after = runsOf('swept').runs[0];
  assert.notEqual(after.endedAt, undefined);
  assert.equal(after.state, 'unknown');
  assert.equal(runLog('swept', after.runId)?.live, false);
  assert.ok(logText('swept', after.runId).includes('job ended: unknown'), 'the log says how the run ended');
});
