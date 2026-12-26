import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, renameSync, readFileSync, existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runnerSourceDetails, runnerSourceScreenshot } from '../../src/runners/runner-source-admin.ts';
import { hashFolder, validateManifest, checkLocations, loadRunnerSource, createRegistry, idOk, limits, type Locations } from '../../src/runners/runner-sources.ts';

import { resolveRunnersConfig, setRunnersConfig } from '../../src/runners/runners-config.ts';
// The default limits of a real install (the shared test config lowers them): this file checks the clamps.
const REAL = { version: 1, enabled: true, paths: { sourcesDir: '/x' }, limits: { maxProcesses: 4 } };
setRunnersConfig(resolveRunnersConfig(REAL, [], tmpdir()));

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-jobsrc-')));
const manifest = (o: object = {}) => ({ schema: 1, name: 'demo', description: 'd', mode: 'oneshot', command: ['node', 's.mjs'], ...o });
function folder(root: string, name = 'demo', m: object = {}, script = 'console.log(1)') {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...manifest(), name, ...m }));
  writeFileSync(join(d, 's.mjs'), script);
  return d;
}
const fail = (f: () => unknown, re: RegExp) => assert.throws(f, re);

test('hash is stable and changes on any byte, rename or new file', () => {
  const d = folder(tmp());
  const h = hashFolder(d).sha256;
  assert.equal(hashFolder(d).sha256, h);
  writeFileSync(join(d, 's.mjs'), 'console.log(2)');
  const h2 = hashFolder(d).sha256;
  assert.notEqual(h2, h);
  writeFileSync(join(d, 'extra.txt'), '');
  const h3 = hashFolder(d).sha256;
  assert.notEqual(h3, h2);
  renameSync(join(d, 'extra.txt'), join(d, 'renamed.txt'));
  assert.notEqual(hashFolder(d).sha256, h3);
});

test('__pycache__ folders and .pyc files are invisible to the hash and the file list', () => {
  const d = folder(tmp());
  const h = hashFolder(d);
  writeFileSync(join(d, 'stray.pyc'), 'bytecode');
  mkdirSync(join(d, '__pycache__'));
  writeFileSync(join(d, '__pycache__', 's.cpython-312.pyc'), 'bytecode');
  assert.deepEqual(hashFolder(d), h);
});

test('a command or args entry that resolves to a .pyc file is refused', () => {
  const r = tmp();
  const c = folder(r, 'cmdpyc', { command: ['python', 'x.pyc'] });
  writeFileSync(join(c, 'x.pyc'), 'bytecode');
  fail(() => loadRunnerSource(c), /never covers/);
  const c2 = folder(r, 'cmdcache', { command: ['python', '__pycache__/x.pyc'] });
  mkdirSync(join(c2, '__pycache__'));
  writeFileSync(join(c2, '__pycache__', 'x.pyc'), 'bytecode');
  fail(() => loadRunnerSource(c2), /never covers/);
  const c3 = folder(r, 'argspyc', { command: ['python'], args: ['y.pyc', '{id}'] });
  writeFileSync(join(c3, 'y.pyc'), 'bytecode');
  fail(() => loadRunnerSource(c3), /never covers/);
});

test('symlinks, banned folders, more than 50 files and more than 1 MB are refused', () => {
  const r = tmp(), d = folder(r);
  symlinkSync('/etc/hostname', join(d, 'link'));
  fail(() => hashFolder(d), /symlink/);
  const e = folder(r, 'e');
  mkdirSync(join(e, '.venv'));
  fail(() => hashFolder(e), /\.venv/);
  const n = folder(r, 'n');
  mkdirSync(join(n, 'node_modules'));
  fail(() => hashFolder(n), /node_modules/);
  const many = folder(r, 'many');
  for (let i = 0; i < 48; i++) writeFileSync(join(many, `f${i}`), '');
  assert.ok(hashFolder(many).sha256);
  writeFileSync(join(many, 'one-more'), '');
  fail(() => hashFolder(many), /50 files/);
  const big = folder(r, 'big');
  writeFileSync(join(big, 'blob'), Buffer.alloc(1024 * 1024 + 1));
  fail(() => hashFolder(big), /1 MB/);
  symlinkSync(folder(r, 'target'), join(r, 'linked'));
  fail(() => hashFolder(join(r, 'linked')), /symlink/);
});

