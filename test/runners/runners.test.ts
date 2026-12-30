import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdtempSync, mkdirSync, statSync, writeFileSync, readFileSync, existsSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeIn, createJobs, type JobsOpts, backoffMs, type Change, type Panel, type PanelStatus } from '../../src/runners/runners.ts';
import { buildArgv, buildEnv, runProcess, parseOutput, parseCancel, runnerIdOf, checkRunnerIdOf, type Row } from '../../src/runners/runner-process.ts';
import { createRunnerQueue } from '../../src/runners/runner-queue.ts';
import { spawn, spawnSync } from 'node:child_process';
import { pidAlive, readStatus, runnerDir, runningDaemons } from '../../src/runners/runner-daemon.ts';
import { runnerCheck } from '../../src/runners/runner-check.ts';
import { createRegistry, validateManifest, hashFolder, type RunnerLoaded } from '../../src/runners/runner-sources.ts';
import { getRunnersConfig, resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';
import { runsOf } from '../../src/runners/runner-runs.ts';
import { setGlobalEnabled, setPollSOverride } from '../../src/runners/runner-settings.ts';
import { createPanels } from '../../src/panels/panels.ts';
import { testRunnersConfig } from '../../e2e/runners-config-file.ts';
// Bounds below the schema minimum (1 s) so the specs run on a 0.1 s poll: set directly, not through the file.
setRunnersConfig(resolveRunnersConfig(testRunnersConfig('/x', { limits: { minPollS: 0.1, minSlowS: 0.1, minTimeoutS: 0.1 }, defaults: { queueTickS: 0.01 }, log: { dispatch: false } }), [], tmpdir()));
// The runner settings file (poll override, global enabled flag) must never touch the user's data dir: point XDG at a temp folder before the first read.
process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-jobs-data-'));

before(() => { process.env.ANTHROPIC_API_KEY = 'sk-secret'; process.env.OTHER_SECRET = 'x'; process.env.PASSME = 'yes'; });
after(() => { delete process.env.ANTHROPIC_API_KEY; delete process.env.OTHER_SECRET; delete process.env.PASSME; });

// A runner source whose answers come from a control file outside its folder (so the hash stays put) and that logs every call.
const SCRIPT = `
import { readFileSync, appendFileSync } from 'node:fs';
const ctl = JSON.parse(readFileSync(process.env.CTL, 'utf8'));
const a = process.argv.slice(2), fi = a.indexOf('--fields'), slow = fi >= 0;
const ids = a.filter((x, i) => !x.startsWith('--') && !(slow && i === fi + 1));
appendFileSync(process.env.LOG, JSON.stringify({ t: Date.now(), pid: process.pid, argv: a, env: Object.keys(process.env), cwd: process.cwd() }) + '\\n');
const sl = (ctl.sleeps ?? {})[ids[0]] ?? ctl.sleepMs;
if (sl) await new Promise((r) => setTimeout(r, sl));
if (ctl.mode === 'badjson') { console.log('nope'); process.exit(0); }
if (ctl.mode === 'exit') { console.error('first\\nboom last line'); process.exit(3); }
if (ctl.mode === 'hang') { await new Promise(() => setInterval(() => {}, 1000)); }
if (ctl.mode === 'schema2') { console.log(JSON.stringify({ schema: 2, rows: [] })); process.exit(0); }
if (ctl.mode === 'toperror') { console.log(JSON.stringify({ schema: 1, error: 'login expired', errorKind: 'auth', rows: [] })); process.exit(0); }
if (ctl.mode === 'leak') console.error('leak ' + process.env.LEAKVAL);
const src = (slow ? ctl.slow : ctl.rows) ?? {};
const rows = ids.filter((id) => src[id]).map((id) => ({ id, ...src[id] }));
console.log(JSON.stringify({ schema: 1, rows: [...rows, ...(ctl.extra ?? [])] }));
`;

type Ctl = { mode?: string; sleepMs?: number; sleeps?: Record<string, number>; rows?: Record<string, object>; slow?: Record<string, object>; extra?: object[]; cancel?: string };
function fixture(manifest: object = {}, o: { allowed?: string[]; now?: () => number; set?: Record<string, string> } = {}) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-jobs-')));
  const ctlFile = join(r, 'ctl.json'), logFile = join(r, 'log.jsonl');
  const ctl = (c: Ctl) => writeFileSync(ctlFile, JSON.stringify(c));
  ctl({});
  const dir = join(r, 'jobsrc', 'fake');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, name: 'fake', description: 'fake', mode: 'oneshot', command: [process.execPath, 'fake.mjs'], pollS: 0.1, timeoutS: 5, env: { pass: ['PASSME'], set: { CTL: ctlFile, LOG: logFile, ...(o.set ?? {}) } }, ...manifest }));
  writeFileSync(join(dir, 'fake.mjs'), SCRIPT);
  const registry = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => ({ data: join(r, 'data'), notes: [join(r, 'notes')], projects: [] }) });
  const approve = () => registry.approve('fake', hashFolder(dir).sha256);
  approve();
  const panelCalls: Panel[] = [], removed: string[] = [], statuses: PanelStatus[] = [], logged: unknown[] = [];
  let last: Panel | undefined;
  const handlers = new Map<string, (a: string, x: any) => unknown>();
  const panels = {
    setPanel: (p: Panel, logData?: unknown) => { panelCalls.push(p); logged.push(logData); last = p; },
    removePanel: (id: string) => { removed.push(id); last = undefined; },
    setPanelStatus: (s: PanelStatus) => { statuses.push(s); },
    onPanelAction: (id: string, h: (a: string, x: any) => unknown) => { handlers.set(id, h); },
    panels: () => (last ? [last] : []),
  };
  const changes: Change[][] = [], notices: string[] = [];
  const make = (extra: Partial<JobsOpts> = {}) => createJobs({ panels, registry, timers: false, now: o.now, allowed: o.allowed ? () => o.allowed! : undefined, onChanges: (c) => changes.push(c), onNotice: (n) => notices.push(n.kind), ...extra });
  const calls = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const rows = (): Row[] => ((last?.data as { rows: Row[] } | undefined)?.rows ?? []);
  return { r, dir, ctl, registry, approve, panelCalls, logged, removed, statuses, handlers, changes, notices, make, calls, rows, panels, logFile, last: () => last };
}

test('backoff is 1x, 2x, 4x of pollS, at most 5 minutes', () => {
  assert.deepEqual([0, 1, 2, 3, 9].map((n) => backoffMs(60, n)), [60_000, 120_000, 240_000, 240_000, 240_000]);
  assert.deepEqual([0, 1, 2, 3].map((n) => backoffMs(100, n)), [100_000, 200_000, 300_000, 300_000]);
  assert.equal(backoffMs(900, 2), 900_000);
});

test('a bad poll fails: bad JSON, non-zero exit with the last stderr line, schema 2, runner source error', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  assert.equal(f.rows()[0].state, 'running');
  for (const [mode, re] of [['badjson', /not a JSON object/], ['exit', /^boom last line$/], ['schema2', /runner source speaks schema 2, Jarvis knows 1/], ['toperror', /login expired/]] as const) {
    f.ctl({ mode });
    await j.refresh();
    const s = f.statuses.at(-1)!;
    assert.equal(s.ok, false, mode);
    assert.match(s.error!, re, mode);
    assert.equal(f.rows()[0].state, 'running', 'a failed poll keeps the last rows');
  }
  assert.equal((f.statuses.at(-1)!.detail as any[])[0].errorKind, 'auth');
});

test('a timeout kills the child and fails the poll', async () => {
  const f = fixture({ timeoutS: 0.4 }), j = f.make();
  f.ctl({ mode: 'hang' });
  await j.watch('fake', ['a']);
  assert.match(f.statuses.at(-1)!.error!, /timed out/);
  await new Promise((r) => setTimeout(r, 100));
  const pid = f.calls()[0].pid;
  assert.throws(() => process.kill(pid, 0), 'child is gone');
});

test('validation: unknown fields ignored, stray ids and bad links dropped, unknown state, caps', () => {
  const m = validateManifest({ schema: 1, name: 'fake', description: 'd', mode: 'oneshot', command: ['x'] }).manifest;
  const out = (rows: object[], extra: object = {}) => JSON.stringify({ schema: 1, rows, ...extra });
  const p = parseOutput(out([
    { id: 'a', state: 'bogus', label: 'L'.repeat(500), detail: 'D'.repeat(500), link: 'javascript:alert(1)', zzz: 1, progress: { done: 3, total: 7 }, costUsd: 5 },
    { id: 'stray', state: 'running' },
    { id: 'b', state: 'done', link: 'https://x.test/run/1', progress: { done: -1 }, startedAt: 'not a date', error: 'e\u0007\u001b[31mred' },
  ]), ['a', 'b'], 'fast', m);
  assert.ok(p.ok);
  if (!p.ok) return;
  const a = p.rows.get('a')!, b = p.rows.get('b')!;
  assert.equal(a.state, 'unknown');
  assert.equal(a.label!.length, 200);
  assert.equal(a.detail!.length, 300);
  assert.equal(a.link, undefined);
  assert.deepEqual(a.progress, { done: 3, total: 7 });
  assert.equal((a as any).zzz, undefined);
  assert.equal(p.rows.has('stray'), false);
  assert.equal(b.link, 'https://x.test/run/1');
  assert.equal(b.progress, undefined);
  assert.equal(b.startedAt, undefined);
  assert.equal(b.error, 'e [31mred');
  assert.ok(p.warnings.some((w) => /not asked for/.test(w)) && p.warnings.some((w) => /bad link/.test(w)));
  const ids = Array.from({ length: 300 }, (_, i) => `i${i}`);
  const big = parseOutput(out(ids.map((id) => ({ id, state: 'done' }))), ids, 'fast', m);
  assert.ok(big.ok && big.rows.size === 200);
  assert.equal(parseOutput(out([], { schema: 3 }), [], 'fast', m).ok, false);
  assert.equal(parseOutput('[1]', [], 'fast', m).ok, false);
  const nf = parseOutput(out([{ id: 'a', state: 'done', costUsd: Infinity }]), ['a'], 'fast', m);
  assert.ok(nf.ok && nf.rows.get('a')!.costUsd === undefined);
});

test('{id} makes one call per id, at most 4 at once', async () => {
  const one = fixture(), j1 = one.make();
  one.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' }, c: { state: 'done' } } });
  await j1.watch('fake', ['a', 'b', 'c']);
  assert.deepEqual(one.calls().map((c) => c.argv).sort(), [['a'], ['b'], ['c']]);
  const many = fixture({ args: ['--run={id}'], pollS: 5 }), j2 = many.make();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  many.ctl({ sleepMs: 250, rows: Object.fromEntries(ids.map((i) => [i, { state: 'running' }])) });
  await j2.watch('fake', ids);
  const calls = many.calls();
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.map((c) => c.argv[0]).sort(), ids.map((i) => `--run=${i}`));
  // `--run=a` is not an id flag for the script: its rows are looked up by ids it never sees, so assert only the call shape.
  const overlap = Math.max(...calls.map((c) => calls.filter((o) => o.t <= c.t && c.t < o.t + 250).length));
  assert.ok(overlap <= 4, `parallel calls ${overlap}`);
});

