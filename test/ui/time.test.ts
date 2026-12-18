import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// The time helpers (public/js/util/time.js): moments absolute, durations short.
const T: any = await import(pathToFileURL(resolve('public/js/util/time.js')).href);

const DAY = 86400000;
// A fixed "now" inside 3 Dec 2026 local time, so the tests do not depend on the machine's zone.
const now = new Date(2026, 11, 3, 15, 0).getTime();
const at = (y: number, mo: number, d: number, h = 12, mi = 0, s = 0) => new Date(y, mo, d, h, mi, s).getTime();

test('fmtMoment: time only today, day and month before the time on older days', () => {
  assert.equal(T.fmtMoment(at(2026, 11, 3, 9, 5), now), '09:05');
  assert.equal(T.fmtMoment(at(2026, 11, 3, 0, 5), now), '00:05'); // midnight is 00, never 24
  assert.equal(T.fmtMoment(at(2026, 11, 1, 9, 5), now), '1 Dec 09:05');
  assert.equal(T.fmtTs(at(2026, 11, 1, 9, 5), now), '1 Dec 09:05'); // the old name is an alias
});

test('fmtFull: day, month, year and seconds, for titles', () => {
  assert.equal(T.fmtFull(at(2026, 11, 17, 21, 25, 12)), '17 Dec 2026 21:25:12');
});

test('fmtRunning: seconds, minutes, then hours and minutes', () => {
  assert.equal(T.fmtRunning(0), 'running 0s');
  assert.equal(T.fmtRunning(42000), 'running 42s');
  assert.equal(T.fmtRunning(60 * 44000), 'running 44m');
  assert.equal(T.fmtRunning(75 * 60000), 'running 1h 15m');
  assert.equal(T.fmtRunning(-5), 'running 0s'); // a clock skew must not print a negative span
});

test('fmtAge: seconds, minutes, hours, days', () => {
  assert.equal(T.fmtAge(45000), '45 s');
  assert.equal(T.fmtAge(2 * 60000), '2 min');
  assert.equal(T.fmtAge(30 * 60000), '30 min');
  assert.equal(T.fmtAge(3 * 3600000), '3 h');
  assert.equal(T.fmtAge(2 * DAY), '2 days');
  assert.equal(T.fmtAge(9 * DAY), '9 days');
});

test('a missing or malformed stamp renders a dash, never a crash', () => {
  assert.equal(T.fmtMoment(null, now), '-');
  assert.equal(T.fmtMoment(NaN, now), '-');
  assert.equal(T.fmtMoment(Date.parse('not a date'), now), '-');
  assert.equal(T.fmtFull(NaN), '-');
  assert.equal(T.fmtAge(NaN), '-');
  assert.equal(T.fmtAge(null), '-');
});
