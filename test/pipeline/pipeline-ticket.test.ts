import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, parse, panelViews, PipelineSpecError, refill, type PipelineState, type Spec } from '../../src/pipeline/pipeline.ts';

// The ticket lives only in the explicit `ticket` item field. The title is raw everywhere: it is never rewritten, and nothing is ever read out of it. The one other source of the panel Ticket column is the link rule: an item with an http(s) link shows its id.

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

test('the ticketFrom field is gone: a spec that names it fails parse', () => {
  assert.match(
    errs(spec('ticketFrom: "PROJ-"\nsource: {kind: list, items: []}\ngoal: {done: all}\npool: 1'), 's.yaml'),
    /Unrecognized key: "ticketFrom"/,
  );
});

test('an explicit ticket field: parse takes it trimmed, a blank or a too long one is refused, absent stays undefined', () => {
  const head = (items: string) => `source: {kind: list, items: [${items}]}\ngoal: {done: all}\npool: 1`;
  const ticket = (items: string) => (parse(spec(head(items))).source as { items?: { ticket?: string }[] }).items![0]!.ticket;
  assert.equal(ticket('{id: t1, title: Fix, ticket: "  JIRA-9  "}'), 'JIRA-9'); // trimmed
  assert.equal(ticket('{id: t1, title: Fix}'), undefined); // absent: no field, no ticket
  assert.match(errs(spec(head('{id: t1, title: Fix, ticket: "  "}'))), /ticket: Too small/); // trimmed to empty: refused
  assert.match(errs(spec(head(`{id: t1, title: Fix, ticket: "${'x'.repeat(201)}"}`))), /ticket: Too big/);
});

test('an explicit ticket field shows as the ticket, the title stays raw; the round trip keeps the two apart', () => {
  const st = drive(spec(`source: {kind: list, items: [{id: k1, title: "JIRA-1: Fix the login form", ticket: JIRA-1}, {id: k2, title: Add export, ticket: JIRA-2, link: "https://t.test/2"}]}
goal: {done: all}\npool: 2`));
  assert.deepEqual([by(st, 'k1').ticket, by(st, 'k1').title], ['JIRA-1', 'JIRA-1: Fix the login form']); // the title carries a ticket-shaped text and stays whole: only the field decides
  assert.deepEqual([by(st, 'k2').ticket, by(st, 'k2').link], ['JIRA-2', 'https://t.test/2']); // the field wins, the link still renders
});

test('a title that looks like a ticket never populates the ticket field: raw title, no ticket', () => {
  const st = drive(spec(`source: {kind: list, items: [{id: ABC-123, title: "ABC-123 fix"}, {id: IDEA-1, title: "IDEA-1 Spring 7: fix"}, {id: IDEA-2, title: "IDEA-2: colon"}, {id: IDEA-4, title: "IDEA-4"}, {id: IDEA-5, title: "Luna IDEA-5 trial 2 EU"}, {id: p3, title: "PROJ-1: shaped like a ticket"}]}
goal: {done: all}\npool: 6`));
  for (const id of ['ABC-123', 'IDEA-1', 'IDEA-2', 'IDEA-4', 'IDEA-5', 'p3']) {
    const it = by(st, id);
    assert.equal(it.ticket, undefined, `${id}: no ticket read out of the title`);
    assert.ok(it.title.length > 0, `${id}: the raw title shows whole`);
  }
});

test('the link rule stays: an item with an http(s) link shows its id as the ticket; a javascript link shows none', () => {
  const st = drive(spec(`source: {kind: list, items: [{id: L-1, title: One, link: "https://x.test/1"}, {id: L-2, title: Two, link: "javascript:alert(1)"}, {id: L-3, title: Three}]}
goal: {done: all}\npool: 3`));
  assert.deepEqual([by(st, 'L-1').ticket, by(st, 'L-1').link], ['L-1', 'https://x.test/1']);
  assert.equal(by(st, 'L-2').ticket, undefined); // not an http(s) link: no ticket
  assert.equal(by(st, 'L-3').ticket, undefined); // no field, no link: no ticket
});
