// The Crons tab's Simple side, split out of crons-setup.js (its DOM wiring runs at import, so the
// mapping could not be unit-tested in node): the five schedules people actually write, the synthesis
// of each, and its reverse. The At time feeds the hour-based picks; the minute of every pick comes
// from it too. Hourly uses only its minute (the hour is every hour by definition); Weekdays means
// Monday to Friday, 0 9 * * 1-5.

export const REPEATS = [
  { id: '5min', label: 'Every 5 minutes', at: false, expr: () => '*/5 * * * *' },
  { id: '15min', label: 'Every 15 minutes', at: false, expr: () => '*/15 * * * *' },
  { id: 'hourly', label: 'Hourly', at: true, expr: (hh, mm) => `${mm} * * * *` },
  { id: 'daily', label: 'Daily', at: true, expr: (hh, mm) => `${mm} ${hh} * * *` },
  { id: 'weekdays', label: 'Weekdays', at: true, expr: (hh, mm) => `${mm} ${hh} * * 1-5` },
];
// An expression back into picker state: { id, hh, mm } when one of the five patterns wrote it, else null
// (raw mode). Leading zeros are normalized away, the same way the synthesis writes bare numbers.
export function pickOf(expr) {
  const t = String(expr ?? '').trim().split(/\s+/);
  if (t.length !== 5) return null;
  const mm = /^([0-5]?\d)$/.exec(t[0])?.[1];
  // Hourly writes the hour as the every-hour star, which the plain-number hh pattern below cannot
  // match: it takes its own seat before the loop, with only its minute and no hour of its own.
  if (mm !== undefined && t.slice(1).every((f) => f === '*')) return { id: 'hourly', hh: '9', mm: String(Number(mm)) };
  const hh = /^([01]?\d|2[0-3])$/.exec(t[1])?.[1];
  for (const r of REPEATS) {
    if (!r.at) { if (r.expr() === t.join(' ')) return { id: r.id, hh: '9', mm: '0' }; continue; }
    if (hh !== undefined && mm !== undefined && r.expr(String(Number(hh)), String(Number(mm))) === t.join(' ')) return { id: r.id, hh: String(Number(hh)), mm: String(Number(mm)) };
  }
  return null;
}
export const atText = (hh, mm) => `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
