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
const tick = () => new Promise((r) => setImmediate(r));
// A queue at a process cap of one: a held run keeps the cap full, so later entries wait and the tick paces them.
// `hold: false` entries run without a promise, the way a quick command does: they free the cap at once.
function setup(o: { tickS?: (type: string, m?: number) => number; maxActive?: number } = {}) {
  const c = fakeClock(), fired: string[] = [], release: (() => void)[] = [];
  const q = createRunnerQueue({ clock: c.clock, tickS: o.tickS ?? (() => 2), maxActive: () => o.maxActive ?? 1 });
  const put = (type: string, runnerId: string, kind: Kind = 'fast', opts: { hold?: boolean; drop?: () => void } = {}) =>
    q.enqueue({
      type, runnerId, kind, drop: opts.drop,
      run: opts.hold === false
        ? () => { fired.push(`${c.clock.now()}:${type}:${runnerId}:${kind}`); }
        : () => { fired.push(`${c.clock.now()}:${type}:${runnerId}:${kind}`); return new Promise<void>((r) => release.push(r)); },
    });
  return { c, q, fired, release, put };
}

test('entries waiting behind a capped one dispatch one per tick, at 0, 2 and 4 seconds', async () => {
  const { c, fired, release, put } = setup();
  put('A', 'r1'); // held: the cap stays full
  put('A', 'r2', 'fast', { hold: false }); put('A', 'r3', 'fast', { hold: false });
  assert.deepEqual(fired, ['0:A:r1:fast'], 'the cap holds the rest');
  c.advance(2000);
  release[0](); await tick();
  assert.deepEqual(fired.slice(1), ['2000:A:r2:fast']);
  c.advance(1999); assert.equal(fired.length, 2);
  c.advance(1); assert.deepEqual(fired.slice(2), ['4000:A:r3:fast']);
  c.advance(10_000); assert.equal(fired.length, 3);
  assert.equal(c.timers(), 0, 'an empty queue holds no timer');
});

test('an entry arriving after the queue drained dispatches at once, not a tick later', async () => {
  const { c, fired, release, put } = setup();
  put('A', 'r1');
  release[0](); await tick();
  c.advance(2 * 2000); // r1 dispatched at 0, the queue has been drained for two ticks
  put('A', 'r2');
  assert.deepEqual(fired, ['0:A:r1:fast', '4000:A:r2:fast'], 'the drained queue restarted the clock: r2 waits nothing');
  put('A', 'r3', 'fast', { hold: false }); // r2 holds the cap: r3 waits behind it
  release[1](); await tick();
  assert.deepEqual(fired.slice(2), ['4000:A:r3:fast'], 'a freed cap dispatches at once too');
  put('A', 'r4', 'fast', { hold: false }); // queues behind nothing: dispatches at once
  assert.deepEqual(fired.slice(3), ['4000:A:r4:fast']);
  release[1](); await tick();
  assert.equal(c.timers(), 0);
});

test('another type has its own queue and tick', async () => {
  const { c, fired, release, put } = setup({ tickS: (type) => (type === 'A' ? 2 : 5) });
  put('A', 'a1'); // held at 0
  put('A', 'a2', 'fast', { hold: false }); put('B', 'b1'); put('B', 'b2', 'fast', { hold: false });
  c.advance(2000);
  release[0](); await tick();
  assert.deepEqual(fired.slice(1), ['2000:A:a2:fast', '2000:B:b1:fast'], 'the freed cap serves both types at once');
  release[1](); await tick(); // b1 done: b2 waits B's own 5 s tick, not A's 2 s
  c.advance(4999); assert.equal(fired.length, 3, 'b2 waits out the 5 s tick of its own type');
  c.advance(1); assert.deepEqual(fired.slice(3), ['7000:B:b2:fast']);
  assert.equal(c.timers(), 0);
});

test('a runner already waiting with the same kind is not added again; another kind and the same key after dispatch are', async () => {
  const { c, fired, release, put } = setup();
  assert.equal(put('A', 'r0'), true); // held: the cap stays full
  assert.equal(put('A', 'r1', 'fast', { hold: false }), true); // waits at the cap
  assert.equal(put('A', 'r1', 'fast', { hold: false }), false, 'duplicate');
  assert.equal(put('A', 'r1', 'slow', { hold: false }), true, 'another kind waits on its own');
  release[0](); await tick();
  c.advance(2000); // r1 fast at 2000, r1 slow due at 4000
  c.advance(2000); // r1 slow at 4000, the queue drains there
  assert.equal(put('A', 'r1', 'fast', { hold: false }), true, 'dispatched: the same key enqueues again');
  c.advance(10_000);
  assert.deepEqual(fired.map((f) => f.split(':').slice(2).join(':')), ['r0:fast', 'r1:fast', 'r1:slow', 'r1:fast']);
  assert.equal(c.timers(), 0);
});

