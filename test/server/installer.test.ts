// Installer end to end: scripts/package.sh builds the release assets, install.sh installs them from file:// into a temp HOME.
// Needs git, tar and an npm cache holding the production dependencies (`npm ci` fills it); npm may fall back to the network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readdirSync, readFileSync, existsSync, readlinkSync, symlinkSync, copyFileSync, cpSync, appendFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..', '..');
const root = mkdtempSync(join(tmpdir(), 'jarvis-installer-test-'));
const assets = join(root, 'assets');
const npmCache = execFileSync('npm', ['config', 'get', 'cache'], { encoding: 'utf8' }).trim();
// install.sh runs `npm ci --omit=dev`, which unpacks ~400 MB (the Agent SDK platform binary) per version dir. The stub answers `ci` with a link to the repo's node_modules instead, so a test install costs a few KB; every other npm call goes to the real one.
const npmStub = join(root, 'npm-stub');

// A fresh HOME per case. Data and config dirs point inside it, so a leak shows up in the listing and never reaches the real ones.
let n = 0;
const home = () => { const h = join(root, `home${++n}`); mkdirSync(h); return h; };
const envOf = (h: string, extra: Record<string, string | undefined> = {}) => Object.fromEntries(Object.entries({
  ...process.env, PATH: `${npmStub}:${process.env.PATH}`, HOME: h, XDG_DATA_HOME: join(h, 'data'), XDG_CONFIG_HOME: join(h, 'config'),
  JARVIS_BASE_URL: `file://${assets}`, JARVIS_PREFIX: '', JARVIS_VERSION: '', JARVIS_INSTALL_VOICE: 'no', JARVIS_VOICE_SETUP_CMD: undefined, // voice setup needs pip and the network: only its own tests turn it on, with a stub
  npm_config_cache: npmCache, npm_config_prefer_offline: 'true', ...extra,
}).filter(([, v]) => v !== undefined)) as Record<string, string>; // undefined removes a variable
const install = (h: string, args: string[] = [], extra: Record<string, string | undefined> = {}, sh = '/bin/sh') =>
  spawnSync(sh, [join(repo, 'install.sh'), ...args], { env: envOf(h, extra), encoding: 'utf8' });
const out = (r: { stdout: string; stderr: string }) => r.stdout + r.stderr;

// Tools the launcher spawns must not open a browser on the developer's machine.
const stubs = join(root, 'stubs');
const stubNode = (dir: string, version: string) => {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'node');
  writeFileSync(f, `#!/bin/sh\necho ${version}\n`);
  chmodSync(f, 0o755);
};
before(() => {
  mkdirSync(npmStub);
  writeFileSync(join(npmStub, 'npm'), `#!/bin/sh\nif [ "$1" = ci ]; then exec ln -s ${join(repo, 'node_modules')} node_modules; fi\nPATH=\${PATH#${npmStub}:} exec npm "$@"\n`);
  chmodSync(join(npmStub, 'npm'), 0o755);
  mkdirSync(stubs);
  for (const t of ['xdg-open', 'open']) { writeFileSync(join(stubs, t), '#!/bin/sh\n'); chmodSync(join(stubs, t), 0o755); }
  execFileSync('sh', [join(repo, 'scripts', 'package.sh'), assets], { stdio: 'pipe' });
  for (const v of ['9.9.8', '9.9.9', '9.9.10']) execFileSync('sh', [join(repo, 'scripts', 'package.sh'), join(root, `assets-${v}`), v], { stdio: 'pipe' });
});
after(() => rmSync(root, { recursive: true, force: true }));

const freePort = () => new Promise<number>((res) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});
const tarball = (dir: string) => readdirSync(dir).find((f) => /^jarvis-v.*\.tar\.gz$/.test(f))!;

test('package.sh builds tarball, install.sh and a SHA256SUMS that checks out', () => {
  const name = tarball(assets);
  assert.match(name, /^jarvis-v\d+\.\d+\.\d+.*\.tar\.gz$/);
  assert.deepEqual(readdirSync(assets).sort(), [name, 'SHA256SUMS', 'install.sh'].sort());
  execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: assets, stdio: 'pipe' });
  const list = execFileSync('tar', ['-tzf', join(assets, name)], { encoding: 'utf8' }).split('\n');
  const top = name.replace(/\.tar\.gz$/, '').replace('-v', '-');
  for (const need of ['voice/setup.sh', 'voice/server.py', 'voice/stt.py', 'bin/jarvis.mjs', 'src/server/server.ts', 'public/index.html', 'templates/', 'plugins/', 'package-lock.json', 'VERSION'])
    assert.ok(list.includes(`${top}/${need}`), `missing ${need}`);
  for (const bad of ['node_modules', '.git/', '/test/', '/e2e/', '/.github/'])
    assert.ok(!list.some((l) => l.includes(bad)), `unexpected ${bad}`);
});