test('manifest validation', () => {
  const v = (o: object) => validateManifest({ ...manifest(), ...o }, undefined);
  assert.equal(v({}).manifest.mode, 'oneshot');
  assert.deepEqual(v({}).manifest.args, ['{id}']);
  assert.equal(v({ args: ['--run={id}'] }).manifest.args[0], '--run={id}');
  fail(() => v({ name: 'Bad Name' }), /name/);
  fail(() => validateManifest(manifest(), 'other'), /folder name|folder is called/);
  fail(() => v({ args: [] }), /holds \{id\} 0 times/);
  fail(() => v({ args: ['{id}', '--x={id}'] }), /holds \{id\} 2 times/);
  fail(() => v({ args: ['{id}', '{ids}'] }), /\{ids\}/);
  fail(() => v({ kind: 'checklist' }), /"kind" is not a known setting/);
  fail(() => v({ mode: undefined }), /mode .* is missing/);
  fail(() => v({ schema: 2 }), /version 2, this Jarvis knows up to 1/);
  fail(() => v({ command: ['claude', '-p'] }), /claude/);
  fail(() => v({ command: ['/usr/bin/claude-code'] }), /claude/);
  fail(() => v({ command: ['uv', 'run', 'claude'] }), /claude/);
  fail(() => v({ notify: 'loud' }), /notify/);
  fail(() => v({ env: { pass: ['ANTHROPIC_API_KEY'] } }), /ANTHROPIC_API_KEY/);
  fail(() => v({ slow_fields: { id: '30m' } }), /slow_fields/);
  fail(() => v({ bogus: 1 }), /"bogus" is not a known setting/);
  const m = v({}).manifest;
  assert.deepEqual([m.pollS, m.timeoutS, m.maxIds, m.notify, m.cwd], [60, 60, 50, 'any', null]);
  assert.equal(v({ pollS: 1 }).manifest.pollS, 15);
  assert.equal(v({ pollS: 99999 }).manifest.pollS, 3600);
  assert.equal(v({ timeoutS: 1 }).manifest.timeoutS, 5);
});

test('batch: {ids} exactly once as a whole args entry, oneshot only, plain-word refusals, batchPollS clamps like pollS', () => {
  const v = (o: object) => validateManifest({ ...manifest(), ...o }, undefined);
  const b = v({ batch: true, args: ['{ids}'] }).manifest;
  assert.deepEqual([b.batch, b.args, b.batchPollS], [true, ['{ids}'], 60], 'args left out defaults to the {ids} entry, batchPollS falls back to pollS');
  assert.equal(v({ batch: true, args: ['{ids}'], batchPollS: 1 }).manifest.batchPollS, 15, 'batchPollS clamps to the real limits like pollS');
  assert.equal(v({ batch: true, args: ['{ids}'], pollS: 30, batchPollS: 99999 }).manifest.batchPollS, 3600);
  assert.equal(v({ batch: true, args: ['{ids}'], pollS: 30 }).manifest.batchPollS, 30, 'no batchPollS: the manifest pollS paces the sweep');
  assert.equal(v({}).manifest.batch, false);
  assert.deepEqual(v({ batch: true }).manifest.args, ['{ids}'], 'args left out defaults to the {ids} entry');
  fail(() => v({ batch: true, args: [] }), /args \(arguments\) holds no \{ids\}/);
  fail(() => v({ batch: true, args: ['{ids}', '{ids}'] }), /holds \{ids\} 2 times/);
  fail(() => v({ batch: true, args: ['{ids}', '{id}'] }), /outside the whole \{ids\} entry/);
  fail(() => v({ batch: true, args: ['--many={ids}'] }), /holds no \{ids\}/); // --many={ids} is not the whole entry
  fail(() => v({ batch: true, mode: 'daemon', args: ['{ids}'] }), /batch \(batch mode\) is true, but mode is "daemon"/);
  fail(() => v({ batch: true, args: ['{ids}'], env: { set: { PREFIX: 'run-{id}' } } }), /uses \{id\} in PREFIX/);
  fail(() => v({ batchPollS: 30 }), /batchPollS \(batch sweep tick\) is set, but batch is false/);
  fail(() => v({ batch: 'yes' }), /batch .* is "yes"/);
  fail(() => v({ batch: true, args: ['{ids}'], cancel: { args: ['--cancel', '{id}'] }, command: ['node', '{ids}'] }), /command .* holds \{id\} or \{ids\}/);
  const c = v({ batch: true, args: ['{ids}'], cancel: { args: ['--cancel', '{id}'] } }).manifest; // cancel still serves one item
  assert.deepEqual(c.cancel?.args, ['--cancel', '{id}']);
});

