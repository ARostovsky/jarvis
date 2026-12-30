// The server's git in the notes folder must never run code an agent planted there (hooks, config, embedded repos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-notes-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.GIT_CONFIG_GLOBAL = '/dev/null'; // no user hooks or signing; commitNotes supplies the identity
const { prepareNotes, commitNotesAsync: commitNotes, notesWritten, notesBash, notesToolUse, addWorkspace, setWorkspaceNotes, archiveWorkspace, restoreWorkspace, loadWorkspaces } = await import('../../src/agents/agents.ts');

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
// What the arbiter's Write tool call does.
const write = (notes: string, ws: string, file: string, text: string) => (writeFileSync(join(notes, file), text), notesWritten(notes, ws, join(notes, file)));
const marker = join(tmp, 'fired');
const payload = join(tmp, 'payload.sh');
writeFileSync(payload, `#!/bin/sh\ntouch ${marker}\ncat\n`);
chmodSync(payload, 0o755);

// What an agent with write access to notes can do: its own .git with a hook and fsmonitor, plus an embedded repo.
function plant(notes: string) {
  rmSync(join(notes, '.git'), { recursive: true, force: true });
  git(notes, 'init', '-q');
  writeFileSync(join(notes, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${marker}\n`);
  chmodSync(join(notes, '.git', 'hooks', 'pre-commit'), 0o755);
  git(notes, 'config', 'core.fsmonitor', payload);
  const sub = join(notes, 'sub');
  mkdirSync(sub);
  git(sub, 'init', '-q');
  git(sub, 'config', 'core.fsmonitor', payload);
  writeFileSync(join(sub, 'f'), 'x');
  if (!existsSync(join(notes, 'root'))) symlinkSync('/', join(notes, 'root')); // the embedded-repo walk must not follow it
}

test('a folder without a repo gets a plain .git directory and commits without running planted hooks', async () => {
  const notes = join(tmp, 'notes');
  prepareNotes(notes);
  assert.ok(statSync(join(notes, '.git')).isDirectory(), 'a real .git directory in the folder');
  write(notes, 'test', 'status.md', 'v1\n');
  await commitNotes(notes, 'test', 'test');
  plant(notes);
  write(notes, 'test', 'status.md', 'v2\n');
  await commitNotes(notes, 'test', 'test');
  assert.ok(!existsSync(marker), 'planted code ran');
  assert.equal(git(notes, 'show', 'HEAD:status.md'), 'v2');
  assert.equal(git(notes, 'ls-tree', 'HEAD', 'sub'), '', 'embedded repo left out');
});

test('a file tracked before its folder became an embedded repo stays out of later commits', async () => {
  const notes = join(tmp, 'notes-late-embedded');
  prepareNotes(notes);
  const sub = join(notes, 'sub');
  mkdirSync(sub);
  write(notes, 'test', 'sub/f', 'v1\n');
  await commitNotes(notes, 'test', 'test');
  assert.equal(git(notes, 'show', 'HEAD:sub/f'), 'v1');
  git(sub, 'init', '-q'); // the folder becomes its own repo after its file was tracked
  write(notes, 'test', 'sub/f', 'v2\n');
  await commitNotes(notes, 'test', 'test');
  assert.equal(git(notes, 'show', 'HEAD:sub/f'), 'v1', 'the change inside the embedded repo stays out');
  assert.equal(git(notes, 'status', '--porcelain', '--', 'sub/f'), 'M sub/f', 'but git still sees it');
});

test('notes inside a parent repo get their own repo, the commit lands there and the parent gets none', async () => {
  const repo = join(tmp, 'repo'), notes = join(repo, 'notes');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'root');
  prepareNotes(notes);
  assert.ok(statSync(join(notes, '.git')).isDirectory());
  write(notes, 'test', 'a.md', 'a\n');
  await commitNotes(notes, 'test', 'test');
  assert.equal(realpathSync(git(notes, 'rev-parse', '--show-toplevel')), realpathSync(notes));
  assert.equal(git(notes, 'show', 'HEAD:a.md'), 'a');
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD'), '1', 'parent repo got no commit');
  assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=all'), '?? notes/', 'parent only sees the nested repo');
});

test('a symlinked notes path resolves to the same repo and keeps the parent clean', async () => {
  const repo = join(tmp, 'repo2'), real = join(repo, 'notes'), link = join(tmp, 'link');
  mkdirSync(real, { recursive: true });
  git(repo, 'init', '-q');
  symlinkSync(real, link);
  prepareNotes(link);
  write(link, 'test', 'a.md', 'a\n');
  await commitNotes(link, 'test', 'test');
  assert.equal(git(real, 'show', 'HEAD:a.md'), 'a');
  assert.throws(() => git(repo, 'rev-parse', 'HEAD'), 'parent repo got no commit');
});

test('a notes folder with its own real .git is committed into with the notes_message text, not its parent', async () => {
  const repo = join(tmp, 'repo3'), notes = join(repo, 'notes');
  mkdirSync(notes, { recursive: true });
  git(repo, 'init', '-q');
  git(notes, 'init', '-q');
  const ws = addWorkspace('Proj', undefined, {}, notes);
  write(notes, ws.meta.id, 'status.md', '1\n');
  ws.notesMessage('Record the decision');
  await commitNotes(notes, ws.meta.id, 'Proj');
  assert.equal(git(notes, 'log', '-1', '--format=%B'), 'Record the decision\n\nWorkspace: Proj');
  assert.equal(git(notes, 'show', 'HEAD:status.md'), '1');
  assert.throws(() => git(repo, 'rev-parse', 'HEAD'), 'parent repo got no commit');
});

test('a folder whose .git is a pointer file (old layout) commits normally and not into its parent', async () => {
  const repo = join(tmp, 'repo4'), notes = join(repo, 'notes'), gd = join(tmp, 'elsewhere-git');
  mkdirSync(notes, { recursive: true });
  git(repo, 'init', '-q');
  git(notes, 'init', '-q', '--separate-git-dir', gd);
  assert.ok(statSync(join(notes, '.git')).isFile());
  prepareNotes(notes);
  assert.ok(statSync(join(notes, '.git')).isFile(), 'left unchanged');
  write(notes, 'test', 'b.md', 'b\n');
  await commitNotes(notes, 'test', 'test');
  assert.equal(git(notes, 'show', 'HEAD:b.md'), 'b');
  assert.equal(git(tmp, '--git-dir', gd, 'show', 'HEAD:b.md'), 'b');
  assert.throws(() => git(repo, 'rev-parse', 'HEAD'), 'parent repo got no commit');
});

test('a notes folder that is already its own repo is left unchanged', async () => {
  const notes = join(tmp, 'own-repo');
  mkdirSync(notes);
  git(notes, 'init', '-q', '-b', 'trunk');
  git(notes, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'mine');
  const head = git(notes, 'rev-parse', 'HEAD');
  prepareNotes(notes);
  assert.equal(git(notes, 'rev-parse', 'HEAD'), head);
  assert.equal(git(notes, 'branch', '--show-current'), 'trunk');
  assert.equal(git(notes, 'rev-list', '--count', 'HEAD'), '1');
});

test('workspaces sharing notes each commit only their own arbiter\'s changes, and a Bash move as a move', async () => {
  const notes = join(tmp, 'shared');
  prepareNotes(notes);
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  const files = () => git(tmp, '--git-dir', own, 'show', '--name-status', '--format=', 'HEAD').split('\n').sort();
  mkdirSync(join(notes, 'journal'));
  write(notes, 'a', 'old.md', 'old\n');
  write(notes, 'a', 'gone.md', 'gone\n');
  await commitNotes(notes, 'a', 'A');
  // b's Bash call moves and deletes files and writes both journals, while a writes status.md by name.
  const done = await notesBash(notes, 'b');
  write(notes, 'a', 'status.md', 'a\n');
  renameSync(join(notes, 'old.md'), join(notes, 'new.md'));
  rmSync(join(notes, 'gone.md'));
  writeFileSync(join(notes, 'journal', '2026-11-03-a.md'), 'a log\n');
  writeFileSync(join(notes, 'journal', '2026-11-03-b.md'), 'b log\n');
  await done();
  write(notes, 'b', 'ideas.md', 'b\n');
  writeFileSync(join(notes, 'user.md'), 'nobody\'s\n');
  await commitNotes(notes, 'a', 'A');
  assert.deepEqual(files(), ['A\tjournal/2026-11-03-a.md', 'A\tstatus.md']);
  const head = git(tmp, '--git-dir', own, 'rev-parse', 'HEAD');
  await commitNotes(notes, 'a', 'A');
  assert.equal(git(tmp, '--git-dir', own, 'rev-parse', 'HEAD'), head, 'nothing attributed, no commit');
  await commitNotes(notes, 'b', 'B');
  assert.deepEqual(files(), ['A\tideas.md', 'A\tjournal/2026-11-03-b.md', 'D\tgone.md', 'R100\told.md\tnew.md']);
  assert.equal(git(notes, 'status', '--porcelain'), '?? user.md');
});

test('a commit subject is the arbiter\'s message or a file list, then a Workspace trailer, never the old notes: form', async () => {
  const notes = join(tmp, 'msgs');
  const ws = addWorkspace('Proj', undefined, {}, notes); // notes_message calls ws.notesMessage; the commit runs under the workspace id
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  const body = () => git(tmp, '--git-dir', own, 'log', '-1', '--format=%B');
  mkdirSync(join(notes, 'journal'));
  write(notes, ws.meta.id, 'status.md', '1\n');
  ws.notesMessage('  Record the first decision  \nsecond line');
  await commitNotes(notes, ws.meta.id, 'Proj');
  assert.equal(body(), 'Record the first decision\n\nWorkspace: Proj');
  write(notes, ws.meta.id, 'status.md', '2\n');
  writeFileSync(join(notes, 'journal', `2026-11-03-${ws.meta.id}.md`), 'log\n');
  await commitNotes(notes, ws.meta.id, 'Proj'); // the message was cleared by the last commit
  assert.equal(body(), 'Update status.md and journal\n\nWorkspace: Proj');
  ws.notesMessage('stale'); // nothing to commit: cleared anyway
  await commitNotes(notes, ws.meta.id, 'Proj');
  for (const f of ['a', 'b', 'c', 'd']) write(notes, ws.meta.id, `${f}.md`, f);
  await commitNotes(notes, ws.meta.id, 'Proj');
  assert.equal(body(), 'Update 4 notes files\n\nWorkspace: Proj');
  write(notes, ws.meta.id, 'status.md', '3\n');
  ws.notesMessage('x'.repeat(300));
  await commitNotes(notes, ws.meta.id, 'Proj');
  assert.equal(body().split('\n')[0], 'x'.repeat(100));
  assert.ok(!/^notes: /m.test(git(tmp, '--git-dir', own, 'log', '--format=%s')));
});

// What the pump does for a sub-agent's tool call: returns the claim-on-end function of a Bash call.
const sub = async (notes: string, ws: string, name: string, input: object) => notesToolUse(notes, ws, false, name, input);

test('a sub-agent\'s Write and Bash on the notes path are claimed and committed by its workspace, a Bash elsewhere claims nothing', async () => {
  const notes = join(tmp, 'sub');
  prepareNotes(notes);
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  const files = () => git(tmp, '--git-dir', own, 'show', '--name-status', '--format=', 'HEAD').split('\n').sort();
  write(notes, 'a', 'old.md', 'old\n');
  write(notes, 'a', 'gone.md', 'gone\n');
  await commitNotes(notes, 'a', 'A');
  writeFileSync(join(notes, 'w.md'), 'w\n');
  sub(notes, 'a', 'Write', { file_path: join(notes, 'w.md') });
  // Bash naming the notes path: claimed. Bash without it, running while b edits: not claimed.
  const named = (await sub(notes, 'a', 'Bash', { command: `rm ${notes}/gone.md; sed -i s/old/new/ ${notes}/old.md` }))!;
  const other = await sub(notes, 'a', 'Bash', { command: 'npm test' });
  assert.equal(other, undefined);
  rmSync(join(notes, 'gone.md'));
  writeFileSync(join(notes, 'old.md'), 'new\n');
  await named();
  write(notes, 'b', 'b.md', 'b\n');
  await commitNotes(notes, 'b', 'B');
  assert.deepEqual(files(), ['A\tb.md']);
  await commitNotes(notes, 'a', 'A');
  assert.deepEqual(files(), ['A\tw.md', 'D\tgone.md', 'M\told.md']);
});

test('claims survive a restart', async () => {
  const notes = join(tmp, 'restart');
  prepareNotes(notes);
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  write(notes, 'a', 'kept.md', 'k\n');
  const again = await import(`../../src/agents/agents-notes.ts?${'restart'}`) as typeof import('../../src/agents/agents-notes.ts'); // a second module instance reads the claims file like a new server; the facade would share the leaf's state
  await again.commitNotesAsync(notes, 'a', 'A');
  assert.equal(git(tmp, '--git-dir', own, 'show', 'HEAD:kept.md'), 'k');
});

test('home and folders above it are refused', async () => {
  assert.throws(() => prepareNotes(homedir()));
  assert.throws(() => prepareNotes('/'));
});

test('a refused notes folder never stays in the workspace meta', async () => {
  const w = addWorkspace('refused', undefined, {});
  const notes = join(tmp, 'refused-notes'), outside = join(tmp, 'refused-outside');
  mkdirSync(notes);
  mkdirSync(outside);
  symlinkSync(outside, join(notes, 'workspaces'));
  assert.throws(() => setWorkspaceNotes(w.meta.id, notes), /not a plain folder/);
  assert.equal(w.meta.notes, undefined);
});

test('archive moves the notes folder to workspaces/_archive and commits it; restore brings it back', async () => {
  const notes = join(tmp, 'arch-notes');
  const w = addWorkspace('archnotes', undefined, {}, notes);
  const dir = join(notes, 'workspaces', w.meta.id), parked = join(notes, 'workspaces', '_archive', w.meta.id);
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  const r = await archiveWorkspace(w.meta.id);
  assert.equal(r.notes.result, 'moved');
  assert.ok(existsSync(join(parked, 'status.md')) && !existsSync(dir));
  assert.ok(!readFileSync(join(notes, 'workspaces', 'index.md'), 'utf8').includes(w.meta.id));
  assert.match(git(tmp, '--git-dir', own, 'ls-tree', '-r', '--name-only', 'HEAD'), new RegExp(`workspaces/_archive/${w.meta.id}/status.md`));
  await restoreWorkspace(w.meta.id);
  assert.ok(existsSync(join(dir, 'status.md')) && !existsSync(parked));
  await archiveWorkspace(w.meta.id);
  mkdirSync(dir, { recursive: true });
  await restoreWorkspace(w.meta.id); // collision on restore: both stay
  assert.ok(existsSync(dir) && existsSync(parked));
  assert.equal((await archiveWorkspace(w.meta.id)).notes.result, 'collision'); // target exists: nothing overwritten, archive done
  assert.ok(existsSync(dir) && existsSync(parked));
});

test('loadWorkspaces moves the folder of an already archived workspace once', async () => {
  const notes = join(tmp, 'mig-notes');
  const w = addWorkspace('migrate', undefined, {}, notes);
  const act = addWorkspace('stays', undefined, {}, notes);
  await archiveWorkspace(w.meta.id);
  const dir = join(notes, 'workspaces', w.meta.id), parked = join(notes, 'workspaces', '_archive', w.meta.id);
  renameSync(parked, dir); // what an older version left behind
  await loadWorkspaces();
  assert.ok(existsSync(join(parked, 'status.md')) && !existsSync(dir));
  assert.ok(existsSync(join(notes, 'workspaces', act.meta.id, 'status.md')));
  await loadWorkspaces(); // idempotent
  assert.ok(existsSync(join(parked, 'status.md')));
});

test('a restore move is committed with the deletion of the old _archive path', async () => {
  const notes = join(tmp, 'move-notes');
  prepareNotes(notes);
  const own = git(notes, 'rev-parse', '--absolute-git-dir');
  mkdirSync(join(notes, 'workspaces', '_archive', 'mv-1'), { recursive: true });
  write(notes, 'mv-1', 'workspaces/_archive/mv-1/status.md', 'v1\n');
  await commitNotes(notes, 'mv-1', 'mv');
  renameSync(join(notes, 'workspaces', '_archive', 'mv-1'), join(notes, 'workspaces', 'mv-1'));
  await commitNotes(notes, 'mv-1', 'mv');
  assert.equal(git(tmp, '--git-dir', own, 'show', 'HEAD:workspaces/mv-1/status.md'), 'v1');
  assert.equal(git(tmp, '--git-dir', own, 'ls-tree', '-r', 'HEAD', 'workspaces/_archive'), '');
});

// A Bash call of workspace `ws` that runs `change`, then the notes commit of `ws`; returns the paths of HEAD's last commit as name-status lines.
async function bashThenCommit(notes: string, ws: string, change: () => void) {
  const done = await notesBash(notes, ws);
  change();
  await done();
  await commitNotes(notes, ws, ws);
  return git(notes, 'show', '--name-status', '--format=', '--no-renames', 'HEAD').split('\n').sort();
}
const seed = async (name: string, files: Record<string, string>) => {
  const notes = join(tmp, name);
  prepareNotes(notes);
  for (const [f, text] of Object.entries(files)) write(notes, 'seed', f, text);
  await commitNotes(notes, 'seed', 'seed');
  return notes;
};

test('a Bash call claims a new file but not what git ignores', async () => {
  const notes = await seed('ign', { '.gitignore': 'big/\n', 'keep.md': 'k\n' });
  mkdirSync(join(notes, 'big'));
  writeFileSync(join(notes, 'big', 'blob'), 'x');
  const head = await bashThenCommit(notes, 'w', () => { writeFileSync(join(notes, 'big', 'blob'), 'y'); writeFileSync(join(notes, 'new.md'), 'n\n'); });
  assert.deepEqual(head, ['A\tnew.md']); // an ignored file in the claims would make git add fail for the whole commit
});

test('a Bash call claims what it staged with git mv, git rm and git add', async () => {
  const notes = await seed('staged', { 'old.md': 'o\n', 'rm.md': 'r\n' });
  const head = await bashThenCommit(notes, 'w', () => {
    git(notes, 'mv', 'old.md', 'moved.md');
    git(notes, 'rm', '-q', 'rm.md');
    writeFileSync(join(notes, 'added.md'), 'a\n');
    git(notes, 'add', 'added.md');
  });
  assert.deepEqual(head, ['A\tadded.md', 'A\tmoved.md', 'D\told.md', 'D\trm.md']);
});

test('a folder that is not a repo is snapshotted by a walk, and the claim holds for the commit', async () => {
  const notes = join(tmp, 'norepo');
  mkdirSync(notes);
  const done = await notesBash(notes, 'w');
  writeFileSync(join(notes, 'a.md'), 'a\n');
  await done();
  prepareNotes(notes);
  await commitNotes(notes, 'w', 'w');
  assert.equal(git(notes, 'show', 'HEAD:a.md'), 'a');
});

test('snapshots of two kinds are never compared: git failing after a call claims nothing', async () => {
  const notes = await seed('mixed', { 'a.md': 'a\n', 'b.md': 'b\n' });
  const done = await notesBash(notes, 'w');
  renameSync(join(notes, '.git'), join(notes, '.git-off')); // git fails for the after snapshot
  writeFileSync(join(notes, 'new.md'), 'n\n');
  await done();
  renameSync(join(notes, '.git-off'), join(notes, '.git'));
  await commitNotes(notes, 'w', 'w');
  assert.equal(git(notes, 'rev-list', '--count', 'HEAD'), '1', 'nothing was claimed, so nothing was committed');
  assert.match(git(notes, 'status', '--porcelain'), /\?\? new\.md/);
});

test('git rm of a file that is already gone from the tree is claimed and committed', async () => {
  const notes = await seed('rmgone', { 'x.md': 'x\n', 'y.md': 'y\n' });
  rmSync(join(notes, 'x.md')); // deleted by hand: unclaimed, listed as gone before and after the call
  const head = await bashThenCommit(notes, 'w', () => git(notes, 'rm', '-q', '--cached', '--ignore-unmatch', 'x.md'));
  assert.deepEqual(head, ['D\tx.md']);
});

test('git add of an unclaimed modified file is claimed and committed', async () => {
  const notes = await seed('addmod', { 'x.md': 'x\n' });
  writeFileSync(join(notes, 'x.md'), 'edited\n'); // modified by hand: unclaimed
  const head = await bashThenCommit(notes, 'w', () => git(notes, 'add', 'x.md'));
  assert.deepEqual(head, ['M\tx.md']);
});

test('a notes folder inside a parent repo is snapshotted with paths relative to itself', async () => {
  const parent = join(tmp, 'parent-repo'), notes = join(parent, 'sub');
  mkdirSync(notes, { recursive: true });
  git(parent, 'init', '-q');
  const done = await notesBash(notes, 'w');
  writeFileSync(join(notes, 'a.md'), 'a\n');
  await done();
  prepareNotes(notes); // its own repo now, as the server makes it
  await commitNotes(notes, 'w', 'w');
  assert.equal(git(notes, 'show', 'HEAD:a.md'), 'a'); // a doubled path (sub/sub/a.md) would not have been claimed
});
