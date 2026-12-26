// Validation of what a metric collector prints. The output is untrusted: every field is checked, a bad field is dropped or nulled with a warning, and nothing here throws.
// The row cap is limits.maxRows in metric-collectors.json; MAX_METRICS is its default.
import { getCollectorConfig } from './metric-collectors-config.ts';
export const MAX_METRICS = 200;
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/; // no "/", so "<source>/<id>" stays unambiguous
export const METRIC_STATES = ['ok', 'warn', 'bad'] as const;
export type MetricState = (typeof METRIC_STATES)[number];
export type Value = number | string | null;
export type Metric = {
  id: string; label: string; value: Value;
  group?: string; unit?: string; state?: MetricState; range?: [number, number];
  text?: boolean; default?: boolean; always?: boolean; hint?: string;
  headline?: boolean; // the dialog strip shows this metric as the headline value; an older Jarvis that does not know the field warns and ignores it
};
export type Parsed = { ok: true; metrics: Metric[]; checked?: string; warnings: string[] } | { ok: false; error: string };

const KNOWN = new Set(['id', 'label', 'value', 'group', 'unit', 'state', 'range', 'text', 'default', 'always', 'hint', 'headline']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
const short = (s: string) => (s.length > 30 ? `${s.slice(0, 30)}...` : s);

export function parseMetrics(stdout: string): Parsed {
  let o: unknown;
  try { o = JSON.parse(stdout); } catch { return { ok: false, error: 'output is not valid JSON' }; }
  if (!isObj(o)) return { ok: false, error: 'output is not a JSON object' };
  if (o.schema !== undefined && o.schema !== 1) return { ok: false, error: `metric collector speaks schema ${short(String(o.schema))}, Jarvis knows 1` };
  if (!Array.isArray(o.metrics)) return { ok: false, error: 'output has no "metrics" array' };
  const warnings: string[] = [], seen = new Set<string>(), unknown = new Set<string>(), metrics: Metric[] = [];
  const warn = (w: string) => { if (warnings.length < 50 && !warnings.includes(w)) warnings.push(w); };
  const maxRows = getCollectorConfig().limits.maxRows;
  if (o.metrics.length > maxRows) warn(`more than ${maxRows} metrics, the rest are dropped`);
  for (const [i, r] of o.metrics.slice(0, maxRows).entries()) {
    if (!isObj(r)) { warn(`metric ${i + 1} dropped (not an object)`); continue; }
    const id = r.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) { warn(`metric ${i + 1} dropped (id must match ${ID_RE.source})`); continue; }
    if (seen.has(id)) { warn(`metric ${id}: duplicate id dropped`); continue; }
    const label = typeof r.label === 'string' ? plain(r.label) : '';
    if (!label) { warn(`metric ${id} dropped (label must be a non-empty string)`); continue; }
    seen.add(id);
    const m: Metric = { id, label: label.slice(0, 80), value: null };
    if (label.length > 80) warn(`metric ${id}: label cut to 80 characters`);
    for (const k of Object.keys(r)) if (!KNOWN.has(k) && !unknown.has(k)) { unknown.add(k); warn(`unknown metric field "${short(k)}" ignored`); }
    const text = r.text === true;
    if (r.text !== undefined && typeof r.text !== 'boolean') warn(`metric ${id}: text must be true or false`);
    const v = r.value;
    if (typeof v === 'number' && Number.isFinite(v)) m.value = v;
    else if (typeof v === 'string') { if (v.length <= (text ? 1000 : 200)) m.value = plain(v); else warn(`metric ${id}: value is longer than ${text ? 1000 : 200} characters, set to null`); }
    else if (v !== null && v !== undefined) warn(`metric ${id}: value must be a finite number, text or null, set to null`);
    for (const [k, cap] of [['group', 60], ['unit', 16], ['hint', 300]] as const) {
      const x = r[k];
      if (x === undefined) continue;
      const s = typeof x === 'string' ? plain(x) : '';
      if (s && s.length <= cap) m[k] = s; else warn(`metric ${id}: ${k} dropped (text of at most ${cap} characters)`);
    }
    if (r.state !== undefined) { if ((METRIC_STATES as readonly unknown[]).includes(r.state)) m.state = r.state as MetricState; else warn(`metric ${id}: state dropped (ok, warn or bad)`); }
    if (r.range !== undefined) {
      const g = r.range;
      if (Array.isArray(g) && g.length === 2 && g.every((n) => typeof n === 'number' && Number.isFinite(n)) && g[0] < g[1]) m.range = [g[0], g[1]];
      else warn(`metric ${id}: range dropped (two finite numbers, min below max)`);
    }
    if (text) m.text = true;
    for (const k of ['default', 'always', 'headline'] as const) {
      if (r[k] === undefined) continue;
      if (typeof r[k] !== 'boolean') warn(`metric ${id}: ${k} must be true or false`); else m[k] = r[k] as boolean;
    }
    if (m.always) delete m.default; // a metric that is always shown cannot be off by default
    metrics.push(m);
  }
  let checked: string | undefined;
  if (o.checked !== undefined) { if (typeof o.checked === 'string' && o.checked.length <= 40 && Number.isFinite(Date.parse(o.checked))) checked = o.checked; else warn('checked dropped (ISO time expected)'); }
  for (const k of Object.keys(o)) if (k !== 'schema' && k !== 'metrics' && k !== 'checked' && !unknown.has(`top:${k}`)) { unknown.add(`top:${k}`); warn(`unknown output field "${short(k)}" ignored`); }
  return { ok: true, metrics, checked, warnings };
}
