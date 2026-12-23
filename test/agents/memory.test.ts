// Tiered memory foundation: the flag defaults on, task slugs normalize, dir resolution follows task > repo > workspace,
// deny rules cover every foreign tree, promote copies and indexes idempotently (the index lock waits out a live holder
// and takes over a stale one) and refuses secrets, taskRemove removes exactly its own dir, the live-holder warning
// names only the agents that can still write. No SDK dependency, no API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-memory-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data');
const data = join(tmp, 'data', 'jarvis');
const {
  memoryOn, normalizeTaskSlug, projectKeyOf, globalMemoryDir, projectMemoryDir, workspaceMemoryDir, taskMemoryDir,
  memoryDirOf, memorySettings, probeMemorySettings, foreignMemoryDirs, memoryDenyRules, foreignMemoryWrite,
  GLOBAL_MEMORY_CAP, globalMemorySection, promoteMemory, taskRemove, liveTaskWarning,
} = await import('../../src/agents/agents-memory.ts');

const setMem = (v?: string) => { if (v === undefined) delete process.env.JARVIS_MEMORY; else process.env.JARVIS_MEMORY = v; };
const mkfile = (p: string, content: string | Buffer) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); return p; };

test('memoryOn: default on, 1 on, 0 off, garbage falls back to on', () => {
  setMem(); assert.equal(memoryOn(), true, 'unset means on');
  setMem('1'); assert.equal(memoryOn(), true);
  setMem('0'); assert.equal(memoryOn(), false);
  setMem('garbage'); assert.equal(memoryOn(), true, 'an unknown value warns and falls through to the default');
  setMem();
});

test('normalizeTaskSlug: lowercases, separates, caps at 40, throws on empties', () => {
  assert.equal(normalizeTaskSlug('My Task!!'), 'my-task');
  assert.equal(normalizeTaskSlug('  TRAILING CAPS  '), 'trailing-caps');
  assert.equal(normalizeTaskSlug('a'.repeat(50)), 'a'.repeat(40));
  assert.throws(() => normalizeTaskSlug('---'));
  assert.throws(() => normalizeTaskSlug(''));
});

test('projectKeyOf: symlinks share a key, different dirs differ, a gone path does not throw', () => {
  const real = mkdtempSync(join(tmp, 'repo-'));
  const link = join(tmp, 'repo-link');
  symlinkSync(real, link);
  assert.equal(projectKeyOf(real), projectKeyOf(link));
  const other = mkdtempSync(join(tmp, 'other-repo-'));
  assert.notEqual(projectKeyOf(real), projectKeyOf(other));
  assert.ok(typeof projectKeyOf(join(tmp, 'no-such-repo')) === 'string');
});

test('memoryDirOf: task beats repo beats workspace, off means undefined', () => {
  setMem();
  const ws = 'w1';
  const repo = realRepo();
  const a1 = { memoryTask: 'my-task', repo };
  assert.equal(memoryDirOf(a1, data, ws), taskMemoryDir(data, ws, 'my-task'), 'memoryTask beats repo');
  const a2 = { repo };
  assert.equal(memoryDirOf(a2, data, ws), projectMemoryDir(data, repo));
  assert.equal(memoryDirOf({}, data, ws), workspaceMemoryDir(data, ws));
  setMem('0');
  assert.equal(memoryDirOf(a1, data, ws), undefined);
  assert.equal(memoryDirOf(a2, data, ws), undefined);
  assert.equal(memoryDirOf({}, data, ws), undefined);
  setMem();
});

test('memorySettings: the exact auto-memory object when on, undefined when off', () => {
  setMem();
  assert.deepEqual(memorySettings({}, data, 'w1'), { autoMemoryEnabled: true, autoMemoryDirectory: workspaceMemoryDir(data, 'w1') });
  setMem('0');
  assert.equal(memorySettings({}, data, 'w1'), undefined);
  setMem();
});

test('probeMemorySettings: probes never keep memory', () => {
  setMem();
  assert.deepEqual(probeMemorySettings(), { autoMemoryEnabled: false });
  setMem('0');
  assert.deepEqual(probeMemorySettings(), {});
  setMem();
});

test('memoryDenyRules: three file-tool spellings, // prefix, deduped and sorted', () => {
  assert.deepEqual(memoryDenyRules(['/x/b-memory', '/x/a-memory', '/x/a-memory']), [
    'Write(//x/a-memory/**)',
    'Edit(//x/a-memory/**)',
    'NotebookEdit(//x/a-memory/**)',
    'Write(//x/b-memory/**)',
    'Edit(//x/b-memory/**)',
    'NotebookEdit(//x/b-memory/**)',
  ]);
});

