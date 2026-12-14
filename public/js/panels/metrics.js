import { arr, h } from '../util/dom.js';
import { pnBtn } from './jobrows.js';
import { dragItem } from './metrics-drag.js';
import { groupsOn, groupsRaw, hiddenRaw, hiddenSrc, mfButton, mfLink, mfTrack, mpopSync, orderLoad, orderRaw, orderSave, ovLoad, ovRaw } from './metrics-filter.js';
import { agoText, applyOrder, fmtNum, groupsOf, shownSources, metricIds, spanLabel, spark, visibleOf, withOrder } from './metrics-model.js';

// The Metrics panel: data = { sources: [{ name, script, state: ok|stale|failed, at (ms of the last good poll), err?, metrics: [{ id, label, group?, value, unit?, state?, range?, text?, default?, always?, hint?, hist?: [[atMs, value]] }] }] }. One card per source; the left edge shows its state. Everything is built with textContent (the values come from scripts).
const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, a = {}) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
const clock = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' });
const sources = (data) => arr(data?.sources).filter((s) => s && typeof s.name === 'string').map((s) => ({ ...s, metrics: arr(s.metrics).filter((m) => m && typeof m.id === 'string') }));
const stateOf = (s) => (s.state === 'stale' || s.state === 'failed' ? s.state : 'ok');

