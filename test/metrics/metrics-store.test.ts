import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, existsSync, realpathSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSample, latest, pruneFile, readSamples, series, toSample, RETENTION_MS } from '../../src/metrics/metrics-store.ts';

const dir = () => realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-msamples-')));
const m = (id: string, value: number | string | null) => ({ id, label: id, value });

test('toSample keeps every metric, text and null too', () => {
  assert.deepEqual(toSample('s', 5, [m('a', 1), m('b', 'ok'), m('c', null)]), { type: 'metrics_sample', at: 5, source: 's', v: { a: 1, b: 'ok', c: null } });
});

test('append writes one line per sample; a torn last line and junk are skipped on read', () => {
  const f = join(dir(), 'ws', 'metrics-samples.jsonl');
  assert.deepEqual(readSamples(f), []);
  appendSample(f, toSample('s', 1, [m('a', 1)]));
  appendSample(f, toSample('s', 2, [m('a', 2)]));
  assert.equal(readFileSync(f, 'utf8').split('\n').filter(Boolean).length, 2);
  appendFileSync(f, 'not json\n{"type":"other","at":3}\n{"type":"metrics_sample","at":4,"source":"s","v":{"a":');
  assert.deepEqual(readSamples(f).map((s) => s.at), [1, 2]);
});

test('prune removes samples older than the cutoff, and a torn line, by rewrite', () => {
  const f = join(dir(), 'm.jsonl'), now = 10 * RETENTION_MS;
  for (const at of [now - RETENTION_MS - 1, now - RETENTION_MS, now - 5, now]) appendSample(f, toSample('s', at, [m('a', at)]));
  assert.equal(pruneFile(f, now - RETENTION_MS)!.length, 3);
  assert.deepEqual(readSamples(f).map((s) => s.at), [now - RETENTION_MS, now - 5, now]);
  assert.equal(existsSync(`${f}.tmp`), false);
  assert.equal(pruneFile(f, now - RETENTION_MS), undefined, 'nothing to remove: no rewrite');
  appendFileSync(f, '{"type":"metrics_sa');
  assert.equal(pruneFile(f, 0)!.length, 3);
  assert.equal(readFileSync(f, 'utf8').endsWith('\n'), true);
});

test('a failed rewrite leaves the old file intact', () => {
  const d = dir(), f = join(d, 'm.jsonl');
  appendSample(f, toSample('s', 1, [m('a', 1)]));
  appendSample(f, toSample('s', 100, [m('a', 2)]));
  const before = readFileSync(f, 'utf8');
  chmodSync(d, 0o500); // no new file can be created in the folder
  try { if (process.getuid?.() !== 0) assert.equal(pruneFile(f, 50), undefined); } finally { chmodSync(d, 0o700); }
  assert.equal(readFileSync(f, 'utf8'), before);
  assert.equal(existsSync(`${f}.tmp`), false);
  writeFileSync(f, before); // unchanged and still prunable once the folder is writable
  assert.equal(pruneFile(f, 50)!.length, 1);
});

test('series gives the numeric history of one metric of one source; latest the newest sample', () => {
  const f = join(dir(), 'm.jsonl');
  appendSample(f, toSample('s', 1, [m('a', 1), m('t', 'ok')]));
  appendSample(f, toSample('o', 2, [m('a', 9)]));
  appendSample(f, toSample('s', 3, [m('a', null), m('t', 'bad')]));
  appendSample(f, toSample('s', 4, [m('a', 4), m('t', 'ok')]));
  const all = readSamples(f);
  assert.deepEqual(series(all, 's', 'a'), [[1, 1], [4, 4]]);
  assert.deepEqual(series(all, 's', 't'), []);
  assert.equal(latest(all, 's')!.at, 4);
  assert.equal(latest(all, 'none'), undefined);
});
