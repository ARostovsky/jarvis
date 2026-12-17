import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRunnerQueue, type Clock, type Kind } from '../../src/runners/runner-queue.ts';
import { beforeEach, afterEach } from 'node:test';
beforeEach(() => { mock.method(console, 'warn', () => {}); });
afterEach(() => { mock.restoreAll(); });

// A fake clock: timers fire in time order when the test moves it forward.
function fakeClock() {
  let t = 0, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: Clock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].f();
    }
    t = end;
  };
  return { clock, advance, timers: () => timers.size };
}
const setup = (extra: Parameters<typeof createRunnerQueue>[0] = {}) => {
  const c = fakeClock(), fired: string[] = [];
  const q = createRunnerQueue({ clock: c.clock, tickS: () => 2, maxActive: () => 99, ...extra });
  const put = (type: string, runnerId: string, kind: Kind = 'fast') => q.enqueue({ type, runnerId, kind, run: () => { fired.push(`${c.clock.now()}:${type}:${runnerId}:${kind}`); } });
  return { c, q, fired, put };
};

test('three runners of one type dispatch at 0, 2 and 4 seconds, one per tick', () => {
  const { c, fired, put } = setup();
  put('A', 'r1'); put('A', 'r2'); put('A', 'r3');
  assert.deepEqual(fired, ['0:A:r1:fast']);
  c.advance(1999); assert.equal(fired.length, 1);
  c.advance(1); assert.deepEqual(fired.slice(1), ['2000:A:r2:fast']);
  c.advance(2000); assert.deepEqual(fired.slice(2), ['4000:A:r3:fast']);
  c.advance(10_000); assert.equal(fired.length, 3);
  assert.equal(c.timers(), 0, 'an empty queue holds no timer');
});

test('another type has its own queue and tick', () => {
  const { c, fired, put } = setup({ tickS: (type) => (type === 'A' ? 2 : 5) });
  put('A', 'a1'); put('A', 'a2'); put('B', 'b1'); put('B', 'b2');
  assert.deepEqual(fired, ['0:A:a1:fast', '0:B:b1:fast']);
  c.advance(2000); assert.deepEqual(fired.slice(2), ['2000:A:a2:fast']);
  c.advance(3000); assert.deepEqual(fired.slice(3), ['5000:B:b2:fast']);
});

test('a runner already waiting with the same kind is not added again; another kind and the same key after dispatch are', () => {
  const { c, fired, put } = setup();
  assert.equal(put('A', 'r0'), true);
  assert.equal(put('A', 'r1'), true);
  assert.equal(put('A', 'r1'), false, 'duplicate');
  assert.equal(put('A', 'r1', 'slow'), true, 'another kind waits on its own');
  c.advance(2000);
  assert.equal(put('A', 'r1'), true, 'dispatched: the same key enqueues again');
  c.advance(10_000);
  assert.deepEqual(fired.map((f) => f.split(':').slice(2).join(':')), ['r0:fast', 'r1:fast', 'r1:slow', 'r1:fast']);
});

test('removeRunner drops the waiting entries of that runner only and calls their drop', () => {
  const { c, q, fired, put } = setup();
  const dropped: string[] = [];
  put('A', 'r1'); put('A', 'r2');
  q.enqueue({ type: 'A', runnerId: 'r2', kind: 'slow', run: () => {}, drop: () => dropped.push('r2 slow') });
  put('A', 'r3');
  q.removeRunner('r2');
  assert.deepEqual(dropped, ['r2 slow']);
  assert.equal(q.waiting('r2'), false);
  c.advance(10_000);
  assert.deepEqual(fired.map((f) => f.split(':')[2]), ['r1', 'r3']);
  assert.equal(put('A', 'r2'), true, 'a dropped key can be enqueued again');
});

test('setTick re-arms the timer and keeps the order; an idle type waits out the tick since its last dispatch', () => {
  const { c, q, fired, put } = setup();
  put('A', 'r1'); put('A', 'r2'); put('A', 'r3');
  c.advance(1000);
  q.setTick('A', 10);
  c.advance(5000); assert.equal(fired.length, 1, 'next dispatch is at 0 + 10 s now');
  c.advance(4000); assert.deepEqual(fired.slice(1), ['10000:A:r2:fast']);
  q.setTick('A', 1);
  c.advance(1000); assert.equal(fired.at(-1), '11000:A:r3:fast');
  c.advance(500);
  put('A', 'r4');
  assert.equal(fired.length, 3, 'the tick since the last dispatch has not passed');
  c.advance(500); assert.equal(fired.at(-1), '12000:A:r4:fast');
  q.setTick('A', undefined);
  assert.equal(q.tickS('A'), 2);
});

test('the manifest tick of the latest enqueue is used when no override is set', () => {
  const c = fakeClock(), fired: number[] = [];
  const q = createRunnerQueue({ clock: c.clock, tickS: (_t, m) => m ?? 1, maxActive: () => 9 });
  for (const r of ['a', 'b']) q.enqueue({ type: 'A', runnerId: r, kind: 'fast', tickS: 3, run: () => { fired.push(c.clock.now()); } });
  c.advance(10_000);
  assert.deepEqual(fired, [0, 3000]);
});

test('maxActive caps running fast and slow entries; a finished process lets the next one go, signal and start are not counted', async () => {
  const c = fakeClock(), started: string[] = [], release: (() => void)[] = [];
  const q = createRunnerQueue({ clock: c.clock, tickS: () => 1, maxActive: () => 2 });
  const job = (id: string, kind: Kind = 'fast') => q.enqueue({ type: 'A', runnerId: id, kind, run: () => { started.push(id); return new Promise<void>((r) => release.push(r)); } });
  job('r1'); job('r2'); job('r3'); job('r4');
  c.advance(10_000);
  assert.deepEqual(started, ['r1', 'r2'], 'two are running, the third waits though its tick came');
  release[0](); await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ['r1', 'r2', 'r3']);
  c.advance(1000); assert.deepEqual(started, ['r1', 'r2', 'r3'], 'still two running');
  release[1](); release[2](); await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ['r1', 'r2', 'r3', 'r4']);
  job('s1', 'signal');
  c.advance(5000);
  assert.equal(started.at(-1), 's1');
});

test('request resolves with the value, and with ran false for a duplicate or a removed runner', async () => {
  const { c, q } = setup();
  const e = { type: 'A', runnerId: 'r1', kind: 'fast' as Kind };
  const first = q.request(e, async () => 7);
  assert.deepEqual(await first, { ran: true, value: 7 });
  const w = q.request({ ...e, runnerId: 'r2' }, async () => 1);
  const waiting = q.request({ ...e, runnerId: 'r3' }, async () => 2);
  assert.deepEqual(await q.request({ ...e, runnerId: 'r3' }, async () => 3), { ran: false }, 'duplicate');
  q.removeRunner('r3');
  assert.deepEqual(await waiting, { ran: false }, 'removed');
  c.advance(2000);
  assert.deepEqual(await w, { ran: true, value: 1 });
});
