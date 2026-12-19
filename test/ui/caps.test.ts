import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Uppercase is for buttons only (P15): a rule with text-transform: uppercase must sit on a
// button selector. Extend the allow list only for real button classes.
const ALLOW = ['button', '.btn', '.pn-btn', '.pl-tab'];

test('no text-transform: uppercase outside button rules', () => {
  const bad: string[] = [];
  for (const f of readdirSync('public/css')) {
    const src = readFileSync(`public/css/${f}`, 'utf8');
    for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/text-transform:\s*uppercase/.test(m[2])) continue;
      const selector = m[1].replace(/\s+/g, ' ').trim();
      if (!ALLOW.some((a) => selector.includes(a))) bad.push(`${f}: ${selector}`);
    }
  }
  assert.deepEqual(bad, []);
});