test('removeRunner drops the waiting entries of that runner only and calls their drop', async () => {
  const { c, q, fired, release, put } = setup();
  const dropped: string[] = [];
  put('A', 'r1'); // held: the cap stays full
  put('A', 'r2', 'fast', { hold: false });
  put('A', 'r2', 'slow', { hold: false, drop: () => dropped.push('r2 slow') });
  put('A', 'r3', 'fast', { hold: false });
  q.removeRunner('r2');
  assert.deepEqual(dropped, ['r2 slow']);
  assert.equal(q.waiting('r2'), false);
  release[0](); await tick();
  assert.deepEqual(fired.map((f) => f.split(':')[2]), ['r1', 'r3'], 'a freed cap dispatches the survivor at once');
  assert.equal(put('A', 'r2', 'fast', { hold: false }), true, 'a dropped key can be enqueued again');
  c.advance(10_000);
  assert.deepEqual(fired.map((f) => f.split(':')[2]).at(-1), 'r2');
  assert.equal(c.timers(), 0);
});

test('setTick re-arms the timer and keeps the order; a drained queue restarts the clock', async () => {
  const { c, q, fired, release, put } = setup({ tickS: () => 10 });
  put('A', 'r1'); // held at 0
  put('A', 'r2', 'fast', { hold: false }); put('A', 'r3', 'fast', { hold: false });
  c.advance(1000);
  q.setTick('A', 10);
  c.advance(5000); assert.equal(fired.length, 1, 'the tick override does not free a full cap');
  release[0](); await tick();
  assert.equal(fired.at(-1), '6000:A:r2:fast', 'a freed cap dispatches at once, not a tick later');
  c.advance(4000); assert.equal(fired.length, 2, 'r3 waits out the tick since r2');
  c.advance(6000); assert.deepEqual(fired.slice(2), ['16000:A:r3:fast']);
  q.setTick('A', undefined);
  assert.equal(q.tickS('A'), 10, 'the override is cleared');
  c.advance(500);
  put('A', 'r4', 'fast', { hold: false });
  assert.equal(fired.at(-1), '16500:A:r4:fast', 'the queue drained: the clock restarted, no tick to wait out');
  assert.equal(c.timers(), 0, 'an empty queue holds no timer');
});

test('the manifest tick of the latest enqueue is used when no override is set', async () => {
  const c = fakeClock(), fired: number[] = [], release: (() => void)[] = [];
  const q = createRunnerQueue({ clock: c.clock, tickS: (_t, m) => m ?? 1, maxActive: () => 1 });
  const job = (id: string, hold: boolean) => q.enqueue({ type: 'A', runnerId: id, kind: 'fast', tickS: 3, run: hold ? () => { fired.push(c.clock.now()); return new Promise<void>((r) => release.push(r)); } : () => { fired.push(c.clock.now()); } });
  job('a', true); job('b', false); job('c', false); // a runs, b and c wait at the cap
  c.advance(10_000);
  release[0](); await tick();
  assert.deepEqual(fired.slice(0, 2), [0, 10_000], 'a freed cap dispatches b at once');
  c.advance(10_000);
  assert.deepEqual(fired.slice(2), [13_000], 'c paces by the 3 s manifest tick behind b');
  assert.equal(c.timers(), 0);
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
  release[3](); release[4](); await new Promise((r) => setImmediate(r));
});

test('a capped entry retries on a timer, so a cap freed or raised without a settle is still seen promptly', async () => {
  const c = fakeClock(), started: string[] = [], release: (() => void)[] = [];
  let cap = 1;
  const q = createRunnerQueue({ clock: c.clock, tickS: () => 1, maxActive: () => cap });
  const job = (id: string) => q.enqueue({ type: 'A', runnerId: id, kind: 'fast', run: () => { started.push(id); return new Promise<void>((r) => release.push(r)); } });
  job('r1'); job('r2');
  c.advance(10_000);
  assert.deepEqual(started, ['r1'], 'r2 waits at the full cap, not for a settle');
  cap = 2; // the cap is raised: no process settles, only the retry timer can see it
  c.advance(1000);
  assert.deepEqual(started, ['r1', 'r2'], 'the retry timer dispatched the waiting entry');
  release[0](); release[1]();
  await new Promise((r) => setImmediate(r));
  assert.equal(c.timers(), 0, 'an empty queue holds no timer');
});

test('request resolves with the value, and with ran false for a duplicate or a removed runner', async () => {
  const { c, q, release } = setup();
  const e = { type: 'A', kind: 'fast' as Kind };
  const hold = q.request({ ...e, runnerId: 'r0' }, () => new Promise<number>((r) => release.push(() => r(0)))); // runs and holds the cap
  const first = q.request({ ...e, runnerId: 'r1' }, async () => 7); // waits at the cap
  const w = q.request({ ...e, runnerId: 'r2' }, async () => 1);
  const waiting = q.request({ ...e, runnerId: 'r3' }, async () => 2);
  assert.deepEqual(await q.request({ ...e, runnerId: 'r3' }, async () => 3), { ran: false }, 'duplicate');
  q.removeRunner('r3');
  assert.deepEqual(await waiting, { ran: false }, 'removed');
  release[0](); await tick();
  assert.deepEqual(await first, { ran: true, value: 7 });
  c.advance(2000);
  assert.deepEqual(await w, { ran: true, value: 1 });
});
