import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// The token pairs the design promises at least 4.5:1 (WCAG): body, muted and label text on
// every surface, the state colours on their tinted backgrounds, ink on the cyan fill,
// cyan and placeholder on the page background.

type Rgba = { r: number; g: number; b: number; a: number };

const tokens: Record<string, string> = {};
for (const f of readdirSync('public/css')) {
  if (f !== 'tokens.css') continue;
  for (const m of readFileSync(`public/css/${f}`, 'utf8').matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
}
assert.ok(Object.keys(tokens).length > 20, 'tokens.css parsed');

function value(name: string): string {
  const v = tokens[name];
  assert.ok(v, `missing token --${name}`);
  return v.startsWith('var(') ? value(v.slice('var(--'.length, -1)) : v;
}

function color(name: string): Rgba {
  const v = value(name);
  if (v.startsWith('#')) {
    const h = v.slice(1);
    assert.ok(h.length === 6, `hex expected: --${name} = ${v}`);
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  const m = v.match(/rgba?\(([^)]+)\)/);
  assert.ok(m, `colour expected: --${name} = ${v}`);
  const n = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: n[0], g: n[1], b: n[2], a: n.length > 3 ? n[3] : 1 };
}

function luminance(c: Rgba): number {
  const ch = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

function contrast(fg: Rgba, bg: Rgba): number {
  assert.equal(fg.a, 1, 'the foreground of a checked pair is opaque');
  assert.equal(bg.a, 1, 'the background of a checked pair is opaque');
  const [max, min] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (max + 0.05) / (min + 0.05);
}

const pairs: [string, string][] = [];
for (const fg of ['text', 'muted', 'label', 'dis-name', 'dis-sub', 'fail-text']) for (const bg of ['bg', 'surface', 'raised', 'selected']) pairs.push([fg, bg]);
pairs.push(['ok', 'ok-bg'], ['warn', 'warn-bg'], ['crit-fg', 'crit-bg'], ['chip-n-fg', 'selected'], ['ink', 'cyan'], ['cyan', 'bg'], ['placeholder', 'bg']);

for (const [fg, bg] of pairs) {
  test(`${fg} on ${bg} reaches 4.5:1`, () => {
    const ratio = contrast(color(fg), color(bg));
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}:1`);
  });
}

test('the surfaces are opaque and the frame is translucent cyan', () => {
  for (const name of ['surface', 'raised', 'selected']) assert.equal(color(name).a, 1);
  assert.equal(color('frame').a, 0.42);
});
