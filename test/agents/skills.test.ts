// Every SKILL.md the arbiter or a builder agent reads must open with valid frontmatter, or the harness drops the skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const base = join(import.meta.dirname, '..', '..');
const skills = join(base, 'plugins', 'jarvis-skills', 'skills');
const files = [...['runner-source', 'metric-collector', 'pipelines'].map((d) => join(base, 'templates', d, 'SKILL.md')), ...readdirSync(skills).map((n) => join(skills, n, 'SKILL.md'))];

test('every SKILL.md has frontmatter on line 1 with a name and a YAML-safe description', () => {
  assert.ok(files.length >= 6);
  for (const f of files) {
    assert.ok(existsSync(f), `${f}: a skill folder needs a SKILL.md`);
    const m = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(f, 'utf8'));
    assert.ok(m, `${f}: frontmatter must start at line 1 and close with ---`);
    const name = /^name: (.+)$/m.exec(m[1])?.[1];
    const desc = /^description: (.+)$/m.exec(m[1])?.[1];
    assert.ok(name && desc, `${f}: name and description`);
    if (f.startsWith(skills)) assert.equal(name, f.split('/').at(-2), `${f}: name equals its folder`);
    const q = desc[0];
    if (q === "'" || q === '"') {
      assert.ok(desc.length > 1 && desc.endsWith(q), `${f}: the quoted description must close with ${q}`);
      if (q === "'") assert.ok(!/(?<!')'(?!')/.test(desc.slice(1, -1)), `${f}: a single quote inside a '...' description must be doubled`);
    } else assert.ok(!/: | #/.test(desc) && !/^[\[{*&!|>%@`]/.test(desc), `${f}: an unquoted description must not contain ": " or " #" or start with an indicator character, quote it`);
  }
});

// The runner skills stay short and point at the schema and `runner-check` instead of copying the field rules.
test('runner skills: at most 60 lines, name schema.json and runner-check, no table, no list of the manifest fields', async () => {
  const { propertyNames } = await import('../../src/runners/runner-schema.ts');
  const names = propertyNames('manifest');
  assert.ok(names.length > 15);
  for (const f of [join(base, 'templates', 'runner-source', 'SKILL.md'), join(skills, 'runner-offer', 'SKILL.md')]) {
    const t = readFileSync(f, 'utf8');
    assert.ok(t.split('\n').length <= 61 && t.endsWith('\n'), `${f}: at most 60 lines`);
    assert.doesNotMatch(t, /^\s*\|.*\|\s*$/m, `${f}: no Markdown table`);
    const hit = names.filter((n) => new RegExp(`\\b${n}\\b`).test(t));
    assert.ok(hit.length < 6, `${f}: ${hit.length} manifest property names (${hit.join(', ')}); name the schema instead of listing fields`);
  }
  const src = readFileSync(join(base, 'templates', 'runner-source', 'SKILL.md'), 'utf8'), offer = readFileSync(join(skills, 'runner-offer', 'SKILL.md'), 'utf8');
  for (const t of [src, offer]) assert.ok(t.includes('schema.json') && t.includes('runner-check'));
});

// Same shape for the metric collector skills: they point at schema.json and metric-collector-check instead of copying the field rules.
test('metric collector skills: at most 60 lines, name schema.json and metric-collector-check, no table, no list of the manifest fields', async () => {
  const { propertyNames } = await import('../../src/runners/runner-schema.ts');
  const names = propertyNames('collector-manifest');
  assert.ok(names.length > 9);
  for (const f of [join(base, 'templates', 'metric-collector', 'SKILL.md'), join(skills, 'metric-collector-offer', 'SKILL.md')]) {
    const t = readFileSync(f, 'utf8');
    assert.ok(t.split('\n').length <= 61 && t.endsWith('\n'), `${f}: at most 60 lines`);
    assert.doesNotMatch(t, /^\s*\|.*\|\s*$/m, `${f}: no Markdown table`);
    const hit = names.filter((n) => new RegExp(`\\b${n}\\b`).test(t));
    assert.ok(hit.length < 6, `${f}: ${hit.length} manifest property names (${hit.join(', ')}); name the schema instead of listing fields`);
    assert.ok(t.includes('schema.json') && t.includes('metric-collector-check'), `${f}: names schema.json and metric-collector-check`);
  }
});
