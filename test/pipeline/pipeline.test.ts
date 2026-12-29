import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { everyS, checkId, blocker, dispatchPlan, queued, queueOf, occupied, panelCounts, maxPool, advance, apply, capHit, parkedCount, parkLimit, pick, reuseOf, specFields, unbooked, externalVerdict, intake, parse, PipelineSpecError, reduce, refill, renderStatus, launchPlan, seedLine, panelViews, addItem, queueItem, unqueue, queueRerun, itemSlug, spawnLimit, stalled, escalateToOf, healStepOf, resolveRoleSpec, heldSlots, type Move, type PanelRow, type PanelRows, type PipelineEvent, type PipelineState, type Spec } from '../../src/pipeline/pipeline.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../../src/pipeline/pipelines-config.ts';
import { testPipelinesConfig } from '../../e2e/runners-config-file.ts';

const TEMPLATES = new URL('../../templates/pipelines/', import.meta.url);
const tpl = (f: string) => readFileSync(new URL(f, TEMPLATES), 'utf8');

// A small spec as text; `extra` is appended top-level YAML, `steps` replaces the default steps.
const STEPS = `start: a
steps:
  a:
    prompt: do a
    on: {verified: b, failed: escalate}
  b:
    prompt: do b
    on: {verified: done}
`;
const spec = (head = 'source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: all}\npool: 2', steps = STEPS) =>
  `pipeline: t\nversion: 2\n${head}\n${steps}`;
const errs = (text: string) => { try { parse(text); } catch (e) { assert.ok(e instanceof PipelineSpecError); return e.errors.join('\n'); } assert.fail('parse accepted the spec'); };

// Drives a pipeline: every returned event goes through apply() and is kept, so tests can compare with reduce().
function drive(text: string, o: { spec?: Spec } = {}) {
  const events: PipelineEvent[] = [];
  let st: PipelineState;
  let t = 1000;
  const emit = (evs: PipelineEvent[]) => { for (const e of evs) { events.push(e); st = apply(st, e); } };
  const s = o.spec ?? parse(text);
  emit([{ type: 'pipeline_started', pid: 't', name: 't', spec: s, at: t }]);
  const fill = () => emit(refill(st, ++t).events);
  const move = (m: Move) => { const r = advance(st, m, ++t); if (r.ok) emit(r.events); fill(); return r; };
  fill();
  return { events, get st() { return st; }, move, fill, emit };
}

test('all three templates parse', () => {
  const names = readdirSync(TEMPLATES).filter((f) => f.endsWith('.yaml')).sort();
  assert.deepEqual(names, ['benchmark-loop.yaml', 'module-migration.yaml', 'tickets.yaml']);
  for (const f of names) { const s = parse(tpl(f)); assert.ok(Object.keys(s.steps).length >= 4, f); }
  assert.equal(parse(tpl('benchmark-loop.yaml')).source.kind, 'counter');
  assert.equal(parse(tpl('module-migration.yaml')).steps.ci.kind, 'watch');
  assert.equal(parse(tpl('tickets.yaml')).source.kind, 'agent');
});

test('defaults: max_attempts 2, escalate rules, branch, base, on_exhausted', () => {
  const s = parse(spec());
  assert.equal(s.steps.a.max_attempts, 2);
  assert.equal(s.steps.a.on_exhausted, 'escalate');
  assert.deepEqual(s.escalate, { to: 'arbiter', same_failure: 3, open_escalations: 2 });
  assert.equal(s.branch, 'hatari/{{item.slug}}');
  assert.equal(s.base, 'main');
});

// ---- escalate.rules: per-signature escalation routing ----

const RULES = `source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
escalate:
  to: arbiter
  rules:
    - {signature: rate-limit, to: user}
    - {signature: "auth-*", to: both}
    - {signature: "5?x", to: user}`;

test('escalate.rules: parsed with escalate.to, listed by specFields, and a spec without them is unchanged', () => {
  const s = parse(spec(RULES));
  assert.equal(s.escalate.to, 'arbiter');
  assert.deepEqual(s.escalate.rules, [{ signature: 'rate-limit', to: 'user' }, { signature: 'auth-*', to: 'both' }, { signature: '5?x', to: 'user' }]);
  assert.ok(specFields().includes('escalate.rules[].signature') && specFields().includes('escalate.rules[].to'));
  const plain = parse(spec());
  assert.equal(plain.escalate.rules, undefined); // no rules key: exactly the old shape and behavior
  assert.deepEqual(Object.keys(plain.escalate).sort(), ['open_escalations', 'same_failure', 'to']);
});

test('escalate.rules: an invalid rule is rejected with a readable error', () => {
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: "rate limit", to: user}]}`)), /escalate\.rules\.0\.signature: must be 1 to 80 chars of a-z A-Z 0-9 _ \. : - and the wildcards \* and \?/);
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: rate-limit, to: nobody}]}`)), /escalate\.rules\.0\.to: /);
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: rate-limit}`)), /escalate\.rules: /);
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate:\n  rules:\n    - {signature: a}`)), /escalate\.rules\.0\.to: /); // to is required, not defaulted
  const many = Array.from({ length: 21 }, (_, i) => `{signature: s${i}, to: user}`).join(', ');
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [${many}]}`)), /escalate\.rules: /); // at most 20
});

test('escalate.rules: an empty list is valid and routes nothing', () => {
  const s = parse(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {to: user, rules: []}`));
  assert.deepEqual(s.escalate.rules, []);
  assert.equal(escalateToOf(s, 'rate-limit'), 'user'); // no rule applies: escalate.to
});