test('slow_fields are clamped to 15..60 minutes, default 30m, cost means costUsd', () => {
  try {
    const s = validateManifest(manifest({ slow_fields: { cost: '1m', step: '3h', label: null, detail: true, link: '20m' } })).manifest.slow;
    const by = Object.fromEntries(s.map((x) => [x.key, x.everyS]));
    assert.deepEqual(by, { cost: 900, step: 3600, label: 1800, detail: 1800, link: 1200 });
    assert.equal(s.find((x) => x.key === 'cost')!.field, 'costUsd');
    assert.equal(validateManifest(manifest()).manifest.slow.length, 0);
    fail(() => validateManifest(manifest({ slow_fields: { cost: 'soon' } })), /slow_fields/);
    setRunnersConfig(resolveRunnersConfig({ ...REAL, limits: { maxProcesses: 4, minSlowS: 30 } }, [], tmpdir()));
    assert.equal(limits().minSlowS, 30);
    assert.equal(validateManifest(manifest({ slow_fields: { cost: '1m' } })).manifest.slow[0].everyS, 60);
    assert.equal(validateManifest(manifest({ slow_fields: { cost: '10s' } })).manifest.slow[0].everyS, 30);
  } finally { setRunnersConfig(resolveRunnersConfig(REAL, [], tmpdir())); }
});

test('idPattern can only narrow the default', () => {
  const m = (p: string) => validateManifest(manifest({ idPattern: p })).manifest;
  const wide = m('.*');
  for (const bad of ['-x', 'a b', '', 'a\tb', 'a\nb', ' a', 'a'.repeat(201)]) assert.equal(idOk(wide, bad), false, JSON.stringify(bad));
  assert.equal(idOk(wide, 'run-1'), true);
  const narrow = m('^[0-9]+$');
  assert.equal(idOk(narrow, '123'), true);
  assert.equal(idOk(narrow, 'abc'), false);
  fail(() => m('('), /regular expression/);
  assert.equal(idOk(wide, 5), false);
});

const locs = (r: string): Locations => ({ data: join(r, 'data'), notes: [join(r, 'notes')], projects: [join(r, 'proj')] });
function setupLocs() {
  const r = tmp();
  for (const d of ['data/worktrees/ws', 'notes/sub', 'proj/sub', 'ok']) mkdirSync(join(r, d), { recursive: true });
  return r;
}

test('location rules after realpath, also through a symlinked parent', () => {
  const r = setupLocs(), loc = locs(r);
  const mf = (o: object = {}) => validateManifest(manifest(o)).manifest;
  assert.deepEqual(checkLocations(folder(join(r, 'ok')), mf(), loc), []);
  fail(() => checkLocations(folder(join(r, 'notes', 'sub')), mf(), loc), /notes folder/);
  fail(() => checkLocations(folder(join(r, 'proj', 'sub')), mf(), loc), /project folder/);
  fail(() => checkLocations(folder(join(r, 'data', 'worktrees', 'ws')), mf(), loc), /worktree/);
  symlinkSync(join(r, 'notes', 'sub'), join(r, 'ok', 'via'));
  fail(() => checkLocations(join(r, 'ok', 'via', 'demo'), mf(), loc), /notes folder/);
  const d = folder(join(r, 'ok'), 'cw');
  fail(() => checkLocations(d, mf({ cwd: join(r, 'notes') }), loc), /cwd/);
  fail(() => checkLocations(d, mf({ cwd: join(r, 'data', 'worktrees', 'ws') }), loc), /cwd/);
  fail(() => checkLocations(d, mf({ cwd: join(r, 'data') }), loc), /cwd/);
  fail(() => checkLocations(d, mf({ cwd: join(r, 'ok', 'via') }), loc), /cwd/);
  const w = checkLocations(d, mf({ cwd: join(r, 'proj', 'sub') }), loc);
  assert.equal(w.length, 1);
  assert.match(w[0], /agents may edit/);
  fail(() => checkLocations(d, mf({ command: [join(r, 'notes', 'sub', 'x.sh')] }), loc), /command/);
  fail(() => checkLocations(d, mf({ command: ['../x.sh'] }), loc), /leaves the runner source folder/);
});