test('env holds only the base set plus pass, set and JARVIS_RUNNER_SCHEMA', async () => {
  const f = fixture({ env: { pass: ['PASSME'], set: { CTL: 'x', LOG: 'y', RUN_URL: 'https://d/{id}' } } });
  const env = buildEnv(validateManifest({ schema: 1, name: 'fake', description: 'd', mode: 'oneshot', command: ['x'], args: ['{id}'], env: { pass: ['PASSME'], set: { RUN_URL: 'https://d/{id}' } } }).manifest, 'r1');
  assert.equal(env.RUN_URL, 'https://d/r1');
  assert.equal(env.JARVIS_RUNNER_SCHEMA, '1');
  assert.equal(env.PASSME, 'yes');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  void f;
  const g = fixture(), j = g.make();
  g.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  const seen = g.calls()[0].env as string[];
  assert.ok(seen.includes('PASSME') && seen.includes('JARVIS_RUNNER_SCHEMA') && seen.includes('CTL') && seen.includes('PATH'));
  assert.ok(!seen.includes('ANTHROPIC_API_KEY') && !seen.includes('OTHER_SECRET'), 'no other server env');
  assert.equal(g.calls()[0].cwd, g.dir);
});

test('setPanel only on changed rows; first state is no change; changes batch per poll', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running', step: 's1' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  const n = f.panelCalls.length;
  assert.deepEqual(f.changes, [], 'the first state of a new watch is no change');
  await j.refresh(); await j.refresh();
  assert.equal(f.panelCalls.length, n, 'identical rows: no setPanel');
  f.ctl({ rows: { a: { state: 'failed', error: 'x' }, b: { state: 'done' } } });
  await j.refresh();
  assert.equal(f.panelCalls.length, n + 2, 'each changed row publishes as its own call resolves');
  assert.equal(f.changes.length, 1, 'two jobs changing in one poll give one batch');
  assert.deepEqual((f.changes[0] as Change[]).map((c: Change) => [c.id, c.from, c.to]).sort(), [['a', 'running', 'failed'], ['b', 'running', 'done']]);
  assert.equal(f.last()!.badge!.text, '✕1');
});

test('notify filters the batch', async () => {
  for (const [notify, expect] of [['any', 3], ['terminal', 1], ['failed', 0], ['none', 0]] as const) {
    const f = fixture({ notify }), j = f.make();
    f.ctl({ rows: { a: { state: 'queued' }, b: { state: 'running' }, c: { state: 'running' } } });
    await j.watch('fake', ['a', 'b', 'c']);
    f.ctl({ rows: { a: { state: 'running' }, b: { state: 'waiting' }, c: { state: 'done' } } });
    await j.refresh();
    assert.equal(f.changes.flat().length, expect, notify);
  }
  const f = fixture({ notify: 'failed' }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  f.ctl({ rows: { a: { state: 'failed' }, b: { state: 'done' } } });
  await j.refresh();
  assert.deepEqual(f.changes.flat().map((c) => c.id), ['a']);
});

test('always: the final status of a chosen id is told whatever notify says; other ids and other changes still follow notify', async () => {
  const f = fixture({ notify: 'failed' }), j = f.make({ always: (source, id) => source === 'fake' && id === 'a' });
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  f.ctl({ rows: { a: { state: 'waiting' }, b: { state: 'done' } } });
  await j.refresh();
  assert.deepEqual(f.changes.flat(), [], 'a plain change of a and a done b are filtered by notify failed');
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' } } });
  await j.refresh();
  assert.deepEqual(f.changes.flat().map((c) => [c.id, c.from, c.to]), [['a', 'waiting', 'done']]);
  // a status that is final at the first poll of a new watch is a change too, for such an id only
  const h = fixture({ notify: 'any' }), q = h.make({ always: (_s, id) => id === 'a' });
  h.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' } } });
  await q.watch('fake', ['a', 'b']);
  assert.deepEqual(h.changes.flat().map((c) => [c.id, c.from, c.to]), [['a', 'unknown', 'done']]);
  const g = fixture({ notify: 'none' }), k = g.make({ always: () => true });
  g.ctl({ rows: { a: { state: 'running' } } });
  await k.watch('fake', ['a']);
  g.ctl({ rows: { a: { state: 'stopped' } } });
  await k.refresh();
  assert.deepEqual(g.changes.flat().map((c) => c.to), ['stopped']);
});

test('enlist adds the ids and refuses like watch but runs nothing; check refuses unapproved and disabled sources, an unwatched source and bad ids', async () => {
  const f = fixture({ idPattern: '^[a-z]+$' }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  assert.equal(j.enlist('fake', ['a'], { a: 'label a' }), 1);
  assert.deepEqual(f.calls(), [], 'enlist runs no poll');
  assert.deepEqual(f.rows().map((r) => [r.id, r.label, r.state]), [['a', 'label a', 'unknown']]);
  assert.equal(j.enlist('fake', ['a']), 0, 'a known id is not added twice');
  assert.throws(() => j.enlist('fake', ['A1']), /id not accepted by runner source fake: "A1"/);
  assert.throws(() => j.enlist('fake', []), /no ids given/);
  assert.throws(() => j.check('nope'), /nope/);
  const off = fixture({}, { allowed: ['other'] }).make();
  assert.throws(() => off.check('fake'), /runner source fake is not enabled for this workspace/);
  assert.throws(() => off.enlist('fake', ['a']), /not enabled for this workspace/);
  await j.poll('fake');
  assert.equal(f.calls().length, 1);
  assert.equal(f.rows()[0].state, 'running');
});

test('the watch list is rebuilt from the panel last data.rows', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'done' } } });
  await j.watch('fake', ['a', 'b'], { a: 'Alpha' });
  assert.equal(f.rows()[0].label, 'Alpha');
  const j2 = f.make(); // same panel state, as after a restart
  assert.deepEqual(j2.jobs().rows.map((r) => r.id), ['a', 'b']);
  const before = f.calls().length;
  await j2.tick(Date.now() + 1);
  assert.equal(f.calls().length, before + 1, 'the restored list is polled');
  assert.equal(f.changes.length, 0);
});

test('a changed runner source is stopped by the hash check before the run; one notice', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  const n = f.calls().length;
  writeFileSync(join(f.dir, 'fake.mjs'), SCRIPT + '\n// edited');
  await j.refresh(); await j.refresh();
  assert.equal(f.calls().length, n, 'not run');
  assert.match(f.rows()[0].stale!, /files changed/);
  assert.deepEqual(f.notices, ['changed']);
  assert.equal(f.last()!.badge!.text, '⚠');
  await assert.rejects(() => j.watch('fake', ['z']), /files changed/);
  f.approve();
  await j.refresh();
  assert.equal(f.rows()[0].stale, undefined);
  assert.equal(f.calls().length, n + 1);
});

test('watch refuses unapproved, disabled and invalid ids; clear and unwatch', async () => {
  const f = fixture({ maxIds: 2, idPattern: '^[a-z]+$' }, { allowed: ['other'] }), j = f.make();
  await assert.rejects(() => j.watch('fake', ['a']), /not enabled for this workspace/);
  const g = fixture({ maxIds: 2, idPattern: '^[a-z]+$' }), k = g.make();
  g.ctl({ rows: { a: { state: 'done' }, b: { state: 'running' }, c: { state: 'waiting' } } });
  await assert.rejects(() => k.watch('nope', ['a']), /unknown runner source/);
  await assert.rejects(() => k.watch('fake', ['-a']), /id not accepted/);
  await assert.rejects(() => k.watch('fake', ['A1']), /id not accepted/);
  await assert.rejects(() => k.watch('fake', ['a', 'b', 'c']), /at most 2/);
  await assert.rejects(() => k.watch('fake', []), /no ids/);
  assert.equal(g.calls().length, 0, 'refused watches run nothing');
  await k.watch('fake', ['a', 'b']);
  assert.deepEqual(k.clear({ keepCurrent: true }), { removed: 1 });
  assert.deepEqual(g.rows().map((r) => r.id), ['b']);
  assert.deepEqual(k.clear({ ids: ['b'] }), { removed: 1 });
  assert.deepEqual(g.removed, ['jobs']);
  const h = fixture(), m = h.make();
  h.ctl({ rows: { a: { state: 'running' } } });
  await m.watch('fake', ['a']);
  await h.handlers.get('jobs')!('unwatch', { id: 'a' });
  assert.equal(h.rows().length, 0);
  await assert.rejects(async () => h.handlers.get('jobs')!('nope', {}), { status: 400 });
});

// The refresh action (the Check now click) answers without waiting for the forced round: the client's
// spinner rides the reply, and a slow round must not hold it, also not when the panel shows nothing.
// The round still starts at once behind the ack and lands its changes.
test('the refresh action acks before the round ends, and the round behind the ack still lands its change', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'done' } } });
  const t0 = Date.now();
  assert.deepEqual(await f.handlers.get('jobs')!('refresh', {}), { rows: 1 });
  const took = Date.now() - t0;
  assert.ok(took < 400, `the ack came in ${took}ms, before the 500ms round ends`);
  await until(() => f.rows()[0]?.state === 'done');
  assert.ok(f.calls().filter((c) => c.argv.includes('a')).length >= 2, 'the forced round ran');
});

test('the effective poll period: the row override, then the runner source override, then the manifest; a change of the override recomputes the due times live', async () => {
  let t = 1_000_000;
  const f = fixture({ pollS: 0.2 }, { now: () => t });
  const j = f.make();
  try {
    await j.watch('fake', ['a', 'b']);
    const callsOf = (id: string) => f.calls().filter((c) => c.argv.includes(id)).length;
    const [a0, b0] = [callsOf('a'), callsOf('b')];
    assert.deepEqual(j.runners().map((r) => [r.id, r.pollS, r.pollSOverride]), [['a', 0.2, null], ['b', 0.2, null]]);
    setPollSOverride('fake', 2); // the runner source override ("Poll every"): the manifest 0.2 s no longer holds the round back
    j.retime('fake');
    t += 100; await j.tick();
    assert.deepEqual([callsOf('a'), callsOf('b')], [a0 + 1, b0 + 1], 'the retime polls at once');
    assert.deepEqual(j.runners().map((r) => [r.id, r.pollS]), [['a', 2], ['b', 2]]);
    t += 100; await j.tick();
    t += 100; await j.tick();
    assert.deepEqual([callsOf('a'), callsOf('b')], [a0 + 1, b0 + 1], 'inside the 2 s override no round runs');
    t += 1800; await j.tick(); // 2.1 s after the retime round
    assert.deepEqual([callsOf('a'), callsOf('b')], [a0 + 2, b0 + 2]);
    j.setPollS(runnerIdOf('', 'fake', 'a'), 0.5); // the row override wins over the runner source override
    assert.deepEqual(j.runners().map((r) => [r.id, r.pollS, r.pollSOverride]), [['a', 0.5, 0.5], ['b', 2, null]]);
    j.setPollS(runnerIdOf('', 'fake', 'a'), null);
    setPollSOverride('fake', null);
    j.retime('fake');
    t += 100; await j.tick();
    assert.deepEqual(j.runners().map((r) => [r.id, r.pollS, r.pollSOverride]), [['a', 0.2, null], ['b', 0.2, null]]);
  } finally {
    try { j.setPollS(runnerIdOf('', 'fake', 'a'), null); } catch { /* the row may not exist when the test failed early */ }
    setPollSOverride('fake', null);
  }
});