test('escalateToOf: the first matching rule wins, wildcards and case-insensitive; no match, no signature or no rules fall back to escalate.to', () => {
  const s = parse(spec(RULES));
  assert.equal(escalateToOf(s, 'rate-limit'), 'user'); // exact match
  assert.equal(escalateToOf(s, 'RATE-LIMIT'), 'user'); // case-insensitive
  assert.equal(escalateToOf(s, 'auth-key-expired'), 'both'); // * wildcard
  assert.equal(escalateToOf(s, '50x'), 'user'); // ? wildcard
  assert.equal(escalateToOf(s, 'image-missing'), 'arbiter'); // no match: the pipeline's to
  assert.equal(escalateToOf(s, undefined), 'arbiter'); // no signature: no rule applies
  assert.equal(escalateToOf(s, 'none'), 'arbiter'); // a no-signature word is no signature
  assert.equal(escalateToOf(parse(spec()), 'rate-limit'), 'arbiter'); // no escalate block: today's default
  assert.equal(escalateToOf(parse(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {to: user}`)), 'image-missing'), 'user'); // no rules: escalate.to
  const over = parse(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate:\n  to: user\n  rules: [{signature: image-missing, to: arbiter}]`));
  assert.equal(escalateToOf(over, 'image-missing'), 'arbiter'); // a rule may route back to the arbiter
  assert.equal(escalateToOf(over, 'rate-limit'), 'user');
});

test('escalate.rules: the escalation records its own route on the item, kept through a resolve and a replay of the log', () => {
  const p = drive(spec(RULES));
  const r = p.move({ item: 'i1', verdict: 'failed', signature: 'rate-limit' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.equal(p.st.items.i1.escTo, 'user');
  assert.equal(reduce(p.events).items.i1.escTo, 'user'); // the route is rebuilt from the events alone
  assert.equal(p.st.items.i1.reason, 'step a verdict failed: no transition');
  p.move({ item: 'i1', resolve: 'retry' });
  assert.equal(p.st.items.i1.escTo, undefined); // back in flight: no route any more
});

// ---- escalate.rules auto-heal (to: step:<name>) ----

const HEAL = `source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
escalate:
  to: arbiter
  rules:
    - {signature: "oom-*", to: step:b}`;
const WATCH_STEPS = `start: a
steps:
  a:
    prompt: do a
    on: {verified: b, failed: escalate}
  b:
    prompt: do b
    on: {verified: done}
  w:
    kind: watch
    status_source: ci
    on: {verified: done}
`;

test('auto-heal rules: parsed, and an unknown, watch or nonsense target is rejected with a readable error', () => {
  const s = parse(spec(HEAL));
  assert.deepEqual(s.escalate.rules, [{ signature: 'oom-*', to: 'step:b' }]);
  assert.ok(specFields().includes('escalate.rules[].to'));
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: oom, to: step:zzz}]}`)), /escalate\.rules\.0\.to: unknown step "zzz"/);
});

test('auto-heal rules: a watch step target is rejected', () => {
  const head = `source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: oom, to: step:w}]}`;
  assert.match(errs(spec(head, WATCH_STEPS)), /escalate\.rules\.0\.to: step "w" is a watch step/);
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: oom, to: step:done}]}`)), /escalate\.rules\.0\.to: unknown step "done"/); // terminals are no steps
  assert.match(errs(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate: {rules: [{signature: oom, to: nobody}]}`)), /escalate\.rules\.0\.to: must be arbiter, user, both or step:<step name>/);
});

test('healStepOf: the first matching rule wins, a route rule shadows a step rule, and a step rule routes nothing', () => {
  const s = parse(spec(HEAL));
  assert.equal(healStepOf(s, 'oom-eviction'), 'b');
  assert.equal(healStepOf(s, 'OOM-EVICTION'), 'b'); // case-insensitive like the routing rules
  assert.equal(healStepOf(s, 'oom-again'), 'b'); // the wildcard lives in the rule pattern, the signature is literal
  assert.equal(healStepOf(s, 'rate-limit'), undefined); // no match
  assert.equal(healStepOf(s, undefined), undefined); // no signature heals nothing
  assert.equal(escalateToOf(s, 'oom-eviction'), 'arbiter'); // a step rule routes no escalation: the fallback is escalate.to
  const shadowed = parse(spec(`source: {kind: counter}\ngoal: {done: 1}\npool: 1\nescalate:\n  rules:\n    - {signature: a, to: user}\n    - {signature: a*, to: step:b}`));
  assert.equal(healStepOf(shadowed, 'a'), undefined); // first match wins: the route rule says who answers
  assert.equal(escalateToOf(shadowed, 'a'), 'user');
  assert.equal(healStepOf(shadowed, 'abc'), 'b'); // the second rule matches the wider signature
});

test('auto-heal: a matched signature reruns the item into the step server-side, no escalation anywhere', () => {
  const p = drive(spec(HEAL));
  const r = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(r.ok && r.to === 'b', r.ok ? r.to : r.error);
  assert.deepEqual(r.healed, { sig: 'oom-eviction', n: 1 });
  assert.deepEqual(r.escalations, []); // no ESCALATE line: no arbiter turn, no chat notice
  const it = p.st.items.i1;
  assert.equal(it.state, 'in_flight'); // never an open escalation, so no open_escalations cap counts it
  assert.equal(it.step, 'b');
  assert.deepEqual(it.attempts, { b: 1 }); // the heal resets attempts like a resolve
  assert.deepEqual(it.heals, { 'oom-eviction': 1 });
  assert.equal(p.st.counts.escalated, 0);
  assert.equal(p.st.signatures['oom-eviction'], undefined); // a healed failure never counts toward same_failure
  const ev = p.events.find((e) => e.type === 'pipeline_moved' && e.item === 'i1' && (e as { heal?: boolean }).heal) as Extract<PipelineEvent, { type: 'pipeline_moved' }> | undefined;
  assert.deepEqual(ev && { to: ev.to, verdict: ev.verdict, resolve: ev.resolve, attempt: ev.attempt, from: ev.from }, { to: 'b', verdict: 'failed', resolve: true, attempt: 1, from: 'a' }); // the log shows the heal
  assert.deepEqual(reduce(p.events).items.i1.heals, { 'oom-eviction': 1 }); // a replay rebuilds the counts
  assert.match(renderStatus(p.st), /\| i1 \| b \| 1\/2 \| running, healed 1 \|/); // the status table shows it
  const panel = panelViews([p.st])[0].data.items.find((i) => i.id === 'i1')!;
  assert.equal(panel.healed, 1); // the panel payload shows it
});

test('auto-heal: an unmatched signature escalates exactly as before', () => {
  const p = drive(spec(HEAL));
  const r = p.move({ item: 'i1', verdict: 'failed', signature: 'netrc-missing' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.equal(r.healed, undefined);
  assert.equal(p.st.items.i1.state, 'escalated');
  assert.deepEqual(p.st.signatures['netrc-missing'], ['i1']); // and counts toward same_failure as before
  p.fill();
  assert.equal(p.st.items.i3?.state, undefined); // the open escalation holds its slot; nothing new starts beyond the pool
});

test('auto-heal: the same_failure number caps heals of one item, then it stays escalated and the pipeline pauses until a hand resolve', () => {
  const p = drive(spec(HEAL));
  for (let n = 1; n <= 3; n++) {
    const r = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
    assert.ok(r.ok && r.to === 'b', r.ok ? r.to : r.error);
    assert.equal(r.healed?.n, n);
  }
  assert.equal(p.st.status, 'running'); // three heals, no pause yet
  const r4 = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(r4.ok && r4.to === 'escalate'); // the fourth failure of the same class is not healed
  assert.equal(r4.healed, undefined);
  assert.ok(r4.escalations.includes('ESCALATE: Paused after 3 auto-heals of item i1 failed the same way: oom-eviction; no new items until you resume'));
  assert.equal(p.st.status, 'paused'); // only a hand resume lifts it: nothing in the server does
  assert.equal(p.st.pauseNote, 'Paused after 3 auto-heals of item i1 failed the same way: oom-eviction');
  assert.equal(p.st.items.i1.state, 'escalated'); // it stays for a human
  assert.deepEqual(p.st.items.i1.heals, { 'oom-eviction': 3 });
  p.fill();
  assert.equal(p.st.status, 'paused'); // a refill lifts no pause
  assert.ok(p.move({ item: 'i1', resolve: 'retry' }).ok); // a hand resolve takes the item back
  assert.equal(p.st.items.i1.heals, undefined); // and clears the auto-heal counts
  const r5 = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(r5.ok && r5.to === 'b' && r5.healed?.n === 1, r5.ok ? r5.to : r5.error); // the counts start over
});

test('auto-heal: an open escalation at the open_escalations cap does not block a heal, and a healed item is no open escalation', () => {
  const head = `source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: all}\npool: 2\nescalate:\n  to: arbiter\n  open_escalations: 1\n  rules:\n    - {signature: "oom-*", to: step:b}`;
  const p = drive(spec(head));
  const esc = p.move({ item: 'i1', verdict: 'failed', signature: 'netrc-missing' });
  assert.ok(esc.ok && esc.to === 'escalate');
  assert.equal(p.st.counts.escalated, 1); // at the cap: refill starts nothing new
  p.fill();
  assert.equal(p.st.items.i3, undefined);
  const r = p.move({ item: 'i2', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(r.ok && r.to === 'b' && r.healed?.n === 1, r.ok ? r.to : r.error); // the cap does not block the heal
  assert.equal(p.st.counts.escalated, 1); // and the heal added no open escalation
  assert.equal(p.st.status, 'running');
});

test('auto-heal: healed failures never trip the cross-item same_failure pause', () => {
  const head = `source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: all}\npool: 3\nescalate:\n  to: arbiter\n  same_failure: 2\n  rules:\n    - {signature: "oom-*", to: step:b}`;
  const p = drive(spec(head));
  for (const id of ['i1', 'i2', 'i3']) {
    const r = p.move({ item: id, verdict: 'failed', signature: 'oom-eviction' });
    assert.ok(r.ok && r.to === 'b', `${id}: ${r.ok ? r.to : r.error}`);
  }
  assert.equal(p.st.status, 'running'); // three items failed the same way, all healed: no pause
  assert.equal(p.st.counts.escalated, 0);
  assert.equal(p.st.signatures['oom-eviction'], undefined); // the signature was never registered
  const esc = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(esc.ok && esc.to === 'b' && esc.healed?.n === 2); // per-item: the second heal of i1 is fine below the cap of 2
  const trip = p.move({ item: 'i1', verdict: 'failed', signature: 'oom-eviction' });
  assert.ok(trip.ok && trip.to === 'escalate'); // the third would exceed it: the item escalates and the pipeline pauses
  assert.equal(p.st.status, 'paused');
  assert.equal(p.st.pauseNote, 'Paused after 2 auto-heals of item i1 failed the same way: oom-eviction'); // same_failure: 2 names the heal limit too
});

test('auto-heal: a collect failure (holdDone) is never healed', () => {
  const p = drive(spec(HEAL));
  assert.ok(p.move({ item: 'i1', verdict: 'verified' }).ok); // a -> b
  const r = p.move({ item: 'i1', verdict: 'verified', signature: 'oom-eviction', holdDone: 'collect failed: conflict' });
  assert.ok(r.ok && r.to === 'escalate'); // the work is done, the collect failed: no step rerun can help
  assert.equal(r.healed, undefined);
  assert.equal(p.st.items.i1.state, 'escalated');
  assert.equal(p.st.items.i1.reason, 'collect failed: conflict');
});

test('validation: unknown keys', () => {
  assert.match(errs(spec() + 'bogus: 1\n'), /Unrecognized key: "bogus"/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'prompt: do a\n    colour: red'))), /steps\.a: Unrecognized key: "colour"/);
  assert.match(errs(spec(undefined, STEPS.replace('{verified: b,', '{verified: b, bogus: b,'))), /steps\.a\.on\.bogus: unknown key "bogus": an agent step routes verified, partial and failed only/); // a script step also routes exit codes and else; the keys are checked per kind in parse()
});

test('validation: unknown targets and start', () => {
  assert.match(errs(spec(undefined, STEPS.replace('verified: b', 'verified: nowhere'))), /steps\.a\.on\.verified: unknown target "nowhere"/);
  assert.match(errs(spec(undefined, STEPS.replace('on: {verified: done}', 'on: {verified: done}\n    on_exhausted: nowhere'))), /steps\.b\.on_exhausted: unknown target "nowhere"/);
  assert.match(errs(spec(undefined, STEPS.replace('start: a', 'start: zzz'))), /start: unknown step "zzz"/);
  assert.match(errs(spec(undefined, STEPS.replace('  a:', '  done:'))), /steps\.done: is a reserved target/);
});

test('validation: missing prompt, watch step without status_source, mixed kinds', () => {
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a\n    ', ''))), /steps\.a\.prompt: an agent step needs a prompt/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'kind: watch'))), /steps\.a\.status_source: a watch step needs/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'kind: watch\n    status_source: ci\n    prompt: x'))), /watch step has no prompt/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'prompt: x\n    status_source: ci'))), /only a watch step has one/);
});

test('validation: the start step cannot be a watch step', () => {
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'kind: watch\n    status_source: ci'))), /start: the start step "a" is a watch step: a new item has no external id/);
  parse(spec(undefined, STEPS.replace('  b:\n', '  b:\n    kind: watch\n    status_source: ci\n').replace(/    prompt: do b\n/, '')));
});

test('validation: branch template needs hatari/ and {{item.slug}} and allows nothing else odd', () => {
  const withBranch = (b: string) => spec().replace('version: 2', `version: 2\nbranch: ${JSON.stringify(b)}`);
  assert.match(errs(withBranch('jarvis/{{item.slug}}')), /branch: must start with hatari\//);
  assert.match(errs(withBranch('-x/{{item.slug}}')), /branch: must not start with -/);
  assert.match(errs(withBranch('hatari/fixed')), /branch: must contain \{\{item\.slug\}\}/);
  assert.match(errs(withBranch('hatari/{{date}}-{{item.slug}}')), /unknown placeholder \{\{date\}\}/);
  assert.match(errs(withBranch('hatari/{{item.id}}-{{item.slug}}')), /unknown placeholder \{\{item\.id\}\}/);
  for (const b of ['hatari/Up-{{item.slug}}', 'hatari/a b-{{item.slug}}', 'hatari/$(x){{item.slug}}', 'hatari/a;b{{item.slug}}', 'hatari/{{item.slug}}~1']) assert.match(errs(withBranch(b)), /branch: only a-z/, b);
  for (const b of ['hatari/a..b{{item.slug}}', 'hatari//{{item.slug}}', 'hatari/.x{{item.slug}}', 'hatari/{{item.slug}}.lock']) assert.match(errs(withBranch(b)), /not a valid git branch name/, b);
  assert.equal(parse(withBranch('hatari/migrate-{{item.slug}}')).branch, 'hatari/migrate-{{item.slug}}');
});

test('validation: done all with a counter source', () => {
  assert.match(errs(spec('source: {kind: counter}\ngoal: {done: all}\npool: 1')), /counter source needs a number/);
  assert.equal(parse(spec('source: {kind: counter}\ngoal: {done: 3}\npool: 1')).goal.done, 3);
});

test('validation: a step agent names a squad role; an unknown key, a bad role id, a missing role and a bad effort are errors, not defaults', () => {
  const agent = (a: string) => spec(undefined, STEPS.replace('prompt: do a', `agent: ${a}\n    prompt: do a`));
  assert.match(errs(agent('{name: x, model: sonnet}')), /steps\.a\.agent: Unrecognized key: "model"/);
  assert.match(errs(agent('{name: x}')), /steps\.a\.agent\.role: /);
  assert.match(errs(agent('{name: x, role: "Bad Role"}')), /steps\.a\.agent\.role: must be a role id/);
  assert.match(errs(agent('{name: x, role: coder, effort: xhigh}')), /steps\.a\.agent\.effort: /);
  assert.match(errs(agent('{name: x, role: coder, effort: huge}')), /steps\.a\.agent\.effort: /);
  assert.match(errs(spec('source: {kind: agent, agent: {name: i, model: nope}, prompt: p}\ngoal: {done: all}\npool: 1')), /source\.agent: Unrecognized key: "model"/);
  assert.match(errs(spec('source: {kind: agent, agent: {name: i}, prompt: p}\ngoal: {done: all}\npool: 1')), /source\.agent\.role: /);
  for (const effort of ['low', 'medium', 'high']) assert.ok(parse(agent(`{name: x, role: coder, effort: ${effort}}`)));
  assert.ok(parse(agent('{name: x, role: vision}')));
});

// ---- squad roles ----

test('resolveRoleSpec: the resolver turns a role id into connection, model and effort; a step effort overrides the role\'s', () => {
  const squad: Record<string, { connection?: string; model: string; effort: 'low' | 'medium' | 'high' }> = {
    searcher: { model: 'gpt-5-mini', effort: 'low' },
    coder: { connection: 'gateway', model: 'qwen2.5-72b', effort: 'high' },
  };
  assert.deepEqual(resolveRoleSpec({ name: 'worker', role: 'coder' }, (r) => squad[r]), { ok: true, spec: { name: 'worker', role: 'coder', connection: 'gateway', model: 'qwen2.5-72b', effort: 'high' } });
  assert.deepEqual(resolveRoleSpec({ name: 'worker', role: 'searcher', effort: 'medium' }, (r) => squad[r]), { ok: true, spec: { name: 'worker', role: 'searcher', model: 'gpt-5-mini', effort: 'medium' } }); // the step effort wins
  assert.deepEqual(resolveRoleSpec({ name: 'worker' }, (r) => squad[r]), { ok: true, spec: { name: 'worker' } }); // no role: the workspace default
  const bad = resolveRoleSpec({ name: 'worker', role: 'nope' }, (r) => squad[r]);
  assert.ok(!bad.ok && /unknown role "nope"/.test(bad.error));
});

test('validation: caps (steps, prompt, pool, description) and list source shape', () => {
  const many = 'start: s0\nsteps:\n' + Array.from({ length: 31 }, (_, i) => `  s${i}: {prompt: p, on: {verified: done}}`).join('\n') + '\n';
  assert.match(errs(spec(undefined, many)), /at most 30 steps/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', `prompt: "${'x'.repeat(8001)}"`))), /steps\.a\.prompt/);
  assert.match(errs(spec().replace('pool: 2', 'pool: 51')), /pool must be at most 50/);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { maxPool: 7 } }), []));
  try {
    assert.match(errs(spec().replace('pool: 2', 'pool: 8')), /pool must be at most 7/);
    assert.equal(parse(spec().replace('pool: 2', 'pool: 7')).pool, 7);
    assert.equal(maxPool(), 7);
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
  assert.equal(maxPool(), 50);
  assert.match(errs(spec().replace('pool: 2', 'pool: 0')), /pool/);
  assert.match(errs(spec().replace('version: 2', `version: 2\ndescription: ${'d'.repeat(201)}`)), /description/);
  assert.match(errs(spec('source: {kind: list}\ngoal: {done: all}\npool: 1')), /exactly one of items or file/);
  assert.match(errs(spec().replace('pipeline: t', 'pipeline: Bad_Name')), /pipeline:/);
});

test('validation: YAML syntax error carries the line and column of the error', () => {
  assert.match(errs('pipeline: t\nversion: 1\nversion: 2\n'), /^3:1: Map keys must be unique/);
  assert.match(errs('pipeline: t\nsource: [unclosed\n'), /^3:1: Flow sequence/);
});

test('legal moves follow the graph; illegal ones are refused with the allowed moves', () => {
  const p = drive(spec());
  assert.equal(p.st.counts.inFlight, 2);
  const r = p.move({ item: 'i1', verdict: 'verified' });
  assert.ok(r.ok && r.to === 'b' && r.attempt === 1);
  assert.equal(p.st.items.i1.step, 'b');
  // refused: unknown item, bad verdict, wrong agent, item not in flight, nothing changes
  const before = JSON.stringify(p.st);
  for (const m of [{ item: 'nope', verdict: 'verified' }, { item: 'i1', verdict: 'maybe' }, { item: 'i1' }] as Move[]) assert.equal(advance(p.st, m, 1).ok, false);
  assert.equal(JSON.stringify(p.st), before);
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'i2', from: 'a', to: 'a', verdict: 'partial', attempt: 2, agent: 'ag-1', at: 1 }]); // binds agent ag-1 to i2
  const wrong = advance(p.st, { item: 'i2', verdict: 'verified', agent: 'ag-9' }, 2);
  assert.ok(!wrong.ok && /not bound/.test(wrong.error));
  const none = advance(p.st, { item: 'i2', verdict: 'verified' }, 2); // a repeated call without the agent
  assert.ok(!none.ok && /agent is required: item i2 is bound to agent ag-1/.test(none.error));
  assert.ok(advance(p.st, { item: 'i2', verdict: 'verified', agent: 'ag-1' }, 2).ok);
  p.move({ item: 'i1', verdict: 'verified' }); // i1 done
  const late = advance(p.st, { item: 'i1', verdict: 'verified' }, 3);
  assert.ok(!late.ok && /is done/.test(late.error));
  assert.ok(!advance(p.st, { item: 'i2', resolve: 'retry' }, 3).ok); // resolve only for escalated
});

test('retry runs the step of an item in progress again: new agent, no attempt, no history', () => {
  const p = drive(spec());
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'i1', from: 'a', to: 'a', verdict: 'partial', attempt: 2, agent: 'ag-1', at: 1 }]); // i1 is at attempt 2 of a, bound to ag-1
  const hist = p.st.items.i1.history.length, spawned = p.st.spawned;
  assert.ok(!advance(p.st, { item: 'i1', retry: true }, 2).ok, 'the bound agent is required');
  assert.ok(!advance(p.st, { item: 'i1', retry: true, agent: 'ag-1', verdict: 'verified' }, 2).ok, 'no verdict with retry');
  assert.ok(!advance(p.st, { item: 'i1', retry: true, agent: 'ag-1', resolve: 'retry' }, 2).ok);
  assert.ok(!advance(p.st, { item: 'i1', retry: true, agent: 'ag-9' }, 2).ok, 'not the bound agent');
  const r = advance(p.st, { item: 'i1', retry: true, agent: 'ag-1', nextAgent: 'ag-2', costUsd: 1.5 }, 3);
  assert.ok(r.ok && r.to === 'a' && r.attempt === 2 && r.escalations.length === 0);
  p.emit(r.ok ? r.events : []);
  const it = p.st.items.i1;
  assert.deepEqual([it.step, it.attempts, it.agent, it.history.length, p.st.spawned, p.st.spendUsd], ['a', { a: 2 }, 'ag-2', hist, spawned + 1, 1.5]);
  assert.deepEqual(reduce(p.events), p.st);
  p.move({ item: 'i1', verdict: 'failed', agent: 'ag-2' }); // escalated: nothing to retry in place
  const esc = advance(p.st, { item: 'i1', retry: true }, 5);
  assert.ok(!esc.ok && /is escalated/.test(esc.error));
});

test('a missing on key escalates, with the step and verdict in the reason', () => {
  const p = drive(spec());
  const r = p.move({ item: 'i1', verdict: 'partial' }); // step a has no partial
  assert.ok(r.ok && r.to === 'escalate');
  assert.match(r.escalations[0], /^ESCALATE: i1 a .*partial/);
  assert.equal(p.st.items.i1.state, 'escalated');
});

const loop = (exhausted: string) => spec(undefined, `start: a\nsteps:\n  a:\n    prompt: x\n    on: {partial: a, verified: done}\n    max_attempts: 2\n    on_exhausted: ${exhausted}\n  fb:\n    prompt: y\n    on: {verified: done, partial: a}\n    max_attempts: 1\n`);

test('max_attempts: a step is entered max_attempts times, then on_exhausted escalate', () => {
  const p = drive(loop('escalate'));
  assert.deepEqual([p.move({ item: 'i1', verdict: 'partial' })].map((r) => r.ok && [r.to, r.attempt]), [['a', 2]]);
  const r = p.move({ item: 'i1', verdict: 'partial' });
  assert.ok(r.ok && r.to === 'escalate' && /attempts used up \(2\)/.test(r.escalations[0]));
  assert.equal(p.st.counts.escalated, 1);
});

test('max_attempts: on_exhausted skip frees the slot and does not count toward the goal', () => {
  const p = drive(loop('skip'));
  p.move({ item: 'i1', verdict: 'partial' });
  const r = p.move({ item: 'i1', verdict: 'partial' });
  assert.ok(r.ok && r.to === 'skip' && r.escalations.length === 0);
  assert.equal(p.st.items.i1.state, 'skipped');
  assert.deepEqual([p.st.counts.done, p.st.counts.skipped], [0, 1]);
  assert.ok(p.st.items.i3, 'the freed slot refilled');
});

test('max_attempts: on_exhausted <step> goes there; an exhausted fallback escalates', () => {
  const p = drive(loop('fb'));
  p.move({ item: 'i1', verdict: 'partial' });
  const r = p.move({ item: 'i1', verdict: 'partial' });
  assert.ok(r.ok && r.to === 'fb' && r.attempt === 1);
  const back = p.move({ item: 'i1', verdict: 'partial' }); // fb partial -> a, whose attempts (2) are used up, fallback fb has 1 of 1
  assert.ok(back.ok && back.to === 'escalate' && /a and fb attempts used up/.test(back.escalations[0]));
});

test('a fix loop through ordinary steps ends at its cap', () => {
  const text = spec(undefined, `start: code\nsteps:\n  code:\n    prompt: c\n    on: {verified: review, failed: escalate}\n    max_attempts: 3\n  review:\n    prompt: r\n    on: {verified: done, failed: code}\n    max_attempts: 5\n`);
  const p = drive(text, {});
  const trail: string[] = [];
  for (let i = 0; i < 8; i++) {
    const it = p.st.items.i1;
    if (it.state !== 'in_flight') break;
    const r = p.move({ item: 'i1', verdict: it.step === 'code' ? 'verified' : 'failed' });
    assert.ok(r.ok); trail.push(r.to);
  }
  // code(1) -> review(1) -> code(2) -> review(2) -> code(3) -> review(3) -> code would be the 4th entry: escalate
  assert.deepEqual(trail, ['review', 'code', 'review', 'code', 'review', 'escalate']);
  assert.equal(p.st.items.i1.attempts.code, 3);
  assert.match(p.st.items.i1.reason ?? '', /attempts used up \(3\)/);
});

test('resolve answers an escalation: retry resets attempts, step:x jumps, skip ends the item', () => {
  const p = drive(loop('escalate'));
  p.move({ item: 'i1', verdict: 'partial' }); p.move({ item: 'i1', verdict: 'partial' });
  assert.equal(p.st.items.i1.state, 'escalated');
  assert.ok(!advance(p.st, { item: 'i1', verdict: 'verified' }, 9).ok);
  assert.ok(!advance(p.st, { item: 'i1', resolve: 'step:zzz' }, 9).ok);
  const full = advance(p.st, { item: 'i1', resolve: 'retry' }, 9); // the escalated item holds its own slot: the retry needs no new one
  assert.ok(full.ok, JSON.stringify(full));
  p.move({ item: 'i2', verdict: 'verified' }); // i2 done: a slot is free
  assert.ok(p.move({ item: 'i1', resolve: 'retry' }).ok);
  assert.deepEqual([p.st.items.i1.state, p.st.items.i1.attempts], ['in_flight', { a: 1 }]);
  assert.deepEqual([p.st.counts.escalated, p.st.counts.inFlight], [0, 2]);
  p.move({ item: 'i1', verdict: 'partial' }); p.move({ item: 'i1', verdict: 'partial' });
  assert.ok(p.move({ item: 'i1', resolve: 'step:fb' }).ok);
  assert.equal(p.st.items.i1.step, 'fb');
  p.move({ item: 'i1', verdict: 'partial' }); // fb -> a (attempts reset to {fb:1} so a is fresh)
  assert.equal(p.st.items.i1.step, 'a');
  p.move({ item: 'i1', verdict: 'partial' }); p.move({ item: 'i1', verdict: 'partial' }); // a exhausted -> escalate
  p.move({ item: 'i1', resolve: 'skip' });
  assert.deepEqual([p.st.items.i1.state, p.st.counts.skipped, p.st.counts.escalated], ['skipped', 1, 0]);
});

test('a skipped item is rerun by resolve retry or step:<name> while the pipeline runs; a finished pipeline refuses', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 2'));
  p.move({ item: 'i1', verdict: 'failed' });
  p.move({ item: 'i1', resolve: 'skip' });
  assert.deepEqual([p.st.items.i1.state, p.st.counts.skipped, p.st.counts.inFlight, p.st.finished], ['skipped', 1, 1, ['i1']]);
  const again = advance(p.st, { item: 'i1', resolve: 'skip' }, 9);
  assert.ok(!again.ok && /already skipped/.test(again.error));
  assert.ok(!advance(p.st, { item: 'i1', resolve: 'step:zzz' }, 9).ok);
  assert.ok(p.move({ item: 'i1', resolve: 'retry' }).ok);
  assert.deepEqual([p.st.items.i1.state, p.st.items.i1.step, p.st.items.i1.attempts, p.st.counts.skipped, p.st.counts.inFlight, p.st.finished], ['in_flight', 'a', { a: 1 }, 0, 2, []]);
  p.move({ item: 'i2', verdict: 'failed' });
  p.move({ item: 'i2', resolve: 'skip' });
  assert.ok(p.move({ item: 'i2', resolve: 'step:b' }).ok);
  assert.equal(p.st.items.i2.step, 'b');
  p.move({ item: 'i1', verdict: 'verified' }); p.move({ item: 'i1', verdict: 'verified' });
  p.move({ item: 'i2', verdict: 'verified' });
  assert.deepEqual([p.st.status, p.st.counts.done, p.st.counts.inFlight], ['done', 2, 0]);
});

test('resolve done: a skipped item of a paused pipeline counts as done, no agent, the note kept; replay gives the same state', () => {
  const p = drive(spec());
  p.move({ item: 'i1', verdict: 'failed' }); p.move({ item: 'i1', resolve: 'skip' });
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 9 }]);
  const c0 = { ...p.st.counts };
  assert.match((advance(p.st, { item: 'i1', resolve: 'done' }, 10) as { error: string }).error, /^resolve done needs note/);
  const r = p.move({ item: 'i1', resolve: 'done', note: 'has results' });
  assert.ok(r.ok);
  assert.deepEqual([p.st.counts.skipped, p.st.counts.done, p.st.counts.inFlight, p.st.spawned, p.st.status], [c0.skipped - 1, c0.done + 1, c0.inFlight, 3, 'paused']);
  assert.deepEqual([p.st.items.i1.state, p.st.items.i1.reason, p.st.finished], ['done', 'has results', ['i1']]);
  assert.deepEqual(reduce(p.events), p.st);
});

test('rerun of a done item: needs rerun: true, keeps the old ref as a previous run, refuses it later, takes a new one; replay gives the same state', () => {
  const p = drive(spec().replace('pool: 2', 'pool: 3'));
  p.move({ item: 'i1', verdict: 'verified', ref: 'R1' }); p.move({ item: 'i1', verdict: 'verified' }); // i1 done with ref R1
  assert.equal(p.st.items.i1.state, 'done');
  const r0 = advance(p.st, { item: 'i1', resolve: 'step:a' }, 9);
  assert.ok(!r0.ok && /item i1 is done: pass rerun: true with resolve step:a/.test(r0.error));
  assert.ok(!advance(p.st, { item: 'i1', resolve: 'skip', rerun: true }, 9).ok);
  const c0 = { ...p.st.counts };
  assert.ok(!advance(p.st, { item: 'i1', resolve: 'step:a', rerun: true, ref: 'R1' }, 9).ok); // the rerun itself cannot bring the old ref back
  const r = p.move({ item: 'i1', resolve: 'step:a', rerun: true });
  assert.ok(r.ok && (r.events[0] as { rerun?: true }).rerun);
  assert.deepEqual([p.st.counts.done, p.st.counts.inFlight], [c0.done - 1, c0.inFlight + 1]);
  assert.deepEqual([p.st.items.i1.state, p.st.items.i1.ref, p.st.items.i1.prevRefs, p.st.items.i1.rerunCount, p.st.finished], ['in_flight', undefined, ['R1'], 1, []]);
  const old = advance(p.st, { item: 'i1', verdict: 'verified', ref: 'R1' }, 9);
  assert.ok(!old.ok && /ref "R1" is a previous run of item i1; a rerun must report a new id/.test(old.error));
  const taken = advance(p.st, { item: 'i1', verdict: 'verified', ref: 'R2' }, 9);
  assert.ok(taken.ok);
  p.move({ item: 'i2', verdict: 'verified', ref: 'R9' });
  const other = advance(p.st, { item: 'i1', verdict: 'verified', ref: 'R9' }, 9);
  assert.ok(!other.ok && /ref "R9" belongs to item i2 of pipeline t; pass ref_reuse: true/.test(other.error));
  assert.ok(advance(p.st, { item: 'i1', verdict: 'verified', ref: 'R9', refReuse: true }, 9).ok);
  p.move({ item: 'i1', verdict: 'verified', ref: 'R2' });
  assert.deepEqual([p.st.items.i1.ref, p.st.items.i1.prevRefs], ['R2', ['R1']]);
  assert.match(renderStatus(p.st), /\| i1 \| b \| 1\/2 \| running, rerun 1 \| prev: R1 \|/);
  assert.deepEqual(reduce(structuredClone(p.events)), p.st);
});

test('rerun of a done item is refused while paused and when the goal is covered', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: 2}\npool: 2'));
  p.move({ item: 'i1', verdict: 'verified' }); p.move({ item: 'i1', verdict: 'verified' }); // i1 done, i2 starts
  const full = advance(p.st, { item: 'i1', resolve: 'retry', rerun: true }, 9);
  assert.ok(!full.ok && /goal of 2 is covered/.test(full.error));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 9 }]);
  const paused = advance(p.st, { item: 'i1', resolve: 'retry', rerun: true }, 9);
  assert.ok(!paused.ok && /resume it first, then rerun the done item i1/.test(paused.error));
});

test('an old log with a resolve of a skipped item (no rerun flag) replays with the ref unchanged', () => {
  const s = parse(spec());
  const st = reduce([
    { type: 'pipeline_started', pid: 't', name: 't', spec: s, at: 1 },
    { type: 'pipeline_item_added', pid: 't', item: { id: 'i1', title: 'One' }, branch: 'hatari/one', agent: 'ag-1', at: 2 },
    { type: 'pipeline_moved', pid: 't', item: 'i1', from: 'a', to: 'b', verdict: 'verified', attempt: 1, agent: 'ag-2', ref: 'OLD', at: 3 },
    { type: 'pipeline_moved', pid: 't', item: 'i1', from: 'b', to: 'skip', verdict: 'resolve', attempt: 0, resolve: true, at: 4 },
    { type: 'pipeline_moved', pid: 't', item: 'i1', from: 'b', to: 'a', verdict: 'resolve', attempt: 1, agent: 'ag-3', resolve: true, at: 5 },
  ]);
  assert.deepEqual([st.items.i1.state, st.items.i1.ref, st.items.i1.prevRefs, st.items.i1.rerunCount], ['in_flight', 'OLD', undefined, undefined]);
});

test('queueRerun: a skipped item with a known step queues, and the pipeline does not end while it waits', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 1'));
  p.move({ item: 'i1', verdict: 'failed' }); p.move({ item: 'i1', resolve: 'skip' }); // i2 takes the one slot
  assert.ok(!queueRerun(p.st, 'i2', 'retry', 9).ok); // not skipped
  assert.ok(!queueRerun(p.st, 'i1', 'step:zzz', 9).ok);
  const q = queueRerun(p.st, 'i1', 'step:b', 9);
  assert.ok(q.ok);
  p.emit(q.events);
  assert.deepEqual(p.st.reruns, [{ item: 'i1', resolve: 'step:b' }]);
  assert.deepEqual([p.st.counts.skipped, p.st.counts.inFlight], [1, 1]); // the pool is not touched
  p.move({ item: 'i2', verdict: 'verified' }); p.move({ item: 'i2', verdict: 'verified' });
  assert.equal(p.st.status, 'running'); // i2 done, but the rerun still waits
  p.move({ item: 'i1', resolve: 'step:b' });
  assert.deepEqual([p.st.reruns, p.st.items.i1.state, p.st.counts.inFlight], [[], 'in_flight', 1]);
});

test('launchPlan lists a waiting rerun of a done item first, as the real resume starts it', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: all}\npool: 1'));
  p.move({ item: 'i1', verdict: 'verified' }); p.move({ item: 'i1', verdict: 'verified' }); // i1 done, i2 takes the slot
  const q = queueRerun(p.st, 'i1', 'step:b', 9); assert.ok(q.ok); p.emit(q.events);
  p.move({ item: 'i2', verdict: 'verified' }); p.move({ item: 'i2', verdict: 'verified' }); // i3 takes the slot
  p.move({ item: 'i3', verdict: 'failed' }); p.move({ item: 'i3', resolve: 'skip' }); // the slot frees; the rerun waits
  assert.deepEqual(p.st.reruns.map((r) => r.item), ['i1']);
  assert.deepEqual(launchPlan(p.st).map((l) => [l.kind, l.item]), [['rerun', 'i1']]);
});

test('two items that report a placeholder ref (none, n/a) do not collide', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 2'));
  for (const item of ['i1', 'i2']) { const r = advance(p.st, { item, verdict: 'verified', ref: 'none' }, 5000); assert.ok(r.ok, JSON.stringify(r)); p.emit(r.events); }
  const real = advance(p.st, { item: 'i1', verdict: 'verified', ref: 'R9' }, 5001); assert.ok(real.ok); p.emit(real.events);
  const clash = advance(p.st, { item: 'i2', verdict: 'verified', ref: 'R9' }, 5002);
  assert.ok(!clash.ok && /belongs to item i1/.test(clash.error), 'a real ref still collides');
});

test('a finished pipeline refuses to rerun a skipped item', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1'));
  p.move({ item: 'i1', verdict: 'failed' });
  p.move({ item: 'i1', resolve: 'skip' });
  assert.equal(p.st.status, 'done');
  const r = advance(p.st, { item: 'i1', resolve: 'retry' }, 9);
  assert.ok(!r.ok && /is done: a skipped item can be rerun only while the pipeline runs/.test(r.error));
});

const sigSpec = (extra = '') => spec(`source: {kind: counter}\ngoal: {done: 50}\npool: 5\n${extra}`.trimEnd());

test('same_failure: the same signature on 3 items pauses the source once; items in flight go on', () => {
  const p = drive(sigSpec());
  assert.equal(p.st.counts.inFlight, 5);
  const r1 = p.move({ item: 't-1', verdict: 'failed', signature: 'oom' });
  const r2 = p.move({ item: 't-2', verdict: 'failed', signature: 'oom' });
  assert.ok(r1.ok && r2.ok && r1.escalations.length === 1 && r2.escalations.length === 1); // only the item escalations
  assert.equal(p.st.status, 'running');
  p.move({ item: 't-3', verdict: 'failed', signature: 'other' });
  const r3 = p.move({ item: 't-4', verdict: 'failed', signature: 'oom' });
  assert.ok(r3.ok && r3.escalations.some((e) => /Paused after 3 items failed the same way: oom/.test(e)));
  assert.equal(p.st.status, 'paused');
  assert.match(renderStatus(p.st), /\[Paused after 3 items failed the same way/);
  const n = p.st.counts.n;
  p.fill();
  assert.equal(p.st.counts.n, n, 'no new items while paused');
  assert.ok(p.move({ item: 't-5', verdict: 'verified' }).ok, 'items in flight go on');
  const again = p.move({ item: 't-6', resolve: 'retry' }); // not escalated: refused
  assert.equal(again.ok, false);
});

test('same_failure: one item repeating a signature does not count, and the pause fires once', () => {
  const p = drive(sigSpec('escalate: {same_failure: 2, open_escalations: 1}'));
  p.move({ item: 't-1', verdict: 'partial', signature: 'x' }); // escalates; one open escalation: no refill, a slot stays free
  const back = p.move({ item: 't-1', resolve: 'retry', signature: 'x' });
  assert.ok(back.ok, 'the resolve went through');
  assert.equal(back.ok && (back.events[0] as { signature?: string }).signature, 'x', 'a resolve keeps the signature it was given');
  assert.deepEqual(p.st.signatures.x, ['t-1']);
  assert.ok(p.move({ item: 't-1', verdict: 'failed', signature: 'x' }).ok); // the same item, the same signature again
  assert.deepEqual(p.st.signatures.x, ['t-1']);
  assert.equal(p.st.status, 'running');
  p.move({ item: 't-2', verdict: 'failed', signature: 'x' });
  assert.equal(p.st.status, 'paused');
  const r = p.move({ item: 't-3', verdict: 'failed', signature: 'x' });
  assert.ok(r.ok && r.events.every((e) => e.type !== 'pipeline_stopped'));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 5 }]);
  assert.equal(p.st.status, 'running');
});

test('open_escalations: no new items while the cap of open escalations is reached', () => {
  const p = drive(sigSpec('escalate: {open_escalations: 2}').replace('pool: 5', 'pool: 3'));
  p.move({ item: 't-1', verdict: 'failed' });
  assert.deepEqual([p.st.counts.escalated, p.st.counts.inFlight, p.st.counts.n], [1, 2, 3], 'one escalation: it holds its slot');
  p.move({ item: 't-2', verdict: 'failed' });
  assert.deepEqual([p.st.counts.escalated, p.st.counts.inFlight, p.st.counts.n], [2, 1, 3], 'cap reached: no refill');
  p.move({ item: 't-3', verdict: 'verified' }); p.move({ item: 't-3', verdict: 'verified' }); // t-3 done, a slot frees
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.n], [0, 3]);
  p.move({ item: 't-1', resolve: 'retry' });
  assert.deepEqual([p.st.counts.escalated, p.st.counts.inFlight, p.st.counts.n], [1, 2, 4], 'resolved: new items again');
});

test('budget: notice at 80%, pause and escalate at 100%, nothing without a limit', () => {
  const p = drive(sigSpec('budget_usd: 10'));
  const r1 = p.move({ item: 't-1', verdict: 'verified', costUsd: 7 });
  assert.ok(r1.ok && r1.notices.length === 0);
  const r2 = p.move({ item: 't-2', verdict: 'verified', costUsd: 1.5 }); // 8.5 >= 8
  assert.ok(r2.ok && r2.notices.length === 1 && /80%/.test(r2.notices[0]) && p.st.status === 'running');
  const r3 = p.move({ item: 't-3', verdict: 'verified', costUsd: 0.2 });
  assert.ok(r3.ok && r3.notices.length === 0, 'the notice comes once');
  const r4 = p.move({ item: 't-4', verdict: 'verified', costUsd: 2 });
  assert.ok(r4.ok && /^ESCALATE: budget/.test(r4.escalations[0]));
  assert.equal(p.st.status, 'paused');
  assert.match(p.st.pauseNote ?? '', /^Paused at budget \$10 \(spent/);
  const free = drive(sigSpec());
  const f = free.move({ item: 't-1', verdict: 'verified', costUsd: 1000 });
  assert.ok(f.ok && f.notices.length === 0 && f.escalations.length === 0 && free.st.status === 'running');
  assert.match(renderStatus(free.st), /· \$1000$/m);
});

test('budget pause: an item in flight gets no new step agent until resume', () => {
  const p = drive(sigSpec('budget_usd: 10'));
  p.move({ item: 't-1', verdict: 'verified' }); // t-1 now at step b
  p.move({ item: 't-2', verdict: 'verified', costUsd: 11 });
  assert.equal(p.st.status, 'paused');
  assert.match(p.st.pauseNote ?? '', /^Paused at budget /);
  const spawned = p.st.spawned;
  const r = p.move({ item: 't-3', verdict: 'verified' }); // a -> b would start an agent
  assert.ok(r.ok && r.to === 'escalate' && /budget reached/.test(r.escalations[0]) && r.events.length === 1);
  assert.equal(p.st.spawned, spawned);
  assert.match(p.st.pauseNote ?? '', /^Paused at budget /, 'the pause note stays');
  assert.ok(p.move({ item: 't-1', verdict: 'verified' }).ok, 'a move that ends the item needs no agent');
  const retry = advance(p.st, { item: 't-3', resolve: 'retry' }, 9);
  assert.ok(!retry.ok && /budget reached/.test(retry.error));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 5 }]);
  const after = p.move({ item: 't-4', verdict: 'verified' });
  assert.ok(after.ok && after.to === 'b', 'resume continues');
});

test('a stop that ends agents adds their known cost to the spend', () => {
  const p = drive(sigSpec('budget_usd: 10'));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', costUsd: 4.5, at: 5 }]);
  assert.equal(p.st.spendUsd, 4.5);
  assert.deepEqual(reduce(p.events), p.st);
});

test('a jump over both thresholds in one move gives the 100% escalation only', () => {
  const p = drive(sigSpec('budget_usd: 10'));
  const r = p.move({ item: 't-1', verdict: 'verified', costUsd: 11 });
  assert.ok(r.ok && r.notices.length === 0 && r.escalations.length === 1);
});

test('budget: unpriced step models cost $0 and never trip the budget', () => {
  // The costOf injection carries the computed cost of 3.7: a priced model from its token prices, the built-in
  // Anthropic login from the SDK's total_cost_usd, an unpriced gateway model $0. The tests above accrue the
  // first two; this one runs a pipeline of unpriced models, which can never cross the limit.
  const p = drive(sigSpec('budget_usd: 10'));
  for (const item of ['t-1', 't-2', 't-3', 't-4', 't-5']) { p.move({ item, verdict: 'verified', costUsd: 0 }); p.move({ item, verdict: 'verified', costUsd: 0 }); }
  assert.equal(p.st.spendUsd, 0);
  assert.equal(p.st.counts.done, 5);
  assert.equal(p.st.status, 'running');
});

test('an escalated retry never pushes done + in progress past the goal: no goal stop with an agent still running', () => {
  const p = drive(sigSpec().replace('done: 50', 'done: 2').replace('pool: 5', 'pool: 2'));
  p.move({ item: 't-1', verdict: 'failed' }); // t-1 escalates and holds its slot: the goal counts it, so t-3 stays out
  p.move({ item: 't-2', verdict: 'verified' }); p.move({ item: 't-2', verdict: 'verified' }); // done 1, nothing in progress
  assert.deepEqual([p.st.counts.done, p.st.counts.inFlight, p.st.counts.escalated], [1, 0, 1]);
  const r = advance(p.st, { item: 't-1', resolve: 'retry' }, 9);
  assert.ok(r.ok, 'the retry reuses the held slot: it pushes nothing past the goal');
  p.move({ item: 't-1', resolve: 'retry' }); // t-1 runs again
  p.move({ item: 't-1', verdict: 'verified' }); p.move({ item: 't-1', verdict: 'verified' }); // t-1 done: the goal is reached with nothing in progress
  assert.deepEqual([p.st.status, p.st.counts.done, p.st.counts.inFlight], ['done', 2, 0]);
});

test('refill never goes above pool and never past goal.done', () => {
  const p = drive(sigSpec().replace('done: 50', 'done: 3').replace('pool: 5', 'pool: 2'));
  const done = (id: string) => { p.move({ item: id, verdict: 'verified' }); p.move({ item: id, verdict: 'verified' }); };
  assert.equal(p.st.counts.inFlight, 2);
  done('t-1');
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.n], [2, 3]);
  done('t-2');
  // done 2 + inFlight 1 = 3 = goal: no fourth item
  assert.deepEqual([p.st.counts.n, p.st.counts.inFlight, p.st.status], [3, 1, 'running']);
  for (let i = 0; i < 20; i++) { assert.ok(p.st.counts.inFlight <= 2); p.fill(); }
  assert.equal(p.st.counts.n, 3);
});

test('a skipped item does not count toward the goal, so the counter creates a replacement', () => {
  const p = drive(sigSpec().replace('done: 50', 'done: 2').replace('pool: 5', 'pool: 1'));
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 't-1', from: 'a', to: 'skip', verdict: 'failed', attempt: 1, at: 9 }]);
  p.fill();
  assert.deepEqual([p.st.counts.skipped, p.st.counts.n, p.st.counts.inFlight], [1, 2, 1]);
});

test('goal done: N is reached: status done, reason goal', () => {
  const p = drive(sigSpec().replace('done: 50', 'done: 2').replace('pool: 5', 'pool: 2'));
  p.move({ item: 't-1', verdict: 'verified' }); // a -> b
  p.move({ item: 't-1', verdict: 'verified' }); // b -> done
  p.move({ item: 't-2', verdict: 'verified' }); p.move({ item: 't-2', verdict: 'verified' });
  assert.deepEqual([p.st.status, p.st.counts.done], ['done', 2]);
  assert.equal((p.events.at(-1) as { reason: string }).reason, 'goal');
  assert.ok(!advance(p.st, { item: 't-3', verdict: 'verified' }, 99).ok, 'no move after the end');
  assert.deepEqual(refill(p.st, 100).events, []);
});

test('goal done: all ends when the source is exhausted and the pool is empty', () => {
  const p = drive(spec());
  for (const id of ['i1', 'i2', 'i3']) { assert.equal(p.st.status, 'running'); p.move({ item: id, verdict: 'verified' }); p.move({ item: id, verdict: 'verified' }); }
  assert.deepEqual([p.st.status, p.st.counts.done, p.st.counts.n, p.st.sourceExhausted], ['done', 3, 3, true]);
});

test('goal done: all waits for an open escalation instead of ending; ends after it resolves', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1'));
  p.move({ item: 'i1', verdict: 'failed' });
  assert.deepEqual([p.st.status, p.st.counts.escalated], ['running', 1]);
  p.move({ item: 'i1', resolve: 'skip' });
  assert.equal(p.st.status, 'done');
});

test('a numeric goal the source cannot reach ends as exhausted', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: 5}\npool: 1'));
  p.move({ item: 'i1', verdict: 'verified' }); p.move({ item: 'i1', verdict: 'verified' });
  assert.equal((p.events.at(-1) as { reason: string }).reason, 'exhausted');
});

test('names that exist on every object (constructor, toString, __proto__) are plain ids, steps and signatures', () => {
  const list = `source: {kind: list, items: [{id: constructor, title: A}, {id: toString, title: B}, {id: __proto__, title: C}]}\ngoal: {done: all}\npool: 3`;
  const p = drive(spec(list));
  assert.deepEqual(Object.keys(p.st.items), ['constructor', 'toString', '__proto__']);
  assert.equal(p.st.counts.inFlight, 3);
  assert.ok(p.move({ item: 'constructor', verdict: 'failed', signature: 'constructor' }).ok); // escalates, signature is a key like any
  assert.ok(p.move({ item: '__proto__', verdict: 'failed', signature: '__proto__' }).ok);
  assert.deepEqual(p.st.signatures.constructor, ['constructor']);
  for (const t of ['constructor', 'toString', 'valueOf', '__proto__']) {
    const r = advance(p.st, { item: 'constructor', resolve: `step:${t}` }, 9);
    assert.ok(!r.ok && /unknown step/.test(r.error), t);
  }
  assert.ok(!addItem(p.st, { id: 'toString', title: 'again' }, 5).ok);
  assert.deepEqual(reduce(p.events), p.st);
});

test('a duplicate item id is refused', () => {
  const p = drive(spec().replace('pool: 2', 'pool: 3'));
  const dup = addItem(p.st, { id: 'i1', title: 'again' }, 5);
  assert.ok(!dup.ok && /already exists/.test(dup.error));
  assert.ok(!addItem(p.st, { id: '', title: 'x' }, 5).ok);
  assert.ok(!addItem(p.st, { id: 'x', title: 'x' }, 5).ok, 'pool 3 is full with i1 to i3');
  p.move({ item: 'i1', verdict: 'failed' }); // i1 escalates and holds its slot
  p.move({ item: 'i1', resolve: 'skip' }); // skip releases it again
  const fresh = addItem(p.st, { id: 'new', title: 'New thing' }, 5);
  assert.ok(fresh.ok);
  // a replayed duplicate event changes nothing
  const before = JSON.stringify(p.st);
  apply(p.st, { type: 'pipeline_item_added', pid: 't', item: { id: 'i1', title: 'x' }, branch: 'x', at: 1 });
  assert.equal(JSON.stringify(p.st), before);
});

test('addItem checks pipeline status, pool and goal like refill does', () => {
  const a = parse(`pipeline: t\nversion: 2\nsource: {kind: agent, prompt: p}\ngoal: {done: 2}\npool: 3\nstart: a\nsteps: {a: {prompt: x}}\n`);
  const p = drive('', { spec: a });
  assert.ok(addItem(p.st, { id: 'x1', title: 'x' }, 1).ok);
  p.emit([{ type: 'pipeline_item_added', pid: 't', item: { id: 'x1', title: 'x' }, branch: 'b1', at: 1 }, { type: 'pipeline_item_added', pid: 't', item: { id: 'x2', title: 'x' }, branch: 'b2', at: 2 }]);
  const goal = addItem(p.st, { id: 'x3', title: 'x' }, 3);
  assert.ok(!goal.ok && /goal of 2 is covered/.test(goal.error), 'two in progress cover the goal of 2');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 4 }]);
  const paused = addItem(p.st, { id: 'x4', title: 'x' }, 5);
  assert.ok(!paused.ok && /is paused/.test(paused.error));
  const full = drive(spec());
  const r = addItem(full.st, { id: 'x5', title: 'x' }, 5);
  assert.ok(!r.ok && /pool is full \(2 of 2\)/.test(r.error));
});

test('validation: duplicate ids in a list, on_exhausted done, odd paths and base', () => {
  const items = (...ids: string[]) => `source: {kind: list, items: [${ids.map((i) => `{id: ${i}, title: T}`).join(', ')}]}\ngoal: {done: all}\npool: 1`;
  assert.match(errs(spec(items('a', 'b', 'a'))), /source\.items\.2\.id: duplicate id "a"/);
  assert.match(errs(spec(undefined, STEPS.replace('on: {verified: done}', 'on: {verified: done}\n    on_exhausted: done'))), /steps\.b\.on_exhausted: done is not allowed/);
  for (const ok of ['skip', 'escalate', 'a']) assert.ok(parse(spec(undefined, STEPS.replace('on: {verified: done}', `on: {verified: done}\n    on_exhausted: ${ok}`))));
  const top = (line: string) => spec().replace('version: 2', `version: 2\n${line}`);
  for (const bad of ['reports_dir: relative/dir', 'reports_dir: "/tmp/a b"', 'reports_dir: "/tmp/$(x)"', 'reports_dir: /tmp/../etc']) assert.match(errs(top(bad)), /reports_dir/, bad);
  assert.equal(parse(top('reports_dir: /home/u/notes/reports_1.x-y')).reports_dir, '/home/u/notes/reports_1.x-y');
  for (const bad of ['base: -rf', 'base: "a b"', 'base: "a;b"', 'base: a..b', 'base: main.lock', 'base: ".hidden"']) assert.match(errs(top(bad)), /base/, bad);
  assert.equal(parse(top('base: release/1.2')).base, 'release/1.2');
  assert.match(errs(spec('source: {kind: list, file: rel.jsonl}\ngoal: {done: all}\npool: 1')), /source\.file: "rel\.jsonl" must be an absolute path/);
  assert.match(errs(spec('source: {kind: list, file: "/tmp/x;y"}\ngoal: {done: all}\npool: 1')), /source\.file/);
});

test('titles with no ASCII letters do not all share one branch; the id or a counter tells them apart', () => {
  const p = drive(spec('source: {kind: list, items: [{id: ticket-7, title: "修正"}, {id: "チケット", title: "バグ"}, {id: "😀", title: "😀"}, {id: "x", title: "---"}]}\ngoal: {done: all}\npool: 4'));
  assert.deepEqual(Object.values(p.st.items).map((i) => i.branch), ['hatari/ticket-7', 'hatari/item', 'hatari/item-2', 'hatari/x']);
  assert.equal(itemSlug({ id: 'a', title: 'Fix the Login!' }), 'fix-the-login');
});

test('branch comes from the template and slug of the title; a clash adds -2', () => {
  const p = drive(spec('source: {kind: list, items: [{id: a, title: Fix the Login!}, {id: b, title: fix the login}]}\ngoal: {done: all}\npool: 2'));
  assert.equal(p.st.items.a.branch, 'hatari/fix-the-login');
  assert.equal(p.st.items.b.branch, 'hatari/fix-the-login-2');
  assert.ok(!Object.values(p.st.items).some((i) => i.branch.startsWith('jarvis/')));
});

test('an agent source asks for intake while there is room, and adds nothing itself', () => {
  const p = drive(tpl('tickets.yaml'));
  assert.equal(p.st.counts.n, 0);
  const r = refill(p.st, 5);
  assert.deepEqual([r.intake, r.events.length], [true, 0]);
  assert.ok(addItem(p.st, { id: 'P-1', title: 'one' }, 6).ok);
});

test('an unknown pipeline event type leaves the state unchanged: never read as a stop', () => {
  const p = drive(spec());
  const before = structuredClone(p.st);
  const st = apply(p.st, { type: 'pipeline_from_the_future', pid: 't', costUsd: 5, at: 9 } as unknown as PipelineEvent);
  assert.equal(st.status, 'running');
  assert.deepEqual(st, before);
});

test('reduce(emitted events) equals the live state', () => {
  const p = drive(spec());
  p.move({ item: 'i1', verdict: 'verified', report: '/r/i1.md', costUsd: 0.5 });
  p.move({ item: 'i2', verdict: 'failed', signature: 's' });
  p.move({ item: 'i1', verdict: 'verified' });
  p.move({ item: 'i2', resolve: 'retry' });
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 1 }, { type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 2 }]);
  p.move({ item: 'i3', verdict: 'verified' });
  assert.deepEqual(reduce(p.events), p.st);
  assert.deepEqual(reduce(JSON.parse(JSON.stringify(p.events))), p.st, 'the same after a JSON round trip (the event log)');
  assert.ok(p.events.length > 8);
});

test('reduce(emitted events) equals the live state across duplicate list entries, a signature pause and a budget pause', () => {
  const s = parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 2\nbudget_usd: 5\nescalate: {same_failure: 2, open_escalations: 3}'));
  const row = (id: string) => ({ id, title: id });
  s.source = { kind: 'list', items: [row('i1'), row('i1'), row('i2'), row('i3'), row('i2'), row('i4')] }; // forged past parse(): refill must skip the repeats
  const p = drive('', { spec: s });
  assert.deepEqual(Object.keys(p.st.items), ['i1', 'i2']);
  p.move({ item: 'i1', verdict: 'failed', signature: 'boom' });
  const second = p.move({ item: 'i2', verdict: 'failed', signature: 'boom' }); // the second item with it: advance computes the pause from its next state
  assert.ok(second.ok && second.events.some((e) => e.type === 'pipeline_stopped' && /Paused after 2 items failed the same way/.test(e.note ?? '')));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 1 }]);
  p.move({ item: 'i1', resolve: 'skip' }); // releases its held slot: i3 starts
  assert.deepEqual(Object.keys(p.st.items), ['i1', 'i2', 'i3']);
  const spend = p.move({ item: 'i3', verdict: 'verified', costUsd: 6 }); // crosses the budget
  assert.ok(spend.ok && spend.events.some((e) => e.type === 'pipeline_stopped' && e.reason === 'budget'));
  assert.equal(p.st.status, 'paused');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 2 }]);
  p.move({ item: 'i3', verdict: 'verified' });
  assert.deepEqual(Object.keys(p.st.items), ['i1', 'i2', 'i3', 'i4'], 'the repeats were skipped, the last entry added');
  p.move({ item: 'i2', resolve: 'step:b' });
  p.move({ item: 'i2', verdict: 'verified' });
  p.move({ item: 'i4', verdict: 'verified' }); p.move({ item: 'i4', verdict: 'verified' });
  assert.equal(p.st.status, 'done');
  assert.deepEqual(reduce(p.events), p.st);
  assert.deepEqual(reduce(JSON.parse(JSON.stringify(p.events))), p.st);
});

test('renderStatus golden text: progress line and rows', () => {
  const p = drive(spec('source: {kind: list, items: [{id: P-1, title: One, link: "https://x.test/1"}, {id: P-2, title: Two}, {id: P-3, title: Three}, {id: P-4, title: Four}]}\ngoal: {done: all}\npool: 3\nbudget_usd: 80'));
  p.move({ item: 'P-1', verdict: 'verified', report: '/r/p1-plan.md', costUsd: 12.4 });
  p.move({ item: 'P-1', verdict: 'verified' }); // P-1 done
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'P-2', from: 'a', to: 'a', verdict: 'partial', attempt: 2, at: 1 }]);
  p.move({ item: 'P-3', verdict: 'failed' }); // escalated
  assert.equal(renderStatus(p.st), [
    't: done 1 of all, in progress 2, retrying 1, escalated 1, pool 3 · $12 of $80',
    '| item | step | attempt | state | link |',
    '|---|---|---|---|---|',
    '| P-2 | a | 2/2 | retrying |  |',
    '| P-3 | a | 1/2 | escalated |  |',
    '| P-4 | a | 1/2 | running |  |',
    '| P-1 | done | 1 | done | `/r/p1-plan.md` |',
  ].join('\n'));
});

test('launchPlan: a serial start step queues items and dispatches the head; the status names it and lists the line', () => {
  const p = drive(spec(undefined, STEPS.replace('prompt: do a', 'agent: {name: wa, role: coder, serial: true}\n    prompt: do a')));
  assert.deepEqual(launchPlan(p.st), [{ kind: 'dispatch', item: 'i1', step: 'a', agent: true }]);
  assert.match(renderStatus(p.st), /waiting, in start order:\n1\. in line for step a: i1\n2\. in line for step a: i2\n3\. source: i3\nnext to start now: i1 \(step a\); 1 new agent$/);
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 9 }]);
  assert.deepEqual(launchPlan(p.st), []);
});

test('renderStatus caps rows and shows the item link when there is no report', () => {
  const p = drive(sigSpec().replace('pool: 5', 'pool: 20').replace('done: 50', 'done: 100'));
  for (let i = 1; i <= 7; i++) { p.move({ item: `t-${i}`, verdict: 'verified' }); p.move({ item: `t-${i}`, verdict: 'verified' }); }
  const lines = renderStatus(p.st).split('\n');
  assert.equal(lines.length, 1 + 2 + 25 + 1);
  assert.equal(lines.filter((l) => / \| done \| \d \| done \|/.test(l)).length, 5);
  assert.equal(lines.at(-1), '+ 2 more done');
  assert.match(lines[0], /^t: done 7 of 100, in progress 20, retrying 0, escalated 0, pool 20 · \$0\.00$/);
  const q = drive(spec('source: {kind: list, items: [{id: "a|b", title: T, link: "http://l/x"}]}\ngoal: {done: all}\npool: 1'));
  assert.match(renderStatus(q.st), /\| a\\\|b \| a \| 1\/2 \| running \| http:\/\/l\/x \|/);
});

test('renderStatus with as many active items as the row cap shows no finished row', () => {
  const p = drive(`pipeline: t\nversion: 2\nsource: {kind: agent, prompt: p}\ngoal: {done: all}\npool: 20\nstart: a\nsteps: {a: {prompt: x}}\n`);
  for (let i = 0; i < 28; i++) p.emit([{ type: 'pipeline_item_added', pid: 't', item: { id: `x${i}`, title: `x${i}` }, branch: `b${i}`, at: i }]);
  for (let i = 0; i < 3; i++) p.emit([{ type: 'pipeline_moved', pid: 't', item: `x${i}`, from: 'a', to: 'done', verdict: 'verified', attempt: 1, at: 50 + i }]);
  assert.equal(p.st.counts.inFlight, 25);
  const lines = renderStatus(p.st).split('\n');
  assert.equal(lines.length, 1 + 2 + 25 + 1);
  assert.ok(!lines.some((l) => /\| done \|/.test(l)), 'no finished row');
  assert.equal(lines.at(-1), '+ 3 more done');
});

const PING = (goal: string, pool = 1, source = 'source: {kind: counter}') =>
  `pipeline: t\nversion: 2\n${source}\ngoal: {done: ${goal}}\npool: ${pool}\nstart: a\nsteps:\n  a: {prompt: x, on: {verified: b}, max_attempts: 20}\n  b: {prompt: y, on: {verified: a}, max_attempts: 20}\n`;

test('a runaway loop stops at the spawn cap (goal x 8), escalates the item and pauses the pipeline', () => {
  const p = drive(PING('1'));
  const trail: string[] = [];
  for (let i = 0; i < 12 && p.st.items['t-1'].state === 'in_flight'; i++) {
    const r = p.move({ item: 't-1', verdict: 'verified' });
    assert.ok(r.ok); trail.push(r.to);
    if (!r.ok) break;
    if (r.to === 'escalate') assert.match(r.escalations[0], /^ESCALATE: t-1 \w spawn cap reached: 8 step agents started, limit 8/);
  }
  assert.equal(trail.length, 8, 'item added (1 agent) plus 7 moves, the 8th move is refused a new agent');
  assert.equal(trail.at(-1), 'escalate');
  assert.equal(p.st.spawned, 8);
  assert.deepEqual([p.st.status, p.st.counts.escalated], ['paused', 1]);
  assert.match(p.st.pauseNote ?? '', /^Paused at spawn cap reached/);
  assert.match(renderStatus(p.st), /\[Paused at spawn cap reached/);
  const n = p.st.counts.n;
  p.fill();
  assert.equal(p.st.counts.n, n, 'no new items while paused');
  const retry = advance(p.st, { item: 't-1', resolve: 'retry' }, 1);
  assert.ok(!retry.ok && /spawn cap reached/.test(retry.error), 'a retry cannot start another agent past the cap');
  assert.deepEqual(reduce(p.events), p.st);
});

test('the spawn cap for done: all is 20 per listed item; refill never adds an item past it', () => {
  const list = (n: number) => `source: {kind: list, items: [${Array.from({ length: n }, (_, i) => `{id: i${i}, title: T${i}}`).join(', ')}]}`;
  const p = drive(PING('all', 1, list(1)));
  assert.equal(spawnLimit(p.st), 20);
  for (let i = 0; i < 25 && p.st.items.i0.state === 'in_flight'; i++) p.move({ item: 'i0', verdict: 'verified' });
  assert.equal(p.st.spawned, 20);
  assert.equal(p.st.items.i0.state, 'escalated');
  const q = drive(PING('all', 1, list(3)));
  assert.equal(spawnLimit(q.st), 60);
  const agent = parse(`pipeline: t\nversion: 2\nsource: {kind: agent, prompt: p}\ngoal: {done: all}\npool: 1\nstart: a\nsteps: {a: {prompt: x}}\n`);
  assert.equal(spawnLimit({ spec: agent } as PipelineState), 400);
});

test('refill pauses at the spawn cap instead of adding an item', () => {
  const p = drive(PING('1', 5));
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 't-1', from: 'a', to: 'skip', verdict: 'failed', attempt: 1, at: 9 }]);
  p.st.spawned = 8; // forged: the budget of agents is used up
  p.fill();
  assert.equal(p.st.status, 'paused');
  assert.match(p.st.pauseNote ?? '', /spawn cap reached: 8 step agents/);
});

test('the live agent cap (pool x 10) counts step agents, not items, and refuses another one', () => {
  const p = drive(PING('all', 1, 'source: {kind: agent, prompt: p}'));
  const add = (i: number, agent?: string) => p.emit([{ type: 'pipeline_item_added', pid: 't', item: { id: `x${i}`, title: `x${i}` }, branch: `b${i}`, agent, at: i }]);
  for (let i = 0; i < 11; i++) add(i, i === 10 ? undefined : `ag-${i}`); // an intake source can add past the pool: the cap is the backstop
  assert.equal(p.st.counts.inFlight, 11);
  const ok = p.move({ item: 'x1', verdict: 'verified', agent: 'ag-1', nextAgent: 'ag-1b' }); // 10 agents live, this one is replaced: still 10
  assert.ok(ok.ok && ok.to === 'b');
  add(11, 'ag-11'); // an 11th live agent
  const r = p.move({ item: 'x0', verdict: 'verified', agent: 'ag-0' });
  assert.ok(r.ok && r.to === 'escalate' && /live agent cap reached: limit 10/.test(r.escalations[0]));
  assert.equal(p.st.status, 'paused');
});

test('stalled(): items in flight and no done for 6 hours; any done moves the mark; not for an ended pipeline', () => {
  const p = drive(spec());
  const t0 = p.st.progressAt, H = 3600_000;
  assert.equal(stalled(p.st, t0 + 6 * H - 1), false);
  assert.equal(stalled(p.st, t0 + 6 * H), true);
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'i1', from: 'b', to: 'done', verdict: 'verified', attempt: 1, at: t0 + 5 * H }]);
  assert.equal(stalled(p.st, t0 + 6 * H), false);
  assert.equal(stalled(p.st, t0 + 11 * H), true);
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'i2', from: 'a', to: 'skip', verdict: 'failed', attempt: 1, at: t0 + 6 * H }]);
  assert.equal(p.st.progressAt, t0 + 5 * H, 'a skip is not progress');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 1 }]);
  assert.equal(stalled(p.st, t0 + 99 * H), false);
  assert.deepEqual(reduce(p.events), p.st);
});

// A spec with known line numbers: line 1 is `pipeline`, the steps start at line 8.
const LINED = `pipeline: t
version: 2
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 2
start: a
steps:
  a:
    prompt: do a
    on: {verified: b, failed: escalate}
  b:
    prompt: do b
    on: {verified: done}
