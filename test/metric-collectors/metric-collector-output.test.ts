import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMetrics, MAX_METRICS } from '../../src/metric-collectors/metric-collector-output.ts';

const run = (metrics: unknown[], extra: object = {}) => {
  const p = parseMetrics(JSON.stringify({ schema: 1, metrics, ...extra }));
  assert.ok(p.ok);
  return p as Extract<typeof p, { ok: true }>;
};
const one = (m: object) => run([{ id: 'a', label: 'A', value: 1, ...m }]);

test('whole-output failures never throw', () => {
  for (const [s, re] of [['nope', /not valid JSON/], ['[]', /not a JSON object/], ['{}', /no "metrics" array/], ['{"metrics":{}}', /no "metrics" array/], ['{"schema":2,"metrics":[]}', /schema 2/], ['null', /not a JSON object/]] as const) {
    const p = parseMetrics(s);
    assert.ok(!p.ok && re.test(p.error), s);
  }
});

test('ids: pattern, no slash, duplicates dropped with a warning, order kept', () => {
  const p = run([{ id: 'b', label: 'B', value: 2 }, { id: 'a/b', label: 'X' }, { id: '', label: 'X' }, { label: 'X' }, { id: 'b', label: 'dup', value: 9 }, 5, { id: 'c.d:e-f', label: 'C' }]);
  assert.deepEqual(p.metrics.map((m) => m.id), ['b', 'c.d:e-f']);
  assert.equal(p.metrics[0].value, 2);
  assert.ok(p.warnings.some((w) => /duplicate id/.test(w)));
  assert.equal(p.warnings.filter((w) => /dropped/.test(w)).length, 5);
});

test('label is required, loses control characters and is cut at 80', () => {
  assert.equal(run([{ id: 'a' }, { id: 'b', label: '  ' }, { id: 'c', label: 3 }]).metrics.length, 0);
  assert.equal(one({ label: 'a\nb\u0000c' }).metrics[0].label, 'a b c');
  const p = one({ label: 'x'.repeat(90) });
  assert.equal(p.metrics[0].label.length, 80);
  assert.ok(p.warnings.some((w) => /label cut/.test(w)));
});

test('value: finite number, string up to 200 (1000 with text), null, else null with a warning', () => {
  assert.equal(one({ value: 0 }).metrics[0].value, 0);
  assert.equal(one({ value: -1.5 }).metrics[0].value, -1.5);
  assert.equal(one({ value: 'ok' }).metrics[0].value, 'ok');
  assert.equal(one({ value: null }).metrics[0].value, null);
  assert.equal(one({}).metrics[0].value, 1);
  const noValue = run([{ id: 'a', label: 'A' }]);
  assert.equal(noValue.metrics[0].value, null);
  assert.deepEqual(noValue.warnings, []);
  for (const v of [true, [1], { a: 1 }]) { const p = one({ value: v }); assert.equal(p.metrics[0].value, null); assert.ok(p.warnings.some((w) => /set to null/.test(w))); }
  assert.equal(parseMetrics('{"metrics":[{"id":"a","label":"A","value":1e999}]}').ok, true);
  assert.equal((parseMetrics('{"metrics":[{"id":"a","label":"A","value":1e999}]}') as any).metrics[0].value, null);
  assert.equal(one({ value: 'x'.repeat(201) }).metrics[0].value, null);
  assert.equal(one({ value: 'x'.repeat(200) }).metrics[0].value, 'x'.repeat(200));
  assert.equal(one({ value: 'x'.repeat(1000), text: true }).metrics[0].value, 'x'.repeat(1000));
  assert.equal(one({ value: 'x'.repeat(1001), text: true }).metrics[0].value, null);
});

test('group, unit, state, range, text, default, always', () => {
  const m = one({ group: 'G', unit: '%', state: 'warn', range: [0, 100], text: true, default: false }).metrics[0];
  assert.deepEqual([m.group, m.unit, m.state, m.range, m.text, m.default], ['G', '%', 'warn', [0, 100], true, false]);
  const bad = one({ group: 'g'.repeat(61), unit: 'u'.repeat(17), state: 'fine', range: [5, 5], text: 'yes', default: 1 });
  const b = bad.metrics[0];
  assert.deepEqual([b.group, b.unit, b.state, b.range, b.text, b.default], [undefined, undefined, undefined, undefined, undefined, undefined]);
  assert.equal(bad.warnings.length, 6);
  for (const range of [[1], [2, 1], ['a', 'b'], [0, Infinity], 'x']) assert.equal(one({ range }).metrics[0].range, undefined);
  const al = one({ always: true, default: false }).metrics[0];
  assert.deepEqual([al.always, al.default], [true, undefined]);
});

test('headline: kept when true, dropped with a warning when not a boolean, absent by default', () => {
  const p = one({ headline: true });
  assert.equal(p.metrics[0].headline, true);
  assert.deepEqual(p.warnings, []); // a known field never warns
  assert.equal('headline' in one({}).metrics[0], false);
  for (const v of ['yes', 1]) { // tolerate-and-ignore, the same shape as default and always: junk drops, the row stays
    const b = one({ headline: v });
    assert.equal(b.metrics[0].headline, undefined);
    assert.ok(b.warnings.some((w) => /headline must be true or false/.test(w)));
  }
});

test('unknown fields warn once, the 200 metric cap and checked', () => {
  const p = run([{ id: 'a', label: 'A', foo: 1 }, { id: 'b', label: 'B', foo: 2 }], { extra: 1 });
  assert.equal(p.warnings.filter((w) => /foo/.test(w)).length, 1);
  assert.ok(p.warnings.some((w) => /"extra"/.test(w)));
  const many = run(Array.from({ length: MAX_METRICS + 5 }, (_, i) => ({ id: `m${i}`, label: 'x', value: i })));
  assert.equal(many.metrics.length, MAX_METRICS);
  assert.ok(many.warnings.some((w) => /more than 200/.test(w)));
  assert.equal(run([], { checked: '2026-01-02T03:04:05Z' }).checked, '2026-01-02T03:04:05Z');
  const c = run([], { checked: 'later' });
  assert.deepEqual([c.checked, c.warnings.length], [undefined, 1]);
  assert.deepEqual(run([]).warnings, []);
});

test('hint: kept as plain text, dropped with a warning over 300 characters, other unknown fields still ignored', () => {
  assert.equal(one({ hint: 'what\nit means' }).metrics[0].hint, 'what it means');
  assert.equal(one({ hint: 'x'.repeat(300) }).metrics[0].hint?.length, 300);
  const p = one({ hint: 'x'.repeat(301), extra: 1 });
  assert.equal(p.metrics[0].hint, undefined);
  assert.ok(p.warnings.some((w) => /hint dropped/.test(w)));
  assert.ok(p.warnings.some((w) => /unknown metric field "extra"/.test(w)));
  assert.equal('extra' in p.metrics[0], false);
  assert.equal(one({ hint: 5 }).metrics[0].hint, undefined);
});
