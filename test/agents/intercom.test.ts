// Intercom mail is persisted in the event log: unseen mail survives a restart, seen mail is not delivered again.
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

test('a reply to an urgent message wakes the idle sender, and the result says so', async () => {
  const a = addWorkspace('ra'), b = addWorkspace('rb');
  const first = a.tellWorkspace([b.meta.id], 'question', true);
  assert.deepEqual(first.woken, [b.meta.id]); // B's turn is urgent-woken
  await idle(a, b);
  const reply = b.tellWorkspace([a.meta.id], 'answer', true);
  assert.deepEqual(reply.woken, [a.meta.id]);
  assert.deepEqual(reply.limited, []);
  const fyi = b.tellWorkspace([a.meta.id], 'fyi', false);
  assert.deepEqual([fyi.woken, fyi.quiet], [[], [a.meta.id]]);
  await idle(a, b);
});

test('urgent wakes of the same workspace beyond the limit are queued only', async () => {
  const a = addWorkspace('la'), b = addWorkspace('lb');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) {
    assert.deepEqual(a.tellWorkspace([b.meta.id], `n`, true).woken, [b.meta.id]);
    await started(b);
    await idle(a, b);
  }
  const over = a.tellWorkspace([b.meta.id], 'too many', true);
  assert.deepEqual([over.woken, over.limited, over.ids], [[], [b.meta.id], [b.meta.id]]);
  assert.equal(b.summary().intercom, 1); // queued, delivered with its next message
  assert.equal(b.summary().running, 0);
});

// Fake clock for the window; every test starts it at 0.
let t = 0;
wakeClock.now = () => t;
const wake = async (from: ReturnType<typeof addWorkspace>, to: ReturnType<typeof addWorkspace>, text = 'n') => { const r = from.tellWorkspace([to.meta.id], text, true); await started(to); await idle(from, to); return r; };

test('window: entries older than the window drop out', async () => {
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
  b.tellArbiter('sleep 1500\nresult');
  await started(b);
  for (let i = 0; i < URGENT_WAKE_MAX + 2; i++) {
    const r = a.tellWorkspace([b.meta.id], `busy${i}`, true);
    assert.deepEqual([r.woken, r.limited, r.notWoken], [[], [], [b.meta.id]]);
  }
  await idle(b);
  assert.deepEqual((await wake(a, b)).woken, [b.meta.id]); // the busy sends used none of the quota
});

test('the window limit is per sender', async () => {
  t = 0;
  const a = addWorkspace('pa'), b = addWorkspace('pb'), c = addWorkspace('pc');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) await wake(a, b);
  assert.deepEqual((await wake(a, b)).limited, [b.meta.id]);
  assert.deepEqual((await wake(c, b)).woken, [b.meta.id]);
});

test('a target list with several ids is limited per target', async () => {
  t = 0;
  const a = addWorkspace('ma'), b = addWorkspace('mb'), c = addWorkspace('mc');
  for (let i = 0; i < URGENT_WAKE_MAX; i++) await wake(a, b);
  const r = a.tellWorkspace([b.meta.id, c.meta.id], 'both', true);
  assert.deepEqual([r.woken, r.limited], [[c.meta.id], [b.meta.id]]);
  await idle(a, b, c);
});

test('chain cap counts both directions of a pair, a user message to either arbiter resets it', async () => {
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

test('create_workspace is refused after an urgent wake and after mail from another workspace', async () => {
  const a = addWorkspace('ua'), b = addWorkspace('ub'), c = addWorkspace('uc');
  const texts = (w: typeof a) => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string);
  const create = (name: string) => `tool mcp__jarvis__create_workspace ${JSON.stringify({ name, task: 'x' })}\nresult`;
  // urgent wake: the woken turn runs the indented lines of the message
  a.tellWorkspace([b.meta.id], `go\n${create('woken child').replace(/^/gm, '  ')}`, true);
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
  const bLog = join(tmp, 'data', 'jarvis', 'workspaces', b.meta.id, 'events.jsonl');
  const texts = () => readFileSync(bLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'text').map((e) => e.text as string);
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
