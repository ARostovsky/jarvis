import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitRestart } from '../../src/server/restart-outcome.ts';

// A probe script: each poll takes the next answer, the last one repeats (-1 = a 503 while the restart runs, 0 = no answer).
const of = (...answers: number[]) => { let i = 0; return () => Promise.resolve(answers[Math.min(i++, answers.length - 1)]); };
const never = () => new Promise<number>(() => {}); // a probe that never answers

test('a new pid: the handoff succeeded', async () => {
  // 503s through the drain, a short gap where nothing answers, then the new server.
  assert.deepEqual(await waitRestart(11, of(-1, -1, 0, 12), 1000, undefined, 1), { pid: 12 });
});

test('the old pid answers again: the restart was aborted', async () => {
  assert.equal(await waitRestart(11, of(-1, -1, 11), 1000, undefined, 1), 'aborted');
});

test('nothing ever answers: the timeout reports the same abort', async () => {
  assert.equal(await waitRestart(11, of(0), 20, undefined, 1), 'aborted');
});

test('cancelled between rounds: the outcome stays unknown', async () => {
  assert.equal(await waitRestart(11, never, 1000, () => true, 1), 'cancelled');
});
