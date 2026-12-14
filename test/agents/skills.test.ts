// Every SKILL.md the arbiter or a builder agent reads must open with valid frontmatter, or the harness drops the skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const base = join(import.meta.dirname, '..', '..');
const skills = join(base, 'plugins', 'jarvis-skills', 'skills');
const files = [...['job-source', 'metric-source', 'pipelines'].map((d) => join(base, 'templates', d, 'SKILL.md')), ...readdirSync(skills).map((n) => join(skills, n, 'SKILL.md'))];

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
