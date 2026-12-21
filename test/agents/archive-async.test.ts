// Archiving must not block the event loop, and a second archive of the same workspace while one runs is rejected.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-archive-async-test-'));
const data = join(tmp, 'data', 'jarvis');
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
const { loadWorkspaces, workspaces, archiveWorkspace, restoreWorkspace, ArchiveInProgress, listArchived } = await import('../../src/agents/agents.ts');

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const repo = join(tmp, 'repo');
mkdirSync(repo);
git(repo, 'init', '-q');
git(repo, 'config', 'user.name', 'T');
git(repo, 'config', 'user.email', 't@t');
writeFileSync(join(repo, 'f'), 'v1\n');
git(repo, 'add', 'f');
git(repo, 'commit', '-qm', 'init');

// One workspace with several worktree agents, each with uncommitted work: archiving runs many git processes.
const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
mkdirSync(join(data, 'workspaces', 'slow'), { recursive: true });
writeFileSync(join(data, 'workspaces.json'), JSON.stringify([{ id: 'slow', name: 'slow' }]));
writeFileSync(join(data, 'workspaces', 'slow', 'events.jsonl'), ids.map((id) => {
  const cwd = join(data, 'worktrees', id);
  git(repo, 'worktree', 'add', '-q', '-b', `jarvis/${id}`, cwd);
  writeFileSync(join(cwd, 'f'), `${id}\n`);
  return JSON.stringify({ type: 'spawned', agent: { id, name: id, task: '', cwd, repo, status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' } });
}).join('\n') + '\n');
loadWorkspaces();

test('the event loop keeps running during an archive, a second archive of the workspace is rejected, start and finish are logged', async () => {
  const logs: string[] = [];
  mock.method(console, 'log', (...a: unknown[]) => { logs.push(a.join(' ')); });
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  try {
    const w = workspaces.get('slow')!;
    const first = archiveWorkspace('slow', true);
    const before = ticks;
    try {
      const inProgress = (e: unknown) => e instanceof ArchiveInProgress && (e as { status?: number }).status === 409 && /archive in progress/.test((e as Error).message);
      await assert.rejects(archiveWorkspace('slow', true), inProgress);
      await assert.rejects(w.sendToAgent('a1', 'hello', 'user'), inProgress); // no turn may start while the worktrees are being removed
      await assert.rejects(() => w.deleteAgent('a1'), inProgress);
      await assert.rejects(w.compactAgent('a1'), inProgress);
      await assert.rejects(w.resetArbiterNow(), inProgress);
      await assert.rejects(w.sendToAgent('arbiter', 'note', 'system'), inProgress); // system senders catch it and queue
      await assert.rejects(() => restoreWorkspace('slow'), inProgress); // its notes move is still pending
    } finally {
      await first; // never leave the archive running into the next test
    }
    assert.ok(ticks - before >= 3, `timer ticked ${ticks - before} times while the archive ran: the loop was blocked`);
  } finally {
    clearInterval(timer);
    mock.restoreAll();
  }
  assert.ok(!workspaces.has('slow'));
  assert.deepEqual(listArchived().map((a) => a.id), ['slow']);
  assert.ok(ids.every((id) => !existsSync(join(data, 'worktrees', id))));
  assert.ok(logs.some((l) => /^archive slow: start$/.test(l)));
  assert.ok(logs.some((l) => /^archive slow: done in \d+ ms$/.test(l)));
  // The guard is released: a later archive of the same id reports the workspace missing, not "in progress".
  await assert.rejects(archiveWorkspace('slow'), /no workspace slow/);
});
