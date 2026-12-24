import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, parse, panelViews, PipelineSpecError, refill, type PipelineState, type Spec } from '../../src/pipeline/pipeline.ts';

// The `ticketFrom` spec field: an optional literal title prefix; a title that leads with it carries as its ticket the text before the first ":". Without the field the id and link rules decide the ticket exactly as before. An explicit `ticket` item field wins over every derived rule.

const STEPS = `start: a
steps:
  a:
    prompt: do a
    on: {verified: done, failed: escalate}
`;
const spec = (head: string, steps = STEPS) => `pipeline: t\nversion: 2\n${head}\n${steps}`;
const errs = (text: string, file?: string) => { try { parse(text, file); } catch (e) { assert.ok(e instanceof PipelineSpecError); return e.errors.join('\n'); } assert.fail('parse accepted the spec'); };

// Drives a pipeline to its full pool, the way the golden panelViews tests do.
function drive(text: string): PipelineState {
  const s: Spec = parse(text);
  let st = apply(undefined, { type: 'pipeline_started', pid: 't', name: 't', spec: s, at: 1000 });
  for (const e of refill(st, 1001).events) st = apply(st, e);
  return st;
}

const items = (st: PipelineState) => panelViews([st])[0].data.items;
const by = (st: PipelineState, id: string) => items(st).find((i) => i.id === id)!;

test('ticketFrom: parse takes a literal prefix, stays optional, and a bad value fails with file, line and column', () => {
  const head = (t: string) => `ticketFrom: ${t}\nsource: {kind: list, items: []}\ngoal: {done: all}\npool: 1`;
  assert.equal(parse(spec(head('"PROJ-"'))).ticketFrom, 'PROJ-');
  assert.equal(parse(spec('source: {kind: list, items: []}\ngoal: {done: all}\npool: 1')).ticketFrom, undefined);
  assert.match(
    errs(spec(head('"A:B"')), 's.yaml'),
    /^s\.yaml:3:1: ticketFrom: a ticketFrom prefix cannot hold ":" \(the ticket ends at the first colon\)$/,
  );
  assert.match(errs(spec(head('""'))), /3:1: ticketFrom: Too small: expected string to have >=1 characters/);
  assert.match(errs(spec(head('5'))), /3:1: ticketFrom: Invalid input: expected string, received number/);
});

test('ticketFrom: a title that leads with the prefix carries the text before the first ":" as its ticket, the title always shows raw; a title without the prefix or without a colon keeps today behavior', () => {
  const st = drive(spec(`ticketFrom: "PROJ-"
source: {kind: list, items: [{id: p1, title: "PROJ-123: fix the login"}, {id: p2, title: "PROJ-9 fix, no colon"}, {id: p3, title: "not the prefix: PROJ-1 here"}, {id: p4, title: "PROJ-7:"}, {id: p5, title: "PROJ-55: spaced out"}, {id: PROJ-2, title: "PROJ-2 mid ticket"}]}
goal: {done: all}\npool: 7`));
  assert.deepEqual([by(st, 'p1').ticket, by(st, 'p1').title], ['PROJ-123', 'PROJ-123: fix the login']); // the title is never cut: the ticket is derived from it
  assert.deepEqual([by(st, 'p2').ticket, by(st, 'p2').title], [undefined, 'PROJ-9 fix, no colon']); // no colon: not a ticketFrom ticket
  assert.deepEqual([by(st, 'p3').ticket, by(st, 'p3').title], [undefined, 'not the prefix: PROJ-1 here']); // the prefix must lead; the id word inside the title stays whole
  assert.deepEqual([by(st, 'p4').ticket, by(st, 'p4').title], ['PROJ-7', 'PROJ-7:']); // nothing after the colon: the ticket still carries, the title stays whole
  assert.deepEqual([by(st, 'p5').ticket, by(st, 'p5').title], ['PROJ-55', 'PROJ-55: spaced out']);
  assert.deepEqual([by(st, 'PROJ-2').ticket, by(st, 'PROJ-2').title], ['PROJ-2', 'PROJ-2 mid ticket']); // the ticketFrom match wins over the id rules: one ticket, no title rewrite
});

test('ticketFrom absent: the id and link rules behave exactly as today', () => {
  const st = drive(spec(`source: {kind: list, items: [{id: IDEA-1, title: "IDEA-1 Spring 7: fix"}, {id: IDEA-5, title: "Luna IDEA-5 trial"}, {id: p3, title: "PROJ-1: shaped like a ticket"}]}
goal: {done: all}\npool: 3`));
  assert.deepEqual([by(st, 'IDEA-1').ticket, by(st, 'IDEA-1').title], ['IDEA-1', 'IDEA-1 Spring 7: fix']); // the leading id is the ticket, the title shows raw
  assert.deepEqual([by(st, 'IDEA-5').ticket, by(st, 'IDEA-5').title], ['IDEA-5', 'Luna IDEA-5 trial']); // mid-title: the title stays whole
  assert.equal(by(st, 'p3').ticket, undefined); // without ticketFrom a colon-shaped title carries nothing
});

test('an explicit ticket field: parse takes it trimmed, a blank or a too long one is refused, absent stays undefined', () => {
  const head = (items: string) => `source: {kind: list, items: [${items}]}\ngoal: {done: all}\npool: 1`;
  const ticket = (items: string) => (parse(spec(head(items))).source as { items?: { ticket?: string }[] }).items![0]!.ticket;
  assert.equal(ticket('{id: t1, title: Fix, ticket: "  JIRA-9  "}'), 'JIRA-9'); // trimmed
  assert.equal(ticket('{id: t1, title: Fix}'), undefined); // absent: no field, no ticket
  assert.match(errs(spec(head('{id: t1, title: Fix, ticket: "  "}'))), /ticket: Too small/); // trimmed to empty: refused
  assert.match(errs(spec(head(`{id: t1, title: Fix, ticket: "${'x'.repeat(201)}"}`))), /ticket: Too big/);
});

test('an explicit ticket field wins over every derived rule: the title shows raw; without it the rules decide exactly as today', () => {
  const st = drive(spec(`ticketFrom: "PROJ-"
source: {kind: list, items: [{id: IDEA-1, title: "IDEA-1 Spring 7: fix", ticket: JIRA-1}, {id: IDEA-2, title: "Luna IDEA-2 trial", ticket: JIRA-2, link: "https://t.test/2"}, {id: p3, title: "PROJ-3: shaped like a ticket"}, {id: p4, title: "a plain title"}]}
goal: {done: all}\npool: 4`));
  assert.deepEqual([by(st, 'IDEA-1').ticket, by(st, 'IDEA-1').title], ['JIRA-1', 'IDEA-1 Spring 7: fix']); // the field beats the leading-id rule, the title is never rewritten
  assert.deepEqual([by(st, 'IDEA-2').ticket, by(st, 'IDEA-2').link], ['JIRA-2', 'https://t.test/2']); // the field beats the mid-title id, the link still renders
  assert.equal(by(st, 'p3').ticket, 'PROJ-3'); // no field: ticketFrom still decides
  assert.equal(by(st, 'p4').ticket, undefined); // no field, no rule match: no ticket, today behavior
});