test('args entries follow the same location rules as command', () => {
  const r = setupLocs(), loc = locs(r), d = folder(join(r, 'ok'), 'ar');
  const mf = (args: string[]) => validateManifest(manifest({ args })).manifest;
  fail(() => checkLocations(d, mf([join(r, 'notes', 'sub', 'x.py'), '{id}']), loc), /args .* has the entry/);
  fail(() => checkLocations(d, mf([join(r, 'proj', 'sub', 'x.py'), '{id}']), loc), /args .* has the entry/);
  fail(() => checkLocations(d, mf(['../../notes/x.py', '{id}']), loc), /args .* has the entry "\.\.\/\.\.\/notes\/x\.py", which leaves/);
  assert.deepEqual(checkLocations(d, mf(['--flag', 'sub/x.py', '{id}']), loc), []);
});

test('an --opt=/abs/path arg follows the location rules for its path', () => {
  const r = setupLocs(), loc = locs(r), d = folder(join(r, 'ok'), 'eq');
  const mf = (args: string[]) => validateManifest(manifest({ args })).manifest;
  fail(() => checkLocations(d, mf([`--script=${join(r, 'notes', 'sub', 'x.py')}`, '{id}']), loc), /args .* has the entry/);
  assert.deepEqual(checkLocations(d, mf(['--mode=fast', `--out=${join(r, 'ok', 'o')}`, '{id}']), loc), []);
});

test('env.set absolute paths follow the location rules', () => {
  const r = setupLocs(), loc = locs(r), d = folder(join(r, 'ok'), 'es');
  const mf = (set: Record<string, string>) => validateManifest(manifest({ env: { set } })).manifest;
  fail(() => checkLocations(d, mf({ ZENML_PYTHON: join(r, 'proj', 'sub', '.venv', 'bin', 'python') }), loc), /env\.set .* holds ZENML_PYTHON = .*compute the path inside the script/);
  fail(() => checkLocations(d, mf({ X: join(r, 'proj', 'sub', 'run-{id}') }), loc), /env\.set .* holds X = /);
  fail(() => checkLocations(d, mf({ X: join(r, 'data', 'worktrees', 'ws', 'p') }), loc), /env\.set .* holds X = /);
  fail(() => checkLocations(d, mf({ X: join(r, 'notes', 'sub', 'p') }), loc), /env\.set .* holds X = /);
  assert.deepEqual(checkLocations(d, mf({ A: join(r, 'ok', 'python'), B: 'https://example.com/x', C: 'fast', D: '~/proj/x', E: join(r, 'ok', 'run-{id}') }), loc), []);
});

test('env.set refuses PATH, interpreter and loader variables', () => {
  for (const k of ['PATH', 'PYTHONPATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_PATH', 'PYTHONHOME', 'PERL5LIB', 'RUBYLIB', 'BASH_ENV', 'LD_AUDIT', 'LD_ANYTHING', 'DYLD_INSERT_LIBRARIES']) fail(() => validateManifest(manifest({ env: { set: { [k]: 'x' } } })), new RegExp(`names ${k}`));
  validateManifest(manifest({ env: { set: { MY_PATH: 'x' } } }));
});

test('a refused draft leaves an already staged copy in place', () => {
  const r = tmp(), reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  const d = folder(r, 'demo');
  const l = reg.stage(d);
  assert.throws(() => reg.stage(d, () => { throw new Error('nope'); }), /nope/);
  assert.ok(existsSync(l.stagingDir));
});

function reg(r: string, onStep?: (s: string) => void) {
  return createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r), onStep: onStep as never });
}

test('registry: stage, approve installs the copy, change stops it, stale hash fails', () => {
  const r = setupLocs(), g = reg(r);
  const draft = folder(join(r, 'ok'));
  assert.deepEqual(g.list(), []);
  const s = g.stage(draft);
  assert.ok(existsSync(s.stagingDir));
  writeFileSync(join(draft, 's.mjs'), 'console.log("changed after staging")');
  fail(() => g.use('demo'), /unknown runner source/);
  const rec = g.approve('demo', s.sha256);
  assert.equal(rec.sha256, s.sha256);
  assert.equal(readFileSync(join(r, 'jobsrc', 'demo', 's.mjs'), 'utf8'), 'console.log(1)', 'the staged copy is installed, not the edited draft');
  assert.equal(g.info('demo').state, 'approved');
  assert.equal(g.use('demo').sha256, s.sha256);
  assert.ok(JSON.parse(readFileSync(join(r, 'data', 'runner-sources.json'), 'utf8')).demo.files.length === 2);
  writeFileSync(join(r, 'jobsrc', 'demo', 's.mjs'), 'tampered');
  assert.equal(g.info('demo').state, 'changed');
  fail(() => g.use('demo'), /files changed/);
  fail(() => g.approve('demo', s.sha256), /stale/);
  fail(() => g.approve('demo', 'f'.repeat(64)), /stale/);
});

