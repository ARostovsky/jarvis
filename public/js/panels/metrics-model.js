// Pure helpers of the Metrics panel: no DOM (only the pure time helpers), so node can test them. A source is { name, metrics: [{ id, default?, always?, hist? ... }] } as the server sends it.
import { fmtAge, fmtMoment } from '../util/time.js';

// ---- panel on/off ----
// The panel id: the Metrics panel is off until switched on, and the switch lives in the per-workspace server config (metrics-ui.json, see metrics-ui.js).
export const METRICS_PANEL = 'metrics';

// ---- source selection ----
// Inside the panel each workspace hides sources of its own: a list of source names (not the visible ones, so a new source shows by default). Names of removed sources are ignored.
export const shownSources = (sources, hidden) => sources.filter((s) => !hidden.includes(s.name));
export const withSrcHidden = (hidden, name, hide) => [...hidden.filter((x) => x !== name), ...(hide ? [name] : [])];

// ---- visibility ----
// What the user changed against the script's own defaults is kept as { "<source>/<metric id>": true | false }; a metric the script marks `default: false` is hidden until switched on, `always` never hides.
export const mkey = (src, m) => `${src.name}/${m.id}`;
export const dflt = (m) => m.default !== false;
export const isOn = (src, m, over) => !!m.always || (Object.hasOwn(over, mkey(src, m)) ? over[mkey(src, m)] : dflt(m));
export const visibleOf = (src, over) => (Array.isArray(src.metrics) ? src.metrics : []).filter((m) => isOn(src, m, over));
export const knownKeys = (sources) => new Set(sources.flatMap((s) => (Array.isArray(s.metrics) ? s.metrics : []).map((m) => mkey(s, m))));
// The overrides without the keys of metrics a source no longer has. A source that is absent or has no metrics at all (a failed poll, a restart) keeps its keys: the metrics come back.
export function pruneOver(over, sources) {
  const known = knownKeys(sources), full = new Set(sources.filter((s) => Array.isArray(s.metrics) && s.metrics.length).map((s) => s.name));
  return Object.fromEntries(Object.entries(over).filter(([k]) => known.has(k) || !full.has(k.slice(0, k.indexOf('/')))));
}
// The new overrides after switching `items` ([[source, metric]]) on or off: only a difference from the default is kept, an `always` metric is skipped, and an override of a metric a source no longer has is dropped.
export function withOn(over, sources, items, on) {
  const next = pruneOver(over, sources);
  for (const [s, m] of items) {
    if (m.always) continue;
    if (on === dflt(m)) delete next[mkey(s, m)]; else next[mkey(s, m)] = on;
  }
  return next;
}
// The overrides without the keys of `sources` (back to the script defaults for those); the others stay.
export const withReset = (over, all, sources) => {
  const mine = knownKeys(sources);
  return Object.fromEntries(Object.entries(pruneOver(over, all)).filter(([k]) => !mine.has(k)));
};
// The metrics in buckets by group, in order of first use; ungrouped metrics are one bucket of their own with group ''. [[group, [metric]]]
export const groupsOf = (metrics) => {
  const by = new Map();
  for (const m of metrics) { const g = m.group || ''; by.has(g) ? by.get(g).push(m) : by.set(g, [m]); }
  return [...by];
};

