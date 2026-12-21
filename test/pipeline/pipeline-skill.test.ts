// The authoring skill holds no field table: it points at templates/pipelines/schema.json, and this file keeps
// the schema and the parser in sync. The runtime validator stays the zod schema in pipeline.ts; the JSON schema only describes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseDocument } from 'yaml';
import { parse, specFields } from '../../src/pipeline/pipeline.ts';
import { pipelineCheck } from '../../src/pipeline/pipeline-catalog.ts';

const SKILL = readFileSync(new URL('../../templates/pipelines/SKILL.md', import.meta.url), 'utf8');
const SCHEMA = JSON.parse(readFileSync(new URL('../../templates/pipelines/schema.json', import.meta.url), 'utf8'));
const EXAMPLES = ['tickets.yaml', 'benchmark-loop.yaml', 'module-migration.yaml'].map((n) => new URL(`../../templates/pipelines/${n}`, import.meta.url));

// The schema and the parser list the same keys; both lists stay empty.
const NOT_IN_PARSER_YET: string[] = [];
const GONE_FROM_SCHEMA: string[] = [];

// Every property path of schema 1, in the dotted form of specFields(): nested keys after a dot, array members as [], and
// the three records as steps.<step>, checks.<check> and steps.<step>.on.<key> (a verdict, an exit code or else).
const MAP_KEY: Record<string, string> = { checks: '<check>', 'steps.<step>.on': '<key>' }; // every other record in the spec holds steps
function schemaFields(schema: Record<string, any>): string[] {
  const out = new Set<string>();
  const walk = (n: any, p: string): void => {
    if (n.$ref) { walk(schema.$defs[n.$ref.split('/').at(-1)!], p); return; }
    if (n.oneOf || n.anyOf) { for (const o of [...(n.oneOf ?? []), ...(n.anyOf ?? [])]) walk(o, p); return; }
    if (n.items) { walk(n.items, `${p}[]`); return; }
    if (n.properties) { for (const [k, v] of Object.entries(n.properties)) { const c = p ? `${p}.${k}` : k; out.add(c); walk(v, c); } return; }
    if (n.propertyNames) { walk(n.additionalProperties, `${p}.${MAP_KEY[p] ?? '<step>'}`); return; }
    // a leaf (string, number, boolean, enum, const): nothing below it
  };
  walk(schema, '');
  return [...out];
}

// What differs between the schema and the parser's keys, in each direction.
const drift = (schema: Record<string, any> = SCHEMA) => {
  const parser = [...specFields()].sort();
  return { onlySchema: schemaFields(schema).sort().filter((f) => !parser.includes(f)), onlyParser: parser.filter((f) => !schemaFields(schema).includes(f)) };
};

test('the schema lists exactly the keys the parser accepts, in both directions', () => {
  assert.deepEqual(drift(), { onlySchema: [...NOT_IN_PARSER_YET].sort(), onlyParser: [...GONE_FROM_SCHEMA].sort() });
  assert.equal(new Set(schemaFields(SCHEMA)).size, schemaFields(SCHEMA).length, 'no field listed twice');
});

test('the drift check fails for a field the schema has and the parser rejects', () => {
  const withExtra = structuredClone(SCHEMA);
  withExtra.properties.parallelism = { title: 'parallelism', description: 'not a real field', 'x-allowed': 'a whole number', type: 'integer' };
  assert.deepEqual(drift(withExtra), { onlySchema: [...NOT_IN_PARSER_YET, 'parallelism'].sort(), onlyParser: [...GONE_FROM_SCHEMA].sort() });
  // and the parser really rejects such a key, so the case above is a real mistake in the schema
  assert.throws(() => parse('pipeline: t\nversion: 2\nparallelism: 2\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps: {a: {prompt: p}}\n'), /Unrecognized key: "parallelism"/);
});

test('every schema property has a non-empty title, description and x-allowed', () => {
  const seen: string[] = [];
  const walk = (n: any, p: string): void => {
    if (n.$ref) { walk(SCHEMA.$defs[n.$ref.split('/').at(-1)!], p); return; }
    if (n.oneOf || n.anyOf) { for (const o of [...(n.oneOf ?? []), ...(n.anyOf ?? [])]) walk(o, p); return; }
    if (n.items) { walk(n.items, `${p}[]`); return; }
    if (n.properties) { for (const [k, v] of Object.entries<Record<string, string>>(n.properties)) { const c = p ? `${p}.${k}` : k; for (const key of ['title', 'description', 'x-allowed']) assert.ok(typeof v[key] === 'string' && v[key].trim(), `${c}: ${key} is missing or empty`); seen.push(c); walk(v, c); } return; }
    if (n.propertyNames) { walk(n.additionalProperties, `${p}.${MAP_KEY[p] ?? '<step>'}`); return; }
  };
  walk(SCHEMA, '');
  assert.ok(seen.length > 50, `covered ${seen.length} properties`);
});

test('every example yaml passes jarvis pipeline-check and validates against the schema', () => {
  const validator = z.fromJSONSchema(SCHEMA as never);
  assert.ok(EXAMPLES.length >= 3);
  for (const f of EXAMPLES) {
    const text = readFileSync(f, 'utf8');
    assert.ok(parse(text, f.pathname).pipeline, `${f.pathname}: parse() accepts it`);
    const r = validator.safeParse(parseDocument(text).toJS());
    assert.ok(r.success, `${f.pathname}: ${JSON.stringify(r.error?.issues.slice(0, 3))}`);
    const check = pipelineCheck(f.pathname);
    assert.ok(check.ok, `${f.pathname}: ${check.text}`);
  }
});

test('the skill is short, holds no field table, names the schema and the check, and is generic', () => {
  assert.match(SKILL, /^---\nname: pipeline\ndescription: .+\n---\n/);
  assert.ok(SKILL.split('\n').length <= 61 && SKILL.endsWith('\n'), 'at most 60 lines');
  assert.doesNotMatch(SKILL, /^\s*\|.*\|\s*$/m, 'no Markdown table');
  for (const s of ['schema.json', 'jarvis pipeline-check', 'docs/PIPELINES.md']) assert.ok(SKILL.includes(s), s);
  assert.ok(SKILL.includes('pipelines/<name>.yaml'), 'states the real spec location');
  assert.doesNotMatch(SKILL.replaceAll('benchmark-loop.yaml', ''), /\b(runs?|jobs?|benchmarks?|bench)\b/i); // the template file name is the one exception
  for (const s of ['VERDICT partial', 'at most 2 rounds', 'never start', 'Never use `git merge`', 'no secrets', 'After 3 rounds']) assert.ok(SKILL.toLowerCase().includes(s.toLowerCase()), s);
});