`;
const at = (text: string, file = '/n/pipelines/t.yaml') => { try { parse(text, file); } catch (e) { return (e as PipelineSpecError).errors; } assert.fail('parse accepted the spec'); };

test('parse positions: a YAML syntax error and every kind of schema error carry <file>:<line>:<col>: of the key', () => {
  const syntax = at(LINED.replace('pool: 2', 'pool: [2'));
  assert.equal(syntax.length, 1);
  assert.match(syntax[0], /^\/n\/pipelines\/t\.yaml:\d+:\d+: /);
  assert.equal(Number(syntax[0].split(':')[1]) >= 5, true, 'the line is where the bracket opens or later, not line 1');
  const dup = at(LINED.replace('pool: 2', 'pool: 2\npool: 3'));
  assert.match(dup[0], /^\/n\/pipelines\/t\.yaml:6:1: /); // duplicate key: the second one
  assert.deepEqual(at(LINED.replace('pool: 2', 'pool: 0')), ['/n/pipelines/t.yaml:5:1: pool: Too small: expected number to be >=1']); // zod issue: the key line
  assert.match(at(LINED.replace('on: {verified: b,', 'on: {verified: nowhere,'))[0], /^\/n\/pipelines\/t\.yaml:10:10: steps\.a\.on\.verified: unknown target "nowhere"$/); // graph check
  assert.match(at(LINED.replace('prompt: do b\n    ', ''))[0], /^\/n\/pipelines\/t\.yaml:11:3: steps\.b\.prompt: an agent step needs a prompt$/); // a missing key points at its parent
  assert.match(at(LINED.replace('prompt: do a', 'prompt: do a\n    colour: red'))[0], /^\/n\/pipelines\/t\.yaml:10:5: steps\.a: Unrecognized key: "colour"$/); // an unknown key: its own line
  assert.match(at(LINED.replace('start: a', 'start: zzz'))[0], /^\/n\/pipelines\/t\.yaml:6:1: start: unknown step "zzz"$/);
  assert.match(at('')[0], /^\/n\/pipelines\/t\.yaml:1:1: \(spec\): /);
  assert.match(at(LINED.replace('pool: 2', 'pool: 0'), '/other.yaml')[0], /^\/other\.yaml:5:1: /);
  assert.match(errs(LINED.replace('pool: 2', 'pool: 0')), /^5:1: pool: /m); // no file: the position alone
});

// ---- agent and counter sources ----
const AGENT = (goal = 'all', pool = 2) => `pipeline: t\nversion: 2\nsource: {kind: agent, prompt: "next, not {{seen}}"}\ngoal: {done: ${goal}}\npool: ${pool}\nstart: a\nsteps: {a: {prompt: x}}\n`;
// An intake agent starts when refill asks for it; the caller records it with a pipeline_source event.
function intakeDrive(goal = 'all', pool = 2) {
  const p = drive(AGENT(goal, pool));
  const ask = (agent: string) => { const r = refill(p.st, 50); p.emit(r.events); if (r.intake) p.emit([{ type: 'pipeline_source', pid: 't', agent, at: 51 }]); return r.intake; };
  const report = (m: Parameters<typeof intake>[1]) => { const r = intake(p.st, m, 60); if (r.ok) p.emit(r.events); return r; };
  return { p, ask, report };
}

test('intake: an item is added, a repeated id is refused and the intake agent stays bound; exhausted ends the source', () => {
  const { p, ask, report } = intakeDrive();
  assert.equal(ask('in-1'), true);
  assert.equal(ask('in-1'), false, 'one intake agent at a time');
  assert.deepEqual([p.st.intake, p.st.spawned], ['in-1', 1]);
  assert.ok(report({ agent: 'in-1', verdict: 'verified', item: { id: 'P-1', title: 'one' } }).ok);
  assert.deepEqual([p.st.intake, Object.keys(p.st.items), p.st.counts.inFlight], [undefined, ['P-1'], 1]);
  assert.equal(ask('in-2'), true);
  const dup = report({ agent: 'in-2', verdict: 'verified', item: { id: 'P-1', title: 'again' } });
  assert.ok(!dup.ok && /item "P-1" already exists.*still waiting: answer verdict partial/.test(dup.error));
  assert.equal(p.st.intake, 'in-2');
  assert.ok(report({ agent: 'in-2', verdict: 'verified', item: { id: 'P-2', title: 'two' } }).ok);
  assert.equal(p.st.counts.inFlight, 2);
  assert.equal(ask('in-3'), false, 'pool is full');
});

test('intake: exhausted is kept by every later event and the pipeline ends only when the items in flight are done', () => {
  const p = drive(AGENT().replace('steps: {a: {prompt: x}}', 'steps: {a: {prompt: x, on: {verified: done}}}'));
  const go = (agent: string, m: Parameters<typeof intake>[1]) => { const r = refill(p.st, 50); p.emit(r.events); assert.ok(r.intake); p.emit([{ type: 'pipeline_source', pid: 't', agent, at: 51 }]); const x = intake(p.st, { agent, ...m }, 60); assert.ok(x.ok, x.ok ? '' : x.error); p.emit(x.events); };
  go('in-1', { verdict: 'verified', item: { id: 'P-1', title: 'one' } });
  go('in-2', { verdict: 'verified', item: { id: 'P-2', title: 'two' } });
  p.emit(refill(p.st, 61).events);
  const r = refill(p.st, 62); // the pool is full: no third fetch
  assert.equal(r.intake, false);
  p.move({ item: 'P-1', verdict: 'verified' }); // a slot frees: the third intake starts
  assert.equal(p.st.intake, undefined);
  p.emit([{ type: 'pipeline_source', pid: 't', agent: 'in-3', at: 70 }]);
  const ex = intake(p.st, { agent: 'in-3', verdict: 'verified', exhausted: true }, 71);
  assert.ok(ex.ok);
  p.emit(ex.events);
  assert.equal(p.st.sourceExhausted, true);
  p.emit(refill(p.st, 72).events);
  assert.equal(p.st.status, 'running', 'P-2 is still in flight');
  // events of every other kind recompute the flags: the exhausted flag of an agent source must survive them
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 73 }, { type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 74 }]);
  assert.equal(p.st.sourceExhausted, true);
  p.move({ item: 'P-2', verdict: 'verified' });
  assert.equal(p.st.status, 'done');
  assert.equal(p.events.filter((e) => e.type === 'pipeline_stopped' && e.reason === 'goal').length, 1);
  assert.deepEqual(reduce(p.events), p.st, 'reduce(events) keeps the source state');
  assert.equal(reduce(p.events).sourceExhausted, true);
});

test('intake: wrong agent, no agent, both or neither of item and exhausted, a verdict other than verified with an item, and a non-agent source are refused', () => {
  const { p, ask } = intakeDrive();
  assert.ok(!intake(p.st, { verdict: 'partial' }, 1).ok, 'no intake agent at work');
  ask('in-1');
  const err = (m: Parameters<typeof intake>[1]) => { const r = intake(p.st, m, 60); assert.ok(!r.ok); return r.ok ? '' : r.error; };
  assert.match(err({ verdict: 'partial' }), /agent is required: the intake agent is in-1/);
  assert.match(err({ agent: 'zz', verdict: 'partial' }), /agent zz is not the intake agent/);
  assert.match(err({ agent: 'in-1' }), /verdict must be one of/);
  assert.match(err({ agent: 'in-1', verdict: 'verified' }), /exactly one of new_item or exhausted/);
  assert.match(err({ agent: 'in-1', verdict: 'verified', exhausted: true, item: { id: 'a', title: 'a' } }), /exactly one of/);
  assert.match(err({ agent: 'in-1', verdict: 'failed', exhausted: true }), /takes no item/);
  assert.match(err({ agent: 'in-1', verdict: 'verified', item: { id: '', title: 'a' } }), /item: id/);
  assert.equal(p.st.intake, 'in-1', 'every refusal leaves the intake agent bound');
  const c = drive(spec('source: {kind: counter}\ngoal: {done: 3}\npool: 2'));
  const r = intake(c.st, { agent: 'x', verdict: 'verified', exhausted: true }, 1);
  assert.ok(!r.ok && /counter source, which has no intake agent/.test(r.error));
});

test('intake: partial asks for another fetch, failed pauses the pipeline, a report while paused drops its item, the cost of the intake agent is counted', () => {
  const { p, ask, report } = intakeDrive();
  ask('in-1');
  const r = intake(p.st, { agent: 'in-1', verdict: 'partial', costUsd: 0.25 }, 60);
  assert.ok(r.ok); p.emit(r.events);
  assert.deepEqual([p.st.intake, p.st.spendUsd, p.st.status], [undefined, 0.25, 'running']);
  assert.equal(ask('in-2'), true, 'the next refill starts another intake agent');
  const f = report({ agent: 'in-2', verdict: 'failed' });
  assert.ok(f.ok && f.escalations[0].startsWith('ESCALATE: the intake agent failed'));
  assert.deepEqual([p.st.status, p.st.intake], ['paused', undefined]);
  assert.equal(ask('in-x'), false, 'no fetch while paused');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 70 }]);
  assert.equal(ask('in-3'), true);
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 71 }]);
  const late = report({ agent: 'in-3', verdict: 'verified', item: { id: 'P-9', title: 'late' } });
  assert.ok(late.ok && /not taken/.test(late.note));
  assert.deepEqual([Object.keys(p.st.items), p.st.intake], [[], undefined], 'the item is fetched again after a resume, not lost to a half state');
});

test('counter source: done 3 with pool 2 creates exactly 3 items, ids <pipeline>-<n>, then ends', () => {
  const p = drive(spec('source: {kind: counter, title: "attempt {{n}}"}\ngoal: {done: 3}\npool: 2'));
  assert.deepEqual(Object.keys(p.st.items), ['t-1', 't-2']);
  assert.equal(p.st.items['t-2'].item.title, 'attempt 2');
  p.move({ item: 't-1', verdict: 'verified' }); p.move({ item: 't-1', verdict: 'verified' });
  assert.deepEqual(Object.keys(p.st.items), ['t-1', 't-2', 't-3'], 'a freed slot refills');
  p.move({ item: 't-2', verdict: 'verified' }); p.move({ item: 't-2', verdict: 'verified' });
  assert.deepEqual(Object.keys(p.st.items), ['t-1', 't-2', 't-3'], 'never past the goal');
  p.move({ item: 't-3', verdict: 'verified' }); p.move({ item: 't-3', verdict: 'verified' });
  assert.deepEqual([p.st.status, p.st.counts.done, Object.keys(p.st.items).length], ['done', 3, 3]);
});

test('status text of an agent source names the fetch and the end of the source', () => {
  const { p, ask, report } = intakeDrive();
  ask('in-1');
  assert.match(renderStatus(p.st).split('\n')[0], /escalated 0, pool 2, fetching the next item · /);
  report({ agent: 'in-1', verdict: 'verified', exhausted: true });
  assert.match(renderStatus(p.st).split('\n')[0], /escalated 0, pool 2, no more items · /);
});

test('externalVerdict: done is verified, failed and stopped are failed, anything else suggests nothing', () => {
  assert.deepEqual(['done', 'failed', 'stopped', 'running', 'queued', 'waiting', 'unknown', ''].map(externalVerdict), ['verified', 'failed', 'failed', undefined, undefined, undefined, undefined, undefined]);
});

test('a watch step starts no agent: it counts no spawn; the move out needs the bound ref; failed loops back until the attempts are used', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1', 'start: a\nsteps:\n  a:\n    prompt: do a\n    max_attempts: 5\n    on: {verified: w}\n  w:\n    kind: watch\n    status_source: ci\n    max_attempts: 2\n    on: {verified: done, failed: a}\n'));
  assert.equal(p.st.spawned, 1);
  assert.equal(p.move({ item: 'i1', verdict: 'verified', ref: 'CI-1' }).ok, true);
  assert.equal(p.st.spawned, 1, 'entering the watch step started no agent');
  assert.deepEqual([p.st.items.i1.step, p.st.items.i1.agent, p.st.items.i1.ref], ['w', undefined, 'CI-1']);
  const bad = (m: Partial<Move>) => { const r = advance(p.st, { item: 'i1', verdict: 'verified', ...m }, 9000); assert.equal(r.ok, false); return (r as { error: string }).error; };
  assert.match(bad({}), /^ref is required: item i1 waits on external id "CI-1" \(step w\)/);
  assert.match(bad({ ref: 'CI-2' }), /^ref "CI-2" is not bound to item i1 \(bound: "CI-1"\)/);
  assert.match(bad({ ref: 'CI-1', verdict: undefined, retry: true }), /not an agent step/);
  assert.equal(p.move({ item: 'i1', verdict: 'failed', ref: 'CI-1' }).ok, true); // failed loops back to a (the next agent starts)
  assert.equal(p.st.items.i1.step, 'a');
  assert.equal(p.st.spawned, 2, 'the agent step a started again');
  p.move({ item: 'i1', verdict: 'verified', agent: undefined, ref: 'CI-3' });
  assert.deepEqual([p.st.items.i1.step, p.st.items.i1.ref], ['w', 'CI-3']);
  assert.equal(p.st.spawned, 2);
  assert.equal(p.move({ item: 'i1', verdict: 'verified', ref: 'CI-3' }).ok, true);
  assert.equal(p.st.status, 'done');
});

test('a watch step ignores the live agent cap and the spawn cap that block an agent step', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: 1}\npool: 1', 'start: a\nsteps:\n  a:\n    prompt: do a\n    max_attempts: 20\n    on: {verified: w}\n  w:\n    kind: watch\n    status_source: ci\n    max_attempts: 20\n    on: {failed: a, verified: done}\n'));
  // goal 1: at most 8 agents in all. Seven loops through a and w use 7 more; the watch steps in between cost none.
  for (let i = 0; i < 7; i++) { p.move({ item: 'i1', verdict: 'verified', ref: `R${i}` }); assert.equal(p.move({ item: 'i1', verdict: 'failed', ref: `R${i}` }).ok, true); }
  assert.equal(p.st.spawned, 8);
  p.move({ item: 'i1', verdict: 'verified', ref: 'R7' }); // into w: no agent, so the cap does not stop it
  assert.equal(p.st.items.i1.step, 'w');
  assert.equal(p.st.items.i1.state, 'in_flight');
  assert.equal(p.move({ item: 'i1', verdict: 'verified', ref: 'R7' }).ok, true);
  assert.equal(p.st.status, 'done');
});

const items = (v: ReturnType<typeof panelViews>[number]) => v.data.items;

test('panelViews golden: the counts, items in flight, retrying, escalated first, done and skipped; a panel for a pipeline without items too', () => {
  const empty = panelViews([drive(spec('source: {kind: agent, prompt: fetch}\ngoal: {done: all}\npool: 2')).st])[0];
  assert.deepEqual([empty.panelId, empty.title, empty.data.items, empty.data.finishedCount, empty.badge], ['pipeline:t', 't', [], 0, undefined]);
  const p = drive(spec('source: {kind: list, items: [{id: P-1, title: One, link: "https://x.test/1"}, {id: P-2, title: Two, link: "javascript:alert(1)"}, {id: P-3, title: Three}, {id: P-4, title: Four}]}\ngoal: {done: 5}\npool: 3\nbudget_usd: 80'));
  p.move({ item: 'P-1', verdict: 'verified', costUsd: 12.4 });
  p.move({ item: 'P-1', verdict: 'verified' }); // P-1 done
  p.emit([{ type: 'pipeline_moved', pid: 't', item: 'P-2', from: 'a', to: 'a', verdict: 'partial', attempt: 2, at: 1 }]);
  p.move({ item: 'P-3', verdict: 'failed' }); // escalated
  p.st.items['P-4'].agent = 'ag-4';
  const [v] = panelViews([p.st]);
  assert.deepEqual(v.data, { pid: 't', status: 'running', pool: 3, poolMax: 50, goal: 5, escalateTo: 'arbiter', done: 1, skipped: 0, queued: 0, queueAll: [], queuedNext: [], total: 4, queueIds: [], flow: [{ name: 'a', at: 3, kind: 'agent', on: [['verified', 'b'], ['failed', 'escalate']], onExhausted: 'escalate', checks: [] }, { name: 'b', at: 0, kind: 'agent', on: [['verified', 'done']], onExhausted: 'escalate', checks: [] }], inFlight: 2, retrying: 1, escalated: 1, items: v.data.items, finished: v.data.finished, finishedCount: 1 });
  assert.deepEqual(v.badge, { text: '\u25d01', level: 'warn' });
  assert.deepEqual(items(v).map((i) => i.id), ['P-3', 'P-2', 'P-4'], 'the escalated one first');
  const by = (id: string) => items(v).find((i) => i.id === id)!;
  assert.deepEqual(by('P-2'), { id: 'P-2', title: 'Two', state: 'running', step: 'a', attempt: 2, max: 2, startedAt: new Date(1).toISOString() }, 'retrying: attempt 2 (only a retry has one), a javascript: link is dropped and so is the ticket; the live duration of a running row without a watched run counts from the step start');
  assert.deepEqual(by('P-3'), { id: 'P-3', title: 'Three', state: 'escalated', step: 'a', reason: 'step a verdict failed: no transition' });
  assert.deepEqual(by('P-4'), { id: 'P-4', title: 'Four', state: 'running', step: 'a', agent: 'ag-4', startedAt: new Date(1005).toISOString() });
  assert.deepEqual(v.data.finished, [{ id: 'P-1', title: 'One', ticket: 'P-1', state: 'done', step: 'done', link: 'https://x.test/1' }]);
  p.move({ item: 'P-3', resolve: 'skip' });
  const [w] = panelViews([p.st]);
  assert.deepEqual([w.data.finished.map((i) => [i.id, i.state, i.step]), w.data.escalated], [[['P-3', 'skipped', 'skipped'], ['P-1', 'done', 'done']], 0]);
  p.st.items['P-4'].agent = undefined;
  assert.equal(JSON.stringify(panelViews([p.st])), JSON.stringify(panelViews([reduce(p.events)])), 'rebuilt from the events alone');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', note: 'budget', at: 9 }]);
  assert.deepEqual([panelViews([p.st])[0].data.status, panelViews([p.st])[0].data.note], ['paused', 'budget']);
});

test('panelViews joins the pipeline\'s own polled rows into the payload: the run of a waiting item and the checks of an item, only with the lookup', () => {
  const text = spec('source: {kind: list, items: [{id: w1, title: One}]}\ngoal: {done: all}\npool: 1\nstart: go', `steps:
  go:
    prompt: do go
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ci
    on: {verified: done}