test('registry: refuses a draft in a notes folder, approves a hand-placed folder by hash', () => {
  const r = setupLocs(), g = reg(r);
  fail(() => g.stage(folder(join(r, 'notes', 'sub'))), /notes folder/);
  const placed = folder(join(r, 'jobsrc'));
  assert.equal(g.list()[0].state, 'unapproved');
  const h = hashFolder(placed).sha256;
  g.approve('demo', h);
  assert.equal(g.list()[0].state, 'approved');
  const bad = folder(join(r, 'jobsrc'), 'badone', { kind: 'x' });
  assert.equal(g.list().find((x) => x.name === 'badone')!.state, 'invalid');
  void bad;
});

test('registry: a newer approval moves the old version to runner-source-old', () => {
  const r = setupLocs(), g = reg(r);
  const draft = folder(join(r, 'ok'));
  g.approve('demo', g.stage(draft).sha256);
  writeFileSync(join(draft, 's.mjs'), 'console.log("v2")');
  const s2 = g.stage(draft);
  g.approve('demo', s2.sha256);
  assert.equal(readFileSync(join(r, 'jobsrc', 'demo', 's.mjs'), 'utf8'), 'console.log("v2")');
  const olds = readdirSync(join(r, 'data', 'runner-source-old'));
  assert.equal(olds.length, 1);
  assert.match(olds[0], /^demo-\d{4}-\d{2}-\d{2}$/);
  assert.equal(readFileSync(join(r, 'data', 'runner-source-old', olds[0], 's.mjs'), 'utf8'), 'console.log(1)');
  assert.deepEqual(readdirSync(join(r, 'jobsrc')), ['demo']);
});

test('registry: a crash at any step leaves the old or the new version, never a mix', () => {
  for (const crashAt of ['copied', 'backed-up', 'moved-old', 'swapped', 'recorded']) {
    const r = setupLocs();
    const draft = folder(join(r, 'ok'));
    const g = reg(r);
    const v1 = g.stage(draft).sha256;
    g.approve('demo', v1);
    writeFileSync(join(draft, 's.mjs'), 'console.log("v2")');
    const v2 = g.stage(draft).sha256;
    const crashing = reg(r, (s) => { if (s === crashAt) throw new Error('crash'); });
    fail(() => crashing.approve('demo', v2), /crash/);
    const after = reg(r); // a restart recovers
    const h = hashFolder(join(r, 'jobsrc', 'demo')).sha256;
    assert.ok(h === v1 || h === v2, `${crashAt}: installed folder is a whole old or new version`);
    assert.deepEqual(readdirSync(join(r, 'jobsrc')), ['demo'], `${crashAt}: no leftovers`);
    // A folder that differs from its approval never runs.
    const ap = after.approvals().demo.sha256;
    assert.equal(after.info('demo').state, ap === h ? 'approved' : 'changed', crashAt);
  }
});

test('loadRunnerSource reads manifest and hash; folder name must match', () => {
  const r = tmp(), d = folder(r);
  assert.equal(loadRunnerSource(d).manifest.name, 'demo');
  fail(() => loadRunnerSource(d, { name: 'other' }), /folder name/);
  writeFileSync(join(d, 'manifest.json'), '{nope');
  fail(() => loadRunnerSource(d), /manifest\.json/);
});

test('runnerSourceDetails: masks env values, shows approval state and both hashes, rejects unknown and traversal names', async () => {
  const { runnerSourceDetails } = await import('../../src/runners/runner-source-admin.ts');
  const r = setupLocs(), g = reg(r);
  const s = g.stage(folder(join(r, 'ok'), 'demo', { args: ['{id}', '--x'], env: { pass: ['HOME'], set: { TOKEN: 'sekret' } } }));
  g.approve('demo', s.sha256);
  writeFileSync(join(r, 'jobsrc', 'demo', 'README.md'), 'hi');
  let d = runnerSourceDetails(g, 'demo');
  assert.equal(d.status, 'changed'); // README added after approval
  assert.equal(d.approvedHash, s.sha256);
  assert.notEqual(d.currentHash, d.approvedHash);
  assert.deepEqual(d.docs, ['README.md']);
  assert.ok(d.manifestText?.includes('"TOKEN": "••••"') && !d.manifestText.includes('sekret'));
  assert.ok(d.manifestText?.includes('"--x"') && d.manifestText.includes('node'));
  rmSync(join(r, 'jobsrc', 'demo', 'README.md'));
  d = runnerSourceDetails(g, 'demo');
  assert.equal(d.status, 'approved');
  assert.equal(d.currentHash, d.approvedHash);
  for (const n of ['../x', 'nope', '..', 'demo/../demo']) assert.throws(() => runnerSourceDetails(g, n), /unknown runner source/);
});

