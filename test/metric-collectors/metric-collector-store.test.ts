import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, existsSync, realpathSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSample, latest, metricsOfSample, pruneFile, readSamples, series, toSample, RETENTION_MS } from '../../src/metric-collectors/metric-collector-store.ts';

const dir = () => realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-msamples-')));
const m = (id: string, value: number | string | null) => ({ id, label: id, value });

test('toSample keeps every metric, text and null too, with the per-metric metadata', () => {
  assert.deepEqual(toSample('s', 5, [m('a', 1), m('b', 'ok'), m('c', null)]),
    { type: 'metrics_sample', at: 5, source: 's', v: { a: 1, b: 'ok', c: null }, m: { a: { label: 'a' }, b: { label: 'b' }, c: { label: 'c' } } });
});

test('metricsOfSample rebuilds metrics with the stored metadata; old lines still give the id as the label', async () => {
  const f = join(dir(), 'm.jsonl');
  appendSample(f, toSample('s', 1, [
    { id: 'cpu', label: 'CPU load', value: 1, default: false, always: false },
    { id: 'up', label: 'Up', value: 'yes', always: true, state: 'ok' },
  ]));
  appendFileSync(f, '{"type":"metrics_sample","at":2,"source":"o","v":{"old":3}}\n'); // the old format: no metadata
  appendFileSync(f, '{"type":"metrics_sample","at":3,"source":"x","v":{},"m":5}\n'); // m must be an object: skipped
  const all = await readSamples(f);
  assert.equal(all.length, 2, 'a sample with a bad m is junk');
  assert.deepEqual(metricsOfSample(latest(all, 's')), [
    { id: 'cpu', label: 'CPU load', value: 1, default: false, always: false },
    { id: 'up', label: 'Up', value: 'yes', always: true, state: 'ok' },
  ]);
  assert.deepEqual(metricsOfSample(latest(all, 'o')), [{ id: 'old', label: 'old', value: 3 }]);
  assert.deepEqual(metricsOfSample(latest(all, 'none')), []);
});

test('append writes one line per sample; a torn last line and junk are skipped on read', async () => {
  const f = join(dir(), 'ws', 'metrics-samples.jsonl');
  assert.deepEqual(await readSamples(f), []);
  appendSample(f, toSample('s', 1, [m('a', 1)]));
  appendSample(f, toSample('s', 2, [m('a', 2)]));
  assert.equal(readFileSync(f, 'utf8').split('\n').filter(Boolean).length, 2);
  appendFileSync(f, 'not json\n{"type":"other","at":3}\n{"type":"metrics_sample","at":4,"source":"s","v":{"a":');
  assert.deepEqual((await readSamples(f)).map((s) => s.at), [1, 2]);
});

test('prune removes samples older than the cutoff, and a torn line, by rewrite', async () => {
  const f = join(dir(), 'm.jsonl'), now = 10 * RETENTION_MS;
  for (const at of [now - RETENTION_MS - 1, now - RETENTION_MS, now - 5, now]) appendSample(f, toSample('s', at, [m('a', at)]));
  assert.equal((await pruneFile(f, now - RETENTION_MS))!.length, 3);
  assert.deepEqual((await readSamples(f)).map((s) => s.at), [now - RETENTION_MS, now - 5, now]);
  assert.equal(existsSync(`${f}.tmp`), false);
  assert.equal(await pruneFile(f, now - RETENTION_MS), undefined, 'nothing to remove: no rewrite');
  appendFileSync(f, '{"type":"metrics_sa');
  assert.equal((await pruneFile(f, 0))!.length, 3);
  assert.equal(readFileSync(f, 'utf8').endsWith('\n'), true);
});

