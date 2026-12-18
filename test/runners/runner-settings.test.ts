// Queue tick overrides ($DATA/runner-settings.json) and the tick of one runner (kept in its row): validation, storage, live effect, precedence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testRunnersConfig } from '../../e2e/runners-config-file.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-settings-')));
process.env.XDG_DATA_HOME = join(tmp, 'data');
const { getRunnersConfig, resolveRunnersConfig, setRunnersConfig } = await import('../../src/runners/runners-config.ts');
const config = (over: object = {}) => setRunnersConfig(resolveRunnersConfig(testRunnersConfig('/x', { limits: { minPollS: 1 }, log: { dispatch: false }, ...over }), [], tmp));
config();
const { applyRunnerSettings, effectiveQueueTickS, globalEnabledOf, keepLogsOf, pollSOverrideOf, pollSProblem, queueTickOverride, queueTickProblem, setGlobalEnabled, setKeepLogs, setPollSOverride, setQueueTickOverride } = await import('../../src/runners/runner-settings.ts');
const { createRunnerQueue } = await import('../../src/runners/runner-queue.ts');
const { createJobs } = await import('../../src/runners/runners.ts');
const { createRegistry, hashFolder } = await import('../../src/runners/runner-sources.ts');
const { runnerIdOf } = await import('../../src/runners/runner-process.ts');

const file = join(tmp, 'data', 'jarvis', 'runner-settings.json');
const DENY = /\^|\$|\[a-z|\{0,|pattern|enum|schema|additionalProperties|minimum|maximum|invalid_|\/properties\//;

test('queue tick values are checked against the schema property and the messages are plain', () => {
  assert.equal(queueTickProblem(2), undefined);
  assert.equal(queueTickProblem(0.1), undefined);
  assert.equal(queueTickProblem(3600), undefined);
  for (const v of [0, 0.05, 3601, -1, 'fast', null, undefined, NaN, {}, true]) {
    const m = queueTickProblem(v)!;
    assert.match(m, /^runner settings: queueTickS \(queue tick\) is .+\. Allowed: a number of seconds from 0\.1 to 3600\.$/, String(v));
    assert.doesNotMatch(m, DENY);
  }
  assert.match(queueTickProblem('fast')!, /is "fast"\./);
});

test('runner tick values follow the schema property and the limits of runners.json', () => {
  assert.equal(pollSProblem(30), undefined);
  assert.equal(pollSProblem(1), undefined);
  for (const v of [0, 0.5, 99999, 'x', null, undefined]) {
    const m = pollSProblem(v)!;
    assert.match(m, /^runner settings: pollS \(runner tick\) is .+\. Allowed: a number of seconds from 1 to 3600\.$/, String(v));
    assert.doesNotMatch(m, DENY);
  }
  const on = getRunnersConfig();
  config({ limits: { minPollS: 5, maxPollS: 100 } });
  assert.equal(pollSProblem(4), 'runner settings: pollS (runner tick) is 4. Allowed: a number of seconds from 5 to 100.');
  assert.equal(pollSProblem(100), undefined);
  setRunnersConfig(on);
});

test('an override is written atomically, applied to the queue at once, and null removes it', () => {
  const q = createRunnerQueue({ tickS: (_t, m) => m ?? 1 });
  assert.equal(existsSync(file), false);
  setQueueTickOverride('gh', 7, q);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { queueTickS: { gh: 7 } });
  assert.equal(q.tickS('gh'), 7);
  assert.equal(queueTickOverride('gh'), 7);
  setQueueTickOverride('other', 0.5, q);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { queueTickS: { gh: 7, other: 0.5 } });
  setQueueTickOverride('gh', null, q);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { queueTickS: { other: 0.5 } });
  assert.equal(q.tickS('gh'), 1);
  assert.equal(queueTickOverride('gh'), undefined);
  assert.deepEqual(readFileSync(file, 'utf8').endsWith('\n'), true);
});

test('precedence: override, then queues.<type>.tickS, then the manifest value', () => {
  const on = getRunnersConfig();
  config({ queues: { cfg: { tickS: 4 } } });
  assert.equal(effectiveQueueTickS('man', 2), 2);
  assert.equal(effectiveQueueTickS('cfg', 2), 4);
  setQueueTickOverride('cfg', 9, createRunnerQueue());
  setQueueTickOverride('man', 3, createRunnerQueue());
  assert.equal(effectiveQueueTickS('cfg', 2), 9);
  assert.equal(effectiveQueueTickS('man', 2), 3);
  setQueueTickOverride('cfg', null, createRunnerQueue());
  setQueueTickOverride('man', null, createRunnerQueue());
  assert.equal(effectiveQueueTickS('cfg', 2), 4);
  setRunnersConfig(on);
});

