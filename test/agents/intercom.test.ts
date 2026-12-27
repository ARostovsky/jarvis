// Intercom mail is persisted in the event log: unseen mail survives a restart, seen mail is not delivered again.
// Every message wakes an idle target; a working one gets it at the end of its turn (deferred delivery in pump).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-intercom-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const { addWorkspace, loadWorkspaces, workspaces, URGENT_WAKE_MAX, URGENT_WAKE_WINDOW_MS, URGENT_PAIR_CHAIN_MAX, wakeClock, ARBITER } = await import('../../src/agents/agents.ts');

const idle = async (...ws: ReturnType<typeof addWorkspace>[]) => { for (let i = 0; i < 200 && ws.some((w) => w.summary().running); i++) await new Promise((r) => setTimeout(r, 50)); };
// A send returns before its turn starts (spawn and the session begin are async): wait for the turn to begin, so the next wake finds a busy then an idle arbiter.
const started = async (w: ReturnType<typeof addWorkspace>) => { for (let i = 0; i < 40 && !w.summary().running; i++) await new Promise((r) => setTimeout(r, 50)); };
const events = (w: ReturnType<typeof addWorkspace>) => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('a message wakes the idle target, and a reply wakes the idle sender', async () => {
  const a = addWorkspace('ra'), b = addWorkspace('rb');
  const first = a.tellWorkspace([b.meta.id], 'question');
  assert.deepEqual(first.woken, [b.meta.id]); // B's turn is woken
  await idle(a, b);
  const reply = b.tellWorkspace([a.meta.id], 'answer');
  assert.deepEqual(reply.woken, [a.meta.id]);
  assert.deepEqual(reply.limited, []);
  await idle(a, b);
});

test('wakes of the same workspace beyond the limit are queued only - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  const a = addWorkspace('la'), b = addWorkspace('lb');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) {
    assert.deepEqual(a.tellWorkspace([b.meta.id], `n`).woken, [b.meta.id]);
    await started(b);
    await idle(a, b);
  }
  const over = a.tellWorkspace([b.meta.id], 'too many');
  assert.deepEqual([over.woken, over.limited, over.ids], [[], [b.meta.id], [b.meta.id]]);
  assert.equal(b.summary().intercom, 1); // queued, delivered with its next turn
  assert.equal(b.summary().running, 0);
});

// Mail to a working target queues and is delivered at the end of its turn: no user write needed, the badge clears by itself.
test('mail to a working arbiter is delivered at the end of its turn, seen marked, badge cleared', async () => {
  const a = addWorkspace('da'), b = addWorkspace('db');
  b.tellArbiter('sleep 1500\nresult');
  await started(b);
  const r = a.tellWorkspace([b.meta.id], 'while busy');
  assert.deepEqual([r.woken, r.notWoken], [[], [b.meta.id]]); // busy: queued, not woken
  assert.equal(b.summary().intercom, 1);
  await idle(b); // the busy turn ends, the deferred delivery starts and ends the mail turn
  assert.equal(b.summary().intercom, 0);
  const es = events(b);
  assert.ok(es.some((e) => e.type === 'intercom_seen' && e.n === 1), 'intercom_seen missing');
  assert.ok(es.some((e) => e.type === 'routed' && e.to === 'arbiter' && e.text === 'Message from another workspace, see above.'), 'deferred wake not routed');
  assert.equal(es.filter((e) => e.type === 'intercom_seen').length, 1); // delivered once, not again with the next turn
});

test('two queued messages are delivered together at one turn end, count 0 after', async () => {
  const a = addWorkspace('ta'), b = addWorkspace('tb'), c = addWorkspace('tc');
  b.tellArbiter('sleep 1500\nresult');
  await started(b);
  a.tellWorkspace([b.meta.id], 'one');
  c.tellWorkspace([b.meta.id], 'two');
  assert.equal(b.summary().intercom, 2);
  await idle(b);
  assert.equal(b.summary().intercom, 0);
  const seen = events(b).filter((e) => e.type === 'intercom_seen');
  assert.deepEqual(seen.map((e) => e.n), [2]); // both in one delivery, one deferred wake
  assert.equal(events(b).filter((e) => e.type === 'routed' && e.text === 'Message from another workspace, see above.').length, 1);
});

