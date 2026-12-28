// The docs dialog's strip registry (docsOpen in agents.ts): the open documents, their order, the
// active tab, the saved scrolls and the open-or-docked flag. One state machine (docsApply) serves
// the live write path (docsOp, POST /api/docs) and the boot replay, so this tests both against the
// same expectations, plus summary().docs, the poll field a fresh page rebuilds the strip from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'jarvis-docs-registry-test-'));
process.env.XDG_DATA_HOME = home; // read when agents.ts loads
const { createWorkspace } = await import('../../src/agents/agents.ts');

const wsDir = (id: string) => join(home, 'jarvis', 'workspaces', id);
const eventsOf = (id: string) => readFileSync(join(wsDir(id), 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const fresh = (id: string) => { mkdirSync(wsDir(id), { recursive: true }); return createWorkspace({ id, name: id }); };

test('docsOp journals each strip change and summary().docs carries the registry to the poll', () => {
  const w = fresh('w-live');
  const open = (path: string) => w.docsOp({ kind: 'docs_open', path });
  open('/tmp/a.md');
  open('/tmp/b.md');
  open('/tmp/a.md'); // a repeat open: no second entry, no event
  w.docsOp({ kind: 'docs_active', path: '/tmp/b.md' });
  w.docsOp({ kind: 'docs_active', path: '/tmp/b.md' }); // a repeat select: nothing
  w.docsOp({ kind: 'docs_scroll', path: '/tmp/a.md', top: 240.4 });
  w.docsOp({ kind: 'docs_scroll', path: '/tmp/nope.md', top: 10 }); // not open: refused
  w.docsOp({ kind: 'docs_scroll', path: '/tmp/a.md', top: -1 }); // junk: refused
  w.docsOp({ kind: 'docs_dlg', open: true });
  assert.deepEqual(w.summary().docs, { open: [{ path: '/tmp/a.md', scroll: 240 }, { path: '/tmp/b.md', scroll: 0 }], active: '/tmp/b.md', dlg: true });
  const types = eventsOf('w-live').map((e) => e.type).filter((t) => t.startsWith('docs_'));
  assert.deepEqual(types, ['docs_open', 'docs_open', 'docs_active', 'docs_scroll', 'docs_dlg'], 'the journal takes exactly one line per real change');
});

test('a close drops its doc, the active tab falls back with it, a reorder rewrites the order', () => {
  const w = fresh('w-close');
  for (const p of ['a.md', 'b.md', 'c.md']) w.docsOp({ kind: 'docs_open', path: `/tmp/${p}` });
  w.docsOp({ kind: 'docs_active', path: '/tmp/a.md' });
  w.docsOp({ kind: 'docs_close', path: '/tmp/a.md' }); // the active one: the registry has no active now
  assert.equal(w.summary().docs.active, null);
  w.docsOp({ kind: 'docs_order', paths: ['/tmp/c.md', '/tmp/b.md'] });
  w.docsOp({ kind: 'docs_order', paths: ['/tmp/c.md'] }); // not the same set: refused, the order stands
  assert.deepEqual(w.summary().docs.open, [{ path: '/tmp/c.md', scroll: 0 }, { path: '/tmp/b.md', scroll: 0 }]);
  w.docsOp({ kind: 'docs_close', path: '/tmp/b.md' });
  w.docsOp({ kind: 'docs_close', path: '/tmp/b.md' }); // a second close: no event
  assert.deepEqual(w.summary().docs.open, [{ path: '/tmp/c.md', scroll: 0 }]);
});

test('restore replays the docs_* events of the log into the same registry', () => {
  const id = 'w-replay';
  mkdirSync(wsDir(id), { recursive: true });
  const lines = [
    { type: 'docs_open', path: '/tmp/one.md' },
    { type: 'docs_open', path: '/tmp/two.md' },
    { type: 'docs_scroll', path: '/tmp/one.md', top: 180 },
    { type: 'docs_active', path: '/tmp/one.md' },
    { type: 'docs_open', path: '/tmp/three.md' },
    { type: 'docs_order', paths: ['/tmp/three.md', '/tmp/one.md', '/tmp/two.md'] },
    { type: 'docs_dlg', open: true },
    { type: 'docs_close', path: '/tmp/two.md' },
    { type: 'docs_open', path: '/tmp/two.md' }, // closed and reopened later: back at the end
    { type: 'junk_kind', path: 'x' }, // an unknown docs_-prefixed... not one: must not throw
  ];
  writeFileSync(join(wsDir(id), 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const w = createWorkspace({ id, name: 'Replay' });
  assert.deepEqual(w.summary().docs, { open: [{ path: '/tmp/three.md', scroll: 0 }, { path: '/tmp/one.md', scroll: 180 }, { path: '/tmp/two.md', scroll: 0 }], active: '/tmp/one.md', dlg: true });
});

test('docsOp refuses junk without journaling anything', () => {
  const w = fresh('w-junk');
  w.docsOp(null);
  w.docsOp('open');
  w.docsOp({ kind: 'docs_nope', path: '/tmp/a.md' });
  w.docsOp({ kind: 'other_open', path: '/tmp/a.md' });
  w.docsOp({ kind: 'docs_open', path: '' }); // an empty path is no document
  assert.deepEqual(w.summary().docs, { open: [], active: null, dlg: false });
  assert.equal(eventsOf('w-junk').filter((e) => e.type.startsWith('docs_')).length, 0);
});