test('poll override: stored per runner source, validated, null removes it', () => {
  assert.equal(pollSOverrideOf('gh'), undefined);
  setPollSOverride('gh', 30);
  assert.equal(pollSOverrideOf('gh'), 30);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).pollS, { gh: 30 });
  assert.throws(() => setPollSOverride('gh', 0.2), /pollS \(runner tick\) is 0\.2/);
  setPollSOverride('gh', null);
  assert.equal(pollSOverrideOf('gh'), undefined);
  assert.equal('pollS' in JSON.parse(readFileSync(file, 'utf8')), false);
});

test('keepLogs: 10, 50 or 200 runs, default 50, null resets, other values are refused', () => {
  assert.equal(keepLogsOf('gh'), 50);
  setKeepLogs('gh', 10);
  assert.equal(keepLogsOf('gh'), 10);
  setKeepLogs('gh', 200);
  assert.equal(keepLogsOf('gh'), 200);
  assert.throws(() => setKeepLogs('gh', 30 as any), /keepLogs is 30\. Allowed: 10, 50 or 200 runs, or null\./);
  setKeepLogs('gh', null);
  assert.equal(keepLogsOf('gh'), 50);
  assert.equal('keepLogs' in JSON.parse(readFileSync(file, 'utf8')), false);
});

test('globalEnabled: default true, only false is stored, true removes the key', () => {
  assert.equal(globalEnabledOf('gh'), true);
  setGlobalEnabled('gh', false);
  assert.equal(globalEnabledOf('gh'), false);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).globalEnabled, { gh: false });
  assert.throws(() => setGlobalEnabled('gh', 'no' as any), /globalEnabled is "no"\. Allowed: true or false\./);
  setGlobalEnabled('gh', true);
  assert.equal(globalEnabledOf('gh'), true);
  assert.equal('globalEnabled' in JSON.parse(readFileSync(file, 'utf8')), false);
});

test('an old file (queue tick overrides only) reads as before; bad hand-edited values of the new keys are ignored', () => {
  setQueueTickOverride('old', 6, createRunnerQueue());
  writeFileSync(file, JSON.stringify({ queueTickS: { old: 6 } }));
  return import(`../../src/runners/runner-settings.ts?old=${Date.now()}`).then((m) => {
    assert.equal(m.queueTickOverride('old'), 6);
    assert.equal(m.pollSOverrideOf('old'), undefined);
    assert.equal(m.keepLogsOf('old'), 50);
    assert.equal(m.globalEnabledOf('old'), true);
    writeFileSync(file, JSON.stringify({ queueTickS: { old: 6 }, pollS: { bad: 'x' }, keepLogs: { bad: 30 }, globalEnabled: { bad: true, off: false } }));
    return import(`../../src/runners/runner-settings.ts?bad=${Date.now()}`).then((m2) => {
      assert.equal(m2.pollSOverrideOf('bad'), undefined);
      assert.equal(m2.keepLogsOf('bad'), 50);
      assert.equal(m2.globalEnabledOf('bad'), true); // a hand-written true reads as absent
      assert.equal(m2.globalEnabledOf('off'), false);
    });
  });
});

test('stored overrides come back after a restart; a bad hand-edited value is ignored', () => {
  setQueueTickOverride('keep', 6, createRunnerQueue());
  writeFileSync(file, JSON.stringify({ queueTickS: { keep: 6, bad: 'x', low: 0.01 } }));
  // a new process reads the file: simulate with a fresh module instance
  return import(`../../src/runners/runner-settings.ts?again=${Date.now()}`).then((m) => {
    const q = createRunnerQueue({ tickS: () => 1 });
    m.applyRunnerSettings(q);
    assert.equal(q.tickS('keep'), 6);
    assert.equal(q.tickS('bad'), 1);
    assert.equal(q.tickS('low'), 1);
    assert.equal(m.queueTickOverride('bad'), undefined);
    const again = createRunnerQueue({ tickS: () => 1 });
    applyRunnerSettings(again);
    applyRunnerSettings(again); // once per queue
  });
});

// ---- the tick of one runner ----
function fixture(ws = 'w1') {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-tmp-test-settings-r-')));
  const dir = join(r, 'src', 'fake');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, name: 'fake', description: 'fake', mode: 'oneshot', command: [process.execPath, 'fake.mjs'], pollS: 2, timeoutS: 5, env: { set: { LOG: join(r, 'log.txt') } } }));
  writeFileSync(join(dir, 'fake.mjs'), `import {appendFileSync} from 'node:fs';const id=process.argv[2];appendFileSync(process.env.LOG,id+'\\n');console.log(JSON.stringify({schema:1,rows:[{id,state:'running'}]}));\n`);
  const registry = createRegistry({ data: join(r, 'data'), dir: join(r, 'src'), locations: () => ({ data: join(r, 'data'), notes: [], projects: [] }) });
  registry.approve('fake', hashFolder(dir).sha256);
  let last: any;
  const panels = { setPanel: (p: any) => { last = p; }, removePanel: () => { last = undefined; }, setPanelStatus: () => {}, onPanelAction: () => {}, panels: () => (last ? [last] : []) };
  let t = 1_000_000;
  const make = () => createJobs({ panels, registry, timers: false, ws, now: () => t, queue: createRunnerQueue({ tickS: () => 0 }) });
  const polls = (id: string) => (existsSync(join(r, 'log.txt')) ? readFileSync(join(r, 'log.txt'), 'utf8').split('\n').filter((x) => x === id).length : 0);
  return { make, polls, rows: () => last?.data.rows ?? [], advance: (ms: number) => { t += ms; }, registry, dir };
}

