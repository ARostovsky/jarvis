// Time helpers (moments absolute, durations short). The formatters are built once: toLocale*String builds one per call.
// English month names everywhere, 24 h clock. `now` is a parameter so tests stay deterministic.
const tsTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const tsDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const tsDateFull = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const tsTimeFull = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
// "21:25" today, "17 Dec 21:25" for an older moment. Shown by CSS from data-ts (View > Timestamps), so the text content stays as is.
// A missing or malformed stamp renders a dash (the surrounding style for no value), never a crash.
export function fmtMoment(at, now = Date.now()) {
  if (at == null) return '-'; // null would read as the epoch otherwise
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '-';
  const t = tsTime.format(d);
  return d.toDateString() === new Date(now).toDateString() ? t : `${tsDate.format(d)} ${t}`;
}
export const fmtTs = fmtMoment; // the old name, same format
// "18-12-2026 14:02": the exact stamp of the Approved rows, one format in every dialog.
export const fmtStamp = (at) => {
  if (at == null) return '-';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
// "17 Dec 2026 21:25:12", for a title or a place where the day is not enough.
export const fmtFull = (at) => {
  if (at == null) return '-';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '-' : `${tsDateFull.format(d)} ${tsTimeFull.format(d)}`;
};
// "running 44m", "running 1h 05m", "running 1d 03h 40m" (seconds while the first minute has not
// passed). One list shows one tier at a time: `max` is the longest span still running among the
// rows of that list, and it picks the unit for every row of it, so a 47m row next to a 1h row
// reads "running 0h 47m" instead of mixing formats. Without `max` the span alone picks its tier.
// Inside the seconds and minutes tiers a single-digit value pads with a zero when the longest span
// of the list reaches the tens ("running 08m" next to "running 48m"), the way the hour tier pads
// its minutes: the cells are right-aligned, so the extra digit lines the "running" word up too. A
// plain space would collapse (the cells' white-space is nowrap), a zero does not.
// `word` replaces the "running" prefix ("in line" for a row waiting at a serial step); the tier rules stay.
export function fmtRunning(ms, max = ms, word = 'running') {
  const s = Math.max(0, Math.floor(ms / 1000)), big = Math.max(0, Math.floor(max / 1000));
  const p = (n) => String(n).padStart(2, '0');
  const q = (n, hi) => (n < 10 && hi >= 10 ? p(n) : String(n));
  if (big < 60) return `${word} ${q(s, big)}s`;
  const m = Math.floor(s / 60);
  if (big < 3600) return `${word} ${q(m, Math.floor(big / 60))}m`;
  const h = Math.floor(m / 60);
  if (big < 86400) return `${word} ${h}h ${p(m % 60)}m`;
  return `${word} ${Math.floor(h / 24)}d ${p(h % 24)}h ${p(m % 60)}m`;
}
// "just now", "5 min ago", "2 h ago": how long ago a moment was (staleness of the health dot).
export function fmtAgo(at, now = Date.now()) {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min ago`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}
// "3.4 s": the length of one run, one decimal.
export const fmtTook = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
// "45 s", "2 min", "3 h", "2 days" (used as "stale 2 min"). A span that is not a number renders a dash.
export function fmtAge(ms) {
  if (!Number.isFinite(ms)) return '-';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h`;
  return `${Math.floor(s / 86400)} days`;
}
