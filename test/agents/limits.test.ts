import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-limits-test-')); // importing agents.ts must not touch the real data dir
const { limitOf } = await import('../../src/agents/agents.ts');

test('limitOf: default, 0 = off, junk = default', () => {
  assert.equal(limitOf(undefined, 7), 7);
  assert.equal(limitOf('12', 7), 12);
  assert.equal(limitOf('0', 7), undefined);
  assert.equal(limitOf('abc', 7), 7);
  assert.equal(limitOf('-1', 7), 7);
});