let gid = 0;
// Line and area under it (the area fades out downwards); the end point is an HTML dot because the viewBox is stretched.
function sparkBox(m) {
  const box = h('span', 'sp'), d = spark(m.hist, m.range);
  if (!d) { box.append(h('span', 'nodata', 'no history')); return box; }
  const id = `msg${gid++}`, g = sv('linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 }), s = sv('svg', { viewBox: '0 0 100 26', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  g.append(sv('stop', { offset: '0', 'stop-color': 'currentColor', 'stop-opacity': '.32' }), sv('stop', { offset: '1', 'stop-color': 'currentColor', 'stop-opacity': '0' }));
  const defs = sv('defs');
  defs.append(g);
  s.append(defs, sv('path', { d: d.area, fill: `url(#${id})` }), sv('path', { d: d.line, class: 'ln' }));
  const dot = h('i', 'dot'); dot.style.top = `${d.y / 26 * 100}%`;
  box.append(s, dot);
  return box;
}
// The level word for the title and the screen reader: the colour is the only visible signal.
const LEVEL = { ok: 'ok', warn: 'warn', bad: 'crit' };
// st: the card state; a card that is not fresh shows no level on its numbers.
function row(m, st = 'ok') {
  const r = h('div', 'mt'), v = m.value, state = ['ok', 'warn', 'bad'].includes(m.state) ? m.state : '';
  r.append(h('span', 'lb', String(m.label ?? m.id)));
  if (typeof v === 'string' && m.text) r.append(h('span', 'txt', v));
  else if (typeof v === 'string') r.append(h('span', 'sp'), h('span', 'vl', h('span', `chip ${state || 'none'}`, v)));
  else if (typeof v === 'number' && Number.isFinite(v)) {
    if (state && st === 'ok') r.classList.add(`lv-${state}`);
    r.append(sparkBox(m));
    r.append(h('span', `vl${state === 'warn' || state === 'bad' ? ` ${state}` : ''}`, fmtNum(v), m.unit && h('small', '', String(m.unit))));
  } else r.append(h('span', 'sp'), h('span', 'vl nil', '-'));
  const shown = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? `${fmtNum(v)}${m.unit ? ` ${m.unit}` : ''}` : '';
  const level = r.className.includes('lv-') ? LEVEL[state] : '';
  if (level) { r.setAttribute('role', 'group'); r.setAttribute('aria-label', `${m.label ?? m.id}: ${shown}, ${level}`); }
  r.title = `${m.label ?? m.id}${shown ? `: ${shown}` : ''}${level ? ` (${level})` : ''}${typeof m.hint === 'string' && m.hint ? `\n${m.hint}` : ''}`; // the tile cuts a long label or value: the title has both, then the script's hint
  return r;
}
// The line under the card title: why the values are not fresh.
function note(s, st) {
  if (st === 'ok') return '';
  const why = String(s.err ?? '').replace(/[.\s]+$/, ''), tail = s.metrics.length ? ' Showing last values.' : '';
  return st === 'failed' ? `Poll failed${why ? `: ${why}` : ''}.${tail}` : `${why || 'No fresh poll'}.${tail}`;
}
function card(s, graphs, over, foot, groups, ctx, names) {
  const st = stateOf(s), vis = applyOrder(visibleOf(s, over), metricIds(orderLoad(), s.name), (m) => m.id), c = h('div', `ms st-${st}`), live = Number.isFinite(s.at);
  c.dataset.src = s.name;
  const ago = live && st !== 'ok' ? h('span', 'ago', `, ${agoText(Date.now() - s.at)}`) : null;
  if (ago) ago.dataset.at = String(s.at);
  const nm = h('span', 'ms-name', s.name); if (s.script) nm.title = String(s.script); // the script file is only a tooltip
  const hd = h('div', 'ms-h', nm, live && h('span', 'ms-time', clock.format(s.at), ago));
  c.append(hd);
  hd.prepend(dragItem({ kind: 's', box: c, grab: hd, key: s.name, scope: undefined, group: undefined, full: undefined, label: s.name, shown: () => names, saved: () => orderLoad().s, save: (ids) => { orderSave(withOrder(orderLoad(), 's', '', ids)); ctx.rerender(); }, ctx }));
  const n = note(s, st);
  if (n) c.append(h('div', 'ms-err', n));
  if (!vis.length) c.append(h('div', 'ms-empty', 'No metric shown'));
  const flat = vis.map((m) => m.id), saved = () => metricIds(orderLoad(), s.name);
  const full = () => [...flat, ...saved().filter((k) => !flat.includes(k))]; // headers on: the whole order, a move stays inside its group
  const tile = (m) => {
    const r = row(m, st), g = groups ? m.group || '' : undefined;
    r.prepend(dragItem({ kind: 'm', box: r, grab: r, key: m.id, scope: s.name, group: g, label: String(m.label ?? m.id), shown: () => (groups ? vis.filter((x) => (x.group || '') === g).map((x) => x.id) : flat), saved, full: groups ? full : undefined, save: (ids) => { orderSave(withOrder(orderLoad(), 'm', s.name, ids)); ctx.rerender(); }, ctx }));
    return r;
  };
  if (groups) {
    for (const [g, ms] of groupsOf(vis)) {
      if (g) c.append(h('div', 'grp', h('span', '', String(g))));
      for (const m of ms) c.append(tile(m));
    }
  } else for (const m of vis) c.append(tile(m)); // no headers: the metrics in the saved order, else the script's own
  const ft = h('div', 'ft', foot(s, vis.length));
  if (graphs && vis.some((m) => arr(m.hist).length > 1)) ft.append(h('span', 'ax', h('span', '', spanLabel(s)), h('span', '', 'now')));
  c.append(ft);
  return c;
}
setInterval(() => { document.querySelectorAll('#panels .ms .ago[data-at]').forEach((e) => { e.textContent = `, ${agoText(Date.now() - Number(e.dataset.at))}`; }); }, 30000); // "14 min ago" moves without a new poll

export const metrics = {
  rank: 12,
  summary(data) {
    const s = shownSources(sources(data), hiddenSrc()), failed = s.filter((x) => x.state === 'failed').length, stale = s.filter((x) => x.state === 'stale').length;
    return [failed && `${failed} failed`, stale && `${stale} stale`, `${s.length} source${s.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  },
  buttons(data, status, act, ctx) {
    const on = ctx.ui.graphs !== false, b = pnBtn('Graphs', () => { ctx.setUi({ graphs: on ? false : undefined }); ctx.rerender(); });
    b.setAttribute('aria-pressed', String(on)); b.title = on ? 'Hide the graphs' : 'Show the graphs';
    return [b, mfButton(ctx.panelId, shownSources(sources(data), hiddenSrc()), ctx)];
  },
  deps: (data, id) => ovRaw(id) + hiddenRaw() + groupsRaw() + orderRaw(), // the filter overrides, the hidden sources and the order are part of the redraw signature
  after: mpopSync,
  render(el, data, status, act, ctx) {
    mfTrack(ctx);
    const graphs = ctx.ui.graphs !== false, all = applyOrder(shownSources(sources(data), hiddenSrc()), orderLoad().s, (x) => x.name), names = all.map((x) => x.name), over = ovLoad(ctx.panelId), groups = groupsOn(), list = h('div', `ms-list${graphs ? '' : ' no-spark'}`);
    list.ondragleave = (ev) => { if (!list.contains(ev.relatedTarget)) list.querySelectorAll('.mo-before, .mo-after').forEach((x) => x.classList.remove('mo-before', 'mo-after')); }; // the pointer left the panel: no stale drop mark
    for (const s of all) list.append(card(s, graphs, over, (src, n) => mfLink(ctx.panelId, src, n, ctx, all), groups, ctx, names));
    el.append(list);
  },
};