checks:
  k:
    source: ci
    id: "{{item.id}}"
    columns: [{key: p, label: Pods, field: fields.ready}]
`);
  const p = drive(text);
  const r = p.move({ item: 'w1', verdict: 'verified', ref: 'CI-1' });
  assert.ok(r.ok && r.to === 'wait');
  const bare = items(panelViews([p.st])[0]).find((i) => i.id === 'w1')!;
  assert.deepEqual(bare.run, { source: 'ci', ref: 'CI-1' }, 'no lookup: the run names the source and ref, no row');
  assert.deepEqual(bare.checks, [{ name: 'k', source: 'ci', ref: 'w1' }], 'no lookup: the check names the id, no row');
  const row: PanelRow = { state: 'running', stale: 'source is off', error: 'boom', detail: 'rolling', step: 'wave 2', progress: { done: 2, total: 5 }, costUsd: 0.5, fields: { ready: '2/3' }, startedAt: '2026-12-24T10:00:00Z', link: 'https://x.test/CI-1', srcLabel: 'a run', watchLabel: 'One' };
  const rows: PanelRows = {
    run: (source, id) => (source === 'ci' && id === 'CI-1' ? row : undefined),
    check: (source, id, parent, name) => (source === 'ci' && id === 'w1' && parent === '@pipelines:t/w1' && name === 'k' ? row : undefined),
  };
  const joined = items(panelViews([p.st], () => false, rows)[0]).find((i) => i.id === 'w1')!;
  assert.deepEqual(joined.run, { source: 'ci', ref: 'CI-1', row }, 'the run carries the live row');
  assert.deepEqual(joined.checks, [{ name: 'k', source: 'ci', ref: 'w1', row }], 'the check carries the live row');
  const no = panelViews([p.st], () => false, { run: () => undefined, check: () => undefined });
  const none = items(no[0]).find((i) => i.id === 'w1')!;
  assert.equal(none.run!.row, undefined, 'a lookup with no row yet: no row field value');
  assert.equal(JSON.stringify(none.checks![0]), '{"name":"k","source":"ci","ref":"w1"}', 'and no row key in the payload');
});

test('@add refuses an id that is still an unstarted list item, so a removed one cannot come back from the list', () => {
  const p = drive(spec('source: {kind: list, items: [{id: a1, title: A1}, {id: a2, title: A2}]}\ngoal: {done: all}\npool: 1'));
  const r = queueItem(p.st, { id: 'a2', title: 'Again' }, 5000);
  assert.ok(!r.ok && /item of the list source that has not started/.test(r.error), JSON.stringify(r));
  const ok = queueItem(p.st, { id: 'a3', title: 'New' }, 5000);
  assert.ok(ok.ok, 'an id outside the list is fine');
  p.emit(ok.events);
  assert.deepEqual(panelViews([p.st])[0].data.queueIds, ['a3'], 'the panel carries the queue ids in order');
});

test('@add works while paused: the item waits in the queue and starts on resume; done and stopped still refuse', () => {
  const p = drive(spec('source: {kind: agent, prompt: fetch}\ngoal: {done: all}\npool: 1'));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 400 }]);
  const q = queueItem(p.st, { id: 'x1', title: 'Extra' }, 5000);
  assert.ok(q.ok, JSON.stringify(q)); p.emit(q.events);
  assert.deepEqual(p.st.queue.map((i) => i.id), ['x1']);
  assert.deepEqual(refill(p.st, 5001).events, [], 'a paused pipeline starts nothing');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'resumed', at: 5002 }]);
  p.fill();
  assert.deepEqual([p.st.items.x1?.state, p.st.queue.length, p.st.intake], ['in_flight', 0, undefined], 'started on resume, before the source');
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 5003 }]);
  for (const st of ['done', 'stopped'] as const) {
    const s = structuredClone(p.st); s.status = st;
    const r = queueItem(s, { id: 'x2', title: 'Two' }, 5004);
    assert.ok(!r.ok && new RegExp(`is ${st}: no new item`).test(r.error), JSON.stringify(r));
  }
});

test('addItem whilePaused: starts an item on a paused pipeline when a slot, held slots and the goal allow it', () => {
  const p = drive(spec('source: {kind: agent, prompt: fetch}\ngoal: {done: all}\npool: 1'));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 400 }]);
  const one = addItem(p.st, { id: 'x1', title: 'One' }, 5000, undefined, { whilePaused: true });
  assert.ok(one.ok, JSON.stringify(one)); p.emit(one.events);
  const full = addItem(p.st, { id: 'x2', title: 'Two' }, 5001, undefined, { whilePaused: true });
  assert.ok(!full.ok && /pool is full \(1 of 1 slots taken\)/.test(full.error), JSON.stringify(full));
  const plain = addItem(p.st, { id: 'x2', title: 'Two' }, 5002);
  assert.ok(!plain.ok && /is paused/.test(plain.error), 'without the option a paused pipeline refuses as before');
});

test('resolve done is refused when it would reach the goal while other items are in progress', () => {
  const p = drive(spec('source: {kind: list, items: [{id: a, title: A}, {id: b, title: B}]}\ngoal: {done: 2}\npool: 2'));
  p.move({ item: 'a', verdict: 'failed' }); // a escalated and holds its slot: the goal counts it, so refill starts nothing
  p.move({ item: 'b', verdict: 'verified' }); p.move({ item: 'b', verdict: 'verified' }); // b done
  assert.deepEqual([p.st.counts.done, p.st.counts.inFlight, p.st.items.a.state], [1, 0, 'escalated']);
  const add = addItem(p.st, { id: 'x', title: 'X' }, 9); // an intake fetch can land past the goal: the goal check of a running add counts only done and in progress
  assert.ok(add.ok, JSON.stringify(add));
  p.emit(add.events);
  assert.deepEqual([p.st.counts.done, p.st.counts.inFlight, p.st.items.a.state], [1, 1, 'escalated']);
  const r = p.move({ item: 'a', resolve: 'done', note: 'done by hand' });
  assert.ok(!r.ok && /would reach the goal of 2 .* while x is still in progress/.test(r.error), JSON.stringify(r));
  assert.equal(p.st.status, 'running');
  p.move({ item: 'x', verdict: 'verified' }); p.move({ item: 'x', verdict: 'verified' }); // x done: the goal is reached
  assert.equal(p.st.status, 'done');
  const q = drive(spec('source: {kind: list, items: [{id: a, title: A}]}\ngoal: {done: 1}\npool: 2'));
  q.move({ item: 'a', verdict: 'failed' });
  assert.ok(q.move({ item: 'a', resolve: 'done', note: 'by hand' }).ok, 'nothing else in progress: allowed');
});

test('panelCounts: done, skipped, in progress, needs you and queued items of a list; counter and agent sources have no total', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7];
  const p = drive(spec(`source: {kind: list, items: [${ids.map((n) => `{id: q${n}, title: Q${n}}`).join(', ')}]}\ngoal: {done: all}\npool: 3`));
  p.move({ item: 'q1', verdict: 'verified' }); p.move({ item: 'q1', verdict: 'verified' }); // done
  p.move({ item: 'q2', verdict: 'failed' }); p.move({ item: 'q2', resolve: 'skip' }); // skipped
  p.move({ item: 'q3', verdict: 'failed' }); // needs you
  const [v] = panelViews([p.st]);
  assert.deepEqual(panelCounts(p.st), { done: 1, skipped: 1, queued: 2, queueAll: [{ id: 'q6', title: 'Q6' }, { id: 'q7', title: 'Q7' }], queuedNext: ['q6', 'q7'], total: 7 }); // q1 done, q2 skipped, q3 needs you (holds its slot), q4 q5 refilled, q6 q7 wait
  assert.deepEqual([v.data.done, v.data.skipped, v.data.queued, v.data.total, v.data.inFlight, v.data.escalated, v.data.finishedCount], [1, 1, 2, 7, 2, 1, 2]);
  const c = panelCounts(drive(spec('source: {kind: agent, prompt: fetch}\ngoal: {done: all}\npool: 2')).st);
  assert.deepEqual(c, { done: 0, skipped: 0, queued: 0, queueAll: [], queuedNext: [] });
  assert.deepEqual(panelCounts(drive(spec('source: {kind: counter}\ngoal: {done: 3}\npool: 2')).st), { done: 0, skipped: 0, queued: 0, queueAll: [], queuedNext: [] }, 'counter');
});

test('panelCounts: an @add item waiting in the queue counts once, also after it starts, and not after resolve skip', () => {
  const p = drive(spec('source: {kind: list, items: [{id: a1, title: A1}, {id: a2, title: A2}]}\ngoal: {done: all}\npool: 1'));
  assert.deepEqual(panelCounts(p.st), { done: 0, skipped: 0, queued: 1, queueAll: [{ id: 'a2', title: 'A2' }], queuedNext: ['a2'], total: 2 });
  const add = queueItem(p.st, { id: 'x1', title: 'Extra' }, 5000);
  assert.ok(add.ok, JSON.stringify(add)); p.emit(add.events); p.fill();
  assert.deepEqual(panelCounts(p.st), { done: 0, skipped: 0, queued: 2, queueAll: [{ id: 'x1', title: 'Extra' }, { id: 'a2', title: 'A2' }], queuedNext: ['x1', 'a2'], total: 3 }, 'pool full: x1 waits in the queue');
  const un = unqueue(p.st, 'x1', 5001); assert.ok(un?.ok); p.emit(un.events);
  assert.deepEqual(panelCounts(p.st), { done: 0, skipped: 0, queued: 1, queueAll: [{ id: 'a2', title: 'A2' }], queuedNext: ['a2'], total: 2 }, 'removed');
  const a2 = queueItem(p.st, { id: 'x2', title: 'Extra' }, 5002); assert.ok(a2.ok); p.emit(a2.events); p.fill();
  p.move({ item: 'a1', verdict: 'verified' }); p.move({ item: 'a1', verdict: 'verified' }); // a1 done: x2 (the queue goes first) takes the slot
  assert.ok(p.st.items.x2 && !p.st.queue.length);
  assert.deepEqual(panelCounts(p.st), { done: 1, skipped: 0, queued: 1, queueAll: [{ id: 'a2', title: 'A2' }], queuedNext: ['a2'], total: 3 }, 'x2 started: counted once, as an item');
  const c = drive(spec('source: {kind: counter}\ngoal: {done: 5}\npool: 1')); const ca = queueItem(c.st, { id: 'x1', title: 'E' }, 5000); assert.ok(ca.ok); c.emit(ca.events);
  assert.deepEqual(panelCounts(c.st), { done: 0, skipped: 0, queued: 1, queueAll: [{ id: 'x1', title: 'E' }], queuedNext: ['x1'], total: 2 }, 'counter source: the queue shows');
});

test('panelCounts: the goal caps the queue and the list together', () => {
  const p = drive(spec('source: {kind: list, items: [{id: l1, title: L1}, {id: l2, title: L2}, {id: l3, title: L3}, {id: l4, title: L4}, {id: l5, title: L5}, {id: l6, title: L6}]}\ngoal: {done: 5}\npool: 3'));
  for (const n of ['l1', 'l2']) { p.move({ item: n, verdict: 'verified' }); p.move({ item: n, verdict: 'verified' }); } // 2 done, 3 in progress
  const q = queueItem(p.st, { id: 'x1', title: 'Extra' }, 5000); assert.ok(q.ok); p.emit(q.events);
  assert.equal(p.st.counts.done + p.st.counts.inFlight, 5);
  assert.equal(panelCounts(p.st).queued, 0, 'the goal is covered: nothing can start');
  assert.equal(panelCounts(p.st).total, 7);
});

test('panelCounts: no queued items once the pipeline ended; a numeric goal caps the queue', () => {
  const list = (n: number) => `{kind: list, items: [${Array.from({ length: n }, (_, i) => `{id: r${i + 1}, title: R${i + 1}}`).join(', ')}]}`;
  const stopped = drive(spec(`source: ${list(10)}\ngoal: {done: all}\npool: 2`));
  stopped.move({ item: 'r1', verdict: 'verified' }); stopped.move({ item: 'r1', verdict: 'verified' });
  assert.deepEqual(panelCounts(stopped.st).queuedNext, ['r4', 'r5', 'r6'], 'running: 10 - 3 added');
  assert.deepEqual(panelCounts(stopped.st).queueAll, ['r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10'].map((id, i) => ({ id, title: `R${i + 4}` })), 'the whole waiting list, not only the preview');
  assert.equal(panelCounts(stopped.st).queued, 7);
  stopped.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 9 }]);
  assert.deepEqual(panelCounts(stopped.st), { done: 1, skipped: 0, queued: 0, queueAll: [], queuedNext: [], total: 10 }, 'stopped after 1 of 10');
  const reached = drive(spec(`source: ${list(10)}\ngoal: {done: 1}\npool: 1`));
  reached.move({ item: 'r1', verdict: 'verified' }); reached.move({ item: 'r1', verdict: 'verified' });
  assert.deepEqual([reached.st.status, panelCounts(reached.st).queued], ['done', 0], 'goal reached');
  const capped = drive(spec(`source: ${list(100)}\ngoal: {done: 5}\npool: 2`));
  assert.deepEqual(panelCounts(capped.st), { done: 0, skipped: 0, queued: 3, queueAll: [{ id: 'r3', title: 'R3' }, { id: 'r4', title: 'R4' }, { id: 'r5', title: 'R5' }], queuedNext: ['r3', 'r4', 'r5'], total: 100 }, 'goal 5 of 100: 2 running, 3 can still start');
});

test('panelViews keeps the items in flight and the full finished list of a long pipeline', () => {
  const p = drive(sigSpec().replace('pool: 5', 'pool: 20').replace('done: 50', 'done: 100'));
  for (let i = 1; i <= 15; i++) { p.move({ item: `t-${i}`, verdict: 'verified' }); p.move({ item: `t-${i}`, verdict: 'verified' }); }
  const [v] = panelViews([p.st]);
  assert.deepEqual([v.data.finished.length, v.data.finishedCount, items(v).length, v.data.done], [15, 15, 20, 15]);
  assert.equal(v.data.finished[0].id, 't-15', 'the newest finished first');
});

test('panelViews: items of a stopped or done pipeline show as stopped with no agent, no escalation and nothing running', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}]}\ngoal: {done: all}\npool: 3'));
  p.move({ item: 'i3', verdict: 'failed' }); // escalated
  p.st.items.i1.agent = 'ag-1';
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 9 }]);
  const [v] = panelViews([p.st]);
  assert.deepEqual(items(v).map((i) => [i.id, i.state]), [['i1', 'stopped'], ['i2', 'stopped'], ['i3', 'stopped']]);
  assert.deepEqual(items(v).filter((i) => i.agent || i.reason || i.run), []);
  assert.deepEqual([v.data.status, v.data.inFlight, v.data.escalated, v.badge], ['stopped', 0, 0, undefined]);
});

test('panelViews: only the last 5 ended pipelines keep a panel, running ones always', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1'));
  const mk = (pid: string, status: 'running' | 'stopped') => ({ ...structuredClone(p.st), pid, status });
  const all = [mk('p1', 'stopped'), mk('p2', 'running'), ...['p3', 'p4', 'p5', 'p6', 'p7', 'p8'].map((x) => mk(x, 'stopped'))];
  assert.deepEqual(panelViews(all).map((v) => v.data.pid), ['p2', 'p4', 'p5', 'p6', 'p7', 'p8']);
});

test('panelViews: an item whose agent a restart cut off says so', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 2'));
  p.st.items.i1.agent = 'ag-1'; p.st.items.i2.agent = 'ag-2';
  const cut = (id: string) => items(panelViews([p.st], (a) => a === 'ag-1')[0]).find((i) => i.id === id)!.cut;
  assert.deepEqual([cut('i1'), cut('i2')], [true, undefined]);
  assert.equal(items(panelViews([p.st])[0]).some((i) => i.cut), false);
});

test('panelViews: an item at a watch step says what it waits on and which run', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1', 'start: a\nsteps:\n  a:\n    prompt: do a\n    on: {verified: w}\n  w:\n    kind: watch\n    status_source: zenml-runs\n    max_attempts: 3\n    on: {verified: done}\n'));
  p.move({ item: 'i1', verdict: 'verified', ref: 'R1' });
  const [i] = items(panelViews([p.st])[0]);
  assert.deepEqual([i.step, i.attempt, i.max, i.run], ['Waiting on zenml-runs', undefined, undefined, { source: 'zenml-runs', ref: 'R1' }]);
});

test('panelViews: the title is never read for a ticket, it always shows raw; the link rule alone can set the ticket', () => {
  const p = drive(spec('source: {kind: list, items: [{id: IDEA-1, title: "IDEA-1 Spring 7: fix"}, {id: IDEA-2, title: "IDEA-2: colon", link: "https://x.test/2"}, {id: IDEA-4, title: "IDEA-4"}, {id: IDEA-5, title: "Luna IDEA-5 trial 2 EU"}, {id: IDEA-7, title: "no such word"}]}\ngoal: {done: all}\npool: 5'));
  const by = (id: string) => items(panelViews([p.st])[0]).find((i) => i.id === id)!;
  assert.deepEqual([by('IDEA-1').title, by('IDEA-1').ticket], ['IDEA-1 Spring 7: fix', undefined]); // a title that leads with the id: no ticket, the title raw
  assert.deepEqual([by('IDEA-2').title, by('IDEA-2').ticket], ['IDEA-2: colon', 'IDEA-2']); // the http link carries the id, the title stays whole
  assert.deepEqual([by('IDEA-4').title, by('IDEA-4').ticket], ['IDEA-4', undefined]); // the title is the id alone: still no ticket
  assert.deepEqual([by('IDEA-5').title, by('IDEA-5').ticket], ['Luna IDEA-5 trial 2 EU', undefined]); // mid-title id: no ticket
  assert.deepEqual([by('IDEA-7').title, by('IDEA-7').ticket], ['no such word', undefined]); // no link: no ticket
});

// ---- Agent reuse (reducer) ----
const REUSE_SPEC = (reuse: string) => spec(undefined, `start: a
steps:
  a:
    agent: {name: wa, role: coder${reuse}}
    workdir: none
    prompt: do a
    on: {verified: b, failed: escalate}
  b:
    prompt: do b
    on: {verified: done}