// ---- order ----
// The user's order is kept per workspace as ids only: { s: [source names], m: { "<source>": [metric ids] } }.
// The saved ids of one source: own keys only, a source may be named `constructor` or `toString`.
export const metricIds = (o, src) => (Object.hasOwn(o.m, src) ? o.m[src] : []);
export const orderEmpty = (o) => !o.s.length && !Object.keys(o.m).length;
// The items in the saved order: those whose key is saved first (in saved order), the others after them in their own order. Saved ids that match no item are ignored.
export function applyOrder(items, ids, key) {
  const rank = new Map(ids.map((k, i) => [k, i]));
  return [...items.filter((x) => rank.has(key(x))).sort((a, b) => rank.get(key(a)) - rank.get(key(b))), ...items.filter((x) => !rank.has(key(x)))];
}
// The new saved list after `from` moved before or after `to`, both in `shown` (the ids on screen, in order). Saved ids that are not on screen (hidden sources or metrics) keep their place behind the shown ones. null when nothing moves.
export function reorder(shown, saved, from, to, after) {
  if (from === to || !shown.includes(from) || !shown.includes(to)) return null;
  const moved = shown.filter((k) => k !== from);
  moved.splice(moved.indexOf(to) + (after ? 1 : 0), 0, from);
  return [...moved, ...saved.filter((k) => !moved.includes(k))];
}
// `moved` is a new order of `subset` (ids that sit among the others of `all`): put them back into the slots the subset had, so every other id keeps its place.
export function inSlots(all, subset, moved) {
  const it = moved.values(), set = new Set(subset);
  return all.map((k) => (set.has(k) ? it.next().value : k));
}
// Headers on, `from` (of the group `own`) dropped before or after a tile of the group `other`: the whole group moves
// to the target group's edge in the flat order, and `from` lands at the end of its group that faces the drop (all:
// every shown id plus the hidden saved ones, in flat order; own and other in their rendered order). Rendering buckets
// the groups by first use in this order, so the group hops over the target group and `from` sits at the boundary the
// user dropped it on. null when `from` is not of `own` or `other` is not in `all`.
export function regroup(all, own, other, from, after) {
  if (!own.includes(from)) return null;
  const rest = all.filter((k) => !own.includes(k)), there = other.filter((k) => rest.includes(k));
  if (!there.length) return null;
  const i = after ? rest.indexOf(there[there.length - 1]) + 1 : rest.indexOf(there[0]);
  const moved = own.filter((k) => k !== from);
  return [...rest.slice(0, i), ...(after ? [from, ...moved] : [...moved, from]), ...rest.slice(i)];
}
// One step of the keyboard: `id` one place up (-1) or down (1) the shown list; null at the edge.
export function nudge(shown, saved, id, dir) {
  const i = shown.indexOf(id), to = shown[i + dir];
  return i < 0 || to === undefined ? null : reorder(shown, saved, id, to, dir > 0);
}
// kind 's': the order of the sources, 'm': the metrics of source `src`.
export const withOrder = (o, kind, src, ids) => (kind === 's' ? { ...o, s: ids } : { ...o, m: { ...o.m, [src]: ids } });
// No source: forget the whole order; with one: forget only the metric order of that source.
export const withoutOrder = (o, src) => { if (src === undefined) return { s: [], m: {} }; const { [src]: _, ...m } = o.m; return { ...o, m }; };

// ---- numbers ----
// Thousands separator, at most one decimal.
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const fmtNum = (v) => nf.format(v);

// ---- sparkline ----
export const VW = 100, VH = 26, PAD = 3;
// The drawing of one metric: { line, area, y, pts } in the 100 x 26 box, or null when it has fewer than two usable points. hist = [[atMs, value], ...]; x follows the time (the older points are bucket averages, not evenly spaced), y the metric's `range` when it has one, else the min and max of the points; a series with no spread sits in the vertical middle, not on the bottom line (pts: the drawn points, for the tooltip).
export function spark(hist, range) {
  const pts = (Array.isArray(hist) ? hist : []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return null;
  const t0 = pts[0][0], dt = pts.at(-1)[0] - t0 || 1, vs = pts.map((p) => p[1]);
  const min = range ? range[0] : Math.min(...vs), max = range ? range[1] : Math.max(...vs), r = max - min || 1, flat = max === min;
  const xy = pts.map((p) => [(p[0] - t0) / dt * VW, flat ? VH / 2 : VH - PAD - Math.min(Math.max((p[1] - min) / r, 0), 1) * (VH - 2 * PAD)]);
  const line = xy.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(' ');
  return { line, area: `${line} L${VW} ${VH} L0 ${VH} Z`, y: xy.at(-1)[1], pts: xy };
}
// The time of point i for the sparkline tooltip: the sample's own time when the history holds it, else one poll period per step back from the last sample.
export function pointTime(hist, i, pollS = 60) {
  const pts = Array.isArray(hist) ? hist : [], at = pts[i]?.[0], last = pts.at(-1)?.[0];
  return Number.isFinite(at) ? at : Number.isFinite(last) ? last - (pts.length - 1 - i) * pollS * 1000 : NaN;
}
// The axis label at the left end: the real span of the longest history of the source, "-30 min" or "-6 h".
export function spanLabel(src) {
  const t = (Array.isArray(src.metrics) ? src.metrics : []).flatMap((m) => (Array.isArray(m.hist) && m.hist.length > 1 ? [m.hist.at(-1)[0] - m.hist[0][0]] : []));
  const min = Math.round(Math.max(0, ...t) / 60000);
  return min < 120 ? `-${Math.max(min, 1)} min` : `-${Math.round(min / 60)} h`;
}
// The card time of a sample: "just now" and "N min ago" on today's samples, the moment itself on older days.
export const agoText = (at, now = Date.now()) => {
  const t = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(t)) return '';
  if (new Date(t).toDateString() !== new Date(now).toDateString()) return fmtMoment(t, now);
  const s = Math.floor((now - t) / 1000);
  return s < 60 ? 'just now' : `${fmtAge(now - t)} ago`;
};
