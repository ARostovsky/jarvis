// Zero workspaces is a valid state: nothing re-creates a placeholder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-empty-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
const { workspaces, addWorkspace, archiveWorkspace, loadWorkspaces, listArchived } = await import('../../src/agents/agents.ts');

test('loadWorkspaces with an empty registry creates none', () => {
  loadWorkspaces();
  assert.equal(workspaces.size, 0);
  mkdirSync(join(tmp, 'data', 'jarvis'), { recursive: true });
  writeFileSync(join(tmp, 'data', 'jarvis', 'workspaces.json'), '[]');
  loadWorkspaces();
  assert.equal(workspaces.size, 0);
});

test('archiving the last workspace leaves zero workspaces', async () => {
  const w = addWorkspace('only');
  const { id } = w.meta, seen: string[] = [];
  w.bus.on('event', (e: { type: string }) => seen.push(e.type));
  await archiveWorkspace(id);
  assert.ok(seen.includes('archived'), 'live streams hear the archive (the Telegram bridge reacts to it)');
  assert.equal(workspaces.size, 0);
  assert.deepEqual(listArchived().map((a) => a.id), [id]);
});
