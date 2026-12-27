// Cron expressions of the built-in scheduler: standard 5-field Vixie-cron syntax in the server's local
// time, minute precision ("M H DoM Mon DoW", e.g. "*/29 * * * *", "0 9 * * 1-5", "30 14 28 2 *").
// Pure code, no imports: parsing, matching and the next-fire search, for the store (crons.ts) and tests.
// DST: times are computed field by field in local time, so a minute skipped by a spring forward is
// never returned (the candidate rolls to the next existing minute) and a repeated autumn minute fires
// once (the earlier visit wins). A schedule that pins such an edge minute still fires every other day.

// One field's allowed values, 0-based like Date gives them (month and dow are shifted while parsing).
export type Field = Set<number>;
export type CronExpr = { minutes: Field; hours: Field; days: Field; months: Field; dows: Field; domStar: boolean; dowStar: boolean };

const RANGES: [min: number, max: number, name: string][] = [[0, 59, 'minute'], [0, 23, 'hour'], [1, 31, 'day of month'], [1, 12, 'month'], [0, 6, 'day of week']];

// "*/n", "a", "a-b", "a-b/n", "a,b,c" inside one field. Returns the values or a one-line reason.
function parseField(text: string, min: number, max: number, name: string): Field | string {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return `${name} part "${part.slice(0, 20)}" is not *, a number, a range a-b, a step */n or a list of those`;
    const [, base, from0, to0, stepText] = m;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) return `${name} step "${stepText}" must be a whole number of 1 or more`;
    let from = min, to = max;
    if (base !== '*') {
      from = Number(from0);
      to = to0 === undefined ? (stepText === undefined ? from : max) : Number(to0); // "15/30" is 15-max/30, crontab-style
      if (from < min || to > max || from > to) return `${name} "${part.slice(0, 20)}" is out of range ${min}-${max}`;
    }
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

// Parses a 5-field expression. Month names and day names are accepted, crontab-style (jan-dec,
// sun-sat, any prefix, case-insensitive); day of week 7 also means Sunday, like Vixie cron.
// Returns the expression or a one-line reason.
export function parseCronExpr(expr: string): CronExpr | string {
  const parts = expr.trim().toLowerCase().split(/\s+/);
  if (parts.length !== 5) return `expected 5 fields "minute hour day-of-month month day-of-week", got ${parts.length}`;
  // Month and day names resolve to numbers first, alone ("sun"), in lists ("jan,mar") and in ranges
  // ("mar-aug"), crontab-style; a token that is no name stays as it is and fails in the field parser.
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const named = (text: string, names: string[], offset: number): string | null => {
    if (!/[a-z]/.test(text)) return null;
    const one = (t: string): string => {
      if (/^\d+$/.test(t)) return t;
      const n = names.findIndex((w) => w.startsWith(t));
      return n < 0 ? t : String(n + offset);
    };
    return text.split(',').map((p) => p.split('-').map(one).join('-')).join(',');
  };
  const fields: Field[] = [], names = [null, null, null, [MONTHS, 1], [DAYS, 0]] as const;
  for (let i = 0; i < 5; i++) {
    let text = parts[i];
    const nm = names[i];
    if (nm) { const r = named(text, nm[0], nm[1]); if (r !== null) text = r; }
    // Day of week is parsed to 0-7 (7 is Sunday too, like Vixie cron) and normalized to 0-6 after.
    const [min, max, name] = RANGES[i];
    const f = parseField(text, min, i === 4 ? 7 : max, i === 4 ? 'day of week (0-7, 0 and 7 are Sunday)' : name);
    if (f instanceof Set) fields.push(f); else return f as string;
  }
  if (fields[4].has(7)) { fields[4].delete(7); fields[4].add(0); }
  const domStar = fields[2].size === 31, dowStar = fields[4].size === 7;
  return { minutes: fields[0], hours: fields[1], days: fields[2], months: fields[3], dows: fields[4], domStar, dowStar };
}

// True when the local time of `at` matches (Vixie semantics: a restricted day of month and a
// restricted day of week are alternatives, either may match the day; a star in one makes the other
// mandatory).
export function cronMatches(e: CronExpr, at: number): boolean {
  const d = new Date(at);
  const domOk = e.days.has(d.getDate()), dowOk = e.dows.has(d.getDay());
  const dayOk = e.domStar || e.dowStar ? domOk && dowOk : domOk || dowOk;
  return dayOk && e.months.has(d.getMonth() + 1) && e.hours.has(d.getHours()) && e.minutes.has(d.getMinutes());
}

// The first moment strictly after `afterMs` that matches, in local time at minute precision, or
// undefined when nothing matches within 366 days (a pinned date that does not recur, like Feb 30).
// Candidate minutes are stepped through with day and month skips, so even a never-matching
// expression scans only a few thousand candidates.
export const MATCH_WINDOW_MS = 366 * 24 * 3600 * 1000;

export function nextMatch(e: CronExpr, afterMs: number): number | undefined {
  const d = new Date(afterMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1); // the floor of afterMs is at or before it, so the next candidate is one minute up
  const end = afterMs + MATCH_WINDOW_MS;
  while (d.getTime() <= end) {
    if (!e.months.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    const domOk = e.days.has(d.getDate()), dowOk = e.dows.has(d.getDay());
    const dayOk = e.domStar || e.dowStar ? domOk && dowOk : domOk || dowOk;
    if (!dayOk) { d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1); continue; }
    if (e.hours.has(d.getHours()) && e.minutes.has(d.getMinutes())) return d.getTime();
    d.setMinutes(d.getMinutes() + 1);
  }
  return undefined;
}
