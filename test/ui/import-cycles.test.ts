import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// The UI modules in public/js must not import each other in a circle, and the low layers must not import upward.
const root = resolve('public/js');
const list = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
const graph = new Map<string, string[]>();
for (const f of list(root)) {
  const src = readFileSync(f, 'utf8');
  const deps = [...src.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm)].map((m) => resolve(dirname(f), m[1] ?? m[2]));
  graph.set(f, [...new Set(deps)]);
}
const name = (f: string) => relative(root, f);

test('no import cycles in public/js', () => {
  const cycles: string[][] = [];
  const done = new Set<string>(), stack: string[] = [];
  const visit = (f: string) => {
    const at = stack.indexOf(f);
    if (at >= 0) return void cycles.push([...stack.slice(at), f].map(name));
    if (done.has(f)) return;
    stack.push(f);
    for (const d of graph.get(f) ?? []) visit(d);
    stack.pop();
    done.add(f);
  };
  for (const f of graph.keys()) visit(f);
  assert.deepEqual(cycles.map((c) => c.join(' -> ')), []);
});

test('low layers import only lower layers', () => {
  // layer rule: util -> util; state, ui -> util; api -> util, state, ui. None of them imports a panel or any other UI module.
  const allowed: Record<string, RegExp> = { 'util/': /^util\//, 'state.js': /^util\//, 'ui.js': /^$/, 'api.js': /^(util\/|state\.js$|ui\.js$)/ };
  const bad: string[] = [];
  for (const [f, deps] of graph) {
    const layer = Object.keys(allowed).find((k) => name(f).startsWith(k));
    if (layer) for (const d of deps) if (!allowed[layer].test(name(d))) bad.push(`${name(f)} imports ${name(d)}`);
  }
  assert.deepEqual(bad, []);
});
