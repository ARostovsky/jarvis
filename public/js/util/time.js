// HH:MM local time, with the date when `at` is not from today. Shown by CSS from data-ts (View > Timestamps), so the text content stays as is.
const tsTime = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hour12: false }), tsDate = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }); // built once: toLocale*String builds a formatter per call
export function fmtTs(at, now = Date.now()) {
  const d = new Date(at), t = tsTime.format(d);
  return d.toDateString() === new Date(now).toDateString() ? t : `${tsDate.format(d)} ${t}`;
}
