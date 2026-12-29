import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// The Simple side's reverse mapping (public/js/crons-pick.js): an expression one of the five
// patterns wrote maps back into picker state, everything else is raw mode (the Custom seat).
const P: any = await import(pathToFileURL(resolve('public/js/crons-pick.js')).href);

test('pickOf: the hourly reverse, the every-hour star maps back to the Hourly seat with its minute', () => {
  assert.deepEqual(P.pickOf('30 * * * *'), { id: 'hourly', hh: '9', mm: '30' });
  assert.deepEqual(P.pickOf('0 * * * *'), { id: 'hourly', hh: '9', mm: '0' });
  assert.deepEqual(P.pickOf('05 * * * *'), { id: 'hourly', hh: '9', mm: '5' }); // leading zero normalized away
});

test('pickOf: the other four patterns map back, everything else is raw mode', () => {
  assert.deepEqual(P.pickOf('*/5 * * * *'), { id: '5min', hh: '9', mm: '0' });
  assert.deepEqual(P.pickOf('*/15 * * * *'), { id: '15min', hh: '9', mm: '0' });
  assert.deepEqual(P.pickOf('0 9 * * *'), { id: 'daily', hh: '9', mm: '0' });
  assert.deepEqual(P.pickOf('30 14 * * 1-5'), { id: 'weekdays', hh: '14', mm: '30' });
  assert.equal(P.pickOf('*/29 * * * *'), null); // not one of the five
  assert.equal(P.pickOf('30 14 28 2 *'), null); // a pinned date
  assert.equal(P.pickOf('30 * * 1 *'), null); // hourly-like but not every day-of-month
  assert.equal(P.pickOf('* * * * *'), null); // every minute: the mm field is not a plain number
  assert.equal(P.pickOf(''), null);
  assert.equal(P.pickOf(undefined), null);
  assert.equal(P.pickOf('0 9 * * * *'), null); // 6 fields
});

test('pickOf: comma-separated fields are never one of the five, so no expression of lists claims Simple', () => {
  assert.equal(P.pickOf('0 6,18 * * *'), null); // an hour list: twice daily, no preset writes it
  assert.equal(P.pickOf('0,30 9 * * *'), null); // a minute list
  assert.equal(P.pickOf('*/5 * * * 1,3'), null); // a day-of-week list
  assert.deepEqual(P.pickOf('15 8 * * *'), { id: 'daily', hh: '8', mm: '15' }); // a genuinely Simple daily
});