test('activeIn: a source turned off everywhere is refused in every workspace whatever the workspace list says, and works again once the flag returns', async () => {
  const f = fixture(), j = f.make({ allowed: () => ['fake'] });
  try {
    await j.watch('fake', ['a']);
    assert.equal(activeIn('fake', ['fake']), true);
    setGlobalEnabled('fake', false);
    assert.equal(activeIn('fake', ['fake']), false, 'the workspace enables it, the flag still refuses');
    assert.equal(activeIn('fake', undefined), false);
    await assert.rejects(() => j.watch('fake', ['b']), /not enabled for this workspace/);
    await j.poll('fake');
    assert.match(f.rows().find((r) => r.id === 'a')!.stale ?? '', /not enabled for this workspace/); // it acts like a disabled source: rows go stale
    setGlobalEnabled('fake', true);
    assert.equal(activeIn('fake', ['fake']), true, 'the flag is back, the same list works again');
    await j.watch('fake', ['b']);
    assert.equal(activeIn('fake', ['other']), false, 'the workspace list still decides on its own');
  } finally {
    setGlobalEnabled('fake', true);
  }
});

test('clear with keepCurrent keeps queued, running and waiting', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { q: { state: 'queued' }, r: { state: 'running' }, w: { state: 'waiting' }, d: { state: 'done' }, x: { state: 'failed' }, s: { state: 'stopped' } } });
  await j.watch('fake', ['q', 'r', 'w', 'd', 'x', 's']);
  j.clear({ keepCurrent: true });
  assert.deepEqual(f.rows().map((r) => r.id).sort(), ['q', 'r', 'w']);
});

test('enabled false spawns nothing', async () => {
  const f = fixture();
  const on = getRunnersConfig();
  setRunnersConfig({ ...on, enabled: false });
  try {
    const j = f.make();
    assert.equal(f.handlers.size, 0);
    await assert.rejects(() => j.watch('fake', ['a']), /turned off/);
    await j.tick(Date.now() + 1); await j.refresh();
    j.start(); j.stop();
    assert.equal(f.calls().length, 0);
    assert.equal(f.panelCalls.length, 0);
  } finally { setRunnersConfig(on); }
});

test('slow fields: own cadence with --fields, fast run never asks, merged by id with fetch time', async () => {
  let t = Date.parse('2026-11-25T14:00:00Z');
  const f = fixture({ slow_fields: { cost: '1s' }, pollS: 0.1 }, { now: () => t }), j = f.make();
  f.ctl({ rows: { a: { state: 'running', costUsd: 99 } }, slow: { a: { costUsd: 12.4, state: 'done' } } });
  await j.watch('fake', ['a']);
  const argvs = () => f.calls().map((c) => c.argv as string[]);
  assert.deepEqual(argvs(), [['a'], ['a', '--fields', 'cost']]);
  assert.equal(f.rows()[0].costUsd, 12.4, 'the fast run dropped its own costUsd, the slow value is merged');
  assert.equal(f.rows()[0].state, 'running', 'the slow run never changes the state');
  assert.equal(f.rows()[0].asOf!.costUsd, '2026-11-25T14:00:00.000Z');
  t += 300; // a fast poll is due, the slow one is not
  await j.tick(t);
  assert.equal(argvs().length, 3);
  assert.deepEqual(argvs()[2], ['a']);
  assert.equal(f.rows()[0].asOf!.costUsd, '2026-11-25T14:00:00.000Z', 'the fetch time survives fast runs');
  t += 1500;
  f.ctl({ rows: { a: { state: 'running' } }, slow: { a: { costUsd: 13.5 } } });
  await j.tick(t);
  assert.deepEqual(argvs().slice(3), [['a'], ['a', '--fields', 'cost']]);
  assert.equal(f.rows()[0].costUsd, 13.5);
  assert.equal(f.rows()[0].asOf!.costUsd, new Date(t).toISOString());
});

test('a runner source without the field gives no value and no asOf', async () => {
  const f = fixture({ slow_fields: { cost: '1s' } }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } }, slow: { a: {} } });
  await j.watch('fake', ['a']);
  assert.equal('costUsd' in f.rows()[0], false);
  assert.equal(f.rows()[0].asOf, undefined);
  f.ctl({ rows: { a: { state: 'running' } }, slow: { a: { costUsd: null } } });
  await j.refresh();
  assert.equal(f.rows()[0].asOf, undefined);
  const g = fixture(), k = g.make(); // no slow_fields: never a slow run
  g.ctl({ rows: { a: { state: 'running' } } });
  await k.watch('fake', ['a']); await k.refresh();
  assert.ok(g.calls().every((c) => !c.argv.includes('--fields')));
});

test('unreachable for 30 minutes while jobs run sends one notice', async () => {
  let t = Date.parse('2026-11-25T14:00:00Z');
  const f = fixture({}, { now: () => t });
  const j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  f.ctl({ mode: 'exit' });
  for (let i = 0; i < 40; i++) { t += 60_000; await j.tick(t); }
  assert.deepEqual(f.notices, ['unreachable']);
});

test('runner-check validates, runs fast and slow, and reports rows, warnings and the hash', async () => {
  const f = fixture({ slow_fields: { cost: '1s' } });
  f.ctl({ rows: { a: { state: 'running', junk: 1 } }, slow: { a: { costUsd: 2 } }, extra: [{ id: 'stray', state: 'done' }] });
  const rep = await runnerCheck(f.dir, ['a']);
  assert.ok(rep.ok, rep.text);
  assert.match(rep.text, new RegExp(hashFolder(f.dir).sha256));
  assert.match(rep.text, /"costUsd":2/);
  assert.match(rep.text, /unknown field "junk"/);
  assert.match(rep.text, /not asked for/);
  assert.match(rep.text, /slow run: ok \(--fields cost\)/);
  f.ctl({ mode: 'exit' });
  const bad = await runnerCheck(f.dir, ['a']);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /boom last line/);
  assert.equal((await runnerCheck(f.dir, ['-x'])).ok, false);
  assert.equal((await runnerCheck(join(f.r, 'nothing'), ['a'])).ok, false);
});

test('runner-check runs a daemon once, reports its status row and kills the process group', async () => {
  const f = fixture({ mode: 'daemon', args: ['{id}'], pollS: 0.1 });
  writeFileSync(join(f.dir, 'fake.mjs'), DAEMON);
  f.ctl({ rows: { a: { state: 'waiting', detail: 'daemon row' } } });
  const rep = await runnerCheck(f.dir, ['a']);
  assert.ok(rep.ok, rep.text);
  assert.match(rep.text, /daemon run: ok/);
  assert.match(rep.text, /"state":"waiting"/);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(procsWith([process.execPath, join(f.dir, 'fake.mjs'), 'a']), [], 'the daemon is gone after the check');
  writeFileSync(join(f.dir, 'fake.mjs'), SCRIPT); // a program that exits at once instead of staying up
  const bad = await runnerCheck(f.dir, ['a']);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /exited before writing a status file/);
});

test('no LLM or agent: the module imports no SDK, agents or claude', () => {
  const src = readFileSync(new URL('../../src/runners/runners.ts', import.meta.url), 'utf8') + readFileSync(new URL('../../src/runners/runner-sources.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /agent-sdk|from '\.\/agents|spawn\('claude/);
});

test('a cwd that is not a folder fails the poll instead of crashing', async () => {
  const f = fixture(), j = f.make();
  const r = await runProcess([process.execPath, '-e', '0'], { cwd: join(f.r, 'ctl.json'), env: {}, timeoutMs: 1000 });
  assert.deepEqual(r, { ok: false, error: `cwd ${join(f.r, 'ctl.json')} is not a folder` });
  const g = fixture({ cwd: join(f.r, 'ctl.json') }), jg = g.make();
  g.ctl({ rows: { a: { state: 'running' } } });
  await jg.watch('fake', ['a']);
  assert.equal(g.statuses.at(-1)!.ok, false);
  assert.match(g.statuses.at(-1)!.error!, /not a folder/);
  void j;
});

test('a runner source that throws in a poll gives a failed status, not an unhandled rejection', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  const use = f.registry.use;
  f.registry.use = () => { throw new Error('files changed'); }; // refused: stale path
  await j.refresh();
  f.registry.use = () => { throw new TypeError('boom'); };
  await j.refresh();
  assert.equal(f.statuses.at(-1)!.ok, false);
  f.registry.use = use;
});

test('an id that names a file of the runner source folder stays an id in argv', () => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-argv-')));
  writeFileSync(join(r, 'x.py'), '');
  const m = validateManifest({ schema: 1, name: 'p', description: 'd', mode: 'oneshot', command: ['node', 'x.py'], args: ['x.py', '{id}'] }).manifest;
  assert.deepEqual(buildArgv(r, m, ['x.py']), ['node', join(r, 'x.py'), join(r, 'x.py'), 'x.py']);
  const one = validateManifest({ schema: 1, name: 'p', description: 'd', mode: 'oneshot', command: ['node'], args: ['--run={id}'] }).manifest;
  assert.deepEqual(buildArgv(r, one, ['x.py']), ['node', '--run=x.py']);
});

test('watch labels survive a restart and are dropped by unwatch and clear', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'done' } } });
  await j.watch('fake', ['a', 'b'], { a: 'Alpha', b: 'Beta' });
  const j2 = f.make(); // restart
  f.ctl({ rows: { a: { state: 'running', label: 'from runner source' }, b: { state: 'running', label: 'from runner source' } } });
  await j2.tick(Date.now() + 1);
  assert.equal(f.rows().find((r) => r.id === 'a')!.label, 'Alpha');
  j2.unwatch('a', 'fake');
  j2.clear({ ids: ['b'] });
  await j2.watch('fake', ['a', 'b']);
  assert.deepEqual(f.rows().map((r) => r.label), ['from runner source', 'from runner source']);
});

test('a watch during a poll is served at once: the fresh id is polled while the round runs, and the round ends without extra passes', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  f.ctl({ sleeps: { a: 300 }, rows: { a: { state: 'running' }, b: { state: 'running' }, c: { state: 'running' } } });
  const first = j.watch('fake', ['a']);
  await new Promise((r) => setTimeout(r, 100)); // a's call is mid-flight, the round is busy
  const second = j.watch('fake', ['b']);
  const third = j.watch('fake', ['c']);
  await second; await third;
  assert.deepEqual(f.rows().filter((r) => ['b', 'c'].includes(r.id)).map((r) => r.state), ['running', 'running'], 'first data without waiting for the round');
  await first;
  assert.deepEqual(f.calls().map((c) => c.argv[0]).sort(), ['a', 'b', 'c'], 'each id once, none twice');
  const n = f.calls().length;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(f.calls().length, n, 'the round ended: no further passes');
  await j.tick(Date.now() + 1000); // pollS is 60 s: no round due
  assert.equal(f.calls().length, n);
});

test('a slow id does not hold the other rows back: each row applies as its own call resolves', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  f.ctl({ sleeps: { a: 1200 }, rows: { a: { state: 'running' }, b: { state: 'done' } } });
  const w = j.watch('fake', ['a', 'b']);
  await until(() => f.rows().find((r) => r.id === 'b')?.state === 'done', 800);
  assert.equal(f.rows().find((r) => r.id === 'a')?.state, 'unknown', 'a is still waiting for its own call');
  await w;
  assert.equal(f.rows().find((r) => r.id === 'a')?.state, 'running');
});

test('a fresh id polled while a round runs goes at once: the drained queue costs no tick wait', async () => {
  const f = fixture({ pollS: 60, queueTickS: 0.3 }), j = f.make();
  f.ctl({ sleeps: { a: 700 }, rows: { a: { state: 'running' }, b: { state: 'running' } } });
  const first = j.watch('fake', ['a']);
  await new Promise((r) => setTimeout(r, 100));
  await j.watch('fake', ['b']); // pollFresh: b's call goes through the same queue
  const at = Object.fromEntries(f.calls().map((c) => [c.argv[0], c.t]));
  assert.ok(at.b - at.a < 250, `b waited no tick: a=${at.a} b=${at.b}`);
  assert.ok(at.b < at.a + 700, 'b went while the round of a still ran');
  await first;
});