// --- screenshot ---
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const shotFolder = (r: string, shot: unknown, file?: { path: string; data: Buffer }) => {
  const d = folder(r, 'demo', shot === undefined ? {} : { screenshot: shot });
  if (file) { mkdirSync(join(d, file.path, '..'), { recursive: true }); writeFileSync(join(d, file.path), file.data); }
  return d;
};

test('screenshot: a valid file inside the folder is kept', () => {
  for (const [p, data] of [['screenshot.png', PNG], ['img/a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0, 0])], ['a.webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')]] as const) {
    const l = loadRunnerSource(shotFolder(tmp(), p, { path: p, data }), { name: 'demo' });
    assert.equal(l.manifest.screenshot, p);
    assert.deepEqual(l.warnings, []);
  }
});

test('screenshot: bad values are ignored with a warning and the runner source stays valid', () => {
  const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
  const cases: [unknown, { path: string; data: Buffer } | undefined][] = [
    ['../x.png', undefined], ['/etc/x.png', undefined], ['a/../b.png', undefined], ['s.gif', { path: 's.gif', data: PNG }], ['s.png', { path: 's.png', data: Buffer.from('not an image') }],
    ['s.png', { path: 's.png', data: big }], ['missing.png', undefined], [42, undefined], ['s.png', undefined],
  ];
  for (const [shot, file] of cases) {
    const l = loadRunnerSource(shotFolder(tmp(), shot, file), { name: 'demo' });
    assert.equal(l.manifest.screenshot, undefined, String(shot));
    assert.ok(l.warnings.some((w) => /screenshot ignored/.test(w)), String(shot));
    assert.equal(l.manifest.name, 'demo');
  }
});

test('screenshot: a symlink (file or folder) is ignored; a file used by command or args is not excluded', () => {
  const r = tmp(), d = shotFolder(r, 'l.png');
  writeFileSync(join(r, 'real.png'), PNG);
  symlinkSync(join(r, 'real.png'), join(d, 'l.png'));
  // hashFolder refuses symlinks anyway, so the runner source fails as a whole, never serves the link
  fail(() => loadRunnerSource(d, { name: 'demo' }), /symlink/);
  const e = shotFolder(tmp(), 's.png', { path: 's.png', data: PNG });
  writeFileSync(join(e, 'manifest.json'), JSON.stringify({ ...manifest(), screenshot: 's.png', command: ['node', 's.png'] }));
  const l = loadRunnerSource(e, { name: 'demo' });
  assert.equal(l.manifest.screenshot, undefined);
  assert.ok(l.files.some((f) => f.path === 's.png'));
});

test('screenshot: the hash covers the picture file but not the manifest member', () => {
  const r = tmp(), d = shotFolder(r, undefined);
  const base = hashFolder(d).sha256;
  writeFileSync(join(d, 'screenshot.png'), PNG);
  const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
  const pretty = JSON.stringify(m, null, 2);
  const h0 = hashFolder(d).sha256;
  // the member alone changes nothing, whatever its position or formatting
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...m, screenshot: 'screenshot.png' }));
  assert.equal(hashFolder(d).sha256, h0);
  writeFileSync(join(d, 'manifest.json'), pretty);
  const hp = hashFolder(d).sha256;
  writeFileSync(join(d, 'manifest.json'), pretty.replace(/\n}$/, ',\n  "screenshot": "screenshot.png"\n}'));
  assert.equal(hashFolder(d).sha256, hp);
  assert.notEqual(h0, base);
  // changing the picture changes the hash
  writeFileSync(join(d, 'screenshot.png'), Buffer.concat([PNG, Buffer.from('more')]));
  assert.notEqual(hashFolder(d).sha256, hp);
  // an oversize picture is ignored as a screenshot but still hashed
  const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
  writeFileSync(join(d, 'screenshot.png'), big);
  const h1 = hashFolder(d).sha256;
  writeFileSync(join(d, 'screenshot.png'), Buffer.concat([big, Buffer.from('x')]));
  assert.notEqual(hashFolder(d).sha256, h1);
});