`);
const started = (reuse = ', reuse: true') => reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(REUSE_SPEC(reuse)), at: 1 }]);
type Moved = Extract<PipelineEvent, { type: 'pipeline_moved' }>;
const moved = (o: Partial<Moved> & { item: string; from: string; to: string }): Moved => ({ type: 'pipeline_moved', pid: 't', verdict: 'verified', attempt: 1, at: 5, ...o });
const added = (id: string, agent: string): PipelineEvent => ({ type: 'pipeline_item_added', pid: 't', item: { id, title: id }, branch: `hatari/${id}`, agent, at: 2 });

test('reuse: the schema takes true or limits, and rejects other keys and values', () => {
  assert.deepEqual(reuseOf(parse(REUSE_SPEC(', reuse: true')).steps.a), { items: 5, tokens: 80000 });
  assert.deepEqual(reuseOf(parse(REUSE_SPEC(', reuse: {items: 3, usd: 2.5}')).steps.a), { items: 3, tokens: 80000, usd: 2.5 });
  assert.equal(reuseOf(parse(REUSE_SPEC('')).steps.a), undefined);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'agent: {name: x, role: coder, reuse: {foo: 1}}\n    prompt: do a'))), /steps\.a\.agent\.reuse/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'agent: {name: x, role: coder, reuse: false}\n    prompt: do a'))), /steps\.a\.agent\.reuse/);
  assert.ok(specFields().includes('steps.<step>.agent.reuse.tokens'));
});

test('reuse: a parked move keeps the agent in the pool; the next binding takes it out without counting a start', () => {
  let st = started();
  for (const e of [added('i1', 'ag-1'), added('i2', 'ag-2')]) st = apply(st, e);
  assert.equal(st.spawned, 2);
  st = apply(st, moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-3', parked: true, costUsd: 3 }));
  assert.deepEqual(st.parked, { a: ['ag-1'] });
  assert.equal(st.spawned, 3); // only b's agent started
  assert.deepEqual(pick(st, 'a', 'i3'), ['ag-1']);
  st = apply(st, moved({ item: 'i1', from: 'b', to: 'done', agent: undefined }));
  st = apply(st, added('i3', 'ag-1'));
  assert.deepEqual([st.parked.a, st.spawned, st.served['ag-1']], [[], 3, ['i1', 'i3']]);
  assert.equal(st.items.i3.agent, 'ag-1');
});

test('reuse: pick respects the step, and a workdir item step only gives back the agent of the same item', () => {
  let st = started();
  st = apply(apply(st, added('i1', 'ag-1')), moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-2', parked: true }));
  assert.deepEqual([pick(st, 'a', 'i9'), pick(st, 'b', 'i1')], [['ag-1'], []]);
  const item = reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(REUSE_SPEC(', reuse: true').replace('workdir: none', 'workdir: item')), at: 1 }]);
  const s2 = apply(apply(item, added('i1', 'ag-1')), moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-2', parked: true }));
  assert.deepEqual([pick(s2, 'a', 'i1'), pick(s2, 'a', 'i2')], [['ag-1'], []]);
});

test('reuse: parkLimit rotates by items, tokens and usd, and keeps the pool and the live cap', () => {
  let st = started(', reuse: {items: 2, tokens: 1000, usd: 1}');
  st = apply(st, added('i1', 'ag-1'));
  const ok = { tokens: 10, costUsd: 0.1 };
  assert.equal(parkLimit(st, 'a', 'ag-1', ok), undefined);
  assert.match(parkLimit(st, 'a', 'ag-1', { ...ok, tokens: 1000 }) ?? '', /context 1000 tokens, limit 1000/);
  assert.match(parkLimit(st, 'a', 'ag-1', { ...ok, costUsd: 1 }) ?? '', /spend \$1\.00, limit \$1/);
});

test('reuse: served count reaches the items limit', () => {
  let st = started(', reuse: {items: 2}');
  st = apply(apply(st, added('i1', 'ag-1')), moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-2', parked: true }));
  st = apply(apply(st, moved({ item: 'i1', from: 'b', to: 'done' })), added('i3', 'ag-1'));
  assert.deepEqual(st.served['ag-1'], ['i1', 'i3']);
  assert.match(parkLimit(st, 'a', 'ag-1', { tokens: 0, costUsd: 0 }) ?? '', /served 2 items/);
});

test('reuse: a retry binds a new agent and counts a start; released removes the agent and books its spend', () => {
  let st = started();
  st = apply(apply(st, added('i1', 'ag-1')), moved({ item: 'i1', from: 'a', to: 'a', verdict: 'retry', retry: true, agent: 'ag-9', costUsd: 1 }));
  assert.deepEqual([st.spawned, st.items.i1.agent, st.charged['ag-1']], [2, 'ag-9', 1]);
  st = apply(apply(st, added('i2', 'ag-2')), moved({ item: 'i2', from: 'a', to: 'b', agent: 'ag-3', parked: true }));
  assert.deepEqual(st.parked.a, ['ag-2']);
  const before = st.spendUsd;
  st = apply(st, { type: 'pipeline_agent_released', pid: 't', agent: 'ag-2', reason: 'ended', costUsd: 0.5, at: 9 });
  assert.deepEqual([st.parked.a, st.spendUsd - before, st.served['ag-2']], [[], 0.5, []]);
});

test('reuse: cost delta is the spend minus what earlier moves booked, and the state rebuilds from events', () => {
  const evs: PipelineEvent[] = [{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(REUSE_SPEC(', reuse: true')), at: 1 }, added('i1', 'ag-1'), moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-2', parked: true, costUsd: 3 })];
  const st = reduce(evs);
  assert.equal(unbooked(st, 'ag-1', 5), 2);
  assert.equal(unbooked(st, 'ag-1', 2), 0);
  assert.equal(unbooked(st, 'ag-1', undefined), undefined);
  assert.equal(unbooked(st, 'ag-7', 4), 4);
  assert.deepEqual(reduce(evs).parked, st.parked);
  assert.equal(st.spendUsd, 3);
});

test('reuse: parked agents count toward the live cap', () => {
  let st = started();
  st = apply(apply(st, added('i1', 'ag-1')), moved({ item: 'i1', from: 'a', to: 'b', agent: 'ag-2', parked: true }));
  assert.equal(parkedCount(st), 1);
  const live = Object.values(st.items).filter((i) => i.agent).length;
  assert.equal(capHit(st, 1, 0), undefined);
  assert.equal(capHit({ ...st, spec: { ...st.spec, pool: 1 } }, 10 - live - parkedCount(st) + 1) !== undefined, true);
});

test('reuse: a parked candidate means no new agent starts, so the spawn cap does not count it (advance and refill)', () => {
  let st = started();
  st = apply(st, added('i1', 'ag-1'));
  st.spawned = spawnLimit(st); // every start used
  const m: Move = { item: 'i1', verdict: 'verified', agent: 'ag-1' };
  const hit = advance(st, m, 9);
  assert.ok(hit.ok && hit.to === 'escalate', 'a new agent would pass the cap');
  const free = advance(st, { ...m, reusable: (step) => step === 'b' }, 9);
  assert.ok(free.ok && free.to === 'b');
  // refill: an item at the start step
  const base = started();
  base.spawned = spawnLimit(base);
  assert.match(refill(base, 9).events.map((e) => (e.type === 'pipeline_stopped' ? e.note : '')).join(''), /spawn cap reached/);
  const r = refill(base, 9, undefined, (step) => step === 'a');
  assert.deepEqual(r.events.map((e) => e.type), ['pipeline_item_added', 'pipeline_item_added']);
  // the same step again is never reusable: a fresh agent
  const loop = apply(reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(REUSE_SPEC(', reuse: true').replace('failed: escalate', 'failed: a')), at: 1 }]), added('i1', 'ag-1'));
  loop.spawned = spawnLimit(loop);
  const again = advance(loop, { item: 'i1', verdict: 'failed', agent: 'ag-1', reusable: () => true }, 9);
  assert.ok(again.ok && again.to === 'escalate' && /spawn cap reached/.test((again.events[0] as { note?: string }).note ?? ''), 'a reusable agent does not help a step that runs again: it starts a new agent, which the cap refuses');
});

test('signature: none, none:none and an empty signature never count as a repeat; a real one still does', () => {
  const p = drive(sigSpec('escalate: {same_failure: 2, open_escalations: 50}').replace('pool: 5', 'pool: 12')); // every escalated item holds its slot, so the pool must hold them all
  const sigs = ['none:none', 'none', 'None:None', ' ', 'n/a', '', undefined, 'none:none', 'none:none'];
  sigs.forEach((signature, i) => assert.ok(p.move({ item: `t-${i + 1}`, verdict: 'failed', signature }).ok));
  assert.deepEqual(p.st.signatures, {});
  assert.equal(p.st.status, 'running', 'no pause from a signature that names no failure');
  const a = p.move({ item: 't-10', verdict: 'failed', signature: 'c-infra:none' }), b = p.move({ item: 't-11', verdict: 'failed', signature: 'c-infra:none' });
  assert.ok(a.ok && b.ok && b.escalations.some((e) => /Paused after 2 items failed the same way: c-infra:none/.test(e)));
});

test('items by id: a line re-added after the cursor passed is started once; started, done and skipped ids never again', () => {
  const items = (ids: string[]) => ids.map((id) => `{id: ${id}, title: ${id}}`).join(', ');
  const list = (ids: string[]) => spec(`source: {kind: list, items: [${items(ids)}]}\ngoal: {done: all}\npool: 5`);
  const p = drive(list(['a', 'b', 'c']));
  p.move({ item: 'b', verdict: 'failed' }); // escalate
  p.move({ item: 'b', resolve: 'skip' });
  p.move({ item: 'a', verdict: 'verified' }); p.move({ item: 'a', verdict: 'verified' });
  assert.equal(p.st.status, 'running', 'c is still open');
  p.emit([{ type: 'pipeline_reloaded', pid: 't', spec: parse(list(['a', 'b-r2', 'b', 'c', 'd'])), at: 5000 }]);
  p.fill();
  assert.deepEqual(Object.values(p.st.items).sort((x, y) => x.seq - y.seq).map((i) => i.item.id), ['a', 'b', 'c', 'b-r2', 'd']);
  assert.deepEqual(refill(p.st, 6000).events, [], 'nothing left to start');
  assert.deepEqual([p.st.counts.skipped, p.st.counts.done], [1, 1]);
  assert.equal(panelCounts(p.st).queued, 0);
});

// ---- Serial step ----
const list = (n: number, extra = '') => `source: {kind: list, items: [${Array.from({ length: n }, (_, i) => `{id: i${i + 1}, title: T${i + 1}}`).join(', ')}]}\ngoal: {done: all}\npool: ${n}${extra}`;
// a: serial; b: a plain agent step after it. `a` options and `b` options are appended inside each step.
const serialSteps = (a = 'max_attempts: 1\n    on: {verified: b}', b = 'on: {verified: done}') => `start: a\nsteps:\n  a:\n    agent: {name: w, role: coder, serial: true, reuse: true}\n    workdir: none\n    prompt: do a\n    ${a}\n  b:\n    prompt: do b\n    ${b}\n`;
const ag = (id: string) => `ag-${id}`;
// Gives every planned head an agent, as the server does after a move.
function dispatchAll(p: ReturnType<typeof drive>) { const plan = dispatchPlan(p.st); p.emit(plan.map((x) => ({ type: 'pipeline_dispatched' as const, pid: 't', item: x.item, step: x.step, agent: ag(x.item), at: 9000 }))); return plan; }
const ids = (l: { item: { id: string } }[]) => l.map((i) => i.item.id);

test('serial: a boolean only, on a step agent and not on source.agent; specFields lists it', () => {
  const withSerial = (v: string) => spec(list(2), serialSteps().replace('serial: true', `serial: ${v}`));
  assert.equal(parse(withSerial('true')).steps.a.agent?.serial, true);
  assert.equal(parse(withSerial('false')).steps.a.agent?.serial, false);
  for (const v of ['1', '"yes"']) assert.match(errs(withSerial(v)), /steps\.a\.agent\.serial: /);
  assert.match(errs(spec('source: {kind: agent, agent: {name: i, serial: true}, prompt: p}\ngoal: {done: all}\npool: 1')), /source\.agent: Unrecognized key: "serial"/);
  assert.ok(specFields().includes('steps.<step>.agent.serial'));
  assert.ok(!specFields().includes('source.agent.serial'));
});

test('serial: an agent-less add or move into a serial step queues without counting a spawn; entered grows', () => {
  const p = drive(spec(list(3), serialSteps()));
  assert.equal(p.st.spawned, 0);
  assert.deepEqual(Object.values(p.st.items).map((i) => [queued(p.st, i), i.entered]), [[true, 1], [true, 2], [true, 3]]);
  const x = drive(spec(list(2), 'start: x\nsteps:\n  x: {prompt: p, on: {verified: a}}\n  a: {agent: {name: w, role: coder, serial: true}, prompt: q, on: {verified: done}}\n'));
  assert.equal(x.st.spawned, 2, 'the plain start step counts its entries');
  x.move({ item: 'i1', verdict: 'verified' });
  const i1 = x.st.items.i1;
  assert.ok(queued(x.st, i1) && x.st.spawned === 2 && i1.entered === 3, 'the move into the serial step is queued and counted nowhere');
});

test('serial: an agent-less entry into a non-serial step still counts a spawn and is not queued', () => {
  const p = drive(spec());
  assert.equal(p.st.spawned, 2);
  assert.ok(Object.values(p.st.items).every((i) => !queued(p.st, i)));
  p.move({ item: 'i1', verdict: 'verified' });
  assert.equal(p.st.spawned, 3, 'item 1 entered b');
});

test('serial: entered is kept by a move inside the step, renewed when the item comes back, never set by escalate, done or skip', () => {
  const p = drive(spec(list(3), serialSteps('max_attempts: 3\n    on: {verified: b, partial: a}', 'on: {verified: done, failed: a}')));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'partial', agent: ag('i1'), nextAgent: 'new' });
  assert.deepEqual([p.st.items.i1.entered, p.st.items.i1.attempts.a], [1, 2], 'a same-step verdict move keeps the place');
  p.move({ item: 'i1', verdict: 'verified', agent: 'new' });
  assert.equal(p.st.items.i1.entered, 4, 'b is a new entry');
  p.move({ item: 'i1', verdict: 'failed' }); // back to a
  assert.equal(p.st.items.i1.entered, 5);
  assert.deepEqual(ids(queueOf(p.st, 'a')), ['i2', 'i3', 'i1'], 're-entry goes behind the items that waited');
  dispatchAll(p);
  p.move({ item: 'i2', verdict: 'failed', agent: ag('i2') }); // no transition: escalate
  p.move({ item: 'i2', resolve: 'skip' });
  assert.deepEqual([p.st.items.i2.state, p.st.items.i2.entered], ['skipped', 2], 'skip assigns none');
  const n = p.st.entries;
  dispatchAll(p);
  p.move({ item: 'i3', verdict: 'verified', agent: ag('i3') }); p.move({ item: 'i3', verdict: 'verified' });
  assert.equal(p.st.entries, n + 1, 'a → b assigns one, b → done none');
});

test('serial: pipeline_dispatched binds and counts; a parked agent is taken out of its pool without a count; a replay on a bound item is ignored', () => {
  const p = drive(spec(list(2), serialSteps()));
  p.emit([{ type: 'pipeline_dispatched', pid: 't', item: 'i1', step: 'a', agent: 'x1', at: 1 }]);
  assert.deepEqual([p.st.items.i1.agent, p.st.spawned, p.st.items.i1.attempts.a, p.st.items.i1.history.length, p.st.items.i1.entered], ['x1', 1, 1, 0, 1]);
  p.emit([{ type: 'pipeline_dispatched', pid: 't', item: 'i1', step: 'a', agent: 'x2', at: 2 }]);
  assert.deepEqual([p.st.items.i1.agent, p.st.spawned], ['x1', 1], 'ignored: the item is bound');
  p.emit([{ type: 'pipeline_dispatched', pid: 't', item: 'i2', step: 'b', agent: 'x3', at: 3 }]);
  assert.equal(p.st.items.i2.agent, undefined, 'ignored: the item is not at that step');
  p.st.parked = { a: ['pk'] };
  p.emit([{ type: 'pipeline_dispatched', pid: 't', item: 'i2', step: 'a', agent: 'pk', at: 4 }]);
  assert.deepEqual([p.st.items.i2.agent, p.st.spawned, p.st.parked.a], ['pk', 1, []]);
});

test('serial: reduce(log) equals the incremental state including entries and entered', () => {
  const p = drive(spec(list(4), serialSteps('max_attempts: 2\n    on: {verified: b, partial: a}')));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'partial', agent: ag('i1'), nextAgent: 'n1' });
  p.move({ item: 'i1', verdict: 'verified', agent: 'n1' });
  dispatchAll(p);
  p.move({ item: 'i2', verdict: 'failed', agent: ag('i2') });
  p.move({ item: 'i2', resolve: 'retry' });
  dispatchAll(p);
  assert.deepEqual(reduce(JSON.parse(JSON.stringify(p.events))), p.st);
  assert.ok(p.st.entries >= 5 && p.events.some((e) => e.type === 'pipeline_dispatched'));
});

test('serial: dispatchPlan names the oldest of five queued items; a bound head, or a paused pipeline, plans nothing', () => {
  const p = drive(spec(list(5), serialSteps()));
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i1', step: 'a' }]);
  assert.equal(occupied(p.st, 'a'), false);
  dispatchAll(p);
  assert.deepEqual(dispatchPlan(p.st), []);
  assert.equal(occupied(p.st, 'a'), true);
  const q = drive(spec(list(5), serialSteps()));
  q.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', note: 'n', at: 1 }]);
  assert.deepEqual(dispatchPlan(q.st), []);
});

// i1 escalated at a (max_attempts 1, partial has no target), i2..i4 queued
function blocked() {
  const p = drive(spec(list(4), serialSteps()));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'partial', agent: ag('i1') });
  return p;
}

test('serial: an item escalated at the step keeps its place at the head; the step plans the next in line', () => {
  const p = blocked();
  assert.equal(p.st.items.i1.state, 'escalated');
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }]);
  assert.equal(blocker(p.st, 'a')?.item.id, 'i1');
  assert.equal(blocker(p.st, 'b'), undefined);
});

test('serial: a holdDone escalation at the step and a cap escalation on the move out of it keep the queue; a paused pipeline plans nothing', () => {
  const hold = drive(spec(list(3), serialSteps('max_attempts: 1\n    on: {verified: done}')));
  dispatchAll(hold);
  const r = hold.move({ item: 'i1', verdict: 'verified', agent: ag('i1'), holdDone: 'conflict' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.equal(blocker(hold.st, 'a')?.item.id, 'i1');
  assert.deepEqual(dispatchPlan(hold.st), [{ item: 'i2', step: 'a' }]);
  const cap = drive(spec(list(3), serialSteps()));
  dispatchAll(cap);
  cap.st.spawned = 1000;
  const c = cap.move({ item: 'i1', verdict: 'verified', agent: ag('i1') });
  assert.ok(c.ok && c.to === 'escalate' && /spawn cap/.test(String((c.events[0] as { note?: string }).note)));
  assert.equal(blocker(cap.st, 'a')?.item.id, 'i1');
  assert.equal(cap.st.status, 'paused');
  assert.deepEqual(dispatchPlan(cap.st), []);
});

test('serial: an escalated head plans the next in line; skip or a move out of the step takes it out of the queue', () => {
  const p = blocked();
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }], 'the step goes on behind the escalated head');
  p.move({ item: 'i1', resolve: 'skip' });
  assert.equal(queueOf(p.st, 'a').some((i) => i.item.id === 'i1'), false);
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }]);
  const q = blocked();
  q.move({ item: 'i1', resolve: 'step:b', nextAgent: 'n' });
  assert.equal(q.st.items.i1.step, 'b');
  assert.deepEqual(dispatchPlan(q.st), [{ item: 'i2', step: 'a' }]);
});

test('serial: resolve retry puts the item before the later ones; a retrying bound item plans nothing', () => {
  const p = blocked();
  const r = p.move({ item: 'i1', resolve: 'retry', nextAgent: 'ignored' });
  assert.ok(r.ok && (r.events[0] as { agent?: string }).agent === undefined, 'no agent in the event of a resolve into a serial step');
  assert.deepEqual([p.st.items.i1.entered, p.st.items.i1.attempts.a, queued(p.st, p.st.items.i1)], [1, 1, true]);
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i1', step: 'a' }]);
  const q = drive(spec(list(3), serialSteps('max_attempts: 2\n    on: {verified: b, partial: a}')));
  dispatchAll(q);
  q.move({ item: 'i1', verdict: 'partial', agent: ag('i1'), nextAgent: 'fresh' });
  assert.deepEqual([q.st.items.i1.agent, q.st.items.i1.attempts.a, dispatchPlan(q.st)], ['fresh', 2, []]);
});

test('serial: an item waiting at, or escalated at, a watch step after the serial step does not block it', () => {
  const p = drive(spec(list(3), serialSteps('max_attempts: 1\n    on: {verified: w}', 'on: {verified: done}') + '  w:\n    kind: watch\n    status_source: ci\n    on: {verified: done}\n'));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'verified', agent: ag('i1') });
  assert.equal(p.st.items.i1.step, 'w');
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }], 'waiting at the watch step');
  p.move({ item: 'i1', verdict: 'failed' });
  assert.equal(p.st.items.i1.state, 'escalated');
  assert.equal(blocker(p.st, 'a'), undefined);
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }], 'escalated at the watch step');
});

test('serial: a verdict or retry on a queued item is refused', () => {
  const p = drive(spec(list(2), serialSteps()));
  const v = advance(p.st, { item: 'i2', verdict: 'verified' }, 1), r = advance(p.st, { item: 'i2', retry: true }, 1);
  for (const x of [v, r]) assert.ok(!x.ok && /item i2 is queued at step a: no agent has worked on it yet/.test(x.error));
});

test('serial: a move from another step into a serial step queues without the spawn cap', () => {
  const p = drive(spec(list(2), 'start: x\nsteps:\n  x: {prompt: p, on: {verified: a}}\n  a: {agent: {name: w, role: coder, serial: true}, prompt: q, on: {verified: done}}\n'));
  p.st.spawned = 1000;
  const r = p.move({ item: 'i1', verdict: 'verified' });
  assert.ok(r.ok && r.to === 'a' && r.escalations.length === 0 && p.st.status === 'running');
  assert.ok(queued(p.st, p.st.items.i1));
});

test('serial: a verdict move back to the same serial step checks the cap; without a cap it takes an attempt and keeps its place', () => {
  const text = spec(list(3), serialSteps('max_attempts: 2\n    on: {verified: b, failed: a}'));
  const p = drive(text);
  dispatchAll(p);
  const r = p.move({ item: 'i1', verdict: 'failed', agent: ag('i1'), nextAgent: 'f' });
  assert.ok(r.ok && r.to === 'a' && r.attempt === 2);
  assert.equal(p.st.items.i1.entered, 1);
  const c = drive(text);
  dispatchAll(c);
  c.st.spawned = 1000;
  const h = c.move({ item: 'i1', verdict: 'failed', agent: ag('i1'), nextAgent: 'f' });
  assert.ok(h.ok && h.to === 'escalate' && /spawn cap/.test(String((h.events[0] as { note?: string }).note)) && c.st.status === 'paused');
});

test('serial: attempts used up at the step escalate it; the step keeps planning the next in line, and a skip drops the escalated item from the queue', () => {
  const p = drive(spec(list(3), serialSteps('max_attempts: 2\n    on: {verified: b, partial: a}')));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'partial', agent: ag('i1'), nextAgent: 'f' });
  const r = p.move({ item: 'i1', verdict: 'partial', agent: 'f' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.equal(blocker(p.st, 'a')?.item.id, 'i1');
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }]);
  p.move({ item: 'i1', resolve: 'skip' });
  assert.equal(blocker(p.st, 'a'), undefined);
  assert.deepEqual(dispatchPlan(p.st), [{ item: 'i2', step: 'a' }]);
});

test('serial: resolve retry needs no cap check; the item keeps its entered', () => {
  const p = blocked();
  p.st.spawned = 1000;
  const r = advance(p.st, { item: 'i1', resolve: 'retry' }, 1);
  assert.ok(r.ok && r.to === 'a' && (r.events[0] as { agent?: string }).agent === undefined);
});

test('serial: an escalated item holds its slot, so a goal of 3 with a pool of 3 does not deadlock', () => {
  const p = drive(spec(list(10).replace('goal: {done: all}', 'goal: {done: 3}').replace('pool: 10', 'pool: 3'), serialSteps()));
  dispatchAll(p);
  p.move({ item: 'i1', verdict: 'partial', agent: ag('i1') });
  assert.deepEqual(refill(p.st, 9).events, [], 'the held slot and the two in line fill the pool and the goal');
  assert.ok(advance(p.st, { item: 'i1', resolve: 'retry' }, 10).ok);
});

test('serial: an item escalated at a plain step keeps its slot: no refill until it is resolved', () => {
  const p = drive(spec(list(4).replace('pool: 4', 'pool: 2')));
  const r = p.move({ item: 'i1', verdict: 'failed' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.ok(!p.st.items.i3, 'the escalated item holds its slot: item 3 stays out');
  p.move({ item: 'i1', resolve: 'skip' });
  assert.ok(p.st.items.i3, 'skip releases the slot: item 3 starts on the same settle');
});

// A resolve of an escalated item is slot-neutral: the item takes back the slot it holds while escalated, so a full
// pool never refuses it, at a serial step or a plain one. Only a rerun of a skipped or done item needs a real slot.
test('resolve: an escalated item retries into its own held slot at a full pool, serial or plain', () => {
  const p = drive(spec(list(3).replace('pool: 3', 'pool: 2') + '\nescalate: {open_escalations: 3}', `start: a\nsteps:\n  a:\n    agent: {name: w, role: coder, serial: true}\n    workdir: none\n    prompt: do a\n    max_attempts: 1\n    on: {verified: b, failed: escalate}\n  b:\n    prompt: do b\n    max_attempts: 1\n    on: {verified: done, failed: escalate}\n`));
  dispatchAll(p); // i1 works at the serial step, i2 waits in line
  p.move({ item: 'i1', verdict: 'verified', agent: ag('i1'), nextAgent: 'nb' }); // i1 at the plain step b
  dispatchAll(p); // i2 works at the serial step
  p.move({ item: 'i2', verdict: 'failed', agent: ag('i2') }); // escalated at a: holds its serial slot
  p.move({ item: 'i1', verdict: 'failed', agent: 'nb' }); // escalated at b: holds its slot too, the pool is full and i3 stays out
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [0, 2], 'both escalated items hold their slots');
  const plain = p.move({ item: 'i1', resolve: 'retry' });
  assert.ok(plain.ok && plain.to === 'b', JSON.stringify(plain));
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.escalated, heldSlots(p.st)], [1, 1, 1]);
  const serial = p.move({ item: 'i2', resolve: 'retry' });
  assert.ok(serial.ok && serial.to === 'a', JSON.stringify(serial));
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.escalated, heldSlots(p.st)], [2, 0, 0]);
  assert.equal(queued(p.st, p.st.items.i2), true, 'back at the head of the line');
});

// Autoscale can shrink the pool below current usage; a resolve that takes its own held slot back is slot-neutral and must not be refused.
test('resolve: a serial-escalated head is not pool-refused when autoscale shrank the pool below current usage', () => {
  const p = drive(spec(list(3) + '\nescalate: {open_escalations: 3}', serialSteps()));
  dispatchAll(p); // i1 works at the serial step, i2 and i3 wait in line
  p.move({ item: 'i1', verdict: 'failed', agent: ag('i1') }); // escalated at a: holds its slot
  dispatchAll(p); // the step works the next in line
  p.move({ item: 'i2', verdict: 'failed', agent: ag('i2') }); // a second escalated item holds a second slot
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [1, 2], 'i3 in line, two slots held');
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 2, source: 'auto', at: 9010 }]); // autoscale shrank the pool below the usage of 3
  const r = p.move({ item: 'i1', resolve: 'step:a' });
  assert.ok(r.ok && r.to === 'a', JSON.stringify(r));
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.escalated, heldSlots(p.st)], [2, 1, 1]);
  assert.equal(queued(p.st, p.st.items.i1), true, 'back at the head of the line, before i3');
});

// The pool is a hard cap on running items. A resolve of an escalated item takes back the slot the item holds while
// escalated, so below the pool it needs no free slot of its own; at or above the pool (a pool lowered below the
// running items) it is the one start that would run past the cap, so it is refused and the caller queues it as a
// waiting rerun instead. No new item starts either: refill and addItem keep the cap of the lowered pool.
test('resolve: the pool is a hard cap: below it an escalated resolve takes its own slot, at it it is refused and nothing starts', () => {
  const p = drive(spec(list(4).replace('pool: 4', 'pool: 3')));
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [3, 0], 'i1 to i3 run, i4 waits');
  p.move({ item: 'i3', verdict: 'failed' }); // escalated: holds its slot, i4 stays out
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [2, 1]);
  assert.ok(p.move({ item: 'i3', resolve: 'retry' }).ok, 'below the pool the resolve converts the item\'s own held slot');
  assert.equal(p.st.items.i3!.state, 'in_flight');
  p.move({ item: 'i3', verdict: 'failed' }); // escalated again at a full pool of 3
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 2, at: 9020 }]); // lowered below the running items
  p.fill();
  assert.ok(!p.st.items.i4, 'a freed slot is not refilled over the lowered pool');
  const refused = p.move({ item: 'i3', resolve: 'retry' });
  assert.ok(!refused.ok && /no free pool slot for the resolve \(2 in progress, pool 2\)$/.test(refused.error));
  const stepped = p.move({ item: 'i3', resolve: 'step:b' });
  assert.ok(!stepped.ok && /no free pool slot for the resolve \(2 in progress, pool 2\)$/.test(stepped.error));
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 3, at: 9021 }]); // raised again: the resolve takes its slot back
  const ok = p.move({ item: 'i3', resolve: 'step:b' });
  assert.ok(ok.ok && ok.to === 'b', JSON.stringify(ok));
  assert.deepEqual([p.st.counts.inFlight, p.st.counts.escalated, heldSlots(p.st)], [3, 0, 0]);
});

// The same cap refuses the resolve while the pipeline is paused at it, with the resume hint.
test('resolve: at the cap a paused pipeline refuses the resolve of an escalated item', () => {
  const p = drive(spec(list(4).replace('pool: 4', 'pool: 2')));
  p.move({ item: 'i1', verdict: 'failed' }); // escalated: holds its slot, i2 runs
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [1, 1]);
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 1, at: 9030 }]); // lowered to the running item
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'paused', at: 9031 }]);
  const paused = p.move({ item: 'i1', resolve: 'retry' });
  assert.ok(!paused.ok && /no free pool slot for the resolve \(1 in progress, pool 1\): the pipeline is paused, resume it first$/.test(paused.error));
  assert.equal(p.st.items.i1!.state, 'escalated', 'the refusal leaves the escalation open');
});

// A rerun of a skipped item needs a real slot (it holds none while skipped), so a full pool refuses it the same
// way; the wiring queues it as a waiting rerun.
test('rerun: a full pool refuses the rerun of a skipped item, which holds no slot', () => {
  const p = drive(spec(list(4).replace('pool: 4', 'pool: 2')));
  p.move({ item: 'i1', verdict: 'failed' }); // escalated: holds its slot
  p.move({ item: 'i1', resolve: 'skip' }); // releases it: i3 starts on the same refill
  assert.deepEqual([p.st.counts.inFlight, heldSlots(p.st)], [2, 0]);
  const refused = p.move({ item: 'i1', resolve: 'retry' });
  assert.ok(!refused.ok && /no free pool slot for the rerun \(2 in progress, pool 2\)$/.test(refused.error));
  assert.equal(p.st.items.i1!.state, 'skipped');
  p.move({ item: 'i2', verdict: 'verified' }); // i2 moves on: still 2 in flight, the rerun keeps waiting
  assert.equal(p.st.items.i1!.state, 'skipped');
});

test('plain refill stops at the spawn cap within one call; a parked agent per item needs no cap room', () => {
  const fresh = () => reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: parse(spec(list(5).replace('goal: {done: all}', 'goal: {done: 5}'), STEPS)), at: 1 }]);
  const st = fresh();
  st.spawned = spawnLimit(st) - 2;
  assert.deepEqual(refill(st, 2).events.map((e) => e.type), ['pipeline_item_added', 'pipeline_item_added', 'pipeline_stopped'], 'two items fit under the cap, then it pauses');
  const full = fresh();
  full.spawned = spawnLimit(full);
  assert.equal(refill(full, 2, undefined, () => true).events.filter((e) => e.type === 'pipeline_item_added').length, 5);
});

test('serial panel and status: in line, ended, and no retry count for queued items', () => {
  const p = blocked();
  const view = () => panelViews([p.st])[0].data;
  const i2 = view().items.find((i) => i.id === 'i2')!;
  assert.deepEqual([i2.step, i2.queued, i2.state, i2.agent], ['In line for a', true, 'running', undefined]);
  assert.match(renderStatus(p.st), /\| i2 \| a \| 1\/1 \| in line \|/);
  p.move({ item: 'i1', resolve: 'skip' });
  const open = view().items.find((i) => i.id === 'i2')!;
  assert.deepEqual([open.step, open.queued], ['In line for a', true]);
  assert.match(renderStatus(p.st), /\| i2 \| a \| 1\/1 \| in line \|/);
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 99 }]);
  const end = view().items.find((i) => i.id === 'i2')!;
  assert.deepEqual([end.step, end.state, 'queued' in end], ['a', 'stopped', false]);
  const r = drive(spec(list(3), serialSteps('max_attempts: 2\n    on: {verified: b}', 'on: {verified: done, failed: a}')));
  dispatchAll(r);
  r.move({ item: 'i1', verdict: 'verified', agent: ag('i1') });
  r.move({ item: 'i1', verdict: 'failed' }); // back in line at a, attempt 2
  assert.equal(r.st.items.i1.attempts.a, 2);
  assert.ok(queued(r.st, r.st.items.i1));
  assert.equal(panelViews([r.st])[0].data.retrying, 0);
  assert.match(renderStatus(r.st), /retrying 0/);
  assert.match(seedLine(r.st), /0 retrying/);
});

test('system_prompt: kept byte-for-byte, placeholders are errors at line:col, other {{ text and a spec without it are accepted, specFields lists it', () => {
  const withSp = (v: string, from = 'prompt: do a') => spec(undefined, STEPS.replace(from, `${from}\n    system_prompt: ${v}`));
  const text = 'Be terse.\n  Keep  the spacing: `x`.';
  assert.equal(parse(withSp(JSON.stringify(text))).steps.a.system_prompt, text);
  assert.equal(parse(spec()).steps.a.system_prompt, undefined);
  assert.equal(parse(withSp('"run ${{ secrets.X }}"')).steps.a.system_prompt, 'run ${{ secrets.X }}');
  for (const v of ['{{item.id}}', '{{max}}', '{{foo}}']) assert.match(errs(withSp(`"hello ${v}"`)), /steps\.a\.system_prompt: is static: put variable data into prompt/);
  assert.match((() => { try { parse(withSp('"{{max}}"'), '/n/p.yaml'); } catch (e) { return (e as PipelineSpecError).errors[0]; } return ''; })(), /^\/n\/p\.yaml:\d+:\d+: steps\.a\.system_prompt: is static: put variable data into prompt$/);
  assert.match(errs(spec(undefined, STEPS.replace('prompt: do a', 'kind: watch\n    status_source: ci\n    system_prompt: x'))), /a watch step has no prompt, system_prompt or agent/);
  assert.ok(specFields().includes('steps.<step>.system_prompt'));
});

test('pipeline_pool: sets the pool, refill follows it, a shrink stops nothing, a reload keeps it and status shows the one effective value', () => {
  const p = drive(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}, {id: i4, title: Four}]}\ngoal: {done: all}\npool: 2'));
  assert.equal(p.st.counts.inFlight, 2);
  assert.equal(panelViews([p.st])[0].data.pool, 2);
  assert.equal(panelViews([p.st])[0].data.poolMax, 50);
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 4, at: 2000 }]);
  assert.equal(p.st.spec.pool, 4);
  const grown = refill(p.st, 2001).events;
  assert.deepEqual(grown.map((e) => e.type), ['pipeline_item_added', 'pipeline_item_added']);
  p.emit(grown);
  p.emit([{ type: 'pipeline_pool', pid: 't', pool: 1, at: 2002 }]);
  assert.deepEqual(refill(p.st, 2003).events, [], 'a shrink starts nothing and stops nothing');
  assert.equal(p.st.counts.inFlight, 4);
  assert.match(renderStatus(p.st), /, pool 1 ·/);
  assert.doesNotMatch(renderStatus(p.st), /file says/);
  const file = parse(spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}, {id: i3, title: Three}, {id: i4, title: Four}]}\ngoal: {done: all}\npool: 3'));
  p.emit([{ type: 'pipeline_reloaded', pid: 't', spec: file, specHash: 'h', at: 2004 }]);
  assert.equal(p.st.spec.pool, 1, 'the pool set in the panel wins over the reloaded file');
  assert.match(renderStatus(p.st), /, pool 1 ·/);
  assert.deepEqual(reduce(p.events).spec.pool, 1);
});

test('pool: a spec without pool starts with defaults.pool, clamped to maxPool; a spec pool is still checked', () => {
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ defaults: { pool: 2 } }), []));
  try {
    assert.equal(parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}')).pool, 2);
    setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { maxPool: 1 } }), []));
    assert.equal(parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}')).pool, 1, 'clamped in the config: the default never exceeds maxPool');
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
  assert.equal(parse(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}')).pool, 1);
  assert.match(errs(spec('source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 51')), /pool must be at most 50/);
});

// ---- checks ----
const CHECKS = `checks:
  pods:
    source: varvara-runs-eu-pods
    id: "{{ref}}"
    every: 90s
    steps: [b]
    columns:
      - {key: running, label: Running, field: fields.running}
      - {key: state, label: Cluster, field: state}