test('the real npm ci installs the dependencies of a tiny fixture release into the version dir', { timeout: 120_000 }, () => {
  // No stub here: a fixture release (one dependency, a lockfile, a vendored local package) goes through install.sh and the real npm, with no registry download.
  const dir = mkdtempSync(join(root, 'real-npm-'));
  try {
    const rel = join(dir, 'release');
    const top = join(dir, 'jarvis-9.9.7');
    mkdirSync(rel);
    cpSync(join(repo, 'test', 'fixtures', 'installer-npm'), top, { recursive: true });
    writeFileSync(join(top, 'VERSION'), '9.9.7\n');
    const tgz = 'jarvis-v9.9.7.tar.gz';
    execFileSync('tar', ['-czf', join(rel, tgz), '-C', dir, 'jarvis-9.9.7']);
    execFileSync('sh', ['-c', `sha256sum ${tgz} > SHA256SUMS`], { cwd: rel });
    const prefix = join(dir, 'prefix');
    const r = install(home(), [], { JARVIS_PREFIX: prefix, JARVIS_BASE_URL: `file://${rel}`, PATH: process.env.PATH, npm_config_offline: 'true' });
    assert.equal(r.status, 0, out(r));
    const dep = join(prefix, '9.9.7', 'node_modules', 'tiny');
    assert.ok(existsSync(join(dep, 'index.js')), 'dependency installed in the version dir');
    assert.equal(execFileSync('node', ['-p', `require(${JSON.stringify(dep)})`], { encoding: 'utf8' }).trim(), 'tiny-ok');
    assert.ok(existsSync(join(prefix, '9.9.7', '.installed')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('install, status, start, re-run and a new version', { timeout: 300_000 }, async () => {
  const h = home();
  const prefix = join(root, 'custom-prefix');
  const name = tarball(assets);
  const version = name.slice('jarvis-v'.length, -'.tar.gz'.length);
  const launcher = join(h, '.local', 'bin', 'jarvis');

  const r = install(h, [], { JARVIS_PREFIX: prefix });
  assert.equal(r.status, 0, out(r));
  assert.equal(readlinkSync(launcher), join(prefix, 'current', 'bin', 'jarvis.mjs'));
  assert.equal(readlinkSync(join(prefix, 'current')), join(prefix, version));
  assert.equal(readFileSync(join(prefix, version, 'VERSION'), 'utf8').trim(), version);
  assert.ok(existsSync(join(prefix, version, 'node_modules', 'yaml')));
  assert.deepEqual(readdirSync(h).sort(), ['.local'], 'only .local changes: no data or config dir');
  assert.deepEqual(readdirSync(join(h, '.local')), ['bin']);

  // Run it the way a user does, through the PATH link, on a throwaway port.
  const port = await freePort();
  const env = envOf(h, { PORT: String(port), PATH: `${stubs}:${npmStub}:${process.env.PATH}`, JARVIS_TMPGUARD: '0', JARVIS_ENV_FILE: '/dev/null', JARVIS_STATUS_URL: 'http://127.0.0.1:1/' });
  const jarvis = (...a: string[]) => spawnSync(launcher, a, { env, encoding: 'utf8' });
  assert.equal(jarvis('status').stdout.trim(), 'stopped');
  try {
    const s = jarvis('start');
    assert.equal(s.status, 0, out(s));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/workspaces`)).status, 200);
    assert.match(jarvis('status').stdout, /^running/);
  } finally {
    assert.equal(jarvis('stop').stdout.trim(), 'stopped');
  }

  // Same version again: exit 0, and the prefix is found through the launcher link, not recomputed.
  const again = install(h);
  assert.equal(again.status, 0, out(again));
  assert.match(out(again), /already installed/);
  assert.ok(!existsSync(join(h, '.local', 'lib')), 'default prefix not used');

  // New version: the old dir stays, current flips, same prefix.
  const from = (v: string) => spawnSync('/bin/sh', [join(repo, 'install.sh')], { env: envOf(h, { JARVIS_BASE_URL: `file://${join(root, `assets-${v}`)}` }), encoding: 'utf8' });
  mkdirSync(join(prefix, 'notes'));
  const next = from('9.9.9');
  assert.equal(next.status, 0, out(next));
  assert.equal(readlinkSync(join(prefix, 'current')), join(prefix, '9.9.9'));
  assert.ok(existsSync(join(prefix, version, '.installed')));
  assert.ok(!existsSync(join(h, '.local', 'lib')));
  assert.deepEqual(readdirSync(prefix).filter((f) => f.startsWith('.stage')), [], 'no staging dir left');

  // A running server executes from its version dir, so with one alive (this process) nothing is removed.
  mkdirSync(join(h, 'data', 'jarvis'), { recursive: true });
  writeFileSync(join(h, 'data', 'jarvis', 'server.pid'), String(process.pid));
  const busy = from('9.9.10');
  assert.equal(busy.status, 0, out(busy));
  assert.match(out(busy), /server is running; run 'jarvis restart', then run the installer again to remove old versions/);
  assert.ok(existsSync(join(prefix, version)), 'old version kept while the server runs');

  // Not running any more: the next run keeps this version and the one before it; the oldest goes, other entries stay.
  rmSync(join(h, 'data', 'jarvis', 'server.pid'));
  const third = from('9.9.10');
  assert.equal(third.status, 0, out(third));
  assert.deepEqual(readdirSync(prefix).sort(), ['9.9.10', '9.9.9', 'current', 'notes', 'previous']);
  assert.equal(readlinkSync(join(prefix, 'current')), join(prefix, '9.9.10'));
  assert.equal(readlinkSync(join(prefix, 'previous')), join(prefix, '9.9.9'));
});

test('a prefix that holds or sits in user folders is refused', () => {
  const h = home();
  for (const p of [h, `${h}/`, '/', join(h, 'data'), join(h, 'data', 'jarvis'), join(h, 'data', 'jarvis', 'app'), join(h, 'config', 'jarvis'), join(h, 'config', 'jarvis', 'x'), `${root}/x/../y`, `${root}/x/./y`]) {
    const r = install(h, [], { JARVIS_PREFIX: p });
    assert.notEqual(r.status, 0, p);
    assert.match(out(r), /cannot be|must not contain/, p);
  }
  assert.deepEqual(readdirSync(h), [], 'nothing written');
});

test('a prefix is also refused through a symlink, for the default dirs and for a data dir from the env file', () => {
  const h = home();
  const data = join(h, 'data', 'jarvis');
  mkdirSync(data, { recursive: true });
  const link = join(root, `datalink${n}`);
  symlinkSync(data, link);
  for (const p of [link, join(link, 'sub')]) {
    const r = install(h, [], { JARVIS_PREFIX: p });
    assert.notEqual(r.status, 0, p);
    assert.match(out(r), /cannot be/, p);
  }
  // XDG_DATA_HOME moved elsewhere: the default data dir stays protected.
  const dflt = install(h, [], { JARVIS_PREFIX: join(h, '.local', 'share', 'jarvis', 'app'), XDG_DATA_HOME: join(root, 'elsewhere') });
  assert.notEqual(dflt.status, 0);
  assert.match(out(dflt), /cannot be/);
  // XDG_DATA_HOME only in the env file, read with node's parser: a trailing comment is not part of the value.
  const fromFile = join(root, `from-file${n}`);
  mkdirSync(join(h, '.config', 'jarvis'), { recursive: true });
  writeFileSync(join(h, '.config', 'jarvis', 'env'), `XDG_DATA_HOME=${fromFile} # mine\n`);
  const env = install(h, [], { JARVIS_PREFIX: join(fromFile, 'jarvis', 'app'), XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: '', JARVIS_ENV_FILE: '' });
  assert.notEqual(env.status, 0);
  assert.match(out(env), /cannot be/);
  assert.ok(!existsSync(fromFile));
  // JARVIS_ENV_FILE names the file jarvis reads; the default file is then not consulted.
  const other = join(root, `other-env${n}`);
  writeFileSync(other, `XDG_DATA_HOME=${fromFile}2\n`);
  const named = install(h, [], { JARVIS_PREFIX: join(`${fromFile}2`, 'jarvis', 'app'), XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: '', JARVIS_ENV_FILE: other });
  assert.match(out(named), /cannot be/);
  const unread = install(h, ['--dry-run'], { JARVIS_PREFIX: join(fromFile, 'jarvis', 'app'), XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: '', JARVIS_ENV_FILE: other });
  assert.equal(unread.status, 0, out(unread));
});

test('relative or unexpanded data dirs finish instead of looping', { timeout: 20_000 }, () => {
  const h = home();
  const prefix = join(root, `fine-prefix${n}`);
  const rel = install(h, ['--dry-run'], { JARVIS_PREFIX: prefix, XDG_DATA_HOME: 'rel/data' });
  assert.equal(rel.status, 0, out(rel));
  mkdirSync(join(h, '.config', 'jarvis'), { recursive: true });
  writeFileSync(join(h, '.config', 'jarvis', 'env'), 'XDG_DATA_HOME=${HOME}/data\n');
  const file = install(h, ['--dry-run'], { JARVIS_PREFIX: prefix, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: '', JARVIS_ENV_FILE: '' });
  assert.equal(file.status, 0, out(file));
  assert.equal(file.signal, null);
});

test('a prefix with spaces or glob characters prunes only its own old version dirs', { timeout: 300_000 }, () => {
  const h = home();
  for (const dir of ['my lib', 'a*b', 'c[d]']) {
    const top = join(root, `prune${++n}`);
    const prefix = join(top, dir, 'jarvis');
    // Folders a split or globbed path would hit: a sibling named like the first word, a glob match, and a relative path from the cwd.
    const canaries = [join(top, 'my'), join(top, 'aXb', 'jarvis', '9.9.8'), join(top, 'lib', 'jarvis', '9.9.8')];
    for (const c of canaries) { mkdirSync(c, { recursive: true }); writeFileSync(join(c, '.installed'), ''); }
    for (const v of ['9.9.8', '9.9.9', '9.9.10']) {
      const r = spawnSync('/bin/sh', [join(repo, 'install.sh')], { env: envOf(h, { JARVIS_PREFIX: prefix, JARVIS_BASE_URL: `file://${join(root, `assets-${v}`)}` }), encoding: 'utf8', cwd: top });
      assert.equal(r.status, 0, out(r));
    }
    assert.deepEqual(readdirSync(prefix).sort(), ['9.9.10', '9.9.9', 'current', 'previous'], `${dir}: oldest removed, two kept`);
    for (const c of canaries) assert.ok(existsSync(join(c, '.installed')), `${dir}: ${c} survives`);
  }
});

// Voice setup stub: records the venv it was asked for, and makes a venv whose python passes the import check unless `fail`.
const voiceStub = (name: string, fail = false) => {
  const f = join(root, name);
  writeFileSync(f, fail ? '#!/bin/sh\necho stub-failure >&2\nexit 3\n'
    : '#!/bin/sh\nmkdir -p "$JARVIS_VOICE_VENV/bin"\nprintf "#!/bin/sh\\nexit 0\\n" > "$JARVIS_VOICE_VENV/bin/python"\nchmod +x "$JARVIS_VOICE_VENV/bin/python"\necho ran >> "$JARVIS_VOICE_VENV/ran"\n');
  chmodSync(f, 0o755);
  return f;
};

test('voice setup (yes) runs on install, goes to <prefix>/voice-venv, is reused and survives the prune', { timeout: 300_000 }, () => {
  const h = home();
  const prefix = join(root, 'voice-prefix');
  const env = (v: string) => ({ JARVIS_PREFIX: prefix, JARVIS_INSTALL_VOICE: 'yes', JARVIS_VOICE_SETUP_CMD: voiceStub('voice-ok'), JARVIS_BASE_URL: `file://${join(root, `assets-${v}`)}` });
  let r = install(h, [], env('9.9.8'));
  assert.equal(r.status, 0, out(r));
  assert.match(out(r), /voice: ready/);
  const venv = join(prefix, 'voice-venv');
  assert.equal(readFileSync(join(venv, 'ran'), 'utf8'), 'ran\n');
  // A working venv is reused: no second setup, also on a new version.
  for (const v of ['9.9.9', '9.9.10']) {
    r = install(h, [], env(v));
    assert.equal(r.status, 0, out(r));
    assert.match(out(r), /voice: .*already works/);
  }
  assert.equal(readFileSync(join(venv, 'ran'), 'utf8'), 'ran\n', 'setup ran once');
  assert.deepEqual(readdirSync(prefix).sort(), ['9.9.10', '9.9.9', 'current', 'previous', 'voice-venv'], '9.9.8 pruned, the venv stays');
});

test('a failed voice setup does not fail the install and names the retry command', { timeout: 300_000 }, () => {
  const h = home();
  const prefix = join(root, 'voice-fail-prefix');
  const r = install(h, [], { JARVIS_PREFIX: prefix, JARVIS_INSTALL_VOICE: 'yes', JARVIS_VOICE_SETUP_CMD: voiceStub('voice-bad', true) });
  assert.equal(r.status, 0, out(r));
  assert.match(out(r), /warning: voice setup failed.*jarvis voice-setup/);
  assert.match(out(r), /installed .* in /);
  assert.ok(existsSync(join(h, '.local', 'bin', 'jarvis')));
});

test('voice: no, and no terminal, skip setup; no terminal prints the later command; --voice asks nothing', () => {
  const marker = join(root, 'voice-marker-ran');
  const stub = join(root, 'voice-marker');
  writeFileSync(stub, `#!/bin/sh\ntouch ${marker}\n`); chmodSync(stub, 0o755);
  const run = (extra: Record<string, string | undefined>, args: string[] = [], detached = false) =>
    spawnSync(detached ? 'setsid' : '/bin/sh', [...(detached ? ['-w', '/bin/sh'] : []), join(repo, 'install.sh'), ...args], { env: envOf(home(), { JARVIS_VOICE_SETUP_CMD: stub, JARVIS_PREFIX: join(root, `voice-skip-${++n}`), ...extra }), encoding: 'utf8' });
  let r = run({ JARVIS_INSTALL_VOICE: 'no' });
  assert.equal(r.status, 0, out(r));
  assert.ok(!existsSync(marker) && !/voice:/.test(out(r)), 'no: silent skip');
  // setsid: own session, so no controlling terminal: /dev/tty cannot be opened and nothing is asked.
  r = run({ JARVIS_INSTALL_VOICE: undefined }, [], true);
  assert.equal(r.status, 0, out(r));
  assert.ok(!existsSync(marker));
  assert.match(out(r), /voice: not installed \(no terminal to ask\).*jarvis voice-setup/);
  r = run({ JARVIS_INSTALL_VOICE: undefined }, ['--no-voice'], true);
  assert.ok(!existsSync(marker) && !/voice:/.test(out(r)), '--no-voice');
  r = run({ JARVIS_INSTALL_VOICE: undefined }, ['--voice'], true);
  assert.equal(r.status, 0, out(r));
  assert.ok(existsSync(marker), '--voice runs setup without asking');
  r = run({ JARVIS_INSTALL_VOICE: 'maybe' });
  assert.equal(r.status, 1);
  assert.match(out(r), /must be yes or no/);
});

test('a relative launcher link names the link, not JARVIS_PREFIX', () => {
  const h = home();
  mkdirSync(join(h, '.local', 'bin'), { recursive: true });
  symlinkSync('rel/current/bin/jarvis.mjs', join(h, '.local', 'bin', 'jarvis'));
  const r = install(h);
  assert.notEqual(r.status, 0);
  assert.match(out(r), /the link .*\/\.local\/bin\/jarvis points to the relative path rel\/current\/bin\/jarvis\.mjs/);
  assert.ok(!existsSync(join(h, '.local', 'lib')));
});

test('JARVIS_VERSION must match the release, a replaced link is announced, --help works piped', () => {
  const h = home();
  const v = tarball(assets).slice('jarvis-v'.length, -'.tar.gz'.length);
  const r = install(h, [], { JARVIS_VERSION: '0.0.1' });
  assert.notEqual(r.status, 0);
  assert.match(out(r), /asked for version 0\.0\.1/);
  assert.deepEqual(readdirSync(h), []);

  mkdirSync(join(h, '.local', 'bin'), { recursive: true });
  symlinkSync('/somewhere/else/jarvis.mjs', join(h, '.local', 'bin', 'jarvis'));
  const ok = install(h, [], { JARVIS_VERSION: `v${v}`, JARVIS_PREFIX: join(root, 'prefix-link') });
  assert.equal(ok.status, 0, out(ok));
  assert.match(out(ok), /replacing link to \/somewhere\/else\/jarvis\.mjs/);

  const piped = spawnSync('/bin/sh', ['-s', '--', '--help'], { input: readFileSync(join(repo, 'install.sh')), encoding: 'utf8' });
  assert.equal(piped.status, 0, out(piped));
  assert.match(piped.stdout, /--dry-run/);
});

test('a tampered tarball aborts and installs nothing', () => {
  const bad = join(root, 'assets-bad');
  mkdirSync(bad);
  for (const f of readdirSync(assets)) copyFileSync(join(assets, f), join(bad, f));
  appendFileSync(join(bad, tarball(bad)), 'x');
  const h = home();
  const r = install(h, [], { JARVIS_BASE_URL: `file://${bad}` });
  assert.notEqual(r.status, 0);
  assert.match(out(r), /checksum mismatch/);
  assert.deepEqual(readdirSync(h), [], 'nothing written');
});

test('old or missing node exits before any download', () => {
  const h = home();
  const gone = join(root, 'no-such-assets');
  const old = join(root, 'old-node');
  stubNode(old, 'v22.11.0');
  const r = install(h, [], { PATH: `${old}:${npmStub}:${process.env.PATH}`, JARVIS_BASE_URL: `file://${gone}` });
  assert.notEqual(r.status, 0);
  assert.match(out(r), /Node\.js 24 or newer.*v22\.11\.0/);
  assert.ok(!/fetch/.test(out(r)));

  const empty = join(root, 'empty-path');
  mkdirSync(empty);
  const m = install(h, [], { PATH: empty, JARVIS_BASE_URL: `file://${gone}` });
  assert.notEqual(m.status, 0);
  assert.match(out(m), /Node\.js 24 or newer/);
  assert.deepEqual(readdirSync(h), []);
});

test('--dry-run prints the steps and writes nothing', () => {
  const h = home();
  const r = install(h, ['--dry-run']);
  assert.equal(r.status, 0, out(r));
  assert.ok(out(r).includes(`${h}/.local/lib/jarvis/<version>`), 'default prefix shown');
  assert.deepEqual(readdirSync(h), []);
});

test('an existing launcher that is not a link is not overwritten', () => {
  const h = home();
  mkdirSync(join(h, '.local', 'bin'), { recursive: true });
  writeFileSync(join(h, '.local', 'bin', 'jarvis'), 'mine');
  const r = install(h);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(join(h, '.local', 'bin', 'jarvis'), 'utf8'), 'mine');
  assert.deepEqual(readdirSync(join(h, '.local')), ['bin']);
});

test('slashes in the data dir or prefix do not hide a prefix inside the data dir', () => {
  const h = home();
  const x = join(root, `slash${n}`);
  for (const [data, prefix] of [[`${x}/xd/`, `${x}/xd/jarvis`], [`${x}//xd`, `${x}/xd/jarvis`], [`${x}/xd`, `${x}/xd//jarvis`], [`${x}/xd//`, `${x}/xd/jarvis/`]]) {
    const r = install(h, ['--dry-run'], { XDG_DATA_HOME: data, JARVIS_PREFIX: prefix });
    assert.notEqual(r.status, 0, `${data} ${prefix}`);
    assert.match(out(r), /cannot be/);
  }
  assert.ok(!existsSync(x));
});

test('a real folder named current or previous in the prefix, or a relative HOME, is refused', () => {
  const h = home();
  for (const l of ['current', 'previous']) {
    const prefix = join(root, `real-${l}${n}`);
    mkdirSync(join(prefix, l), { recursive: true });
    const r = install(h, [], { JARVIS_PREFIX: prefix, JARVIS_BASE_URL: `file://${join(root, 'none')}` });
    assert.notEqual(r.status, 0);
    assert.match(out(r), new RegExp(`${l} exists and is not a link`));
    assert.deepEqual(readdirSync(prefix), [l], 'nothing added');
  }
  const rel = spawnSync('/bin/sh', [join(repo, 'install.sh'), '--dry-run'], { env: { ...process.env, HOME: 'rel' }, encoding: 'utf8' });
  assert.notEqual(rel.status, 0);
  assert.match(out(rel), /HOME must be an absolute path/);
});

test('XDG_DATA_HOME set but empty means the default data dir, not the env file value', () => {
  const h = home();
  const fromFile = join(root, `empty-xdg${n}`);
  mkdirSync(join(h, '.config', 'jarvis'), { recursive: true });
  writeFileSync(join(h, '.config', 'jarvis', 'env'), `XDG_DATA_HOME=${fromFile}\n`);
  const base = { XDG_DATA_HOME: '', XDG_CONFIG_HOME: '', JARVIS_ENV_FILE: '' };
  const ok = install(h, ['--dry-run'], { ...base, JARVIS_PREFIX: join(fromFile, 'jarvis', 'app') });
  assert.equal(ok.status, 0, out(ok));
  const no = install(h, ['--dry-run'], { ...base, JARVIS_PREFIX: join(h, '.local', 'share', 'jarvis', 'app') });
  assert.notEqual(no.status, 0);
  assert.match(out(no), /cannot be/);
});