test('foreignMemoryDirs: every existing foreign tree listed, own excluded, global always present', () => {
  for (const w of ['w1', 'w2']) {
    mkdirSync(join(data, 'workspaces', w, 'memory'), { recursive: true });
    for (const t of ['a', 'b']) mkdirSync(join(data, 'workspaces', w, 'memory-tasks', t), { recursive: true });
  }
  mkdirSync(join(data, 'memory', 'projects', 'p1-12345678'), { recursive: true });
  const own = join(data, 'workspaces', 'w1', 'memory-tasks', 'a');
  const dirs = foreignMemoryDirs(data, own);
  assert.ok(!dirs.includes(own), 'own dir is not foreign');
  for (const d of [
    globalMemoryDir(),
    join(data, 'workspaces', 'w1', 'memory'),
    join(data, 'workspaces', 'w1', 'memory-tasks', 'b'),
    join(data, 'workspaces', 'w2', 'memory'),
    join(data, 'workspaces', 'w2', 'memory-tasks', 'a'),
    join(data, 'workspaces', 'w2', 'memory-tasks', 'b'),
    join(data, 'memory', 'projects', 'p1-12345678'),
  ]) assert.ok(dirs.includes(d), `${d} must be listed`);
  assert.deepEqual([...new Set(dirs)].sort(), [...dirs].sort(), 'sorted and deduped');
});

test('foreignMemoryWrite: only foreign memory trees answer true', () => {
  setMem();
  const own = join(data, 'workspaces', 'w1', 'memory');
  const t = (p: string) => foreignMemoryWrite(p, own, data);
  assert.equal(t(join(own, 'MEMORY.md')), false, 'inside own');
  assert.equal(t(join(own, 'sub', 'deep.md')), false, 'a deeper file inside own');
  assert.equal(t(join(globalMemoryDir(), 'MEMORY.md')), true, 'inside the global dir');
  assert.equal(t(join(data, 'memory', 'projects', 'p1-12345678', 'MEMORY.md')), true, 'inside a project dir');
  assert.equal(t(join(data, 'workspaces', 'w2', 'memory', 'MEMORY.md')), true, 'inside another workspace memory');
  assert.equal(t(join(data, 'workspaces', 'w1', 'memory-tasks', 'sibling', 'MEMORY.md')), true, 'a sibling task dir is foreign');
  assert.equal(t(join(data, 'workspaces', 'w1', 'some-other-folder', 'f.md')), false, 'a plain workspace folder is not memory');
  assert.equal(t(join(data, 'workspaces', 'w2', 'memory-tasks', 'a', 'MEMORY.md')), true, 'task memory of a different workspace');
  assert.equal(t(join(tmp, 'outside.md')), false, 'outside all trees');
  assert.equal(foreignMemoryWrite('', undefined, data), false, 'empty target');
  for (const p of [
    join(own, 'MEMORY.md'),
    join(globalMemoryDir(), 'MEMORY.md'),
    join(data, 'workspaces', 'w2', 'memory', 'MEMORY.md'),
    join(data, 'memory', 'projects', 'p1-12345678', 'MEMORY.md'),
  ]) assert.equal(foreignMemoryWrite(p, undefined, data), true, `no own dir: ${p} counts as foreign`);
  setMem();
});