`;

test('checks: a valid block parses with its columns; a spec without checks is unchanged', () => {
  const s = parse(spec() + CHECKS);
  assert.equal(s.checks!.pods.source, 'varvara-runs-eu-pods');
  assert.deepEqual(s.checks!.pods.columns.map((c) => c.field), ['fields.running', 'state']);
  assert.equal(parse(spec()).checks, undefined);
  assert.equal(everyS('90s'), 90); assert.equal(everyS('5m'), 300); assert.equal(everyS('1h'), 3600); assert.ok(Number.isNaN(everyS('10s'))); assert.ok(Number.isNaN(everyS('61m')));
  assert.equal(checkId('{{item.id}}-{{pid}}-{{ref}}-{{item.slug}}', { item: { id: 'A:b', title: 'Some Title' }, pid: 'p', ref: 'r1' }), 'A:b-p-r1-some-title');
  assert.equal(checkId('a-{{ref}}', { item: { id: 'x', title: 'x' }, pid: 'p' }), '');
});

test('checks: errors carry file:line:col and the key path', () => {
  const bad = (check: string) => errs(spec() + `checks:\n  k:\n    source: s\n    id: x\n    columns: [{key: a, label: A, field: state}]\n`.replace(/(    source: s\n    id: x\n    columns: .*\n)/, check));
  assert.match(bad('    source: s\n    id: "{{nope}}"\n    columns: [{key: a, label: A, field: state}]\n'), /^\d+:\d+: checks\.k\.id: unknown placeholder \{\{nope\}\}/);
  assert.match(bad('    source: s\n    id: x\n    command: ls\n    columns: [{key: a, label: A, field: state}]\n'), /checks\.k: Unrecognized key: "command"/);
  assert.match(bad('    source: s\n    id: x\n    every: 5s\n    columns: [{key: a, label: A, field: state}]\n'), /checks\.k\.every: must be from 15s to 1h/);
  assert.match(bad('    source: s\n    id: x\n    every: soon\n    columns: [{key: a, label: A, field: state}]\n'), /checks\.k\.every: must be like/);
  assert.match(bad('    source: s\n    id: x\n    steps: [zz]\n    columns: [{key: a, label: A, field: state}]\n'), /checks\.k\.steps: unknown step "zz"/);
  assert.match(bad('    source: s\n    id: x\n    columns: [{key: a, label: A, field: state}, {key: a, label: B, field: detail}]\n'), /checks\.k\.columns\.1\.key: duplicate column key "a"/);
  assert.match(bad('    source: s\n    id: x\n    columns: [{key: a, label: A, field: nested.x}]\n'), /checks\.k\.columns\.0\.field: must be state/);
  assert.match(bad('    source: s\n    id: x\n    columns: [{key: a, label: A, field: fields.Bad}]\n'), /columns\.0\.field/);
  assert.match(bad('    source: s\n    id: x\n    columns: []\n'), /checks\.k\.columns/);
  assert.match(bad(`    source: s\n    id: x\n    columns: [${Array.from({ length: 9 }, (_, i) => `{key: c${i}, label: C, field: state}`).join(', ')}]\n`), /checks\.k\.columns/);
  assert.match(errs(spec() + 'checks:\n  Bad_Name: {source: s, id: x, columns: [{key: a, label: A, field: state}]}\n'), /checks\.Bad_Name: must match \[a-z0-9-\]/);
  const six = Array.from({ length: 6 }, (_, i) => `  c${i}: {source: s, id: x, columns: [{key: a, label: A, field: state}]}`).join('\n');
  assert.match(errs(spec() + `checks:\n${six}\n`), /checks: at most 5 checks, got 6/);
});

test('checks: specFields lists the check keys', () => {
  const f = specFields();
  for (const k of ['checks', 'checks.<check>.source', 'checks.<check>.id', 'checks.<check>.every', 'checks.<check>.steps', 'checks.<check>.columns', 'checks.<check>.columns[].key', 'checks.<check>.columns[].label', 'checks.<check>.columns[].field']) assert.ok(f.includes(k), k);
});

test('panelViews checks: columns in spec order and per-item checks only for items in a covered step; none for finished or ended pipelines; none without checks', () => {
  const text = spec('source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}\ngoal: {done: all}\npool: 2') + `checks:
  pods:
    source: pods-src
    id: "{{ref}}-{{item.id}}"
    steps: [b]
    columns:
      - {key: ready, label: Ready, field: fields.ready}
      - {key: state, label: Pods, field: state}
  other:
    source: o-src
    id: "{{item.id}}"
    columns: [{key: x, label: X, field: detail}]
