import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJobs, type JobsOpts, backoffMs, buildArgv, buildEnv, runProcess, parseOutput, parseCancel, jobSourceCheck, type Change, type Panel, type PanelStatus, type Row } from '../../src/jobs/jobs.ts';
import { createRegistry, validateManifest, hashFolder } from '../../src/jobs/job-sources.ts';
import { createPanels } from '../../src/panels/panels.ts';

process.env.JARVIS_JOBS_MIN_POLL_S = '0.1';
before(() => { process.env.ANTHROPIC_API_KEY = 'sk-secret'; process.env.OTHER_SECRET = 'x'; process.env.PASSME = 'yes'; });
after(() => { delete process.env.ANTHROPIC_API_KEY; delete process.env.OTHER_SECRET; delete process.env.PASSME; });

// A job source whose answers come from a control file outside its folder (so the hash stays put) and that logs every call.
const SCRIPT = `
import { readFileSync, appendFileSync } from 'node:fs';
const ctl = JSON.parse(readFileSync(process.env.CTL, 'utf8'));
const a = process.argv.slice(2), fi = a.indexOf('--fields'), slow = fi >= 0;
const ids = a.filter((x, i) => !x.startsWith('--') && !(slow && i === fi + 1));
appendFileSync(process.env.LOG, JSON.stringify({ t: Date.now(), pid: process.pid, argv: a, env: Object.keys(process.env), cwd: process.cwd() }) + '\\n');
if (ctl.sleepMs) await new Promise((r) => setTimeout(r, ctl.sleepMs));
if (ctl.mode === 'badjson') { console.log('nope'); process.exit(0); }
if (ctl.mode === 'exit') { console.error('first\\nboom last line'); process.exit(3); }
if (ctl.mode === 'hang') { await new Promise(() => setInterval(() => {}, 1000)); }
if (ctl.mode === 'schema2') { console.log(JSON.stringify({ schema: 2, rows: [] })); process.exit(0); }
if (ctl.mode === 'toperror') { console.log(JSON.stringify({ schema: 1, error: 'login expired', errorKind: 'auth', rows: [] })); process.exit(0); }
const src = (slow ? ctl.slow : ctl.rows) ?? {};
const rows = ids.filter((id) => src[id]).map((id) => ({ id, ...src[id] }));
console.log(JSON.stringify({ schema: 1, rows: [...rows, ...(ctl.extra ?? [])] }));
`;

type Ctl = { mode?: string; sleepMs?: number; rows?: Record<string, object>; slow?: Record<string, object>; extra?: object[]; cancel?: string };
function fixture(manifest: object = {}, o: { allowed?: string[]; now?: () => number } = {}) {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-jobs-')));
  const ctlFile = join(r, 'ctl.json'), logFile = join(r, 'log.jsonl');
  const ctl = (c: Ctl) => writeFileSync(ctlFile, JSON.stringify(c));
  ctl({});
  const dir = join(r, 'jobsrc', 'fake');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ schema: 1, name: 'fake', description: 'fake', command: [process.execPath, 'fake.mjs'], pollS: 0.1, timeoutS: 5, env: { pass: ['PASSME'], set: { CTL: ctlFile, LOG: logFile } }, ...manifest }));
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