test('a cancel during a round: the fresh post-cancel answer wins over the round stale one', async () => {
  const f = cancelFixture();
  f.approve();
  const j = f.make({ ws: 'w1' });
  const A = runnerIdOf('w1', 'fake', 'a');
  f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'running' } } });
  const round = j.watch('fake', ['a']); // the round's call sleeps: the state it read is the pre-cancel one
  await until(() => f.calls().length === 1); // the call is mid-flight, the round is busy
  assert.deepEqual(await j.cancel('fake', A), { ok: true, state: 'stopped' }); // the cancel marks a stopped in the control file and asks again at once
  await round; // the stale answer applies first and replaces the row object
  await until(() => f.rows().find((r) => r.id === 'a')?.state === 'stopped', 1500);
  assert.deepEqual(f.changes.flat().filter((c) => c.id === 'a').map((c) => [c.from, c.to]), [['running', 'stopped']], 'the arbiter hears the post-cancel final state');
});

test('a finished id re-watched while a round runs is not polled again', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'running' }, b: { state: 'done' } } });
  const round = j.refresh(); // b answers done at once, a's slow call holds the round
  await until(() => f.rows().find((r) => r.id === 'b')?.state === 'done');
  const before = f.calls().filter((c) => c.argv[0] === 'b').length;
  await j.watch('fake', ['b']); // a finished id, re-watched mid-round: no fresh poll
  await round;
  assert.equal(f.calls().filter((c) => c.argv[0] === 'b').length, before, 'a finished row is never polled again, also not on a fresh bind');
  assert.equal(f.rows().find((r) => r.id === 'b')!.state, 'done');
});

test('a source turned off while its round runs gets no fresh poll: retime only marks its rows stale', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  try {
    f.ctl({ sleeps: { a: 500 }, rows: { a: { state: 'running' } } });
    await j.watch('fake', ['a']);
    const round = j.refresh();
    await until(() => f.calls().length === 2); // the round's call for a is mid-flight
    setGlobalEnabled('fake', false);
    j.retime('fake'); // the one fresh path without a check() gate
    assert.match(f.rows().find((r) => r.id === 'a')!.stale ?? '', /not enabled for this workspace/);
    assert.equal(f.statuses.at(-1)!.ok, false);
    await round;
    assert.equal(f.calls().filter((c) => c.argv[0] === 'a').length, 2, 'no third call for the disabled source');
  } finally { setGlobalEnabled('fake', true); }
});

test('the panel status says busy, the backlog and the last round duration per source, and a round over pollS warns once', async () => {
  const f = fixture({ pollS: 0.1 }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']); // one round ends, so the source has a status entry to extend
  f.ctl({ sleeps: { a: 400 }, rows: { a: { state: 'running' } } });
  const warns: string[] = [], orig = console.warn;
  console.warn = (m: unknown) => warns.push(String(m));
  try {
    const w = j.refresh();
    await new Promise((r) => setTimeout(r, 50));
    j.unwatch('zz'); // a status read while the round runs
    const mid = (f.statuses.at(-1)!.detail as { busy?: boolean; backlog?: number }[])[0];
    assert.equal(mid.busy, true);
    assert.equal(mid.backlog, 0);
    await w;
  } finally { console.warn = orig; }
  const end = (f.statuses.at(-1)!.detail as { busy?: boolean; backlog?: number; roundMs?: number }[])[0];
  assert.equal(end.busy, false);
  assert.equal(end.backlog, 0);
  assert.ok(end.roundMs! >= 390, `roundMs ${end.roundMs}`);
  assert.equal(warns.filter((x) => /poll round of fake took/.test(x)).length, 1, `one warning: ${warns.join(' | ')}`);
});

test('finished rows are not polled again', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  await j.tick(Date.now() + 1000);
  assert.deepEqual(f.calls().at(-1)!.argv, ['b']);
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' } } });
  await j.tick(Date.now() + 10_000);
  const n = f.calls().length;
  await j.tick(Date.now() + 20_000);
  assert.equal(f.calls().length, n, 'no call when every row is finished');
});

test('a job that finishes in the fast run still gets its slow values, and a finished job is no longer polled', async () => {
  let t = Date.parse('2026-11-25T14:00:00Z');
  const f = fixture({ slow_fields: { cost: '1s' }, pollS: 0.1 }, { now: () => t }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } }, slow: { a: { costUsd: 1 } } });
  await j.watch('fake', ['a']);
  t += 2000;
  f.ctl({ rows: { a: { state: 'done' } }, slow: { a: { costUsd: 7.5 } } });
  await j.tick(t);
  assert.equal(f.rows()[0].state, 'done');
  assert.equal(f.rows()[0].costUsd, 7.5, 'the slow run asked for the id that just finished');
  assert.deepEqual(f.calls().at(-1).argv, ['a', '--fields', 'cost']);
  const n = f.calls().length;
  t += 5000;
  await j.tick(t);
  assert.equal(f.calls().length, n, 'a runner source with only finished rows is not run');
});

// ---- runs watched for pipeline items ----
test('a run watched for a pipeline item keeps its parent through a poll and is no job of the panel: no badge from it, not even a failure', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { w: { state: 'running' }, plain: { state: 'running' } } });
  await j.watch('fake', ['w'], undefined, '@pipelines:p/b');
  assert.equal(f.rows()[0].parent, '@pipelines:p/b', 'the watched id keeps its parent through a poll');
  assert.equal(f.last()!.badge, undefined, 'the item shows in its pipeline panel, so the jobs panel has nothing running');
  await j.watch('fake', ['plain']);
  assert.deepEqual(f.last()!.badge, { text: '▶1', level: 'active' }, 'the plain job only');
  f.ctl({ rows: { w: { state: 'failed', error: 'boom' }, plain: { state: 'running' } } });
  await j.refresh();
  assert.deepEqual(f.last()!.badge, { text: '▶1', level: 'active' }, 'a failed watched run is shown by its item, not counted here');
});

test('maxIds counts only rows still polled: finished rows leave room', async () => {
  const f = fixture({ maxIds: 2 }), j = f.make();
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' }, c: { state: 'running' }, d: { state: 'running' }, e: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  await j.watch('fake', ['c', 'd']); // a and b are final: no room needed
  await assert.rejects(j.watch('fake', ['e']), /allows at most 2 ids/);
  assert.equal(j.jobs().rows.length, 4);
});

test('a pipeline that watches an id that was already final sets it back to unknown and the poll tells the status again', async () => {
  const f = fixture(), j = f.make({ always: () => true });
  f.ctl({ rows: { a: { state: 'done' } } });
  await j.watch('fake', ['a']);
  f.changes.length = 0;
  await j.watch('fake', ['a'], undefined, '@pipelines:p/x');
  assert.deepEqual(f.changes.flat().map((c) => [c.id, c.to]), [['a', 'done']]);
  assert.equal(j.jobs().rows[0].parent, '@pipelines:p/x');
  assert.equal(f.calls().length, 2, 'the id was asked again');
});

test('unwatch and clear with ids refuse the row of an id a pipeline item still waits on; a final one can go', async () => {
  const f = fixture(), j = f.make({ always: (_s, id) => id !== 'z' });
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'done' }, z: { state: 'running' } } });
  await j.watch('fake', ['a', 'b', 'z']);
  assert.throws(() => j.unwatch('a'), /waited on by a pipeline item/);
  assert.throws(() => j.clear({ ids: ['z', 'a'] }), /waited on by a pipeline item/);
  assert.deepEqual(j.jobs().rows.map((r) => r.id).sort(), ['a', 'b', 'z']);
  assert.equal(j.clear({ keepCurrent: true }).removed, 1, 'a final row is no hang risk');
  assert.equal(j.unwatch('z').removed, 1, 'nobody waits on it');
  assert.deepEqual(j.jobs().rows.map((r) => r.id), ['a']);
});

test('a slow label goes to srcLabel and wins over label only when no watch label is set', async () => {
  const t = Date.parse('2026-11-25T14:00:00Z');
  const f = fixture({ slow_fields: { label: '1s' }, pollS: 0.1 }, { now: () => t }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } }, slow: { a: { label: 'slow A' }, b: { label: 'slow B' } } });
  await j.watch('fake', ['a']);
  await j.watch('fake', ['b'], { b: 'given' });
  const by = (id: string) => f.rows().find((r) => r.id === id)!;
  assert.deepEqual([by('a').label, by('a').srcLabel], ['slow A', 'slow A']);
  assert.deepEqual([by('b').label, by('b').srcLabel], ['given', 'slow B']);
  await j.tick(t + 300); // a fast poll that returns no label
  assert.deepEqual([by('a').label, by('a').srcLabel], ['slow A', 'slow A'], 'a plain row keeps both');
  assert.deepEqual([by('b').label, by('b').srcLabel], ['given', 'slow B'], 'a watched row keeps the slow label in srcLabel');
});

test('row fields: valid ones pass, bad keys, values, nesting and surplus are dropped with a warning', () => {
  const m = validateManifest({ schema: 1, name: 'fake', description: 'd', mode: 'oneshot', command: ['x'], slow_fields: { cost: '15m' } }).manifest;
  const out = (rows: object[]) => JSON.stringify({ schema: 1, rows });
  const tooMany = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, i]));
  const p = parseOutput(out([
    { id: 'a', state: 'running', fields: { ready: 3, name: 'web', up: true, Bad: 1, 'a-b': 1, nested: { x: 1 }, long: 'x'.repeat(201), nan: null, list: [1], ctl: 'a\u0007b' } },
    { id: 'b', state: 'running', fields: tooMany },
    { id: 'c', state: 'running', fields: 'str' },
    { id: 'd', state: 'running' },
  ]), ['a', 'b', 'c', 'd'], 'fast', m);
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.deepEqual(p.rows.get('a')!.fields, { ready: 3, name: 'web', up: true, ctl: 'a b' });
  assert.equal(Object.keys(p.rows.get('b')!.fields!).length, 20);
  assert.equal(p.rows.get('c')!.fields, undefined);
  assert.equal('fields' in p.rows.get('d')!, false);
  assert.ok(p.warnings.some((w) => /more than 20 fields/.test(w)) && p.warnings.some((w) => /key "Bad"/.test(w)) && p.warnings.some((w) => /longer than 200/.test(w)) && p.warnings.some((w) => /fields\.nested dropped/.test(w)));
  const nan = parseOutput('{"schema":1,"rows":[{"id":"a","state":"done","fields":{"n":1e999}}]}', ['a'], 'fast', m);
  assert.ok(nan.ok && nan.rows.get('a')!.fields === undefined, 'a non-finite number is dropped');
  const slow = parseOutput(out([{ id: 'a', costUsd: 1, fields: { ready: 1 } }]), ['a'], 'slow', m, ['costUsd']);
  assert.ok(slow.ok && slow.rows.get('a')!.fields === undefined && slow.rows.get('a')!.costUsd === 1, 'a slow run drops fields');
  assert.ok(slow.ok && slow.warnings.some((w) => /"fields" is not part of this slow run/.test(w)));
});

