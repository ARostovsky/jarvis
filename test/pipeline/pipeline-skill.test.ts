import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, specFields } from '../../src/pipeline/pipeline.ts';

const SKILL = readFileSync(new URL('../../templates/pipelines/SKILL.md', import.meta.url), 'utf8');

// The keys in the first column of the skill's field table: `| `steps.<step>.on` | ... |`.
const skillFields = (text: string) => [...text.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
// What differs between the skill's list and the parser's keys, in each direction.
const drift = (skill: string[], parser: string[]) => ({ notInSkill: parser.filter((f) => !skill.includes(f)), notInParser: skill.filter((f) => !parser.includes(f)) });

test('the skill lists exactly the keys the parser accepts, in both directions', () => {
  assert.deepEqual(drift(skillFields(SKILL), specFields()), { notInSkill: [], notInParser: [] });
  assert.equal(new Set(skillFields(SKILL)).size, skillFields(SKILL).length, 'no field listed twice');
});

test('the drift check fails for a field missing from the skill and for a field the parser rejects', () => {
  const rows = skillFields(SKILL);
  // a field the parser has and the skill dropped
  assert.deepEqual(drift(skillFields(SKILL.replace(/^\| `steps\.<step>\.max_attempts` \|.*\n/m, '')), specFields()), { notInSkill: ['steps.<step>.max_attempts'], notInParser: [] });
  // a field the skill documents and the parser does not know
  assert.deepEqual(drift(skillFields(SKILL.replace('| `pool` |', '| `parallelism` | x |\n| `pool` |')), specFields()), { notInSkill: [], notInParser: ['parallelism'] });
  assert.ok(rows.length > 40);
  // and the parser really rejects such a key, so the second case is a real mistake in a skill
  assert.throws(() => parse('pipeline: t\nversion: 1\nparallelism: 2\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps: {a: {prompt: p}}\n'), /Unrecognized key: "parallelism"/);
});

test('specFields covers nested keys and a key the parser adds shows up at once', () => {
  const f = specFields();
  for (const k of ['pipeline', 'description', 'source.items[].payload', 'source.agent.effort', 'goal.done', 'escalate.open_escalations', 'steps.<step>.on.partial', 'steps.<step>.on_exhausted']) assert.ok(f.includes(k), k);
});

test('every yaml block in the skill is a spec that parse() accepts', () => {
  const blocks = [...SKILL.matchAll(/```yaml\n([^]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 1);
  for (const b of blocks) assert.ok(parse(b, '/skill.yaml').pipeline);
});

test('the skill names the check and the reference, is generic, and has the skill frontmatter', () => {
  assert.match(SKILL, /^---\nname: pipeline\ndescription: .+\n---\n/);
  assert.ok(SKILL.includes('jarvis pipeline-check'));
  assert.ok(SKILL.includes('docs/PIPELINES.md'));
  assert.doesNotMatch(SKILL.replaceAll('benchmark-loop.yaml', ''), /\b(runs?|jobs?|benchmarks?|bench)\b/i); // the template file name is the one exception
  for (const s of ['VERDICT partial', 'at most 2 rounds', 'never start', 'Never use `git merge`', 'no secrets', 'After 3 rounds']) assert.ok(SKILL.toLowerCase().includes(s.toLowerCase()), s);
});