test('screenshot: changing the picture or adding the member after approval makes the state changed', () => {
  const r = tmp(), reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  const d = folder(join(r, 'jobsrc'));
  writeFileSync(join(d, 'screenshot.png'), PNG);
  const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...m, screenshot: 'screenshot.png' }));
  reg.approve('demo', reg.list()[0].sha256!);
  assert.equal(reg.list()[0].state, 'approved');
  writeFileSync(join(d, 'screenshot.png'), Buffer.concat([PNG, Buffer.from('x')]));
  assert.equal(reg.list()[0].state, 'changed');
  // a screenshot member added afterwards, pointing at a data file the code reads
  const r2 = tmp(), reg2 = createRegistry({ data: join(r2, 'data'), dir: join(r2, 'jobsrc'), locations: () => locs(r2) });
  const e = folder(join(r2, 'jobsrc'));
  writeFileSync(join(e, 'data.png'), PNG);
  reg2.approve('demo', reg2.list()[0].sha256!);
  assert.equal(reg2.list()[0].state, 'approved');
  writeFileSync(join(e, 'manifest.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(e, 'manifest.json'), 'utf8')), screenshot: 'data.png' }));
  assert.equal(reg2.list()[0].state, 'approved'); // the member itself is not hashed, the file was already
  writeFileSync(join(e, 'data.png'), Buffer.concat([PNG, Buffer.from('y')]));
  assert.equal(reg2.list()[0].state, 'changed');
});

test('screenshot endpoint data: serves only the validated file, 404 otherwise', () => {
  const r = tmp(), reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  const d = folder(join(r, 'jobsrc'), 'demo', { screenshot: 'screenshot.png' });
  writeFileSync(join(r, 'secret.png'), PNG);
  writeFileSync(join(d, 'screenshot.png'), PNG);
  const s = runnerSourceScreenshot(reg, 'demo');
  assert.equal(s.type, 'image/png');
  assert.ok(s.data.equals(PNG));
  for (const n of ['../demo', '..', 'nope', 'demo/../demo', '']) assert.throws(() => runnerSourceScreenshot(reg, n), (e: any) => e.status === 404);
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...manifest(), screenshot: '../secret.png' }));
  assert.throws(() => runnerSourceScreenshot(reg, 'demo'), (e: any) => e.status === 404);
  assert.equal(runnerSourceDetails(reg, 'demo').screenshot, undefined);
  assert.ok(runnerSourceDetails(reg, 'demo').warnings?.some((w) => /screenshot ignored/.test(w)));
});

test('runnerSourceDetails: a malformed env.set masks the whole env', async () => {
  const { runnerSourceDetails } = await import('../../src/runners/runner-source-admin.ts');
  const r = tmp(), reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  const d = folder(join(r, 'jobsrc'), 'demo', { env: { set: 'TOKEN=abc' } });
  const t = runnerSourceDetails(reg, 'demo').manifestText ?? '';
  assert.ok(t.includes('"env"') && !t.includes('abc'), t);
});

test('runnerSourceScreenshot: a symlink swapped in after validation is rejected', async () => {
  const { runnerSourceScreenshot } = await import('../../src/runners/runner-source-admin.ts');
  const r = tmp(), reg = createRegistry({ data: join(r, 'data'), dir: join(r, 'jobsrc'), locations: () => locs(r) });
  const d = folder(join(r, 'jobsrc'), 'demo', { screenshot: 'screenshot.png' });
  writeFileSync(join(d, 'screenshot.png'), PNG);
  writeFileSync(join(r, 'real.png'), PNG);
  assert.equal(runnerSourceScreenshot(reg, 'demo').data.length, PNG.length);
  rmSync(join(d, 'screenshot.png'));
  symlinkSync(join(r, 'real.png'), join(d, 'screenshot.png'));
  assert.throws(() => runnerSourceScreenshot(reg, 'demo'), (e: any) => e.status === 404);
});

// ---- format version ----
import { withFormats, TABLE2 } from '../formats-env.ts';
import { runnerSourceList } from '../../src/runners/runner-source-admin.ts';
test('manifest version: a missing schema is refused, a bad value or a newer one is refused with that error alone', () => {
  const { schema: _, ...bare } = manifest();
  fail(() => validateManifest(bare), /^Error: manifest.json: schema \(format version\) is missing\. Allowed: the number 1\.$/);
  assert.deepEqual(validateManifest(manifest()).warnings, []);
  fail(() => validateManifest(manifest({ schema: '1' })), /^Error: manifest: schema must be a positive integer \(got "1"\)/);
  fail(() => validateManifest(manifest({ schema: 0 })), /positive integer/);
  fail(() => validateManifest(manifest({ schema: 2, command: 'junk' })), /^Error: manifest: runner manifest is version 2, this Jarvis knows up to 1: update Jarvis/);
});