test('fields reach the row and the panel, and runner-check prints them', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 2, tag: 'v1' } } } });
  await j.watch('fake', ['a']);
  assert.deepEqual(f.rows()[0].fields, { ready: 2, tag: 'v1' });
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.refresh();
  assert.equal(f.rows()[0].fields, undefined, 'a poll without fields clears them');
  const rep = await runnerCheck(f.dir, ['a']);
  assert.ok(rep.ok);
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 5 } } } });
  assert.match((await runnerCheck(f.dir, ['a'])).text, /"fields":\{"ready":5\}/);
});

test('check rows: polled after a final state, no change, no badge, not restored, display-only', async () => {
  const f = fixture(), j = f.make({ always: () => true });
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 1 } } } });
  assert.equal(j.enlistCheck('fake', 'a', '@pipelines:p/1', 'k8s'), true);
  assert.equal(j.enlistCheck('fake', 'a', '@pipelines:p/1', 'k8s'), false, 'the same check is one row');
  await j.poll('fake');
  assert.equal(f.rows()[0].state, 'running');
  assert.deepEqual(f.rows()[0].fields, { ready: 1 });
  assert.equal(f.rows()[0].check, 'k8s');
  assert.equal(f.rows()[0].parent, '@pipelines:p/1');
  f.ctl({ rows: { a: { state: 'failed', error: 'down' } } });
  await j.refresh();
  assert.equal(f.rows()[0].state, 'failed');
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 3 } } } });
  const n = f.calls().length;
  await j.refresh();
  assert.ok(f.calls().length > n, 'a failed check row is polled again');
  assert.equal(f.rows()[0].state, 'running');
  assert.deepEqual(f.rows()[0].fields, { ready: 3 });
  assert.deepEqual(f.changes, [], 'no [runners] change for a check row, even with always()');
  assert.equal(f.last()!.badge, undefined, 'no badge from a check row');
  const j2 = f.make();
  assert.equal(j2.jobs().rows.length, 0, 'check rows are not restored from the panel');
  assert.equal(f.rows().length, 1);
});

test('check rows: clear and unwatch leave them, unwatchParent drops only that parent, one id can be a check of two parents', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'done' } } });
  j.enlistCheck('fake', 'a', '@pipelines:p/1', 'k8s');
  j.enlistCheck('fake', 'a', '@pipelines:p/2', 'k8s');
  j.enlistCheck('fake', 'a', '@pipelines:p/2', 'other');
  await j.poll('fake');
  assert.equal(f.rows().length, 3);
  assert.ok(f.rows().every((r) => r.state === 'done'), 'one run feeds every row of the id');
  assert.equal(f.calls().at(-1).argv.filter((x: string) => x === 'a').length, 1, 'the id is asked once');
  assert.equal(j.clear({ keepCurrent: true }).removed, 0);
  assert.equal(j.unwatch('a').removed, 0);
  assert.equal(j.unwatchParent('@pipelines:p/2', 'other'), 1);
  assert.equal(j.unwatchParent('@pipelines:p/2'), 1);
  assert.deepEqual(j.jobs().rows.map((r) => r.parent), ['@pipelines:p/1']);
  assert.equal(j.unwatchParent('@pipelines:p/1'), 1);
  assert.equal(j.jobs().rows.length, 0);
});

test('check rows count against maxIds once per id, refuse a bad id and a disabled source', async () => {
  const f = fixture({ maxIds: 2, idPattern: '^[a-z]+$' }), j = f.make();
  j.enlistCheck('fake', 'a', 'p/1', 'k');
  j.enlistCheck('fake', 'a', 'p/2', 'k'); // same id: no new slot
  j.enlistCheck('fake', 'b', 'p/3', 'k');
  assert.throws(() => j.enlistCheck('fake', 'c', 'p/4', 'k'), /allows at most 2 ids/);
  assert.throws(() => j.enlistCheck('fake', 'B1', 'p/4', 'k'), /id not accepted/);
  assert.throws(() => j.enlistCheck('nope', 'a', 'p/4', 'k'), /not (approved|enabled)|unknown|no runner source/i);
  assert.equal(j.jobs().rows.length, 3);
});

test('check rows are shown in the panel but not written to the event log, which load() would discard anyway', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  j.enlistCheck('fake', 'a', 'p/1', 'k');
  await j.watch('fake', ['b']);
  assert.deepEqual(f.rows().map((r) => r.id).sort(), ['a', 'b']);
  assert.deepEqual((f.logged.at(-1) as { rows: Row[] }).rows.map((r) => r.id), ['b']);
});

test('check rows: a check row is polled at most every max(pollS, every); a refresh polls it now; a plain row keeps its own pace', async () => {
  let t = Date.parse('2030-01-01T00:00:00Z');
  const f = fixture({ pollS: 1 }, { now: () => t }), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, w: { state: 'running' } } });
  const asked = () => f.calls().map((c) => c.argv.filter((x: string) => x === 'a' || x === 'w').join(''));
  j.enlistCheck('fake', 'a', 'p/1', 'k', 30);
  await j.tick(t);
  assert.deepEqual(asked(), ['a']);
  t += 5000; await j.tick(t);
  assert.deepEqual(asked(), ['a'], 'a check-only source is not run before its every');
  t += 26000; await j.tick(t);
  assert.deepEqual(asked(), ['a', 'a'], 'due after 30 s');
  await j.refresh();
  assert.equal(asked().length, 3, 'refresh polls it at once');
  await j.watch('fake', ['w']);
  t += 2000; await j.tick(t);
  assert.equal(asked().at(-1), 'w', 'the plain row is polled every pollS, the check row waits');
  t += 40000; await j.tick(t);
  assert.deepEqual(asked().slice(-2).sort(), ['a', 'w'], 'both again once the check is due');
  assert.equal(f.rows().find((r) => r.check)!.every, 30, 'every is kept on the row');
});

test('check rows out of phase with the slow cadence still get slow values: the slow run asks for every polled id', async () => {
  let t = Date.parse('2030-01-01T00:00:00Z');
  const f = fixture({ pollS: 1, slow_fields: { cost: '10s' } }, { now: () => t }), j = f.make();
  f.ctl({ rows: { w: { state: 'running' }, c: { state: 'running' } }, slow: { c: { costUsd: 5 }, w: { costUsd: 1 } } });
  const slowAsked = () => f.calls().filter((x) => x.argv.includes('--fields')).map((x) => x.argv.filter((a: string) => a === 'c' || a === 'w').join(''));
  const c = () => f.rows().find((r) => r.check)!;
  j.enlistCheck('fake', 'c', 'p/1', 'k', 30); await j.poll('fake'); // the check row is due (every 30 s) and its slow value comes with it
  assert.deepEqual(slowAsked(), ['c']);
  assert.equal(c().costUsd, 5);
  f.ctl({ rows: { w: { state: 'running' }, c: { state: 'running' } }, slow: { c: { costUsd: 6 }, w: { costUsd: 1 } } });
  t += 3000; await j.watch('fake', ['w']); // a new row makes the slow run due; the check row is not due, only w is polled fast
  assert.deepEqual(f.calls().filter((x) => !x.argv.includes('--fields')).at(-1)!.argv, ['w']);
  assert.deepEqual(slowAsked().sort(), ['c', 'c', 'w'], 'the slow run asks for the check row too');
  assert.equal(c().costUsd, 6);
  assert.equal(c().asOf!.costUsd, new Date(t).toISOString());
});

test('hasWork: true for a check row even when it is final, false for finished plain rows and an empty list', async () => {
  const f = fixture(), j = f.make();
  assert.equal(j.hasWork(), false);
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' } } });
  await j.watch('fake', ['a']);
  assert.equal(j.hasWork(), false, 'a finished plain row needs no poll');
  j.enlistCheck('fake', 'b', 'p/1', 'k');
  await j.poll('fake');
  assert.equal(f.rows().find((r) => r.check)!.state, 'done');
  assert.equal(j.hasWork(), true);
});

// ---- format version ----
import { withFormats, withFormatsAsync, TABLE2 } from '../formats-env.ts';
test('runner-check prints the format line and the older-version warning; an installed older source keeps running and shows a panel note, no arbiter notice', async () => {
  const f = fixture();
  f.ctl({ rows: { a: { state: 'running' } } });
  const rep = await runnerCheck(f.dir, ['a']);
  assert.match(rep.text, /\nformat version 1 \(current 1\)\n/);
  assert.doesNotMatch(rep.text, /Changes since/);
  await withFormatsAsync(TABLE2, async () => {
    const r2 = await runnerCheck(f.dir, ['a']);
    assert.ok(r2.ok, r2.text);
    assert.match(r2.text, /format version 1 \(current 2\)/);
    assert.match(r2.text, /warnings\n {2}manifest: runner manifest is version 1, Jarvis writes 2\. Changes since:/);
    const j = f.make();
    await j.watch('fake', ['a']);
    await j.refresh(); await j.refresh();
    assert.equal(f.rows()[0].stale, undefined); // still polled
    assert.ok(f.calls().length >= 2);
    assert.deepEqual(f.notices, [], 'no arbiter notice');
    assert.match((f.statuses.at(-1)!.detail as { outdated: string }[])[0].outdated, /format version 1, Jarvis writes 2.*migrate it by hand/);
  });
});

// A cancel command for the fixture: logs the id to LOG.cancel and marks the job stopped in the control file (or fails as ctl.cancel says).
const CANCEL = `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const id = process.argv[process.argv.indexOf('--cancel') + 1];
appendFileSync(process.env.LOG + '.cancel', id + '\\n');
const ctl = JSON.parse(readFileSync(process.env.CTL, 'utf8'));
if (ctl.cancel === 'refuse') { console.log(JSON.stringify({ schema: 1, id, ok: false, error: 'already finished' })); process.exit(0); }
if (ctl.cancel === 'exit') { console.error('first\\ncancel boom'); process.exit(2); }
(ctl.rows ??= {})[id] = { state: 'stopped' };
writeFileSync(process.env.CTL, JSON.stringify(ctl));
console.log(JSON.stringify({ schema: 1, id, ok: true, state: 'stopped' }));
`;
const WITH_CANCEL = { idPattern: '^[a-z]+$', cancel: { command: [process.execPath, 'cancel.mjs'], args: ['--cancel', '{id}'] } };
const cancelled = (f: ReturnType<typeof fixture>) => (existsSync(f.logFile + '.cancel') ? readFileSync(f.logFile + '.cancel', 'utf8').trim().split('\n').filter(Boolean) : []);
function cancelFixture(o: { allowed?: string[] } = {}) {
  const f = fixture(WITH_CANCEL, o);
  writeFileSync(join(f.dir, 'cancel.mjs'), CANCEL);
  return f;
}

