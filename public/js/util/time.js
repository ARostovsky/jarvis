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
// "17 Dec 2026 21:25:12", for a title or a place where the day is not enough.
export const fmtFull = (at) => {
  if (at == null) return '-';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '-' : `${tsDateFull.format(d)} ${tsTimeFull.format(d)}`;
};
// "running 44m", "running 1h 15m" (seconds while the first minute has not passed).
export function fmtRunning(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `running ${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `running ${m}m` : `running ${Math.floor(m / 60)}h ${m % 60}m`;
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