`;
  const p = drive(text), by = (id: string) => panelViews([p.st])[0].data.items.find((i) => i.id === id)!;
  assert.deepEqual(panelViews([p.st])[0].data.columns, [{ key: 'ready', label: 'Ready', check: 'pods', field: 'fields.ready' }, { key: 'state', label: 'Pods', check: 'pods', field: 'state' }, { key: 'x', label: 'X', check: 'other', field: 'detail' }]);
  assert.deepEqual(by('i1').checks, [{ name: 'other', source: 'o-src', ref: 'i1' }], 'step a: only the check without steps');
  assert.equal(panelViews([p.st])[0].data.items.find((i) => i.id === 'i1')!.checks!.length, 1, 'no ref yet: the {{ref}} check has no id');
  p.move({ item: 'i1', verdict: 'verified', ref: 'R9' });
  assert.deepEqual(by('i1').checks, [{ name: 'pods', source: 'pods-src', ref: 'R9-i1' }, { name: 'other', source: 'o-src', ref: 'i1' }]);
  p.move({ item: 'i1', verdict: 'verified' }); // done
  const v = panelViews([p.st])[0].data;
  assert.equal(v.finished[0].checks, undefined);
  assert.ok(!v.items.some((i) => i.id === 'i1'));
  p.emit([{ type: 'pipeline_stopped', pid: 't', reason: 'user', at: 99 }]);
  const end = panelViews([p.st])[0].data;
  assert.equal(end.columns, undefined);
  assert.ok(end.items.every((i) => i.checks === undefined));
  const plain = panelViews([drive(spec()).st])[0].data;
  assert.ok(!('columns' in plain) && plain.items.every((i) => !('checks' in i)));
});

// ---- format version ----
import { withFormats, TABLE2 } from './../formats-env.ts';
const bare = (v: string) => spec().replace('version: 2\n', v);

test('spec version: a bad value is refused; version 2 is current', () => {
  assert.equal(parse(spec()).version, 2);
  assert.match(errs(bare('version: "x"\n')), /^2:1: version: version must be a positive integer \(got "x"\)$/);
  assert.match(errs(bare('version: 1.5\n')), /positive integer/);
});

test('spec version: a newer one is refused with that error alone, an older readable one parses, an unsupported one is refused with the changes', () => {
  const out = errs(bare('version: 3\nbogus: 1\n'));
  assert.match(out, /^2:1: version: pipeline spec is version 3, this Jarvis knows up to 2: update Jarvis/);
  assert.doesNotMatch(out, /bogus|unrecognized/); // before any other validation
  withFormats(TABLE2, () => {
    assert.equal(parse(bare('version: 1\n')).version, 1);
    assert.equal(parse(bare('')).version, 1);
    assert.equal(parse(bare('version: 2\n')).version, 2);
    assert.match(errs(bare('version: 3\n')), /knows up to 2/);
  });
  withFormats({ spec: { current: 2, supported: [2], changes: TABLE2.spec.changes } }, () => {
    const e = errs(bare('version: 1\n'));
    assert.match(e, /^2:1: version: Jarvis no longer reads pipeline spec version 1; it writes 2\. Changes since:\n {2}version 2: step prompts moved/);
    assert.match(e, /- set the version to 2/);
    assert.match(errs(bare('')), /no version field: read as 1/);
  });
});

test('spec version: version 1 is refused with the changelog of the real table', () => {
  const e = errs(bare('version: 1\n'));
  assert.match(e, /^2:1: version: Jarvis no longer reads pipeline spec version 1; it writes 2\. Changes since:/);
  assert.match(e, /version 2: step agents and intake agents name a squad role instead of a model/);
  assert.match(e, /- replace `model` under every step agent and the intake agent with `role`/);
  assert.match(e, /- keep `effort` at low, medium or high/);
  assert.match(errs(bare('')), /no version field: read as 1; add `version: 1` before migrating/);
});

test('started-with version: a reload keeps it, an old log line without specVersion reads spec.version, a re-fold keeps it, the panel shows it only when older', () => {
  const s1 = parse(spec()), s2 = { ...s1, version: 2 };
  const started = { type: 'pipeline_started', pid: 't', name: 't', spec: s1, specVersion: 1, at: 1 } as const;
  const reloaded = { type: 'pipeline_reloaded', pid: 't', spec: s2, specVersion: 2, at: 2 } as const;
  withFormats(TABLE2, () => {
    const st = reduce([started, reloaded]);
    assert.deepEqual([st.startedVersion, st.spec.version], [1, 2]);
    assert.equal(reduce([{ type: 'pipeline_started', pid: 't', name: 't', spec: s2, at: 1 }]).startedVersion, 2); // no specVersion: spec.version
    const { specVersion: _, ...old } = started;
    assert.equal(reduce([{ ...old, spec: { ...s1, version: undefined as never } }]).startedVersion, 1); // a log older than the field
    assert.deepEqual(panelViews([st])[0].data.specVersion, { started: 1, current: 2 });
    assert.match(renderStatus(st), /\[spec v1, outdated\]/);
    assert.equal(panelViews([reduce([{ ...started, spec: s2, specVersion: 2 }])])[0].data.specVersion, undefined);
    const ended = reduce([started, { type: 'pipeline_stopped', pid: 't', reason: 'user', at: 3 }]);
    assert.deepEqual(panelViews([ended])[0].data.specVersion, { started: 1, current: 2 }); // an ended run keeps it
  });
  assert.equal(panelViews([reduce([{ ...started, specVersion: 2 }])])[0].data.specVersion, undefined); // current: no mark
  assert.doesNotMatch(renderStatus(reduce([{ ...started, specVersion: 2 }])), /outdated/);
});

// ---- script steps ----
const SCRIPT_STEPS = `start: a
steps:
  a:
    prompt: do a
    on: {verified: s}
  s:
    kind: script
    command: [node, check.js, '{{item.id}}']
    on: {'0': skip, '4': done, failed: escalate, else: b}
  b:
    prompt: do b
    on: {verified: done}
