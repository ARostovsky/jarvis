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

test('spark: time based x, flat series in the vertical middle, range clamps, too few points give null', () => {
  assert.equal(M.spark([[0, 1]]), null);
  assert.equal(M.spark(undefined), null);
  const flat = M.spark([[0, 5], [10, 5], [20, 5]]);
  assert.match(flat.line, /^M0\.0 13\.0 L50\.0 13\.0 L100\.0 13\.0$/);
  assert.equal(flat.y, 13);
  assert.equal(flat.pts.length, 3);
  const up = M.spark([[0, 0], [90, 100], [100, 200]], [0, 100]); // 200 is clamped to the top
  assert.match(up.line, /^M0\.0 23\.0 L90\.0 3\.0 L100\.0 3\.0$/);
  assert.equal(up.y, 3);
});

test('point time: the sample time, else one poll period per step back from the last', () => {
  assert.equal(M.pointTime([[1000, 1], [2000, 2], [3000, 3]], 1), 2000);
  assert.equal(M.pointTime([[undefined, 1], [3_000_000, 3]], 0, 30), 2_970_000);
  assert.ok(Number.isNaN(M.pointTime([], 0)));
});

test('axis label follows the real span of the history', () => {
  const hist = (min: number) => [[0, 1], [min * 60000, 2]];
  assert.equal(M.spanLabel({ metrics: [{ hist: hist(30) }] }), '-30 min');
  assert.equal(M.spanLabel({ metrics: [{ hist: hist(1440) }] }), '-24 h');
  assert.equal(M.spanLabel({ metrics: [{}] }), '-1 min');
});

test('the card time: just now and ages today, the moment itself on older days', () => {
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  const at = (h: number, mi: number, se = 0) => new Date(2026, 11, 3, h, mi, se).getTime();
  assert.equal(M.agoText(at(14, 46), now), '14 min ago');
  assert.equal(M.agoText(at(14, 0), now), '1 h ago');
  assert.equal(M.agoText(at(14, 59, 30), now), 'just now');
  assert.equal(M.agoText(new Date(2026, 11, 1, 9, 5).getTime(), now), '1 Dec 09:05');
  assert.equal(M.agoText('not a date', now), '');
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

test('source selection: hidden names are per workspace, new sources show, stale names are ignored', () => {
  const s = [{ name: 'a' }, { name: 'b' }, { name: 'new' }];
  assert.deepEqual(M.shownSources(s, []).map((x: any) => x.name), ['a', 'b', 'new']);
  assert.deepEqual(M.shownSources(s, ['a', 'removed']).map((x: any) => x.name), ['b', 'new']); // 'removed' matches nothing
  assert.deepEqual(M.shownSources(s, ['a', 'b', 'new']), []);
  assert.deepEqual(M.withSrcHidden([], 'a', true), ['a']);
  assert.deepEqual(M.withSrcHidden(['a'], 'a', true), ['a']); // no duplicate
  assert.deepEqual(M.withSrcHidden(['a', 'b'], 'a', false), ['b']);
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

test('the saved order is cleared per source or whole', () => {
  const o = M.withOrder(M.withOrder({ s: [], m: {} }, 's', '', ['b', 'a']), 'm', 'web', ['y', 'x']);
  assert.deepEqual(o, { s: ['b', 'a'], m: { web: ['y', 'x'] } });
  assert.deepEqual(M.withoutOrder(o, 'web'), { s: ['b', 'a'], m: {} });
  assert.deepEqual(M.withoutOrder(o), { s: [], m: {} });
  assert.equal(M.orderEmpty(M.withoutOrder(o)), true);
});

test('inSlots: a subset moved among others leaves every other id in place; metricIds reads own keys only', () => {
  assert.deepEqual(M.inSlots(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'x', 'a', 'y', 'b']);
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const o = { s: [], m: {} };
    assert.deepEqual(M.metricIds(o, name), []);
    assert.deepEqual(M.applyOrder([{ id: 'a' }, { id: 'b' }], M.metricIds(o, name), (x: any) => x.id).map((x: any) => x.id), ['a', 'b']);
    const w = M.withOrder(o, 'm', name, ['b', 'a']);
    assert.deepEqual(M.metricIds(JSON.parse(JSON.stringify(w)), name), ['b', 'a']);
    assert.deepEqual(M.metricIds(M.withoutOrder(w, name), name), []);
  }
});

test('regroup: a drop over another group moves the whole group to its edge, the dragged id at the end that faces the drop; hidden and unknown ids keep their place', () => {
  // b1 dropped before a1: the b group hops above the a group, b1 lands at the boundary facing it
  assert.deepEqual(M.regroup(['a1', 'a2', 'b1', 'b2'], ['b1', 'b2'], ['a1', 'a2'], 'b1', false), ['b2', 'b1', 'a1', 'a2']);
  // a1 dropped after b2: the a group hops below the b group, a1 lands just under b2
  assert.deepEqual(M.regroup(['a1', 'a2', 'b1', 'b2'], ['a1', 'a2'], ['b1', 'b2'], 'a1', true), ['b1', 'b2', 'a1', 'a2']);
  // a group whose ids sit apart in the flat order still moves as one block
  assert.deepEqual(M.regroup(['v', 'g', 'k', 'r'], ['v', 'k'], ['g'], 'k', true), ['g', 'k', 'v', 'r']);
  // ids not on screen (hidden) keep their place
  assert.deepEqual(M.regroup(['h', 'b1', 'a1', 'x'], ['a1'], ['b1'], 'a1', false), ['h', 'a1', 'b1', 'x']);
  assert.equal(M.regroup(['a1', 'b1'], ['a1'], ['b1'], 'zz', false), null);
  assert.equal(M.regroup(['a1', 'b1'], ['a1'], ['q'], 'a1', false), null);
});