test('manifest version: an older readable one warns with the changes, an unsupported one is refused, the record and the list carry the version', () => {
  withFormats(TABLE2, () => {
    const v = validateManifest(manifest());
    assert.equal(v.manifest.schema, 1);
    assert.match(v.warnings.join('\n'), /^manifest: runner manifest is version 1, Jarvis writes 2\. Changes since:\n {2}schema 2: step prompts moved/);
    const r = setupLocs(), g = reg(r), s = g.stage(folder(join(r, 'ok'))), rec = g.approve('demo', s.sha256);
    assert.equal(rec.manifestVersion, 1);
    assert.equal(JSON.parse(readFileSync(join(r, 'data', 'runner-sources.json'), 'utf8')).demo.manifestVersion, 1);
    const [row] = runnerSourceList(g);
    assert.deepEqual([row.manifestVersion, row.outdated], [1, true]);
  });
  withFormats({ manifest: { current: 2, supported: [2], changes: TABLE2.manifest.changes } }, () => {
    fail(() => validateManifest(manifest()), /^Error: manifest: Jarvis no longer reads runner manifest version 1; it writes 2\. Changes since:\n {2}schema 2: step prompts moved/);
  });
  const r = setupLocs(), g = reg(r), s = g.stage(folder(join(r, 'ok'))), rec = g.approve('demo', s.sha256);
  assert.equal(rec.manifestVersion, 1);
  assert.equal(runnerSourceList(g)[0].outdated, undefined);
  writeFileSync(join(r, 'data', 'runner-sources.json'), JSON.stringify({ demo: { ...rec, manifestVersion: undefined } })); // an old record without the field
  assert.equal(g.approvals().demo.manifestVersion ?? 1, 1);
});

test('cancel: optional; args need {id} exactly once and never {ids}; command defaults to the manifest command and follows its rules', () => {
  const plain = validateManifest(manifest());
  assert.equal('cancel' in plain.manifest, false, 'no cancel member: unchanged manifest');
  fail(() => validateManifest(manifest({ cancel: { args: ['--cancel'] } })), /cancel\.args \(cancel arguments\) holds \{id\} 0 times/);
  fail(() => validateManifest(manifest({ cancel: { args: ['{id}', '{id}'] } })), /cancel\.args .* holds \{id\} 2 times/);
  fail(() => validateManifest(manifest({ cancel: { args: ['{ids}'] } })), /cancel\.args .* uses \{ids\}/);
  fail(() => validateManifest(manifest({ cancel: ['{id}'] })), /cancel \(cancel command\) is \["\{id\}"\]/);
  fail(() => validateManifest(manifest({ cancel: {} })), /cancel\.args .* is missing/);
  fail(() => validateManifest(manifest({ cancel: { command: ['claude'], args: ['{id}'] } })), /claude/);
  fail(() => validateManifest(manifest({ cancel: { command: ['x', '{id}'], args: ['{id}'] } })), /cancel\.command .* holds \{id\} or \{ids\}/);
  fail(() => validateManifest(manifest({ cancel: { args: ['--cancel', '{id}'], extra: 1 } })), /"cancel\.extra" is not a known setting/);
  const { manifest: m } = validateManifest(manifest({ cancel: { args: ['--cancel', '{id}'] } }));
  assert.deepEqual(m.cancel, { command: ['node', 's.mjs'], args: ['--cancel', '{id}'] });
  assert.deepEqual(validateManifest(manifest({ cancel: { command: ['sh', 'c.sh'], args: ['{id}'] } })).manifest.cancel?.command, ['sh', 'c.sh']);
  const r = tmp(), loc: Locations = { data: join(r, 'data'), notes: [join(r, 'notes')], projects: [join(r, 'proj')] };
  const d = folder(r, 'demo', { cancel: { command: [join(r, 'proj', 'kill.sh')], args: ['{id}'] } });
  fail(() => checkLocations(d, loadRunnerSource(d).manifest, loc), /cancel\.command .* has the entry .* is inside/);
  const e = folder(r, 'e', { cancel: { args: ['../x/{id}'] } });
  fail(() => checkLocations(e, loadRunnerSource(e).manifest, loc), /cancel\.args .* has the entry "\.\.\/x\/\{id\}", which leaves the runner source folder/);
  const h = hashFolder(folder(r, 'h')).sha256;
  assert.notEqual(hashFolder(folder(r, 'h', { cancel: { args: ['{id}'] } })).sha256, h, 'the cancel member is in the approval hash');
});