`;
const script = (steps = SCRIPT_STEPS, head = 'source: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1') => spec(head, steps);

test('script steps: parse accepts kind, command, timeout_s and every on key shape', () => {
  const s = parse(script());
  assert.equal(s.steps.s.kind, 'script');
  assert.deepEqual(s.steps.s.command, ['node', 'check.js', '{{item.id}}']);
  assert.deepEqual(s.steps.s.on, { '0': 'skip', '4': 'done', failed: 'escalate', else: 'b' });
  assert.equal(parse(script(SCRIPT_STEPS.replace("command: [node, check.js, '{{item.id}}']", "command: [node, check.js]\n    timeout_s: 5"))).steps.s.timeout_s, 5);
  assert.equal(parse(script(SCRIPT_STEPS.replace('failed: escalate, ', ''))).steps.s.on.failed, undefined); // a missing key escalates, as for agent steps
});

test('script steps: parse rejects every wrong shape with the key path', () => {
  const bad = (steps: string, re: RegExp) => assert.match(errs(script(steps)), re);
  bad(SCRIPT_STEPS.replace('command: [node', 'command: node'), /steps\.s\.command: must be a list of argv words, like \[node, check\.js, \{\{item\.id\}\}\]: Jarvis runs no shell/);
  bad(SCRIPT_STEPS.replace("command: [node, check.js, '{{item.id}}']", "command: [node, check.js]\n    prompt: work"), /steps\.s: a script step has no prompt, system_prompt or agent: the command is the work/);
  bad(SCRIPT_STEPS.replace("command: [node, check.js, '{{item.id}}']", "command: [node, check.js]\n    agent: {name: w, role: coder}"), /a script step has no prompt/);
  bad(SCRIPT_STEPS.replace("command: [node, check.js, '{{item.id}}']", "command: [node, check.js]\n    status_source: ci"), /steps\.s\.status_source: a script step has no status_source: it runs a command, it does not wait on one/);
  bad(SCRIPT_STEPS.replace('    kind: script', '    kind: script\n    arbiter: true'), /steps\.s\.arbiter: a script step carries no report to judge/);
  bad(SCRIPT_STEPS.replace("    command: [node, check.js, '{{item.id}}']", '    timeout_s: 5'), /steps\.s\.command: a script step needs command: the argv of the command, one word per entry, never a shell line/);
  bad(SCRIPT_STEPS.replace("on: {'0': skip", "on: {'01': done, '0': skip"), /steps\.s\.on\.01: a script step routes by exit code \(a number 0 to 255\), verified, partial, failed or else/);
  bad(SCRIPT_STEPS.replace("on: {'0': skip", "on: {256: done, '0': skip"), /steps\.s\.on\.256: a script step routes exit codes 0 to 255, not 256/);
  bad(SCRIPT_STEPS.replace("on: {'0': skip", "on: {x: done, '0': skip"), /steps\.s\.on\.x: a script step routes by exit code \(a number 0 to 255\), verified, partial, failed or else/);
  bad(SCRIPT_STEPS.replace("command: [node, check.js, '{{item.id}}']", "command: [node, check.js, '{{item.nope}}']"), /steps\.s\.command\.2: unknown placeholder \{\{item\.nope\}\}/);
  assert.match(errs(spec('source: {kind: counter}\ngoal: {done: 1}\npool: 1', 'start: a\nsteps:\n  a:\n    prompt: x\n    on: {verified: done, 4: b}\n')), /steps\.a\.on\.4: unknown key "4": an agent step routes verified, partial and failed only/); // a numeric key on an agent step
  assert.match(errs(spec('source: {kind: counter}\ngoal: {done: 1}\npool: 1', 'start: a\nsteps:\n  a:\n    command: [x]\n')), /steps\.a\.command: only a script step has one/); // an agent step
  assert.match(errs(script(`start: w\nsteps:\n  w:\n    kind: watch\n    status_source: ci\n    timeout_s: 5\n    on: {verified: done}\n`)), /steps\.w\.timeout_s: only a script step has one/); // a watch step
});

test('script steps: the exit code routes first, then the classification, then else', () => {
  const p = drive(script());
  p.move({ item: 'i1', verdict: 'verified' }); // a -> s
  const byCode = p.move({ item: 'i1', verdict: 'failed', exit: 4 });
  assert.ok(byCode.ok && byCode.to === 'done', 'the exit-code key 4 wins over the failed classification');
  const ev = p.events.filter((e) => e.type === 'pipeline_moved').at(-1) as Extract<PipelineEvent, { type: 'pipeline_moved' }>;
  assert.deepEqual([ev.exit, ev.verdict, ev.signature], [4, 'failed', undefined]); // the raw exit rides along, no invented signature
  const q = drive(script());
  q.move({ item: 'i1', verdict: 'verified' });
  const byZero = q.move({ item: 'i1', verdict: 'verified', exit: 0 });
  assert.ok(byZero.ok && byZero.to === 'skip', 'the exit-code key 0 wins over the verified classification');
  const r = drive(script());
  r.move({ item: 'i1', verdict: 'verified' });
  const byElse = r.move({ item: 'i1', verdict: 'partial', exit: 7 });
  assert.ok(byElse.ok && byElse.to === 'b', 'no code key and no partial key: else routes');
  const s = drive(script());
  s.move({ item: 'i1', verdict: 'verified' });
  const byVerdict = s.move({ item: 'i1', verdict: 'failed' }); // no exit at all: the classification routes
  assert.ok(byVerdict.ok && byVerdict.to === 'escalate');
  const moved = s.events.filter((e) => e.type === 'pipeline_moved').at(-1) as Extract<PipelineEvent, { type: 'pipeline_moved' }>;
  assert.equal(moved.exit, undefined); // a move without an exit code carries none
});

test('script steps: no transition escalates with the exit code or the signature in the note, and the log path rides along', () => {
  const noMatch = SCRIPT_STEPS.replace("failed: escalate, else: b", ''); // on: 0 and 4 only
  const p = drive(script(noMatch));
  p.move({ item: 'i1', verdict: 'verified' });
  const r = p.move({ item: 'i1', verdict: 'failed', exit: 5, log: '/r/i1.log' });
  assert.ok(r.ok && r.to === 'escalate');
  assert.equal(p.st.items.i1.reason, 'step s exit 5: no transition; log: /r/i1.log');
  const q = drive(script(noMatch));
  q.move({ item: 'i1', verdict: 'verified' });
  const s = q.move({ item: 'i1', verdict: 'failed', signature: 'script-error' }); // a killed child: no exit code
  assert.ok(s.ok && s.to === 'escalate');
  assert.equal(q.st.items.i1.reason, 'step s script-error: no transition');
  const t = drive(script(noMatch));
  t.move({ item: 'i1', verdict: 'verified' });
  t.move({ item: 'i1', verdict: 'partial' }); // no exit, no signature: the note names the verdict
  assert.equal(t.st.items.i1.reason, 'step s verdict partial: no transition');
});

test('script steps: a self-loop runs out of attempts and lands on on_exhausted', () => {
  const SELF = `start: s
steps:
  s:
    kind: script
    command: [node, x.js]
    on: {'4': s}
    on_exhausted: skip
`;
  const p = drive(script(SELF, 'source: {kind: counter}\ngoal: {done: 1}\npool: 1'));
  const again = p.move({ item: 't-1', verdict: 'failed', exit: 4 });
  assert.ok(again.ok && again.to === 's', 'the code key 4 runs the step again');
  assert.equal(p.st.items['t-1'].attempts.s, 2);
  const out = p.move({ item: 't-1', verdict: 'failed', exit: 4 });
  assert.ok(out.ok && out.to === 'skip', 'attempts used up: on_exhausted, not an endless loop');
});

test('the inline item cap is limits.maxItems of the config: default 500, a set value enforced', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => `{id: i${i}, title: T${i}}`).join(', ');
  const head = (n: number) => `source: {kind: list, items: [${items(n)}]}\ngoal: {done: all}\npool: 1`;
  assert.ok(parse(spec(head(500))));
  assert.match(errs(spec(head(501))), /source\.items: at most 500 items \(limits\.maxItems of pipelines\.json\), got 501/);
  setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig({ limits: { maxItems: 540 } }), []));
  try {
    assert.ok(parse(spec(head(540))));
    assert.match(errs(spec(head(541))), /source\.items: at most 540 items \(limits\.maxItems of pipelines\.json\), got 541/);
  } finally { setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), [])); }
});