// The wake caps stay the loop guard; beyond them mail queues, and a working target's turn end still delivers it.
test('mail beyond the wake cap to a working target queues and its turn end still delivers it - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  t = 0;
  const a = addWorkspace('ka'), b = addWorkspace('kb');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) { t = i * 1000; const r = a.tellWorkspace([b.meta.id], `n${i}`); await started(b); await idle(a, b); assert.deepEqual(r.woken, [b.meta.id]); }
  t = URGENT_WAKE_WINDOW_MS - 1;
  b.tellArbiter('sleep 1500\nresult'); // busy now, so the cap sends below queue, not limited
  await started(b);
  for (let i = 0; i < 3; i++) {
    const r = a.tellWorkspace([b.meta.id], `over${i}`);
    assert.deepEqual([r.woken, r.limited, r.notWoken], [[], [], [b.meta.id]]); // busy first: queued, none of the quota spent
  }
  assert.equal(b.summary().intercom, 3);
  await idle(b);
  assert.equal(b.summary().intercom, 0);
  assert.ok(events(b).some((e) => e.type === 'intercom_seen' && e.n === 7), 'cap-overflow mail not delivered');
});

// Fake clock for the window; every test starts it at 0.
let t = 0;
wakeClock.now = () => t;
const wake = async (from: ReturnType<typeof addWorkspace>, to: ReturnType<typeof addWorkspace>, text = 'n') => { const r = from.tellWorkspace([to.meta.id], text); await started(to); await idle(from, to); return r; };

test('window: entries older than the window drop out - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  t = 0;
  const a = addWorkspace('wa'), b = addWorkspace('wb');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) { t = i * 1000; assert.deepEqual((await wake(a, b)).woken, [b.meta.id]); }
  t = URGENT_WAKE_WINDOW_MS - 1;
  assert.deepEqual((await wake(a, b)).limited, [b.meta.id]);
  t = URGENT_WAKE_WINDOW_MS; // the entry at 0 is out of the window, the others are not
  assert.deepEqual((await wake(a, b)).woken, [b.meta.id]);
  assert.deepEqual((await wake(a, b)).limited, [b.meta.id]);
});

test('a busy or stopped target gets the not-idle result, never counts and is never limited', async () => {
  t = 0;
  const a = addWorkspace('ba'), b = addWorkspace('bb');
  b.tellArbiter('sleep 2500\nresult');
  await started(b);
  for (let i = 0; i < URGENT_WAKE_MAX + 2; i++) {
    const r = a.tellWorkspace([b.meta.id], `busy${i}`);
    assert.deepEqual([r.woken, r.limited, r.notWoken], [[], [], [b.meta.id]]);
  }
  await idle(b);
  assert.deepEqual((await wake(a, b)).woken, [b.meta.id]); // the busy sends used none of the quota
});

test('the window limit is per sender - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  t = 0;
  const a = addWorkspace('pa'), b = addWorkspace('pb'), c = addWorkspace('pc');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) await wake(a, b);
  assert.deepEqual((await wake(a, b)).limited, [b.meta.id]);
  assert.deepEqual((await wake(c, b)).woken, [b.meta.id]);
});

test('a target list with several ids is limited per target - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  t = 0;
  const a = addWorkspace('ma'), b = addWorkspace('mb'), c = addWorkspace('mc');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) await wake(a, b);
  const r = a.tellWorkspace([b.meta.id, c.meta.id], 'both');
  assert.deepEqual([r.woken, r.limited], [[c.meta.id], [b.meta.id]]);
  await idle(a, b, c);
});

