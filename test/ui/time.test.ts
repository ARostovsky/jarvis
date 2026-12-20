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

test('fmtStamp: the exact DD-MM-YYYY HH:mm of the Approved rows', () => {
  assert.equal(T.fmtStamp(at(2026, 11, 18, 14, 2)), '18-12-2026 14:02');
  assert.equal(T.fmtStamp(at(2027, 0, 3, 9, 5)), '03-01-2027 09:05');
});

test('fmtRunning: seconds, minutes, hours and days, zero-padded under a bigger unit', () => {
  assert.equal(T.fmtRunning(0), 'running 0s');
  assert.equal(T.fmtRunning(42000), 'running 42s');
  assert.equal(T.fmtRunning(60 * 44000), 'running 44m');
  assert.equal(T.fmtRunning(75 * 60000), 'running 1h 15m');
  assert.equal(T.fmtRunning(65 * 60000), 'running 1h 05m'); // the minutes pad under the hour tier
  assert.equal(T.fmtRunning(30 * 3600000), 'running 1d 06h 00m'); // a day and the padded hours and minutes
  assert.equal(T.fmtRunning(-5), 'running 0s'); // a clock skew must not print a negative span
});

test('fmtRunning: the longest running span of a list picks one tier for every row of it', () => {
  const M = 60000, H = 3600000;
  // all under a minute: seconds, a single-digit one pads with a zero when the longest span reaches the tens
  assert.equal(T.fmtRunning(5000, 42000), 'running 05s');
  assert.equal(T.fmtRunning(5000, 8000), 'running 5s'); // nothing reaches the tens: no padding
  // one minute or more anywhere: every row shows minutes, a shorter one rounds to 0m, single digits pad
  assert.equal(T.fmtRunning(3 * M, 47 * M), 'running 03m');
  assert.equal(T.fmtRunning(30 * 1000, 47 * M), 'running 00m');
  assert.equal(T.fmtRunning(3 * M, 9 * M), 'running 3m'); // the longest span is single-digit too: no padding
  // one hour or more anywhere: hours with zero-padded minutes everywhere
  assert.equal(T.fmtRunning(47 * M, 65 * M), 'running 0h 47m');
  assert.equal(T.fmtRunning(65 * M, 65 * M), 'running 1h 05m');
  assert.equal(T.fmtRunning(42 * 1000, 3 * H), 'running 0h 00m');
  // one day or more anywhere: days with padded hours and minutes everywhere
  assert.equal(T.fmtRunning(3 * H, 26 * H), 'running 0d 03h 00m');
  assert.equal(T.fmtRunning(26 * H, 26 * H), 'running 1d 02h 00m');
  assert.equal(T.fmtRunning(47 * M, 26 * H), 'running 0d 00h 47m');
});

test('fmtRunning: one width inside a tier, the single digits pad when the longest span reaches the tens', () => {
  const M = 60000;
  assert.equal(T.fmtRunning(8 * M, 48 * M), 'running 08m'); // the reported case: 8m next to 48m
  assert.equal(T.fmtRunning(48 * M, 48 * M), 'running 48m');
  assert.equal(T.fmtRunning(8 * 1000, 48 * 1000), 'running 08s'); // the same gap in the seconds tier
  assert.equal(T.fmtRunning(48 * 1000, 48 * 1000), 'running 48s');
  assert.equal(T.fmtRunning(8 * M, 8 * M), 'running 8m'); // the tens not reached: no padding
  assert.equal(T.fmtRunning(5 * 60000, 75 * 60000), 'running 0h 05m'); // the hour tier keeps its form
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
  assert.equal(T.fmtStamp(null), '-');
  assert.equal(T.fmtStamp(NaN), '-');
  assert.equal(T.fmtAge(NaN), '-');
  assert.equal(T.fmtAge(null), '-');
});