test('promoteMemory: copies byte for byte, indexes idempotently, refuses bad input and secrets', () => {
  const tiers = { global: mkdtempSync(join(tmp, 'tier-global-')), workspace: mkdtempSync(join(tmp, 'tier-ws-')) };
  const src = mkfile(join(tmp, 'src-note.md'), 'one teaches the arbiter\n');
  const first = promoteMemory(src, 'workspace', {}, tiers);
  assert.equal(first.name, basename(src), 'default name is the basename');
  assert.equal(first.target, join(tiers.workspace, basename(src)));
  assert.equal(readFileSync(first.target, 'utf8'), 'one teaches the arbiter\n', 'byte for byte');
  assert.ok(existsSync(src), 'the source stays');
  const index = () => readFileSync(join(tiers.workspace, 'MEMORY.md'), 'utf8');
  assert.ok(index().includes(`- [${first.name.slice(0, -3)}](${first.name})\n`), 'the index carries the line');
  promoteMemory(src, 'workspace', {}, tiers);
  const lines = index().trim().split('\n');
  assert.equal(lines.length, 1, 'a second promote replaces the line instead of appending');
  const second = promoteMemory(src, 'workspace', { name: 'renamed.md', summary: 'a summary' }, tiers);
  assert.equal(second.name, 'renamed.md');
  assert.ok(index().includes('- [renamed](renamed.md) - a summary'), 'the line text follows the summary');
  assert.equal(index().trim().split('\n').length, 2, 'two files, two lines');
  promoteMemory(src, 'global', { name: 'shared.md' }, tiers);
  assert.ok(existsSync(join(tiers.global, 'shared.md')), 'the global tier works');
  const big = mkfile(join(tmp, 'big.md'), 'x'.repeat(32 * 1024 + 1));
  assert.throws(() => promoteMemory(big, 'workspace', {}, tiers), /32/);
  const notMd = mkfile(join(tmp, 'note.txt'), 'text');
  assert.throws(() => promoteMemory(notMd, 'workspace', {}, tiers), /markdown/);
  const asDir = join(tmp, 'dir.md');
  mkdirSync(asDir);
  assert.throws(() => promoteMemory(asDir, 'workspace', {}, tiers), /regular file/);
  assert.throws(() => promoteMemory(join(tmp, 'no-such.md'), 'workspace', {}, tiers), /does not exist/);
  assert.throws(() => promoteMemory('relative.md', 'workspace', {}, tiers), /absolute/);
  assert.throws(() => promoteMemory(src, 'workspace', { name: 'MEMORY.md' }, tiers), /index name/);
  assert.throws(() => promoteMemory(src, 'workspace', { name: 'Bad_Name.md' }, tiers), /name/);
  const namedIndex = mkfile(join(tmp, 'MEMORY.md'), 'looks like an index\n');
  assert.throws(() => promoteMemory(namedIndex, 'workspace', {}, tiers), /index name/, 'a source named MEMORY.md is refused with the default name');
  const badDefault = mkfile(join(tmp, 'Bad_Name.md'), 'content\n');
  assert.throws(() => promoteMemory(badDefault, 'workspace', {}, tiers), /name/, 'the default name meets the same shape check');
  assert.throws(() => promoteMemory(src, 'bogus' as never, {}, tiers), /tier/);
  const key = mkfile(join(tmp, 'key.md'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n');
  assert.throws(() => promoteMemory(key, 'workspace', {}, tiers), /private key/);
  const token = mkfile(join(tmp, 'token.md'), 'token sk-abcdefghijklmnopqrst here\n');
  assert.throws(() => promoteMemory(token, 'workspace', {}, tiers), /token/);
  const unquoted = mkfile(join(tmp, 'unquoted.md'), 'db_password=hunter2hunter2xyz\n');
  assert.throws(() => promoteMemory(unquoted, 'workspace', {}, tiers), /credential assignment/, 'an unquoted assignment is a secret shape too');
  for (const [file, content, what] of [
    ['google.md', 'key AIzaSyA1234567890abcdefghijklmnopqrstuvwx is leaked', /Google API key/],
    ['groq.md', 'gsk_abc123DEF456ghi789JKLmno is leaked', /Groq/],
    ['gitlab.md', 'glpat-abc123def456ghi789jkl is leaked', /GitLab/],
    ['npm.md', 'npm_Abc123def456ghi789jkl is leaked', /npm token/],
  ] as const) {
    const f = mkfile(join(tmp, file), `${content}\n`);
    assert.throws(() => promoteMemory(f, 'workspace', {}, tiers), what, content);
  }
  const prose = mkfile(join(tmp, 'prose.md'), 'the password field accepts any string; do not hardcode secrets in prose.\n');
  assert.doesNotThrow(() => promoteMemory(prose, 'workspace', {}, tiers));
  assert.throws(() => promoteMemory(src, 'project', {}, tiers), /no project/);
  assert.throws(() => promoteMemory(src, 'project', {}, { ...tiers, project: undefined }), /no project/);
  assert.deepEqual(readdirSync(tiers.workspace).filter((f) => f.startsWith('.tmp-')), [], 'no temp files are left behind');
});

test('taskRemove: removes exactly its own dir and reports the files it held', () => {
  const ws = 'tw';
  mkfile(join(data, 'workspaces', ws, 'memory-tasks', 'gone-task', 'a.md'), 'a');
  mkfile(join(data, 'workspaces', ws, 'memory-tasks', 'gone-task', 'sub', 'b.txt'), 'b');
  mkfile(join(data, 'workspaces', ws, 'memory-tasks', 'kept-task', 'c.md'), 'c');
  const { removed } = taskRemove(data, ws, 'gone-task');
  assert.deepEqual(removed, ['a.md', 'sub/b.txt'], 'posix-relative file paths');
  assert.ok(!existsSync(join(data, 'workspaces', ws, 'memory-tasks', 'gone-task')), 'the dir is gone');
  assert.ok(existsSync(join(data, 'workspaces', ws, 'memory-tasks', 'kept-task', 'c.md')), 'the sibling task dir is untouched');
  assert.throws(() => taskRemove(data, ws, 'never-was'), /never-was/);
  mkfile(join(data, 'workspaces', ws, 'memory-tasks', 'raw-task', 'd.md'), 'd');
  assert.deepEqual(taskRemove(data, ws, 'Raw Task!').removed, ['d.md'], 'the raw spawn spelling is normalized and accepted');
  assert.throws(() => taskRemove(data, ws, 'Bad Slug'), /no task memory dir/, 'an unknown slug names the missing dir');
  assert.throws(() => taskRemove(data, ws, '!!!'), /slug/, 'garbage that normalizes to nothing stays refused');
});

test('globalMemorySection: empty when off or blank, over the cap the newest lines stay', () => {
  setMem();
  assert.ok(globalMemorySection('a rule').includes('# Global memory index'));
  assert.ok(globalMemorySection('a rule').includes('a rule'));
  assert.ok(globalMemorySection('a rule').startsWith('\n\n'));
  assert.equal(globalMemorySection('a'.repeat(GLOBAL_MEMORY_CAP)), `\n\n# Global memory index\n${'a'.repeat(GLOBAL_MEMORY_CAP)}`, 'exactly the cap: not cut');
  setMem('0');
  assert.equal(globalMemorySection('a rule'), '');
  assert.equal(globalMemorySection('   '), '');
  setMem();
  const line = (i: number) => `rule-${String(i).padStart(2, '0')}: ${'k'.repeat(93)}`; // 102 chars per line
  const text = Array.from({ length: 42 }, (_, i) => line(i)).join('\n'); // 4325 chars, over the cap
  const cut = globalMemorySection(text);
  assert.ok(cut.startsWith('\n\n# Global memory index\n'), 'the block header stays');
  assert.ok(cut.includes(line(41)), 'the newest line survives');
  assert.ok(!cut.includes(line(0)), 'the oldest line is cut');
  assert.ok(cut.endsWith(`(oldest cut, the newest ${GLOBAL_MEMORY_CAP} chars kept)`), 'the cut line names what was kept');
  for (const l of cut.split('\n').slice(3, -1)) assert.ok(l.length === 102 && l.startsWith('rule-'), 'the kept body is whole lines only');
});

test('the MEMORY.md index lock: a live holder is waited out, a stale lock is taken over', async () => {
  const tiers = { global: mkdtempSync(join(tmp, 'tier-lock-global-')), workspace: mkdtempSync(join(tmp, 'tier-lock-ws-')) };
  const src = mkfile(join(tmp, 'lock-note.md'), 'lock content\n');
  const indexPath = join(tiers.workspace, 'MEMORY.md');
  const lock = `${indexPath}.lock`;
  // Stale lock: an old mtime is a crashed writer's leftover; the promote takes it over and removes it.
  writeFileSync(lock, '');
  const stale = new Date(Date.now() - 60_000);
  utimesSync(lock, stale, stale);
  promoteMemory(src, 'workspace', {}, tiers);
  assert.ok(existsSync(indexPath), 'the index was written despite the stale lock');
  assert.ok(!existsSync(lock), 'the taken-over lock is gone');
  // Live lock: a child process holds the lock, then releases it; the promote waits it out instead of stealing it.
  const child = spawn(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(lock)}, ''); setTimeout(() => { try { require('fs').unlinkSync(${JSON.stringify(lock)}) } catch {} process.exit(0) }, 1500);`]);
  await new Promise<void>((r, rej) => {
    const t0 = Date.now();
    const t = setInterval(() => {
      if (existsSync(lock)) (clearInterval(t), r());
      else if (Date.now() - t0 > 5000) (clearInterval(t), rej(new Error('the child never took the lock')));
    }, 10);
  });
  promoteMemory(src, 'workspace', { name: 'waited-out.md' }, tiers);
  assert.ok(readFileSync(indexPath, 'utf8').includes('waited-out'), 'the promote went through after the wait');
  assert.ok(!existsSync(lock), 'the promote released the lock');
  assert.equal(await new Promise<number>((r) => child.once('exit', r)), 0);
});

test('liveTaskWarning: names the running and waiting holders only, with the recreation note', () => {
  const mk = (id: string, status: string, memoryTask?: string) => ({ id, status, memoryTask });
  const agents = [mk('a-run', 'running', 't1'), mk('a-wait', 'waiting', 't1'), mk('a-idle', 'idle', 't1'), mk('a-stop', 'stopped', 't1'), mk('a-other', 'running', 't2'), mk('a-none', 'running')];
  const w = liveTaskWarning(agents, 't1')!;
  assert.ok(w.includes('a-run') && w.includes('a-wait'), w);
  assert.ok(!w.includes('a-idle') && !w.includes('a-stop') && !w.includes('a-other') && !w.includes('a-none'), w);
  assert.ok(w.includes('recreate the folder') && w.includes('stop them first'), 'the recreation and stop-first note');
  assert.equal(liveTaskWarning(agents, 'no-such'), undefined, 'no live holder: no warning');
});

function realRepo(): string {
  const d = mkdtempSync(join(tmp, 'agent-repo-'));
  return d;
}

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
