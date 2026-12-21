import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// The connection an agent runs on is resolved in ONE shared client helper (connOfAgent in public/js/squads.js,
// the same chain as connectionOf in src/agents/agents.ts: the agent's own connectionId, else the workspace's
// choice, else the squad arbiter's). The sidebar Model picker must not re-resolve it: a second copy would drift
// from the server's chain and list the wrong catalog.
const root = join('public', 'js');
const files = readdirSync(root).filter((f) => f.endsWith('.js'));
const src = (f: string) => readFileSync(join(root, f), 'utf8');

test('connOfAgent is defined once, in squads.js, and the sidebar does not re-resolve', () => {
  const defs = files.filter((f) => /export const connOfAgent/.test(src(f)));
  assert.deepEqual(defs, ['squads.js']);
  assert.ok(/export const connOfAgent = \(id, ag\) =>/.test(src('squads.js')));
  assert.ok(/wsConn\.get\(WS\)/.test(src('squads.js')), 'the helper falls to the workspace choice, then the squad arbiter connection');
  assert.ok(!/connections\.find/.test(src('sidebar.js')), 'the sidebar picks its models through the shared helper');
});
