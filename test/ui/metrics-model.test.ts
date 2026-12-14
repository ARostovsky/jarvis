import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// The pure helpers behind the Metrics panel (public/js/panels/metrics-model.js): visibility overrides, number format, sparkline geometry.
const M: any = await import(pathToFileURL(resolve('public/js/panels/metrics-model.js')).href);
const src = { name: 'web', metrics: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', default: false }, { id: 'c', label: 'C', default: false, always: true }] };
const ids = (over: object) => M.visibleOf(src, over).map((m: any) => m.id);

test('defaults: default:false hides, always shows', () => {
  assert.deepEqual(ids({}), ['a', 'c']);
  assert.deepEqual(ids({ 'web/a': false, 'web/b': true, 'web/c': false }), ['b', 'c']);
  assert.equal(M.hiddenCount([src], {}), 1);
});

test('storage junk reads as no overrides', () => {
  for (const raw of ['', 'x{', 'null', '[1]', '"s"', '5']) assert.deepEqual(M.readOver(raw), {});
  assert.deepEqual(M.readOver('{"web/a":false,"web/b":"yes"}'), { 'web/a': false });
});

test('withOn keeps only differences from the default, skips always, prunes vanished metrics', () => {
  const all = src.metrics.map((m) => [src, m]);
  assert.deepEqual(M.withOn({}, [src], all, true), { 'web/b': true }); // a is on by default, c is always
  assert.deepEqual(M.withOn({ 'web/b': true, 'web/a': false }, [src], [[src, src.metrics[0]]], true), { 'web/b': true });
  assert.deepEqual(M.withOn({ 'web/gone': false }, [src], [[src, src.metrics[1]]], false), {});
  assert.deepEqual(M.withOn({}, [src], [[src, src.metrics[2]]], false), {});
});

test('withReset clears one source and drops vanished keys', () => {
  const other = { name: 'cpu', metrics: [{ id: 'x', label: 'X' }] };
  assert.deepEqual(M.withReset({ 'web/a': false, 'cpu/x': false, 'cpu/old': true }, [src, other], [src]), { 'cpu/x': false });
  assert.deepEqual(M.withReset({ 'web/a': false, 'cpu/x': false }, [src, other], [src, other]), {});
});

test('number format: thousands separator, at most one decimal', () => {
  assert.equal(M.fmtNum(1420), '1,420');
  assert.equal(M.fmtNum(7.44), '7.4');
  assert.equal(M.fmtNum(31200), '31,200');
  assert.equal(M.fmtNum(0), '0');
});

test('spark: time based x, flat series on the bottom line, range clamps, too few points give null', () => {
  assert.equal(M.spark([[0, 1]]), null);
  assert.equal(M.spark(undefined), null);
  const flat = M.spark([[0, 5], [10, 5], [20, 5]]);
  assert.match(flat.line, /^M0\.0 23\.0 L50\.0 23\.0 L100\.0 23\.0$/);
  const up = M.spark([[0, 0], [90, 100], [100, 200]], [0, 100]); // 200 is clamped to the top
  assert.match(up.line, /^M0\.0 23\.0 L90\.0 3\.0 L100\.0 3\.0$/);
  assert.equal(up.y, 3);
});

test('axis label follows the real span of the history', () => {
  const hist = (min: number) => [[0, 1], [min * 60000, 2]];
  assert.equal(M.spanLabel({ metrics: [{ hist: hist(30) }] }), '-30 min');
  assert.equal(M.spanLabel({ metrics: [{ hist: hist(1440) }] }), '-24 h');
  assert.equal(M.spanLabel({ metrics: [{}] }), '-1 min');
  assert.equal(M.agoText(14 * 60000), '14 min ago');
  assert.equal(M.agoText(5000), 'just now');
});

test('overrides of an absent source or one with no metrics survive withOn and withReset; a present source loses only its vanished keys', () => {
  const empty = { name: 'cpu', metrics: [] };
  const over = { 'web/b': true, 'web/gone': false, 'cpu/x': false, 'away/z': true };
  assert.deepEqual(M.pruneOver(over, [src, empty]), { 'web/b': true, 'cpu/x': false, 'away/z': true });
  assert.deepEqual(M.withOn(over, [src, empty], [[src, src.metrics[0]]], false), { 'web/a': false, 'web/b': true, 'cpu/x': false, 'away/z': true });
  assert.deepEqual(M.withReset(over, [src, empty], [src]), { 'cpu/x': false, 'away/z': true });
});

test('groupsOf: buckets in order of first use, ungrouped metrics are one bucket with no header', () => {
  const m = (id: string, group?: string) => ({ id, group });
  const g = M.groupsOf([m('a', 'Load'), m('b'), m('c', 'Cache'), m('d', 'Load'), m('e')]);
  assert.deepEqual(g.map(([k, ms]: any) => [k, ms.map((x: any) => x.id)]), [['Load', ['a', 'd']], ['', ['b', 'e']], ['Cache', ['c']]]);
  assert.deepEqual(M.groupsOf([]), []);
});

test('panel on/off: off by default, per project flag wins, an untouched-hidden legacy entry stays off', () => {
  assert.equal(M.metricsPanelOn({}, '/p'), false);
  assert.equal(M.metricsPanelOn(undefined, '/p', undefined), false);
  assert.equal(M.metricsPanelOn({ '/p': true }, '/p'), true);
  assert.equal(M.metricsPanelOn({ '/p': true }, '/q'), false);
  assert.equal(M.metricsPanelOn({ '/p': false }, '/p', { collapsed: true }), false); // the flag beats a legacy entry
  assert.equal(M.metricsPanelOn({}, '/p', { collapsed: true }), true); // migration: a panel the user had open stays on
  assert.equal(M.metricsPanelOn({}, '/p', { hidden: true }), false);
});

test('source selection: hidden names are per workspace, new sources show, stale names are ignored, junk reads as none', () => {
  const s = [{ name: 'a' }, { name: 'b' }, { name: 'new' }];
  assert.deepEqual(M.shownSources(s, []).map((x: any) => x.name), ['a', 'b', 'new']);
  assert.deepEqual(M.shownSources(s, ['a', 'removed']).map((x: any) => x.name), ['b', 'new']); // 'removed' matches nothing
  assert.deepEqual(M.shownSources(s, ['a', 'b', 'new']), []);
  assert.deepEqual(M.withSrcHidden([], 'a', true), ['a']);
  assert.deepEqual(M.withSrcHidden(['a'], 'a', true), ['a']); // no duplicate
  assert.deepEqual(M.withSrcHidden(['a', 'b'], 'a', false), ['b']);
  assert.deepEqual(M.readHiddenSrc('["a",1,null]'), ['a']);
  for (const j of ['', 'x', '{}', '5', 'null']) assert.deepEqual(M.readHiddenSrc(j), []);
});

test('applyOrder: saved ids first in saved order, unknown items after in their own order, stale ids ignored', () => {
  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const ids = (xs: any[]) => xs.map((x) => x.id);
  assert.deepEqual(ids(M.applyOrder(items, [], (x: any) => x.id)), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(M.applyOrder(items, ['c', 'zz', 'a'], (x: any) => x.id)), ['c', 'a', 'b', 'd']);
});

test('reorder and nudge: move before or after, saved ids of hidden items keep their place behind, edges and unknown ids do nothing', () => {
  assert.deepEqual(M.reorder(['a', 'b', 'c'], [], 'c', 'a', false), ['c', 'a', 'b']);
  assert.deepEqual(M.reorder(['a', 'b', 'c'], [], 'a', 'c', true), ['b', 'c', 'a']);
  assert.deepEqual(M.reorder(['a', 'b'], ['h', 'a'], 'b', 'a', false), ['b', 'a', 'h']);
  assert.equal(M.reorder(['a', 'b'], [], 'a', 'a', true), null);
  assert.equal(M.reorder(['a', 'b'], [], 'a', 'x', true), null);
  assert.deepEqual(M.nudge(['a', 'b', 'c'], [], 'b', 1), ['a', 'c', 'b']);
  assert.deepEqual(M.nudge(['a', 'b', 'c'], [], 'b', -1), ['b', 'a', 'c']);
  assert.equal(M.nudge(['a', 'b'], [], 'a', -1), null);
  assert.equal(M.nudge(['a', 'b'], [], 'b', 1), null);
});

test('the saved order reads storage junk as empty, keeps ids only, and is cleared per source or whole', () => {
  for (const raw of ['', 'x{', 'null', '[1]', '5']) assert.deepEqual(M.readOrder(raw), { s: [], m: {} });
  assert.deepEqual(M.readOrder('{"s":["a",1,"a"],"m":{"web":["x","y",2],"e":[],"bad":5}}'), { s: ['a'], m: { web: ['x', 'y'] } });
  const o = M.withOrder(M.withOrder({ s: [], m: {} }, 's', '', ['b', 'a']), 'm', 'web', ['y', 'x']);
  assert.deepEqual(o, { s: ['b', 'a'], m: { web: ['y', 'x'] } });
  assert.deepEqual(M.withoutOrder(o, 'web'), { s: ['b', 'a'], m: {} });
  assert.deepEqual(M.withoutOrder(o), { s: [], m: {} });
  assert.equal(M.orderEmpty(M.withoutOrder(o)), true);
});

test('inSlots: a subset moved among others leaves every other id in place; metricIds reads own keys only', () => {
  assert.deepEqual(M.inSlots(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'x', 'a', 'y', 'b']);
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const o = M.readOrder('{"s":[],"m":{}}');
    assert.deepEqual(M.metricIds(o, name), []);
    assert.deepEqual(M.applyOrder([{ id: 'a' }, { id: 'b' }], M.metricIds(o, name), (x: any) => x.id).map((x: any) => x.id), ['a', 'b']);
    const w = M.withOrder(o, 'm', name, ['b', 'a']);
    assert.deepEqual(M.metricIds(JSON.parse(JSON.stringify(w)), name), ['b', 'a']);
    assert.deepEqual(M.metricIds(M.readOrder(JSON.stringify(w)), name), ['b', 'a']);
    assert.deepEqual(M.metricIds(M.withoutOrder(w, name), name), []);
  }
});
