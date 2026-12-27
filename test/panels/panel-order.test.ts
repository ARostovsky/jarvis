// panel-order.json: the zone order of the panel strip, the metrics-ui.json pattern (norm tolerance, seed from the
// newest same-project sibling, write only on a diff). One difference by design: with no sibling a first open writes
// nothing at all, the built-in rank order applies until the first drag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normPanelOrder, panelOrderFile, readPanelOrder, savePanelOrder, seedPanelOrder, writePanelOrder } from '../../src/panels/panel-order.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'jarvis-panel-order-'));
const at = (file: string) => statSync(file).mtimeMs;
const wait = () => new Promise((r) => setTimeout(r, 20)); // a rewrite inside this window would show a different mtime
const O = (order: string[]) => ({ order });

test('junk reads as its string content only: non-strings and duplicates drop, everything else falls back to the empty list', () => {
  assert.deepEqual(normPanelOrder(undefined), O([]));
  assert.deepEqual(normPanelOrder('junk'), O([]));
  assert.deepEqual(normPanelOrder({ order: ['jobs', 'jobs', 5, null, 'metrics'] }), O(['jobs', 'metrics']));
  assert.deepEqual(normPanelOrder(['jobs', 'crons']), O(['jobs', 'crons'])); // a bare array also reads
});

test('a missing or unparseable file reads as undefined', () => {
  const file = panelOrderFile(dir());
  assert.equal(readPanelOrder(file), undefined);
  writeFileSync(file, 'not json');
  assert.equal(readPanelOrder(file), undefined);
});

test('a first open without a sibling writes nothing and reads as no order; the next open still reads undefined', async () => {
  const file = panelOrderFile(join(dir(), 'ws'));
  assert.equal(seedPanelOrder(file, []), undefined);
  assert.equal(existsSync(file), false); // no defaults file: the rank order until the first drag
  assert.equal(seedPanelOrder(file, []), undefined);
});

test('a first open seeds from the newest panel-order.json of the same project and writes the result', async () => {
  const root = dir(), old = panelOrderFile(join(root, 'a')), fresh = panelOrderFile(join(root, 'b')), none = panelOrderFile(join(root, 'c'));
  writePanelOrder(old, O(['metrics', 'jobs']));
  await wait();
  writePanelOrder(fresh, O(['crons']));
  utimesSync(old, new Date(), new Date(Date.now() + 5000)); // `old` is the newest by mtime
  const target = panelOrderFile(join(root, 'ws'));
  assert.deepEqual(seedPanelOrder(target, [none, old, fresh]), O(['metrics', 'jobs']));
  assert.deepEqual(readPanelOrder(target), O(['metrics', 'jobs'])); // the seeded result is written
  assert.equal(readPanelOrder(none), undefined); // an unreadable seed is skipped, not fatal
});

test('an identical save writes nothing, a diff writes, and the saved ids keep their exact order and spelling', async () => {
  const file = panelOrderFile(join(dir(), 'ws'));
  savePanelOrder(file, ['jobs', 'metrics', 'pipeline:web', 'open-items']);
  assert.equal(readFileSync(file, 'utf8'), '{"order":["jobs","metrics","pipeline:web","open-items"]}\n');
  const first = at(file);
  await wait();
  assert.deepEqual(savePanelOrder(file, { order: ['jobs', 'metrics', 'pipeline:web', 'open-items'] }), O(['jobs', 'metrics', 'pipeline:web', 'open-items']));
  assert.equal(at(file), first); // no diff, no write
  assert.deepEqual(savePanelOrder(file, ['metrics', 'jobs']), O(['metrics', 'jobs']));
  assert.deepEqual(readPanelOrder(file), O(['metrics', 'jobs']));
  assert.deepEqual(savePanelOrder(file, undefined), O([])); // an empty drop resets the file to no order
});
