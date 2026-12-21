// A stopped agent's plain workdir (no git repo) is freed by tidy only when completely empty; anything in it stays
// for deleteAgent, and a dir that is not the agent's own (a sub-agent inside a parent's dir) is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-plain-clean-'));
const data = join(tmp, 'data', 'jarvis');
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
const { loadWorkspaces, workspaces } = await import('../../src/agents/agents.ts');

const wt = (id: string) => join(data, 'worktrees', id);
mkdirSync(wt('plain-empty'), { recursive: true });
mkdirSync(wt('plain-full'), { recursive: true });
writeFileSync(join(wt('plain-full'), 'notes.txt'), 'user data\n');
mkdirSync(join(wt('parent'), 'sub'), { recursive: true }); // a sub-agent works inside its parent's dir, never its own worktrees/<id>

mkdirSync(wt('async-empty'), { recursive: true });
mkdirSync(wt('async-full'), { recursive: true });
writeFileSync(join(wt('async-full'), 'notes.txt'), 'user data\n');
mkdirSync(join(wt('async-parent'), 'sub'), { recursive: true });

mkdirSync(join(data, 'workspaces', 'ws'), { recursive: true });
mkdirSync(join(data, 'workspaces', 'ws2'), { recursive: true });
writeFileSync(join(data, 'workspaces.json'), JSON.stringify([{ id: 'ws', name: 'ws' }, { id: 'ws2', name: 'ws2' }]));
const spawned = (id: string, cwd: string) => JSON.stringify({ type: 'spawned', agent: { id, name: id, task: '', cwd, status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' } });
writeFileSync(join(data, 'workspaces', 'ws', 'events.jsonl'), [
  spawned('plain-empty', wt('plain-empty')),
  spawned('plain-full', wt('plain-full')),
  spawned('sub-kid', join(wt('parent'), 'sub')),
].join('\n') + '\n');
writeFileSync(join(data, 'workspaces', 'ws2', 'events.jsonl'), [
  spawned('async-empty', wt('async-empty')),
  spawned('async-full', wt('async-full')),
  spawned('async-sub-kid', join(wt('async-parent'), 'sub')),
].join('\n') + '\n');
loadWorkspaces();
workspaces.get('ws')!.cleanup();

test('tidy frees the completely empty plain workdir of a stopped agent', () => {
  assert.ok(!existsSync(wt('plain-empty')), 'empty plain dir freed');
});

test('tidy never frees a plain workdir with files in it, or a dir that is not the agent\'s own', () => {
  assert.ok(existsSync(wt('plain-full')), 'non-empty plain dir stays, deleteAgent is its only removal path');
  assert.ok(existsSync(join(wt('parent'), 'sub')), 'a sub-agent dir inside its parent stays');
});

test('the async twin tidyA frees the empty plain workdir and keeps the rest', async () => {
  await workspaces.get('ws2')!.cleanupAsync();
  assert.ok(!existsSync(wt('async-empty')), 'empty plain dir freed by the async path');
  assert.ok(existsSync(wt('async-full')), 'non-empty plain dir stays');
  assert.ok(existsSync(join(wt('async-parent'), 'sub')), 'a sub-agent dir inside its parent stays');
});