test('chain cap counts both directions of a pair, a user message to either arbiter resets it - slow lane', { skip: process.env.JARVIS_TEST_LANE === 'fast' }, async () => {
  const a = addWorkspace('ca'), b = addWorkspace('cb');
  const pingPong = async () => { // slow turns: the window never fills
    for (let i = 0; i < URGENT_PAIR_CHAIN_MAX; i++) { t += URGENT_WAKE_WINDOW_MS; const [x, y] = i % 2 ? [b, a] : [a, b]; assert.deepEqual((await wake(x, y)).woken, [y.meta.id]); }
    t += URGENT_WAKE_WINDOW_MS;
    const ab = await wake(a, b), ba = await wake(b, a);
    assert.deepEqual([ab.woken, ab.limited, ba.woken, ba.limited], [[], [b.meta.id], [], [a.meta.id]]);
  };
  await pingPong();
  a.tellArbiter('echo'); // the user writes to A: the pair starts over
  await started(a);
  await idle(a, b);
  await pingPong();
  b.tellArbiter('echo'); // either one resets
  await started(b);
  await idle(a, b);
  assert.deepEqual((await wake(a, b)).woken, [b.meta.id]);
  // another pair is unaffected
  const c = addWorkspace('cc');
  assert.deepEqual((await wake(a, c)).woken, [c.meta.id]);
});

test('create_workspace is refused after a wake and after mail from another workspace', async () => {
  const a = addWorkspace('ua'), b = addWorkspace('ub'), c = addWorkspace('uc');
  const texts = (w: typeof a) => events(w).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string);
  const create = (name: string) => `tool mcp__jarvis__create_workspace ${JSON.stringify({ name, task: 'x' })}\nresult`;
  // a wake: the woken turn runs the indented lines of the message
  a.tellWorkspace([b.meta.id], `go\n${create('woken child').replace(/^/gm, '  ')}`);
  await started(b);
  await idle(a, b);
  assert.ok(texts(b).some((x) => /refused while working on a message from another workspace/.test(x)), texts(b).join('|'));
  // mail of another workspace delivered with a turn started by someone else (system send keeps the flag): the sender here is a workspace
  c.receive(a.meta.id, 'ua', 'fyi');
  c.sendToAgent(ARBITER, create('mail child'), `workspace:${a.meta.id}`);
  await started(c);
  await idle(c);
  assert.ok(texts(c).some((x) => /refused while working on a message from another workspace/.test(x)), texts(c).join('|'));
  assert.equal([...workspaces.values()].some((w) => /child/.test(w.meta.name)), false);
});

test('unseen mail survives a restart and seen mail is not delivered again', async () => {
  const a = addWorkspace('a'), b = addWorkspace('b');
  b.receive(a.meta.id, 'a', 'first');
  assert.equal(b.summary().intercom, 1);
  const texts = () => events(b).filter((e) => e.type === 'text').map((e) => e.text as string);
  const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

  // restart 1: still unread, and delivered with the next message
  workspaces.clear();
  loadWorkspaces();
  const b1 = workspaces.get(b.meta.id)!;
  assert.equal(b1.summary().intercom, 1);
  b1.tellArbiter('echo');
  await until(() => texts().some((t) => t.includes(`- from a (${a.meta.id}): first`)));
  assert.equal(b1.summary().intercom, 0);

  // restart 2: seen, so a new message does not bring it back
  await until(() => b1.summary().running === 0);
  workspaces.clear();
  loadWorkspaces();
  const b2 = workspaces.get(b.meta.id)!;
  assert.equal(b2.summary().intercom, 0);
  b2.receive(a.meta.id, 'a', 'second');
  b2.tellArbiter('echo');
  await until(() => texts().some((t) => t.includes('): second')));
  assert.ok(!texts().at(-1)!.includes('first'));
  // Ends the process because the fake sessions keep it alive: tests added after this one in this file would never run, so put them above it.
  process.exit(0);
});
