// The workspace shared folder: where the arbiter prompt points, and that /api/local-file serves it whatever the workspace is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-shared-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when the modules load
const notes = join(tmp, 'notes');
process.env.JARVIS_FILE_ROOTS = `${join(tmp, 'data')}:${notes}`;
const { createWorkspace, sharedPrompt, setWorkspaceNotes, workspaces, loadWorkspaces } = await import('../../src/agents/agents.ts');
const { localFile, DEFAULT_ROOTS, isServed } = await import('../../src/server/local-file.ts');
const file = (p: string) => (mkdirSync(join(p, '..'), { recursive: true }), writeFileSync(p, 'x'), p);

test('default roots follow XDG_DATA_HOME', () => assert.ok(DEFAULT_ROOTS.includes(join(tmp, 'data', 'jarvis'))));

test('arbiter prompt names the resolved shared folder: in the notes with notes, in the data dir without', () => {
  mkdirSync(notes, { recursive: true });
  const withNotes = createWorkspace({ id: 'w-n1', name: 'n', notes } as never).arbiterPrompt();
  assert.ok(withNotes.includes(`${join(notes, 'workspaces', 'w-n1', 'shared')}/ (served`), withNotes.slice(-600));
  const without = createWorkspace({ id: 'w-d1', name: 'd' }).arbiterPrompt();
  assert.ok(without.includes(`${join(tmp, 'data', 'jarvis', 'workspaces', 'w-d1', 'shared')}/ (served`), without.slice(-600));
});

test('no folder served: root fallback only when served, never ~/Documents or /tmp; a secret-looking id falls back to a folder that really opens', () => {
  const none = sharedPrompt('w-x', join(tmp, 'elsewhere', 'shared'));
  assert.ok(!none.includes('(served') && none.includes(`${join(tmp, 'data')}/jarvis-w-x/`), none);
  const bad = sharedPrompt('token-ab12', join(tmp, 'elsewhere', 'shared'));
  assert.ok(bad.includes('No served folder'), bad); // jarvis-token-ab12 would 404: not offered
  const keep = process.env.JARVIS_FILE_ROOTS;
  try {
    for (const r of [join(homedir(), 'Documents'), '/tmp']) {
      process.env.JARVIS_FILE_ROOTS = r;
      const p = sharedPrompt('w-x', '/var/nowhere/shared');
      assert.ok(p.includes('No served folder'), p);
    }
  } finally { process.env.JARVIS_FILE_ROOTS = keep; }
});

test('notes not served: the shared folder is the data dir one, served and exempt, not a root fallback', () => {
  const bad = join(tmp, 'data', 'my-private-notes');
  const p = sharedPrompt('token-ab12', join(bad, 'workspaces', 'token-ab12', 'shared'), join(tmp, 'data', 'jarvis', 'workspaces', 'token-ab12', 'shared'));
  assert.ok(p.includes(`${join(tmp, 'data', 'jarvis', 'workspaces', 'token-ab12', 'shared')}/ (served`), p);
});

test('setWorkspaceNotes registers the new notes folder: the prompt says served without a restart', () => {
  const w = createWorkspace({ id: 'w-set1', name: 'Token refresh' });
  workspaces.set('w-set1', w);
  assert.ok(!w.arbiterPrompt().includes(join(tmp, 'data', 'n2')));
  setWorkspaceNotes('w-set1', join(tmp, 'data', 'n2'));
  assert.ok(w.arbiterPrompt().includes(`${join(tmp, 'data', 'n2', 'workspaces', 'w-set1', 'shared')}/ (served`), w.arbiterPrompt().slice(-500));
  assert.ok(localFile(file(join(tmp, 'data', 'n2', 'workspaces', '_archive', 'token-ab12', 'shared', 'a.png'))), 'archived ids stay openable');
});