test('a failed rewrite leaves the old file intact', async () => {
  const d = dir(), f = join(d, 'm.jsonl');
  appendSample(f, toSample('s', 1, [m('a', 1)]));
  appendSample(f, toSample('s', 100, [m('a', 2)]));
  const before = readFileSync(f, 'utf8');
  chmodSync(d, 0o500); // no new file can be created in the folder
  try { if (process.getuid?.() !== 0) assert.equal(await pruneFile(f, 50), undefined); } finally { chmodSync(d, 0o700); }
  assert.equal(readFileSync(f, 'utf8'), before);
  assert.equal(existsSync(`${f}.tmp`), false);
  writeFileSync(f, before); // unchanged and still prunable once the folder is writable
  assert.equal((await pruneFile(f, 50))!.length, 1);
});

test('a prune of a big log does not hold the event loop: a timer fires while it runs', async () => {
  const f = join(dir(), 'big.jsonl');
  const line = JSON.stringify(toSample('s', 1, [m('a', 1)])) + '\n';
  writeFileSync(f, JSON.stringify(toSample('s', 0, [m('a', 1)])) + '\n' + line.repeat(150_000));
  let settled = false;
  const pruning = pruneFile(f, 1).then((kept) => { settled = true; return kept; }); // the first sample goes: still a full read, parse and rewrite
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false, 'the prune is still running after 20 ms, so it never held the event loop');
  assert.equal((await pruning)!.length, 150_000, 'every sample kept');
});

test('a prune of a log bigger than one parse chunk keeps the sample order across chunk boundaries', async () => {
  const f = join(dir(), 'chunks.jsonl');
  writeFileSync(f, Array.from({ length: 12_000 }, (_, i) => JSON.stringify(toSample('s', i, [m('a', i)])) + '\n').join(''));
  const kept = (await pruneFile(f, 2_000))!;
  assert.equal(kept.length, 10_000);
  assert.ok(kept.every((s, i) => s.at === 2_000 + i), 'the file order survives the chunked parse');
  assert.equal(readFileSync(f, 'utf8').split('\n').filter(Boolean).length, 10_000);
});

test('series gives the numeric history of one metric of one source; latest the newest sample', async () => {
  const f = join(dir(), 'm.jsonl');
  appendSample(f, toSample('s', 1, [m('a', 1), m('t', 'ok')]));
  appendSample(f, toSample('o', 2, [m('a', 9)]));
  appendSample(f, toSample('s', 3, [m('a', null), m('t', 'bad')]));
  appendSample(f, toSample('s', 4, [m('a', 4), m('t', 'ok')]));
  const all = await readSamples(f);
  assert.deepEqual(series(all, 's', 'a'), [[1, 1], [4, 4]]);
  assert.deepEqual(series(all, 's', 't'), []);
  assert.equal(latest(all, 's')!.at, 4);
  assert.equal(latest(all, 'none'), undefined);
});

test('downsample keeps the newest 30 raw and averages the older ones into at most 30 time buckets', async () => {
  const { downsample } = await import('../../src/metric-collectors/metric-collector-store.ts');
  const now = 100 * 3600_000;
  const few: [number, number][] = Array.from({ length: 30 }, (_, i) => [now - (30 - i) * 60_000, i]);
  assert.deepEqual(downsample(few, now), few);
  const many: [number, number][] = Array.from({ length: 1000 }, (_, i) => [now - (1000 - i) * 60_000, i]);
  const d = downsample(many, now);
  assert.ok(d.length <= 60 && d.length > 30);
  assert.deepEqual(d.slice(-30), many.slice(-30));
  assert.ok(d.every((p, i) => !i || p[0] > d[i - 1][0]), 'time stays ascending');
  // 60 old points in 30 buckets of 2: each bucket is the mean of its pair
  const pairs: [number, number][] = Array.from({ length: 90 }, (_, i) => [now - (90 - i) * 1000, i < 60 ? i : 0]);
  const o = downsample(pairs, now);
  assert.equal(o.length, 60);
  assert.equal(o[0][1], 0.5);
  assert.equal(o[29][1], 58.5);
  // older than 24 h is dropped
  assert.equal(downsample([[now - RETENTION_MS - 1, 1], [now, 2]], now).length, 1);
});