test('the tick of one runner: validated, stored in the row, shown in the list, reset with null, survives a restart', async () => {
  const f = fixture(), j = f.make();
  await j.watch('fake', ['a', 'b']);
  const A = runnerIdOf('w1', 'fake', 'a'), B = runnerIdOf('w1', 'fake', 'b');
  assert.deepEqual(j.runners().map((r) => [r.runnerId, r.source, r.id, r.mode, r.pid, r.queued, r.pollS, r.pollSOverride]), [[A, 'fake', 'a', 'oneshot', null, false, 2, null], [B, 'fake', 'b', 'oneshot', null, false, 2, null]]);
  assert.deepEqual(j.setPollS(A, 30), { runnerId: A, source: 'fake', id: 'a', pollS: 30 });
  assert.deepEqual(j.runners().map((r) => [r.pollS, r.pollSOverride]), [[30, 30], [2, null]]);
  assert.equal(f.rows().find((r: any) => r.id === 'a').pollSOverride, 30, 'the row holds it, so the panel event holds it');
  const again = f.make(); // a restart: the rows come back from the panel
  assert.deepEqual(again.runners().map((r) => r.pollSOverride), [30, null]);
  assert.throws(() => j.setPollS(A, 0.2), (e: any) => e.status === 400 && /pollS \(runner tick\) is 0\.2\. Allowed: a number of seconds from 1 to 3600/.test(e.message));
  assert.throws(() => j.setPollS(A, 'x' as any), (e: any) => e.status === 400);
  assert.throws(() => j.setPollS('0123456789abcdef', 5), (e: any) => e.status === 404 && /no runner/.test(e.message));
  assert.throws(() => j.setPollS(runnerIdOf('w2', 'fake', 'a'), 5), (e: any) => e.status === 404, 'a runner of another workspace is unknown here');
  assert.equal(j.runners().find((r) => r.runnerId === A)!.pollSOverride, 30, 'a refused value changes nothing');
  assert.deepEqual(j.setPollS(A, null), { runnerId: A, source: 'fake', id: 'a', pollS: null });
  assert.deepEqual(j.runners().map((r) => [r.pollS, r.pollSOverride]), [[2, null], [2, null]]);
  assert.equal('pollSOverride' in f.rows().find((r: any) => r.id === 'a'), false);
});

test('a runner with its own tick is polled on its own due time, the others on the round of the source', async () => {
  const f = fixture(), j = f.make();
  await j.watch('fake', ['a', 'b']);
  assert.deepEqual([f.polls('a'), f.polls('b')], [1, 1]);
  j.setPollS(runnerIdOf('w1', 'fake', 'a'), 60);
  f.advance(3000);
  await j.tick(); // the 2 s round: b is due, a waits for its 60 s
  assert.deepEqual([f.polls('a'), f.polls('b')], [1, 2]);
  f.advance(3000);
  await j.tick();
  assert.deepEqual([f.polls('a'), f.polls('b')], [1, 3]);
  f.advance(60_000);
  await j.tick();
  assert.deepEqual([f.polls('a'), f.polls('b')], [2, 4]);
  j.setPollS(runnerIdOf('w1', 'fake', 'a'), null); // back on the round of the source
  f.advance(3000);
  await j.tick();
  assert.deepEqual([f.polls('a'), f.polls('b')], [3, 5]);
});

test('a pipeline check row cannot get a tick, a source that is not approved answers 409', async () => {
  const f = fixture(), j = f.make();
  j.enlistCheck('fake', 'c', 'parent-1', 'ci', 5);
  const C = f.rows().find((r: any) => r.check).runnerId;
  assert.deepEqual(j.runners(), [], 'check rows are not listed');
  assert.throws(() => j.setPollS(C, 5), (e: any) => e.status === 400 && /pipeline check/.test(e.message));
  await j.watch('fake', ['a']);
  writeFileSync(join(f.dir, 'extra.txt'), 'changed');
  assert.throws(() => j.setPollS(runnerIdOf('w1', 'fake', 'a'), 5), (e: any) => e.status === 409 && /not approved/.test(e.message));
});