test('files in workspaces/<id>/shared/ are served for any id, secret-looking names below and elsewhere stay denied', () => {
  for (const root of [join(tmp, 'data', 'jarvis'), notes]) {
    assert.ok(localFile(file(join(root, 'workspaces', 'token-refresh-ab12', 'shared', 'a.png'))), root);
    assert.equal(localFile(file(join(root, 'workspaces', 'token-refresh-ab12', 'other', 'a.png'))), undefined);
    assert.equal(localFile(file(join(root, 'workspaces', 'w-1', 'shared', 'my-token.png'))), undefined);
    assert.equal(localFile(file(join(root, 'workspaces', 'w-1', 'shared', '.git', 'a.png'))), undefined);
    assert.equal(localFile(file(join(root, 'proj', 'workspaces', 'credentials', 'shared', 'k.json'))), undefined);
    assert.equal(localFile(file(join(root, 'workspaces', '.ssh', 'shared', 'a.txt'))), undefined);
    assert.equal(localFile(file(join(root, 'token', 'workspaces', 'w-1', 'shared', 'a.png'))), undefined);
  }
});

test('isServed agrees with the file policy: a notes folder with a secret-looking name is not served', () => {
  const bad = join(tmp, 'data', 'my-private-notes');
  createWorkspace({ id: 'w-p1', name: 'p', notes: bad } as never);
  assert.equal(isServed(join(bad, 'workspaces', 'w-p1', 'shared')), false);
  assert.ok(!sharedPrompt('w-p1', join(bad, 'workspaces', 'w-p1', 'shared')).includes('(served'));
  assert.equal(isServed(join(notes, 'workspaces', 'w-n1', 'shared')), true);
});

test('two workspaces on one notes path get separate shared folders by id', () => {
  const a = createWorkspace({ id: 'w-s1', name: 'a', notes } as never).arbiterPrompt(), b = createWorkspace({ id: 'w-s2', name: 'b', notes } as never).arbiterPrompt();
  assert.ok(a.includes(`${join(notes, 'workspaces', 'w-s1', 'shared')}/`) && !a.includes('w-s2'));
  assert.ok(b.includes(`${join(notes, 'workspaces', 'w-s2', 'shared')}/`) && !b.includes('w-s1'));
});

test('archived ids stay openable: data archive folder, and notes archive after a restart', async () => {
  const data = join(tmp, 'data', 'jarvis');
  assert.ok(localFile(file(join(data, 'archive', 'token-ab12', 'shared', 'a.png'))), 'data archive');
  assert.equal(localFile(file(join(data, 'archive', '.ssh', 'shared', 'a.png'))), undefined);
  // an archived workspace of a notes folder that no live workspace uses: loadWorkspaces registers it
  const n3 = join(tmp, 'data', 'n3');
  mkdirSync(join(data, 'archive', 'w-arc1'), { recursive: true });
  writeFileSync(join(data, 'archive', 'w-arc1', 'meta.json'), JSON.stringify({ id: 'w-arc1', name: 'Token', notes: n3, archivedAt: new Date().toISOString() }));
  loadWorkspaces();
  assert.ok(localFile(file(join(n3, 'workspaces', '_archive', 'token-ab12', 'shared', 'a.png'))), 'notes archive after restart');
});

test('setWorkspaceNotes drops the exemption of a notes folder nobody uses any more, keeps it while another workspace uses it', () => {
  const a = join(tmp, 'data', 'n4');
  const w1 = createWorkspace({ id: 'w-d1x', name: 'a' }), w2 = createWorkspace({ id: 'w-d2x', name: 'b' });
  workspaces.set('w-d1x', w1); workspaces.set('w-d2x', w2);
  setWorkspaceNotes('w-d1x', a); setWorkspaceNotes('w-d2x', a);
  const f = join(a, 'workspaces', 'token-ab12', 'shared', 'a.png');
  assert.ok(localFile(file(f)));
  setWorkspaceNotes('w-d1x', join(tmp, 'data', 'n5'));
  assert.ok(localFile(f), 'still used by w-d2x');
  setWorkspaceNotes('w-d2x', '');
  assert.equal(localFile(f), undefined);
});
