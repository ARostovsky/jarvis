// The one writer of the squads store's contextPrompts map (setContextPrompt, the field the connection
// create and update routes carry) and the delete cleanup of removeConnection: a connection delete drops
// its key, so the stale-key boot fault of the design doc (squads-config: a key must name a live
// connection) cannot happen any more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, deleteConnection, LOGIN_ID } from '../../src/agents/connections.ts';
import { initSquadsConfig } from '../../src/agents/squads-config.ts';
import { readStore, setContextPrompt } from '../../src/agents/squads.ts';

// One throwaway home for both stores (the squads write validates against connections.json), set before
// any src module that pins its data dir loads: agents.ts below is imported dynamically, after this.
const home = mkdtempSync(join(tmpdir(), 'jarvis-ctxp-'));
process.env.XDG_DATA_HOME = home;
process.env.XDG_CONFIG_HOME = join(home, 'config');
mkdirSync(join(home, 'config', 'jarvis'), { recursive: true });
assert.deepEqual(initSquadsConfig().fatal, []); // creates the example squads file and seeds the login catalog

const mkGw = (name: string) => createConnection({ name, baseUrl: 'https://gw.example.com', apiKey: 'sk-ctxp-0123456789', harness: 'claude-code', models: [{ id: 'qwen', capabilities: { vision: false, websearch: false } }] });

test('setContextPrompt: sets trimmed, refuses over 4000, empty text deletes the key, an unknown connection is refused', () => {
  const gw = mkGw('Set gateway');
  setContextPrompt(gw.id, '  Be terse.  ');
  assert.equal(readStore().contextPrompts?.[gw.id], 'Be terse.'); // trimmed on the write
  assert.throws(() => setContextPrompt(gw.id, 'x'.repeat(4001)), /longer than 4000 characters/);
  assert.equal(readStore().contextPrompts?.[gw.id], 'Be terse.'); // the refused write left the store alone
  setContextPrompt(gw.id, '   '); // whitespace-only trims to empty: the key dies
  assert.equal(readStore().contextPrompts?.[gw.id], undefined);
  setContextPrompt(gw.id, 'Be terse.');
  setContextPrompt(gw.id, ''); // the dialog's Reset: the key dies at save
  assert.equal(readStore().contextPrompts?.[gw.id], undefined);
  assert.equal('contextPrompts' in readStore(), false); // the last key takes the map with it
  assert.throws(() => setContextPrompt('nope', 'text'), /names "nope" which is not in connections.json/); // checked() rule
});

test('removeConnection drops the context prompt key: the re-read store has none and the boot validation passes', async () => {
  const { removeConnection } = await import('../../src/agents/agents.ts');
  const gw = mkGw('Doomed gateway');
  setContextPrompt(gw.id, 'Be terse.');
  const keep = mkGw('Keeper gateway');
  setContextPrompt(keep.id, 'Stay.');
  await removeConnection(gw.id);
  assert.equal(readStore().contextPrompts?.[gw.id], undefined); // the stale key is gone, the keeper stays
  assert.equal(readStore().contextPrompts?.[keep.id], 'Stay.');
  // the stale-key boot fault is closed: the squads file validates clean, like the next boot will find it
  assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: [] });
  deleteConnection(keep.id, 0); // tidy the store: the keeper was only there to prove the map keeps its key
  setContextPrompt(keep.id, ''); // ...and its key goes too, so the store is clean for the login test below
});

// The reserved login pseudo-id: its prompt key writes like any connection's (the boot validation accepts
// it), the pseudo-id itself is immortal (a removeConnection of it is a no-op that keeps the key), and the
// dialog's Reset deletes the key at save exactly like a stored connection's.
test('the login pseudo-id: setContextPrompt writes the reserved key, removeConnection is a no-op on it, Reset deletes its key', async () => {
  const { removeConnection } = await import('../../src/agents/agents.ts');
  setContextPrompt(LOGIN_ID, 'Be terse.');
  assert.equal(readStore().contextPrompts?.[LOGIN_ID], 'Be terse.');
  assert.deepEqual(initSquadsConfig().fatal, []); // the reserved key validates at boot, like a stored id
  await removeConnection(LOGIN_ID); // the immortal id: a silent no-op
  assert.equal(readStore().contextPrompts?.[LOGIN_ID], 'Be terse.'); // the key survived the no-op delete
  assert.deepEqual(initSquadsConfig(), { fatal: [], warnings: [], created: false, seeded: [] }); // the store the next boot finds
  setContextPrompt(LOGIN_ID, ''); // the dialog's Reset: the key dies at save, like any connection's
  assert.equal(readStore().contextPrompts?.[LOGIN_ID], undefined);
  assert.equal('contextPrompts' in readStore(), false); // the last key takes the map with it
});