test('cancel is refused, and nothing runs, for a source without cancel, a changed, unapproved, unknown or disabled source and a runnerId that is not of that source and workspace', async () => {
  const plain = fixture(), jp = plain.make({ ws: 'w1' });
  await jp.watch('fake', ['a']);
  const pid = runnerIdOf('w1', 'fake', 'a');
  await assert.rejects(() => jp.cancel('fake', pid), /runner source fake cannot cancel jobs/);
  assert.deepEqual(plain.calls().filter((c: any) => c.cancel), []);
  const f = cancelFixture(), j = f.make({ ws: 'w1' }); // cancel.mjs was added after the approval
  await assert.rejects(() => j.cancel('fake', pid), /files changed, approve again/);
  f.approve();
  await j.watch('fake', ['a']);
  await assert.rejects(() => j.cancel('fake', 'nope'), /is not a runner of runner source fake in this workspace/);
  await assert.rejects(() => j.cancel('fake', runnerIdOf('w2', 'fake', 'a')), /is not a runner of runner source fake in this workspace/); // the same item in another workspace
  await assert.rejects(() => j.cancel('fake', runnerIdOf('w1', 'other', 'a')), /is not a runner of runner source fake in this workspace/); // the same item under another source
  await assert.rejects(() => j.cancel('nope', pid), /unknown runner source "nope"/);
  mkdirSync(join(f.r, 'jobsrc', 'other'));
  writeFileSync(join(f.r, 'jobsrc', 'other', 'manifest.json'), JSON.stringify({ schema: 1, name: 'other', description: 'o', mode: 'oneshot', command: ['node', 'x.mjs'], cancel: { args: ['{id}'] } }));
  await assert.rejects(() => j.cancel('other', pid), /runner source other is not approved/);
  const off = cancelFixture({ allowed: ['other'] });
  off.approve();
  await assert.rejects(() => off.make({ ws: 'w1' }).cancel('fake', pid), /not enabled for this workspace/);
  assert.deepEqual([cancelled(f), cancelled(off)], [[], []], 'no cancel command ran');
});

test('cancel runs once for the item of the runnerId, reports to onCancel, and the poll right after shows stopped; polls never cancel', async () => {
  const f = cancelFixture();
  f.approve();
  const logged: unknown[] = [], j = f.make({ ws: 'w1', onCancel: (c) => logged.push(c) });
  const A = runnerIdOf('w1', 'fake', 'a'), B = runnerIdOf('w1', 'fake', 'b');
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  await j.refresh(); await j.refresh();
  assert.deepEqual(cancelled(f), [], 'polls never run the cancel command');
  assert.deepEqual(await j.cancel('fake', A), { ok: true, state: 'stopped' });
  assert.deepEqual(cancelled(f), ['a']);
  assert.deepEqual(logged, [{ source: 'fake', id: 'a', runnerId: A, ok: true, state: 'stopped' }]);
  assert.deepEqual(f.rows().map((r) => [r.id, r.state]), [['a', 'stopped'], ['b', 'running']]);
  assert.deepEqual(f.changes.at(-1)!.map((c) => [c.id, c.from, c.to]), [['a', 'running', 'stopped']]);
  f.ctl({ rows: { b: { state: 'running' } }, cancel: 'refuse' });
  assert.deepEqual(await j.cancel('fake', B), { ok: false, error: 'already finished' });
  f.ctl({ rows: { b: { state: 'running' } }, cancel: 'exit' });
  assert.deepEqual(await j.cancel('fake', B), { ok: false, error: 'cancel boom' });
  assert.deepEqual(logged.slice(1), [{ source: 'fake', id: 'b', runnerId: B, ok: false, error: 'already finished' }, { source: 'fake', id: 'b', runnerId: B, ok: false, error: 'cancel boom' }]);
  assert.deepEqual(cancelled(f), ['a', 'b', 'b']);
});

test('cancel is refused for a job that already ended, and no run is invented', async () => {
  const f = cancelFixture();
  f.approve();
  const j = f.make({ ws: 'w1' });
  f.ctl({ rows: { a: { state: 'done' } } });
  await j.watch('fake', ['a']);
  const openBefore = runsOf('fake', 'w1').runs.filter((e) => e.endedAt === undefined).length; // earlier fixtures share the source name and the runs folder
  await assert.rejects(() => j.cancel('fake', runnerIdOf('w1', 'fake', 'a')), /already ended \(done\)/);
  assert.deepEqual(cancelled(f), []);
  assert.equal(runsOf('fake', 'w1').runs.filter((e) => e.endedAt === undefined).length, openBefore, 'no open run was invented for the cancel');
});

test('an env.set value with {id} is masked in the run log with the id filled in', async () => {
  const f = fixture({}, { set: { LEAKVAL: 'secret-token-{id}-now' } });
  const j = f.make({ ws: 'w1' });
  f.ctl({ mode: 'leak', rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  const runs = runsOf('fake', 'w1').runs;
  assert.ok(runs.length >= 1, 'the run was logged');
  const text = readFileSync(join(getRunnersConfig().paths.stateDir, 'fake', 'runs', `${runs[0].runId}.log`), 'utf8');
  assert.ok(!text.includes('secret-token-a-now'), 'the substituted value never reaches the log');
  assert.ok(text.includes('••••'), 'the leak is masked');
});

test('cancel output: one schema 1 object for the asked id with ok true or false, else a failure', () => {
  assert.deepEqual(parseCancel('{"schema":1,"id":"a","ok":true}', 'a'), { ok: true });
  assert.deepEqual(parseCancel('{"schema":1,"id":"a","ok":false}', 'a'), { ok: false, error: 'the runner source could not cancel the job' });
  assert.match(parseCancel('nope', 'a').error!, /not a JSON object/);
  assert.match(parseCancel('{"schema":2,"id":"a","ok":true}', 'a').error!, /schema 1/);
  assert.match(parseCancel('{"schema":1,"id":"b","ok":true}', 'a').error!, /another id/);
  assert.match(parseCancel('{"schema":1,"id":"a","ok":"yes"}', 'a').error!, /ok true or false/);
});

test('runner-check never runs the cancel command, it only prints its argv', async () => {
  const f = cancelFixture();
  f.ctl({ rows: { a: { state: 'running' } } });
  const rep = await runnerCheck(f.dir, ['a']);
  assert.ok(rep.ok, rep.text);
  assert.match(rep.text, /cancel \(not run\): \[.*"--cancel","a"\]/);
  assert.deepEqual(cancelled(f), []);
});

test('load() over the cap drops the oldest finished rows and never an unfinished one', () => {
  const f = fixture();
  const done = Array.from({ length: 205 }, (_, i) => ({ id: `d${i}`, source: 'fake', state: 'done' }));
  const open = [{ id: 'run1', source: 'fake', state: 'running', parent: 'p/1' }, { id: 'run2', source: 'fake', state: 'unknown', pending: true }];
  f.panels.setPanel({ panelId: 'jobs', kind: 'jobs', title: 'Jobs', data: { rows: [open[0], ...done, open[1]] } });
  const j = f.make();
  const ids = j.jobs().rows.map((r) => r.id);
  assert.equal(ids.length, 200);
  assert.ok(j.has('fake', 'run1') && j.has('fake', 'run2'), 'unfinished rows stay');
  assert.ok(!j.has('fake', 'd0') && !j.has('fake', 'd6') && j.has('fake', 'd7') && j.has('fake', 'd204'), 'the oldest finished rows go');
});

test('runnerId: 16 hex chars, the same for the same input, different per workspace, source and item; a check row has its own', () => {
  const id = runnerIdOf('ws1', 'fake', 'org/repo#1');
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(runnerIdOf('ws1', 'fake', 'org/repo#1'), id);
  assert.equal(new Set([id, runnerIdOf('ws2', 'fake', 'org/repo#1'), runnerIdOf('ws1', 'other', 'org/repo#1'), runnerIdOf('ws1', 'fake', 'org/repo#2')]).size, 4);
  assert.notEqual(runnerIdOf('ab', 'c', 'd'), runnerIdOf('a', 'bc', 'd'), 'parts are separated');
  const c1 = checkRunnerIdOf('ws1', 'fake', 'x', 'p/1', 'ci'), c2 = checkRunnerIdOf('ws1', 'fake', 'x', 'p/2', 'ci'), c3 = checkRunnerIdOf('ws1', 'fake', 'x', 'p/1', 'lint');
  assert.equal(new Set([c1, c2, c3, runnerIdOf('ws1', 'fake', 'x')]).size, 4);
});

test('rows carry the runnerId of their workspace, source and item, also after a poll; check rows their own', async () => {
  const f = fixture(), j = f.make({ ws: 'wsA' }), k = f.make({ ws: 'wsB' });
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  assert.equal(f.rows()[0].runnerId, runnerIdOf('wsA', 'fake', 'a'));
  assert.equal(k.jobs().rows.length, 0);
  j.enlistCheck('fake', 'a', 'p/1', 'ci');
  const check = j.jobs().rows.find((r) => r.check)!;
  assert.equal(check.runnerId, checkRunnerIdOf('wsA', 'fake', 'a', 'p/1', 'ci'));
  assert.deepEqual(j.jobs().rows.map((r) => r.runnerId).filter((x, i, l) => l.indexOf(x) === i).length, 2);
});

test('one process per item: args holds the id once, the runner is asked for that id only, a row of another id is dropped with a warning', async () => {
  const f = fixture(), j = f.make({ ws: 'w' });
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'done' } }, extra: [{ id: 'stranger', state: 'done' }] });
  await j.watch('fake', ['a', 'b']);
  assert.deepEqual(f.calls().map((c) => c.argv).sort(), [['a'], ['b']], 'one call per id, {id} once');
  assert.deepEqual(f.rows().map((r) => r.id).sort(), ['a', 'b']);
  const res = await import('../../src/runners/runner-process.ts').then((m) => m.runRunner(f.dir, j.check('fake').manifest, ['a'], 'fast'));
  assert.ok(res.warnings.some((w) => /"stranger" was not asked for and was dropped/.test(w)), res.warnings.join('|'));
  assert.equal(res.rows.size, 1);
});

test('batch: one process per sweep covers all due ids, {ids} becomes one argv entry per id, one output parses into one row per id', async () => {
  const f = fixture({ batch: true, batchPollS: 0.1, args: ['{ids}'] }), j = f.make({ ws: 'w' });
  f.ctl({ rows: { a: { state: 'running', step: 'train' }, b: { state: 'done' }, c: { state: 'waiting' } }, extra: [{ id: 'stranger', state: 'done' }] });
  await j.watch('fake', ['a', 'b', 'c']);
  assert.equal(f.calls().length, 1, 'one process for the whole sweep');
  assert.deepEqual(f.calls()[0].argv, ['a', 'b', 'c'], '{ids} expands to the id list');
  assert.deepEqual(f.rows().map((r) => [r.id, r.state]).sort(), [['a', 'running'], ['b', 'done'], ['c', 'waiting']], 'one row per id');
  assert.deepEqual(f.rows().map((r) => r.runnerId), ['a', 'b', 'c'].map((i) => runnerIdOf('w', 'fake', i)), 'each row keeps its own runnerId');
  const res = await import('../../src/runners/runner-process.ts').then((m) => m.runRunner(f.dir, j.check('fake').manifest, ['a'], 'fast'));
  assert.ok(res.warnings.some((w) => /"stranger" was not asked for and was dropped/.test(w)), res.warnings.join('|'));
  assert.equal(res.rows.size, 1);
});

test('batch: the sweep is paced by batchPollS, not pollS; the rows report the sweep period', async () => {
  let t = 1_000_000;
  const f = fixture({ batch: true, batchPollS: 2, pollS: 5, args: ['{ids}'] }, { now: () => t });
  const j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  assert.equal(f.calls().length, 1);
  assert.deepEqual(j.runners().map((r) => r.pollS), [2, 2], 'effectivePollS takes batchPollS');
  t += 1000; await j.tick(t);
  assert.equal(f.calls().length, 1, 'inside batchPollS no sweep runs');
  t += 1000; await j.tick(t); // 2 s after the first sweep
  assert.equal(f.calls().length, 2, 'the next sweep is due at batchPollS, not at pollS');
  assert.ok(f.calls().every((c) => JSON.stringify(c.argv) === '["a","b"]'), 'every sweep covers all ids');
});