test('a bad poll fails: bad JSON, non-zero exit with the last stderr line, schema 2, job source error', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  assert.equal(f.rows()[0].state, 'running');
  for (const [mode, re] of [['badjson', /not a JSON object/], ['exit', /^boom last line$/], ['schema2', /job source speaks schema 2, Jarvis knows 1/], ['toperror', /login expired/]] as const) {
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
  const m = validateManifest({ schema: 1, name: 'fake', description: 'd', command: ['x'] }).manifest;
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

test('{ids} makes one call; {id} one call per id, at most 4 at once', async () => {
  const one = fixture(), j1 = one.make();
  one.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' }, c: { state: 'done' } } });
  await j1.watch('fake', ['a', 'b', 'c']);
  assert.equal(one.calls().length, 1);
  assert.deepEqual(one.calls()[0].argv, ['a', 'b', 'c']);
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

test('env holds only the base set plus pass, set and JARVIS_STATUS_SCHEMA', async () => {
  const f = fixture({ env: { pass: ['PASSME'], set: { CTL: 'x', LOG: 'y', RUN_URL: 'https://d/{id}' } } });
  const env = buildEnv(validateManifest({ schema: 1, name: 'fake', description: 'd', command: ['x'], args: ['{id}'], env: { pass: ['PASSME'], set: { RUN_URL: 'https://d/{id}' } } }).manifest, 'r1');
  assert.equal(env.RUN_URL, 'https://d/r1');
  assert.equal(env.JARVIS_STATUS_SCHEMA, '1');
  assert.equal(env.PASSME, 'yes');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  void f;
  const g = fixture(), j = g.make();
  g.ctl({ rows: { a: { state: 'running' } } });
  await j.watch('fake', ['a']);
  const seen = g.calls()[0].env as string[];
  assert.ok(seen.includes('PASSME') && seen.includes('JARVIS_STATUS_SCHEMA') && seen.includes('CTL') && seen.includes('PATH'));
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
  assert.equal(f.panelCalls.length, n + 1);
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
  assert.throws(() => j.enlist('fake', ['A1']), /id not accepted by job source fake: "A1"/);
  assert.throws(() => j.enlist('fake', []), /no ids given/);
  assert.throws(() => j.check('nope'), /nope/);
  const off = fixture({}, { allowed: ['other'] }).make();
  assert.throws(() => off.check('fake'), /job source fake is not enabled for this workspace/);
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

test('a changed job source is stopped by the hash check before the run; one notice', async () => {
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
  await assert.rejects(() => k.watch('nope', ['a']), /unknown job source/);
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

test('clear with keepCurrent keeps queued, running and waiting', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { q: { state: 'queued' }, r: { state: 'running' }, w: { state: 'waiting' }, d: { state: 'done' }, x: { state: 'failed' }, s: { state: 'stopped' } } });
  await j.watch('fake', ['q', 'r', 'w', 'd', 'x', 's']);
  j.clear({ keepCurrent: true });
  assert.deepEqual(f.rows().map((r) => r.id).sort(), ['q', 'r', 'w']);
});

test('JARVIS_JOBS=0 spawns nothing', async () => {
  const f = fixture();
  process.env.JARVIS_JOBS = '0';
  try {
    const j = f.make();
    assert.equal(f.handlers.size, 0);
    await assert.rejects(() => j.watch('fake', ['a']), /turned off/);
    await j.tick(Date.now() + 1); await j.refresh();
    j.start(); j.stop();
    assert.equal(f.calls().length, 0);
    assert.equal(f.panelCalls.length, 0);
  } finally { delete process.env.JARVIS_JOBS; }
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

test('a job source without the field gives no value and no asOf', async () => {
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

test('job-source-check validates, runs fast and slow, and reports rows, warnings and the hash', async () => {
  const f = fixture({ slow_fields: { cost: '1s' } });
  f.ctl({ rows: { a: { state: 'running', junk: 1 } }, slow: { a: { costUsd: 2 } }, extra: [{ id: 'stray', state: 'done' }] });
  const rep = await jobSourceCheck(f.dir, ['a']);
  assert.ok(rep.ok, rep.text);
  assert.match(rep.text, new RegExp(hashFolder(f.dir).sha256));
  assert.match(rep.text, /"costUsd":2/);
  assert.match(rep.text, /unknown field "junk"/);
  assert.match(rep.text, /not asked for/);
  assert.match(rep.text, /slow run: ok \(--fields cost\)/);
  f.ctl({ mode: 'exit' });
  const bad = await jobSourceCheck(f.dir, ['a']);
  assert.equal(bad.ok, false);
  assert.match(bad.text, /boom last line/);
  assert.equal((await jobSourceCheck(f.dir, ['-x'])).ok, false);
  assert.equal((await jobSourceCheck(join(f.r, 'nothing'), ['a'])).ok, false);
});

test('no LLM or agent: the module imports no SDK, agents or claude', () => {
  const src = readFileSync(new URL('../../src/jobs/jobs.ts', import.meta.url), 'utf8') + readFileSync(new URL('../../src/jobs/job-sources.ts', import.meta.url), 'utf8');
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

test('a job source that throws in a poll gives a failed status, not an unhandled rejection', async () => {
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

test('an id that names a file of the job source folder stays an id in argv', () => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-argv-')));
  writeFileSync(join(r, 'x.py'), '');
  const m = validateManifest({ schema: 1, name: 'p', description: 'd', command: ['node', 'x.py'], args: ['x.py', '{ids}'] }).manifest;
  assert.deepEqual(buildArgv(r, m, ['x.py']), ['node', join(r, 'x.py'), join(r, 'x.py'), 'x.py']);
  const one = validateManifest({ schema: 1, name: 'p', description: 'd', command: ['node'], args: ['--run={id}'] }).manifest;
  assert.deepEqual(buildArgv(r, one, ['x.py']), ['node', '--run=x.py']);
});

test('watch labels survive a restart and are dropped by unwatch and clear', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'done' } } });
  await j.watch('fake', ['a', 'b'], { a: 'Alpha', b: 'Beta' });
  const j2 = f.make(); // restart
  f.ctl({ rows: { a: { state: 'running', label: 'from job source' }, b: { state: 'running', label: 'from job source' } } });
  await j2.tick(Date.now() + 1);
  assert.equal(f.rows().find((r) => r.id === 'a')!.label, 'Alpha');
  j2.unwatch('a', 'fake');
  j2.clear({ ids: ['b'] });
  await j2.watch('fake', ['a', 'b']);
  assert.deepEqual(f.rows().map((r) => r.label), ['from job source', 'from job source']);
});

test('watch during a poll triggers one more poll right after it', async () => {
  const f = fixture({ pollS: 60 }), j = f.make();
  f.ctl({ sleepMs: 300, rows: { a: { state: 'running' }, b: { state: 'running' } } });
  const first = j.watch('fake', ['a']);
  await new Promise((r) => setTimeout(r, 100));
  await j.watch('fake', ['b']);
  await first;
  assert.equal(f.rows().find((r) => r.id === 'b')?.state, 'running');
  assert.deepEqual(f.calls().at(-1)!.argv, ['a', 'b']);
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
  assert.equal(f.calls().length, n, 'a job source with only finished rows is not run');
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
  const m = validateManifest({ schema: 1, name: 'fake', description: 'd', command: ['x'], slow_fields: { cost: '15m' } }).manifest;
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

test('fields reach the row and the panel, and job-source-check prints them', async () => {
  const f = fixture(), j = f.make();
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 2, tag: 'v1' } } } });
  await j.watch('fake', ['a']);
  assert.deepEqual(f.rows()[0].fields, { ready: 2, tag: 'v1' });
  f.ctl({ rows: { a: { state: 'running' } } });
  await j.refresh();
  assert.equal(f.rows()[0].fields, undefined, 'a poll without fields clears them');
  const rep = await jobSourceCheck(f.dir, ['a']);
  assert.ok(rep.ok);
  f.ctl({ rows: { a: { state: 'running', fields: { ready: 5 } } } });
  assert.match((await jobSourceCheck(f.dir, ['a'])).text, /"fields":\{"ready":5\}/);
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
  assert.deepEqual(f.changes, [], 'no [jobs] change for a check row, even with always()');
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
  assert.throws(() => j.enlistCheck('nope', 'a', 'p/4', 'k'), /not (approved|enabled)|unknown|no job source/i);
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
  assert.equal(asked().at(-1), 'aw', 'both again once the check is due');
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
  assert.deepEqual(slowAsked(), ['c', 'cw'], 'the slow run asks for the check row too');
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
test('job-source-check prints the format line and the older-version warning; an installed older source keeps running and shows a panel note, no arbiter notice', async () => {
  const f = fixture();
  f.ctl({ rows: { a: { state: 'running' } } });
  const rep = await jobSourceCheck(f.dir, ['a']);
  assert.match(rep.text, /\nformat version 1 \(current 1\)\n/);
  assert.doesNotMatch(rep.text, /Changes since/);
  await withFormatsAsync(TABLE2, async () => {
    const r2 = await jobSourceCheck(f.dir, ['a']);
    assert.ok(r2.ok, r2.text);
    assert.match(r2.text, /format version 1 \(current 2\)/);
    assert.match(r2.text, /warnings\n {2}manifest: job source manifest is version 1, Jarvis writes 2\. Changes since:/);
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

test('cancel is refused, and nothing runs, for a source without cancel, a changed, unapproved, unknown or disabled source and a bad id', async () => {
  const plain = fixture(), jp = plain.make();
  await assert.rejects(() => jp.cancel('fake', 'a'), /job source fake cannot cancel jobs/);
  assert.deepEqual(plain.calls(), []);
  const f = cancelFixture(), j = f.make(); // cancel.mjs was added after the approval
  await assert.rejects(() => j.cancel('fake', 'a'), /files changed, approve again/);
  f.approve();
  await assert.rejects(() => j.cancel('fake', 'A1'), /id not accepted by job source fake: "A1"/);
  await assert.rejects(() => j.cancel('fake', '-x'), /id not accepted/);
  await assert.rejects(() => j.cancel('nope', 'a'), /unknown job source "nope"/);
  mkdirSync(join(f.r, 'jobsrc', 'other'));
  writeFileSync(join(f.r, 'jobsrc', 'other', 'manifest.json'), JSON.stringify({ schema: 1, name: 'other', description: 'o', command: ['node', 'x.mjs'], cancel: { args: ['{id}'] } }));
  await assert.rejects(() => j.cancel('other', 'a'), /job source other is not approved/);
  const off = cancelFixture({ allowed: ['other'] });
  off.approve();
  await assert.rejects(() => off.make().cancel('fake', 'a'), /not enabled for this workspace/);
  assert.deepEqual([cancelled(f), cancelled(off), f.calls()], [[], [], []], 'no cancel and no poll ran');
});

test('cancel runs once with the id, reports to onCancel, and the poll right after shows stopped; polls never cancel', async () => {
  const f = cancelFixture();
  f.approve();
  const logged: unknown[] = [], j = f.make({ onCancel: (c) => logged.push(c) });
  f.ctl({ rows: { a: { state: 'running' }, b: { state: 'running' } } });
  await j.watch('fake', ['a', 'b']);
  await j.refresh(); await j.refresh();
  assert.deepEqual(cancelled(f), [], 'polls never run the cancel command');
  assert.deepEqual(await j.cancel('fake', 'a'), { ok: true, state: 'stopped' });
  assert.deepEqual(cancelled(f), ['a']);
  assert.deepEqual(logged, [{ source: 'fake', id: 'a', ok: true, state: 'stopped' }]);
  assert.deepEqual(f.rows().map((r) => [r.id, r.state]), [['a', 'stopped'], ['b', 'running']]);
  assert.deepEqual(f.changes.at(-1)!.map((c) => [c.id, c.from, c.to]), [['a', 'running', 'stopped']]);
  f.ctl({ rows: { b: { state: 'running' } }, cancel: 'refuse' });
  assert.deepEqual(await j.cancel('fake', 'b'), { ok: false, error: 'already finished' });
  f.ctl({ rows: { b: { state: 'running' } }, cancel: 'exit' });
  assert.deepEqual(await j.cancel('fake', 'b'), { ok: false, error: 'cancel boom' });
  assert.deepEqual(logged.slice(1), [{ source: 'fake', id: 'b', ok: false, error: 'already finished' }, { source: 'fake', id: 'b', ok: false, error: 'cancel boom' }]);
  assert.deepEqual(cancelled(f), ['a', 'b', 'b']);
});

test('cancel output: one schema 1 object for the asked id with ok true or false, else a failure', () => {
  assert.deepEqual(parseCancel('{"schema":1,"id":"a","ok":true}', 'a'), { ok: true });
  assert.deepEqual(parseCancel('{"schema":1,"id":"a","ok":false}', 'a'), { ok: false, error: 'the job source could not cancel the job' });
  assert.match(parseCancel('nope', 'a').error!, /not a JSON object/);
  assert.match(parseCancel('{"schema":2,"id":"a","ok":true}', 'a').error!, /schema 1/);
  assert.match(parseCancel('{"schema":1,"id":"b","ok":true}', 'a').error!, /another id/);
  assert.match(parseCancel('{"schema":1,"id":"a","ok":"yes"}', 'a').error!, /ok true or false/);
});

test('job-source-check never runs the cancel command, it only prints its argv', async () => {
  const f = cancelFixture();
  f.ctl({ rows: { a: { state: 'running' } } });
  const rep = await jobSourceCheck(f.dir, ['a']);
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
