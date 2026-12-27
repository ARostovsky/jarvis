import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronMatches, nextMatch, parseCronExpr, type CronExpr } from '../../src/crons/cron-expr.ts';

const e = (expr: string): CronExpr => {
  const p = parseCronExpr(expr);
  assert.equal(typeof p, 'object', `expected "${expr}" to parse, got: ${p}`);
  return p as CronExpr;
};
const bad = (expr: string) => assert.equal(typeof parseCronExpr(expr), 'string', `expected "${expr}" to be rejected`);
// A local Date's ms.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

test('parses the standard forms and rejects the broken ones', () => {
  assert.deepEqual([...e('*/29 * * * *').minutes].sort((a, b) => a - b), [0, 29, 58]);
  assert.deepEqual([...e('0 9 * * 1-5').hours], [9]);
  assert.deepEqual([...e('0 9 * * 1-5').dows], [1, 2, 3, 4, 5]);
  assert.deepEqual([...e('15,45 0 * * *').minutes], [15, 45]);
  assert.deepEqual([...e('15/30 * * * *').minutes], [15, 45]); // a single number with a step runs to the field end
  assert.deepEqual([...e('0 0 * * 7').dows], [0]); // 7 is Sunday
  assert.deepEqual([...e('0 0 * * 0-7').dows].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...e('0 0 * * sun,mon').dows].sort((a, b) => a - b), [0, 1]);
  assert.deepEqual([...e('0 0 1 jan,juL *').months], [1, 7]); // names, any case
  assert.deepEqual([...e('0 0 1 mar-aug *').months], [3, 4, 5, 6, 7, 8]);
  bad('* * * *'); // four fields
  bad('* * * * * *'); // six fields
  bad('60 * * * *'); // minute out of range
  bad('* 24 * * *');
  bad('0 0 0 * *'); // day of month starts at 1
  bad('0 0 * 13 *');
  bad('*/0 * * * *'); // step below 1
  bad('5-3 * * * *'); // backwards range
  bad('a * * * *'); // garbage
  bad('5/ * * * *');
});

test('nextMatch returns the next minute strictly after, with day and month skips', () => {
  const every = e('* * * * *');
  assert.equal(nextMatch(every, at(2026, 11, 30, 23, 59)), at(2026, 12, 1, 0, 0));
  assert.equal(nextMatch(e('*/15 * * * *'), at(2026, 11, 30, 10, 7)), at(2026, 11, 30, 10, 15));
  assert.equal(nextMatch(e('*/15 * * * *'), at(2026, 11, 30, 10, 15)), at(2026, 11, 30, 10, 30)); // a match minute itself is never returned
  // Weekdays 09:00: from a Friday 10:00 the next one is Monday 09:00.
  assert.equal(nextMatch(e('0 9 * * 1-5'), at(2026, 11, 27, 10, 0)), at(2026, 11, 30, 9, 0)); // 2026-11-27 is a Friday
  // Month skip: "30 14 31 3 *" is March 31 only; from April 1 the next is almost a year out.
  assert.equal(nextMatch(e('30 14 31 3 *'), at(2026, 4, 1)), at(2027, 3, 31, 14, 30));
  // Day skip: "0 0 29 2 *" from March 1 2027 finds Feb 29 2028 within its 366-day window.
  assert.equal(nextMatch(e('0 0 29 2 *'), at(2027, 3, 1)), at(2028, 2, 29, 0, 0));
});

test('nextMatch gives undefined for a schedule that fires on no day within the window', () => {
  assert.equal(nextMatch(e('0 0 30 2 *'), at(2026, 1, 1)), undefined); // Feb 30 never exists
  assert.equal(nextMatch(e('0 0 29 2 *'), at(2029, 3, 1)), undefined); // the next Feb 29 (2032) is past the window
});

test('day of month and day of week are alternatives when both are restricted (Vixie cron)', () => {
  const both = e('0 0 1 * 1'); // the 1st of the month OR any Monday
  assert.ok(cronMatches(both, at(2026, 11, 30, 0, 0))); // a Monday that is not the 1st
  assert.ok(cronMatches(both, at(2026, 12, 1, 0, 0))); // the 1st, a Tuesday
  assert.ok(!cronMatches(both, at(2026, 12, 2, 0, 0))); // a Wednesday that is not the 1st
  const dom = e('0 0 1 * *');
  assert.ok(!cronMatches(dom, at(2026, 11, 30, 0, 0)));
  assert.ok(cronMatches(dom, at(2026, 12, 1, 0, 0)));
  const dow = e('0 0 * * 1');
  assert.ok(cronMatches(dow, at(2026, 11, 30, 0, 0)));
  assert.ok(!cronMatches(dow, at(2026, 12, 1, 0, 0)));
  // nextMatch agrees with cronMatches: the both-restricted expression fires on the 1st and on Mondays.
  assert.equal(nextMatch(both, at(2026, 11, 29, 1, 0)), at(2026, 11, 30, 0, 0)); // Monday, two days before the 1st
  assert.equal(nextMatch(both, at(2026, 11, 30, 1, 0)), at(2026, 12, 1, 0, 0)); // then the 1st, not the next Monday
});

test('a field filled completely counts as a star for the day semantics', () => {
  assert.ok(e('0 0 * * 0-6').dowStar); // every day, written out
  assert.ok(!e('0 0 * * 1').dowStar);
  assert.ok(e('0 0 1-31 * *').domStar);
  assert.ok(!e('0 0 1 * *').domStar);
});