test('batch: a failed sweep fails every due id with the same error and backs off on batchPollS', async () => {
  let t = 1_000_000;
  const f = fixture({ batch: true, batchPollS: 2, args: ['{ids}'] }, { now: () => t });
  const j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  assert.equal(f.calls().length, 1);
  f.ctl({ mode: 'badjson' });
  t += 2000; await j.tick(t); // due: the sweep fails
  assert.equal(f.calls().length, 2);
  const st = j.jobs().status;
  assert.equal(st.length, 1);
  assert.equal(st[0].ok, false);
  assert.equal(st[0].error, 'output is not a JSON object');
  assert.ok(f.rows().every((r) => r.state === 'running'), 'a failed sweep keeps the last rows');
  t += 2000; await j.tick(t); // due again (the 1x backoff of 2 s): fails again
  assert.equal(f.calls().length, 3);
  t += 2000; await j.tick(t); // inside the 2x backoff (4 s)
  assert.equal(f.calls().length, 3, 'the backoff of a failed sweep counts from batchPollS');
  t += 2000; await j.tick(t); // 4 s after the second failed sweep
  assert.equal(f.calls().length, 4);
});

test('batch: slow fields share one sweep with --fields and merge per id', async () => {
  const f = fixture({ batch: true, batchPollS: 0.1, args: ['{ids}'], slow_fields: { cost: '2s' } }), j = f.make();
  f.ctl({ rows: { a: { state: 'running', costUsd: 1 }, b: { state: 'running' } }, slow: { a: { costUsd: 9.5 }, b: { costUsd: 2 } } });
  await j.watch('fake', ['a', 'b']);
  assert.deepEqual(f.calls().map((c) => c.argv), [['a', 'b'], ['a', 'b', '--fields', 'cost']], 'one fast sweep and one slow sweep, each with all ids');
  assert.deepEqual(f.rows().map((r) => [r.id, r.costUsd]).sort(), [['a', 9.5], ['b', 2]], 'the slow values merge per id');
  assert.equal(f.rows()[0].state, 'running', 'the slow sweep never changes the state');
});

test('batch: a fresh bind while a round runs gets its own sweep, and the single-id mode still spawns one process per id', async () => {
  const f = fixture({ batch: true, batchPollS: 30, args: ['{ids}'] });
  const s = fixture(); // single-id
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' }, c: { state: 'running' } }, sleepMs: 300 });
  s.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  const j = f.make(), k = s.make();
  const slow = j.watch('fake', ['a']); // the sweep is held by the control file
  await new Promise((r) => setTimeout(r, 50));
  await j.watch('fake', ['b', 'c']); // a fresh bind while the round runs: its own sweep, not the round's end
  await slow;
  assert.deepEqual(f.calls().map((c) => c.argv).sort(), [['a'], ['b', 'c']], 'the fresh ids swept together in their own process');
  await k.watch('fake', ['a', 'b']);
  assert.deepEqual(s.calls().map((c) => c.argv).sort(), [['a'], ['b']], 'the single-id mode is untouched: one process per id');
});

test('polls go through the type queue: a full process cap paces the waiting entries by the tick, shared by the workspaces, and a removed row takes its entries along', async () => {
  const f = fixture({ queueTickS: 0.3 });
  const q = createRunnerQueue({ tickS: (_t, m) => m ?? 1, maxActive: () => 1 });
  const j = f.make({ ws: 'w1', queue: q }), k = f.make({ ws: 'w2', queue: q });
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' }, c: { state: 'running' } }, sleeps: { a: 400, b: 400, c: 400 } });
  await Promise.all([j.watch('fake', ['a', 'b']), k.watch('fake', ['c'])]);
  const at = f.calls().map((c) => c.t);
  assert.equal(at.length, 3);
  assert.ok(at[1] - at[0] >= 250 && at[2] - at[1] >= 250, `ticks apart: ${at.join(',')}`);
  assert.equal(q.size('fake'), 0);
  f.ctl({ rows: { a: { state: 'done' }, b: { state: 'done' } }, sleeps: { a: 800 } });
  const p = j.refresh();
  j.unwatch('b'); // its entry waits at the cap behind a's call, the row goes, the entry is dropped
  await p;
  assert.equal(q.waiting(runnerIdOf('w1', 'fake', 'b')), false);
});

test('jarvis runner-check takes exactly one id: none or two ends with exit code 2 and the usage', () => {
  const bin = new URL('../../bin/jarvis.mjs', import.meta.url).pathname;
  for (const args of [['runner-check', '/nowhere'], ['runner-check', '/nowhere', 'a', 'b'], ['runner-check']]) {
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /usage: jarvis runner-check <folder> <id>/);
  }
});

test('runnerCheck refuses two ids and none', async () => {
  const f = fixture();
  f.ctl({ rows: { a: { state: 'running' } } });
  for (const ids of [['a', 'b'], []]) {
    const r = await runnerCheck(f.dir, ids);
    assert.equal(r.ok, false);
    assert.match(r.text, /FAIL give exactly one id/);
  }
});

// ---- daemon runners ----
const DAEMON = `
import { readFileSync, appendFileSync, writeFileSync, renameSync } from 'node:fs';
const id = process.env.JARVIS_RUNNER_ID, sf = process.env.JARVIS_RUNNER_STATUS_FILE;
const log = (w) => appendFileSync(process.env.LOG, JSON.stringify({ w, pid: process.pid, id, schema: process.env.JARVIS_RUNNER_SCHEMA }) + '\\n');
const write = () => { let row = { state: 'running' }; try { row = JSON.parse(readFileSync(process.env.CTL, 'utf8')).rows?.[id] ?? row; } catch {} writeFileSync(sf + '.tmp', JSON.stringify({ schema: 1, rows: [{ id, ...row }] })); renameSync(sf + '.tmp', sf); };
process.on('SIGUSR1', () => { log('signal'); write(); });
log('start'); write();
setInterval(() => {}, 1e9);
`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('timed out waiting'); await sleep(20); } };
const BASE = getRunnersConfig();
// True when /proc/<pid>/cmdline is exactly argv; processes with exactly this cmdline, from /proc.
const cmdlineIs = (pid: number, argv: string[]) => { try { const p = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); if (p[p.length - 1] === '') p.pop(); return p.length === argv.length && p.every((x, i) => x === argv[i]); } catch { return false; } };
const procsWith = (argv: string[]) => readdirSync('/proc').filter((n) => /^\d+$/.test(n) && cmdlineIs(Number(n), argv)).map(Number);

// A daemon runner source `fake` (restart policy as given), a state dir under the fixture root, and a fake clock for the supervisor. Everything it starts is killed in done().
function daemonFixture(policy: 'kill_on_stop' | 'survive', cfg: { maxDaemons?: number; killGraceS?: number; shebang?: boolean } = {}) {
  let t = 1_000_000;
  // shebang: the command is the script itself, so /proc/<pid>/cmdline is `node <script> <id>`, not the argv Jarvis built.
  const f = fixture({ mode: 'daemon', restart_policy: policy, args: ['{id}'], pollS: 0.1, ...(cfg.shebang && { command: ['fake.mjs'] }) }, { now: () => t });
  writeFileSync(join(f.dir, 'fake.mjs'), cfg.shebang ? `#!/usr/bin/env node\n${DAEMON}` : DAEMON);
  if (cfg.shebang) chmodSync(join(f.dir, 'fake.mjs'), 0o755);
  f.approve();
  const stateDir = join(f.r, 'state');
  setRunnersConfig(resolveRunnersConfig(testRunnersConfig('/x', { paths: { sourcesDir: '/x', stateDir }, limits: { minPollS: 0.1, minSlowS: 0.1, minTimeoutS: 0.1, killGraceS: cfg.killGraceS ?? 1, ...(cfg.maxDaemons && { maxDaemons: cfg.maxDaemons }) }, defaults: { queueTickS: 0.01 }, log: { dispatch: false } }), [], tmpdir()));
  const ws = `w-${Math.random().toString(36).slice(2, 8)}`, pids = new Set<number>(), sups: ReturnType<typeof createJobs>[] = [];
  const supervisor = (queue = createRunnerQueue()) => { const j = f.make({ ws, queue }); sups.push(j); return j; };
  const pidFile = (id: string) => join(runnerDir(runnerIdOf(ws, 'fake', id)), 'pid');
  const pidOf = (id: string) => { const n = Number(readFileSync(pidFile(id), 'utf8')); pids.add(n); return n; };
  const argv = (id: string) => { const l = f.registry.use('fake') as RunnerLoaded; return buildArgv(l.folder, l.manifest, [id]); };
  const starts = () => f.calls().filter((c) => c.w === 'start').length;
  const done = async () => {
    for (const j of sups) await j.dispose().catch(() => {});
    for (const p of pids) { try { process.kill(-p, 'SIGKILL'); } catch {} }
    runningDaemons.clear(); setRunnersConfig(BASE);
  };
  const up = async (...ids: string[]) => { for (const i of ids) await until(() => existsSync(join(runnerDir(runnerIdOf(ws, 'fake', i)), 'status.json'))); };
  return { ...f, up, ws, supervisor, pidFile, pidOf, argv, starts, done, pids, at: () => t, setAt: (n: number) => { t = n; }, kill9: async (pid: number) => { process.kill(-pid, 'SIGKILL'); await until(() => !pidAlive(pid)); }, statusFile: (id: string) => join(runnerDir(runnerIdOf(ws, 'fake', id)), 'status.json') };
}
const dtest = (name: string, policy: 'kill_on_stop' | 'survive', fn: (d: ReturnType<typeof daemonFixture>) => Promise<void>, cfg?: Parameters<typeof daemonFixture>[1]) => test(name, async () => { const d = daemonFixture(policy, cfg); try { await fn(d); } finally { await d.done(); } });
after(() => { setRunnersConfig(BASE); });

dtest('daemon: starts detached, writes pid, gets its env, and its status file becomes the row', 'kill_on_stop', async (d) => {
  d.ctl({ rows: { a: { state: 'waiting', detail: 'from the daemon' } } });
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const pid = d.pidOf('a');
  assert.ok(pidAlive(pid));
  assert.ok(cmdlineIs(pid, d.argv('a')));
  await until(() => existsSync(d.statusFile('a')));
  d.setAt(d.at() + 200); await j.tick(d.at());
  const row = d.rows().find((r) => r.id === 'a')!;
  assert.equal(row.state, 'waiting'); assert.equal(row.detail, 'from the daemon');
  assert.equal(row.runnerId, runnerIdOf(d.ws, 'fake', 'a'));
  assert.deepEqual(d.calls().filter((c) => c.w === 'start').map((c) => [c.w, c.id, c.schema]), [['start', 'a', '1']]);
  assert.equal(readFileSync(join(runnerDir(row.runnerId!), 'stderr.log'), 'utf8'), '');
});

dtest('daemon: a signal goes through the queue and is sent at once, a drained queue costs no tick wait', 'kill_on_stop', async (d) => {
  let now = 0; const timers = new Map<number, { at: number; f: () => void }>(); let seq = 0;
  const q = createRunnerQueue({ tickS: () => 10, maxActive: () => 99, clock: { now: () => now, setTimeout: (f, ms) => { timers.set(++seq, { at: now + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } } });
  const j = d.supervisor(q);
  await j.watch('fake', ['a']); await d.up(...['a']); // the start takes the first turn at once
  await until(() => d.starts() === 1);
  d.setAt(d.at() + 200); await j.tick(d.at()); // the signal is enqueued and dispatched at once: the 10 s tick never comes into it
  await until(() => d.calls().some((c) => c.w === 'signal'));
  assert.equal(d.calls().filter((c) => c.w === 'signal').length, 1);
  assert.equal(timers.size, 0, 'nothing waits: the queue holds no timer');
});

dtest('daemon: no fresh write after a signal marks the row stale, a write clears it', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const pid = d.pidOf('a');
  await until(() => existsSync(d.statusFile('a')));
  process.kill(pid, 'SIGSTOP'); // cannot answer the signal
  d.setAt(d.at() + 200); await j.tick(d.at());
  await sleep(100);
  d.setAt(d.at() + 6000); await j.tick(d.at()); // beyond max(timeoutS 5 s, 3 x pollS)
  assert.match(d.rows().find((r) => r.id === 'a')!.stale ?? '', /no status update/);
  process.kill(pid, 'SIGCONT');
  await until(() => d.calls().some((c) => c.w === 'signal'));
  d.setAt(d.at() + 200); await j.tick(d.at());
  assert.equal(d.rows().find((r) => r.id === 'a')!.stale, undefined);
});

dtest('daemon: an exit restarts it with backoff 1x, 2x, 4x of pollS', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const p1 = d.pidOf('a');
  await d.kill9(p1);
  const T = d.at() + 50;
  d.setAt(T); await j.poll('fake');              // sees the exit
  assert.match(d.rows().find((r) => r.id === 'a')!.stale ?? '', /not running/);
  d.setAt(T + 99); await j.poll('fake'); await sleep(80);
  assert.equal(d.starts(), 1, 'not before 1x pollS');
  d.setAt(T + 100); await j.poll('fake');
  await until(() => d.starts() === 2);
  const p2 = d.pidOf('a'); assert.notEqual(p2, p1);
  await d.kill9(p2);
  const T2 = T + 150;
  d.setAt(T2); await j.poll('fake');
  d.setAt(T2 + 199); await j.poll('fake'); await sleep(80);
  assert.equal(d.starts(), 2, 'not before 2x pollS');
  d.setAt(T2 + 200); await j.poll('fake');
  await until(() => d.starts() === 3);
});

dtest('daemon: a terminal row stops it', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const pid = d.pidOf('a');
  d.ctl({ rows: { a: { state: 'done' } } });
  d.setAt(d.at() + 200); await j.tick(d.at()); // signal
  await until(() => d.calls().some((c) => c.w === 'signal'));
  d.setAt(d.at() + 200); await j.tick(d.at()); // reads done
  await until(() => !pidAlive(pid));
  await until(() => !existsSync(d.pidFile('a')));
  assert.equal(d.rows().find((r) => r.id === 'a')!.state, 'done');
});

dtest('daemon: changed files stop every daemon of that type, and clear_runners stops one', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a', 'b', 'c']); await d.up(...['a', 'b', 'c']);
  const [a, b, c] = ['a', 'b', 'c'].map((i) => d.pidOf(i));
  await until(() => [a, b, c].every(pidAlive));
  j.clear({ ids: ['c'] });
  await until(() => !pidAlive(c)); // killed whatever the policy
  writeFileSync(join(d.dir, 'fake.mjs'), DAEMON + '\n// edited\n');
  d.setAt(d.at() + 200); await j.tick(d.at());
  await until(() => !pidAlive(a) && !pidAlive(b));
  await until(() => !existsSync(d.pidFile('a')) && !existsSync(d.pidFile('b')));
  assert.match(d.rows().find((r) => r.id === 'a')!.stale ?? '', /changed/);
});

dtest('daemon kill_on_stop: stop() ends the group within the grace, start() runs a new process', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const p1 = d.pidOf('a');
  const t0 = Date.now();
  await j.stop();
  assert.ok(!pidAlive(p1) && Date.now() - t0 <= 2000, 'gone within grace + 1 s');
  assert.ok(!existsSync(d.pidFile('a')));
  const k = d.supervisor();
  await k.start();
  await until(() => existsSync(d.pidFile('a')));
  const p2 = d.pidOf('a');
  assert.notEqual(p2, p1); assert.ok(pidAlive(p2));
  assert.equal(procsWith(d.argv('a')).length, 1);
}, { killGraceS: 1 });

dtest('daemon survive: stop() leaves it running, a new supervisor re-attaches without a second process', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const p1 = d.pidOf('a');
  await j.stop();
  assert.ok(pidAlive(p1));
  const k = d.supervisor();
  await k.start();
  await sleep(150);
  assert.equal(d.pidOf('a'), p1);
  assert.equal(d.starts(), 1);
  assert.deepEqual(procsWith(d.argv('a')), [p1]);
  d.setAt(d.at() + 200); await k.tick(d.at()); // a re-attached daemon is signalled like a started one
  await until(() => d.calls().some((c) => c.w === 'signal'));
});

dtest('daemon survive: a dead pid file gives exactly one new start', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const p1 = d.pidOf('a');
  await j.stop();
  await d.kill9(p1); // the pid file stays
  assert.ok(existsSync(d.pidFile('a')));
  const k = d.supervisor();
  await k.start(); await k.start();
  await until(() => d.starts() === 2);
  await sleep(150);
  assert.equal(d.starts(), 2);
  const p2 = d.pidOf('a'); assert.notEqual(p2, p1);
  assert.deepEqual(procsWith(d.argv('a')), [p2]);
});

dtest('daemon survive: a live process with another cmdline is never adopted', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up(...['a']);
  const p1 = d.pidOf('a');
  await j.stop();
  await d.kill9(p1);
  const other = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); other.unref();
  d.pids.add(other.pid!);
  writeFileSync(d.pidFile('a'), String(other.pid));
  const k = d.supervisor();
  await k.start();
  await until(() => d.starts() === 2);
  assert.ok(pidAlive(other.pid!), 'the foreign process is left alone');
  const p2 = d.pidOf('a'); assert.notEqual(p2, other.pid);
  assert.ok(cmdlineIs(p2, d.argv('a')));
});

dtest('daemon: limits.maxDaemons caps the running daemons, the rest waits', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a', 'b']);
  await sleep(300);
  assert.equal(d.starts(), 1);
  assert.equal([d.pidFile('a'), d.pidFile('b')].filter(existsSync).length, 1);
}, { maxDaemons: 1 });

dtest('daemon: a log past maxLogBytes is cut to its newest half', 'kill_on_stop', async (d) => {
  const { capLog } = await import('../../src/runners/runner-daemon.ts');
  const f = join(d.r, 'x.log');
  writeFileSync(f, 'a'.repeat(100) + 'b'.repeat(100));
  capLog(f, 120);
  assert.equal(readFileSync(f, 'utf8'), 'b'.repeat(60));
});

dtest('daemon survive: stopType kills a daemon of the last server life that no supervisor entry knows, without the registry', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up('a');
  const p1 = d.pidOf('a');
  await j.stop();
  assert.ok(pidAlive(p1));
  writeFileSync(join(d.dir, 'fake.mjs'), DAEMON + '\n// edited\n'); // the hash pin now fails: the registry cannot give an argv
  const k = d.supervisor();
  await k.start();
  await until(() => !pidAlive(p1));
  await until(() => !existsSync(d.pidFile('a')));
});

dtest('daemon survive: a pid file whose start time differs is never killed or adopted', 'survive', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up('a');
  const p1 = d.pidOf('a');
  await j.stop();
  const rec = join(runnerDir(runnerIdOf(d.ws, 'fake', 'a')), 'proc.json');
  writeFileSync(rec, JSON.stringify({ ...JSON.parse(readFileSync(rec, 'utf8')), start: '1' })); // a reused pid
  const k = d.supervisor();
  await k.start();
  await until(() => d.starts() === 2);
  assert.ok(pidAlive(p1), 'the process with another start time is left alone');
  assert.notEqual(d.pidOf('a'), p1);
});

dtest('daemon: a daemon whose cmdline is not the argv (shebang script) is not restarted', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up('a');
  const p1 = d.pidOf('a');
  assert.ok(!cmdlineIs(p1, d.argv('a')), 'the kernel runs it as node <script>');
  for (let i = 0; i < 3; i++) { d.setAt(d.at() + 5000); await j.tick(d.at()); await sleep(100); }
  assert.equal(d.starts(), 1);
  assert.equal(d.pidOf('a'), p1);
  assert.ok(pidAlive(p1));
}, { shebang: true });

dtest('daemon: a dead daemon gets no signal; its restart goes through the queue', 'kill_on_stop', async (d) => {
  let now = 0; const timers = new Map<number, { at: number; f: () => void }>(); let seq = 0;
  const q = createRunnerQueue({ tickS: () => 10, maxActive: () => 99, clock: { now: () => now, setTimeout: (f, ms) => { timers.set(++seq, { at: now + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } } });
  const j = d.supervisor(q);
  await j.watch('fake', ['a']); await d.up('a');
  const p1 = d.pidOf('a');
  const sent: unknown[] = [], real = process.kill;
  process.kill = ((pid: number, sig?: string | number) => { if (sig === 'SIGUSR1') sent.push(pid); return real(pid, sig as any); }) as typeof process.kill;
  try {
    await d.kill9(p1);
    d.setAt(d.at() + 200); await j.tick(d.at()); // the tick sees the exit: no signal, a start is queued for after the backoff
    await sleep(100);
    assert.deepEqual(sent, [], 'no SIGUSR1 went to the dead pid');
    d.setAt(d.at() + 200); await j.tick(d.at()); // past the backoff: the start is enqueued and dispatched at once
    await until(() => d.starts() === 2, 4000);
  } finally { process.kill = real; }
});

dtest('daemon: a status file over limits.maxOutputBytes is refused unread', 'kill_on_stop', async (d) => {
  const max = getRunnersConfig().limits.maxOutputBytes, id = runnerIdOf(d.ws, 'fake', 'zz');
  mkdirSync(runnerDir(id), { recursive: true });
  const f = join(runnerDir(id), 'status.json');
  writeFileSync(f, 'x'.repeat(10));
  assert.equal(readStatus(id), 'x'.repeat(10));
  writeFileSync(f, 'x'.repeat(max + 1));
  assert.match((readStatus(id) as { error: string }).error, /^status file larger than /);
  assert.equal(readStatus(runnerIdOf(d.ws, 'fake', 'none')), undefined);
});

dtest('daemon: stderr.log is cut on every tick, not only at the start', 'kill_on_stop', async (d) => {
  const j = d.supervisor();
  await j.watch('fake', ['a']); await d.up('a');
  const log = join(runnerDir(runnerIdOf(d.ws, 'fake', 'a')), 'stderr.log'), max = getRunnersConfig().limits.maxLogBytes;
  appendFileSync(log, 'e'.repeat(max + 1000));
  d.setAt(d.at() + 200); await j.tick(d.at());
  assert.ok(statSync(log).size <= max, `log is ${statSync(log).size} bytes`);
});

test('oneshot: files that change between the request and its turn prevent the spawn', async () => {
  const f = fixture();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } }, sleeps: { a: 500 } });
  const q = createRunnerQueue({ tickS: () => 0.4, maxActive: () => 1 });
  const j = f.make({ queue: q });
  const w = j.watch('fake', ['a', 'b']);
  await until(() => f.calls().length === 1); // a took the first turn and holds the cap; b waits behind it
  writeFileSync(join(f.dir, 'fake.mjs'), SCRIPT + '\n// edited\n');
  await w;
  await sleep(100);
  assert.equal(f.calls().length, 1, 'the waiting request was not spawned');
});
