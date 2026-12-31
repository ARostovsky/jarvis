import { arr, h } from '../util/dom.js';
import { pnBtn } from './jobrows.js';
import { dragItem, listMargins } from './metrics-drag.js';
import { graphsOn, groupsOn, hiddenSrc, metricsUiSig, orderLoad, orderSave, overOf, setGraphs, setGroupsOn, setSrcHidden } from './metrics-ui.js';
import { agoText, applyOrder, fmtNum, groupsOf, metricIds, pointTime, shownSources, spark, visibleOf, withOrder } from './metrics-model.js';
import { fmtMoment } from '../util/time.js';
import { WS, wsNames } from '../state.js';
import { openWsSetup } from '../wssetup.js';
import { openMetricCollectors } from '../metric-collectors.js';

// The Metrics panel: data = { sources: [{ name, script, state: ok|stale|failed, at (ms of the last good poll), err?, metrics: [{ id, label, group?, value, unit?, state?, range?, text?, default?, always?, hint?, hist?: [[atMs, value]] }] }] }. One tile-grid block per source, its identity an overlay tag on the block's top rule (variant B); a failed collector has no block, it lives on in the header chip that opens it in Workspace setup. Everything is built with textContent (the values come from scripts).
const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, a = {}) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
const sources = (data) => arr(data?.sources).filter((s) => s && typeof s.name === 'string').map((s) => ({ ...s, metrics: arr(s.metrics).filter((m) => m && typeof m.id === 'string') }));
const stateOf = (s) => (s.state === 'stale' || s.state === 'failed' ? s.state : 'ok');
// The workspace of the open panels, as Workspace setup wants it. Panels render only under a live workspace, so the name is known by then.
const wsOf = () => ({ id: WS, name: wsNames.get(WS) ?? WS });

let gid = 0;
// Line and area under it (the area fades out downwards); the end point is an HTML dot because the viewBox is stretched.
function sparkBox(m) {
  const box = h('span', 'sp');
  let d = spark(m.hist, m.range);
  if (!d) { box.append(h('span', 'nodata', 'no history')); box._draw = () => false; return box; } // no history yet: the first points rebuild the row, once per metric
  const id = `msg${gid++}`, g = sv('linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 }), s = sv('svg', { viewBox: '0 0 100 26', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  g.append(sv('stop', { offset: '0', 'stop-color': 'currentColor', 'stop-opacity': '.32' }), sv('stop', { offset: '1', 'stop-color': 'currentColor', 'stop-opacity': '0' }));
  const defs = sv('defs');
  defs.append(g);
  const area = sv('path', { d: d.area, fill: `url(#${id})` }), ln = sv('path', { d: d.line, class: 'ln' });
  s.append(defs, area, ln);
  const dot = h('i', 'dot'); dot.style.top = `${d.y / 26 * 100}%`;
  box.append(s, dot);
  // The tooltip of the plot: the nearest point's value and time, plus a thin guide line at its x.
  let pts = (Array.isArray(m.hist) ? m.hist : []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  let tip = null, guide = null;
  box._draw = (mm) => { // the poll update: the plot redraws in place, the tip handler below reads the live d
    const nd = spark(mm.hist, mm.range);
    if (!nd) return false; // the history emptied: the row rebuilds
    d = nd;
    area.setAttribute('d', d.area); ln.setAttribute('d', d.line);
    dot.style.top = `${d.y / 26 * 100}%`;
    pts = (Array.isArray(mm.hist) ? mm.hist : []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    return true;
  };
  box.addEventListener('pointermove', (ev) => {
    const r = box.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * 100;
    let bi = 0;
    for (let i = 1; i < d.pts.length; i++) if (Math.abs(d.pts[i][0] - x) < Math.abs(d.pts[bi][0] - x)) bi = i;
    const p = pts[bi], at = pointTime(pts, bi, m.pollS);
    if (!tip) {
      tip = h('span', 'sp-tip'); guide = h('i', 'sp-guide'); box.append(guide); document.body.append(tip); // the tip is fixed on the body like .pn-tip: it must escape the panel body's scroll clip
      tip._box = box; // the render sweep finds the tips of rebuilt plots by it
      // the fixed tip does not scroll with the plot: a wheel on the panel body drops it, the next pointer move opens it again at the right spot
      box.closest('.pn-body')?.addEventListener('scroll', () => { tip?.remove(); guide?.remove(); tip = guide = null; }, { passive: true });
    }
    guide.style.left = `${d.pts[bi][0]}%`;
    tip.textContent = `${fmtNum(p[1])}${m.unit ? ` ${m.unit}` : ''}${Number.isFinite(at) ? ` at ${fmtMoment(at)}` : ''}`;
    tip.style.left = `${Math.round(r.left + Math.min(Math.max(d.pts[bi][0] / 100 * r.width - tip.offsetWidth / 2, 0), Math.max(r.width - tip.offsetWidth, 0)))}px`;
    tip.style.top = `${Math.round(r.top - tip.offsetHeight - 2)}px`;
  });
  box.addEventListener('pointerleave', () => { tip?.remove(); guide?.remove(); tip = guide = null; });
  return box;
}
// The level word for the title and the screen reader: the colour is the only visible signal besides the tint.
const LEVEL = { ok: 'ok', warn: 'Warning', bad: 'Critical' };
// st: the card state; a card that is not fresh shows no level on its numbers.
const stateWord = (m) => ['ok', 'warn', 'bad'].includes(m.state) ? m.state : '';
// The title and the screen-reader label of a row: the value, its level word, then the script's hint.
function titleRow(r, m) {
  const v = m.value, shown = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? `${fmtNum(v)}${m.unit ? ` ${m.unit}` : ''}` : '';
  const level = r.className.includes('lv-') ? LEVEL[stateWord(m)] : '';
  if (level) { r.setAttribute('role', 'group'); r.setAttribute('aria-label', `${m.label ?? m.id}${shown ? `: ${shown}` : ''}, ${level}${typeof m.hint === 'string' && m.hint ? `, ${m.hint}` : ''}`); }
  r.title = `${m.label ?? m.id}${shown ? `: ${shown}` : ''}${level ? `, ${level}` : ''}${typeof m.hint === 'string' && m.hint ? `\n${m.hint}` : ''}`; // the tile cuts a long label or value: the title has both, then the script's hint
}
function row(m, st = 'ok') {
  const r = h('div', 'mt'), v = m.value, state = stateWord(m);
  r.append(h('span', 'lb', String(m.label ?? m.id)));
  if (typeof v === 'string' && m.text) {
    const txt = h('span', 'txt', v);
    r.append(txt);
    r._upd = (mm) => { // the poll update: the text, the title and a stale More button move in place
      txt.textContent = String(mm.value);
      titleRow(r, mm);
      const more = r.querySelector(':scope > .more');
      if (more && txt.scrollHeight <= txt.clientHeight + 1) more.remove(); // the text no longer clamps: the after pass would keep the old button forever
      return true;
    };
  } else if (typeof v === 'string') {
    const chip = h('span', state ? `chip ${state === 'bad' ? 'crit' : state}` : 'chip', v);
    r.append(h('span', 'sp'), h('span', 'vl', chip)); // the shared chip family: the collector's 'bad' is the chip family's crit, a stateless text value carries no state class
    r._upd = (mm) => {
      const ns = stateWord(mm);
      chip.className = ns ? `chip ${ns === 'bad' ? 'crit' : ns}` : 'chip';
      chip.textContent = String(mm.value);
      titleRow(r, mm);
      return true;
    };
  } else if (typeof v === 'number' && Number.isFinite(v)) {
    if (state && st === 'ok') r.classList.add(`lv-${state}`);
    const sp = sparkBox(m), vl = h('span', `vl${state === 'warn' || state === 'bad' ? ` ${state}` : ''}`, fmtNum(v), m.unit && h('small', '', String(m.unit)));
    r.append(sp, vl);
    r._upd = (mm) => {
      const ns = stateWord(mm);
      r.classList.remove('lv-warn', 'lv-bad');
      if (ns && st === 'ok') r.classList.add(`lv-${ns}`);
      vl.className = `vl${ns === 'warn' || ns === 'bad' ? ` ${ns}` : ''}`;
      vl.childNodes[0].textContent = fmtNum(mm.value); // the unit small stays
      if (!sp._draw(mm)) return false; // the plot's data presence flipped: the row rebuilds
      titleRow(r, mm);
      return true;
    };
  } else {
    const nd = h('span', 'vl nil', 'no data');
    nd.title = 'No value in the last poll';
    r.append(h('span', 'sp'), nd);
    r._upd = (mm) => { titleRow(r, mm); return true; }; // a value that arrives is a type flip: the row rebuilds
  }
  titleRow(r, m);
  return r;
}
// The collectors the panel shows as cards: the ones this workspace hides are gone, and so is a failed one (its values are not trusted to be current).
const cardSources = (data) => shownSources(sources(data), hiddenSrc()).filter((s) => s.state !== 'failed');
function card(s, graphs, over, groups, ctx, names) {
  const st = stateOf(s), vis = applyOrder(visibleOf(s, over), metricIds(orderLoad(), s.name), (m) => m.id), c = h('div', `ms st-${st}`), live = Number.isFinite(s.at);
  c.dataset.src = s.name;
  const ago = live && st !== 'ok' ? h('span', 'ago', `, ${agoText(s.at)}`) : null;
  if (ago) ago.dataset.at = String(s.at);
  const tm = live ? h('span', 'tm', fmtMoment(s.at), ago) : null;
  // Variant B: the collector identity is an overlay tag on the block's top rule (display label + last-poll time), zero layout space. The raw name and the script stay in the tooltip.
  const tag = h('span', 'ms-tag', s.label ?? s.name, tm);
  const tips = [];
  if (s.label && s.label !== s.name) tips.push([s.name, s.script].filter(Boolean).join(' · ')); // the label replaces the name: the raw name stays in the tooltip
  else if (s.script) tips.push(String(s.script)); // the script file is only a tooltip
  if (st === 'stale') tips.push('Showing last values');
  if (tips.length) tag.title = tips.join('\n');
  c.append(tag);
  c.append(dragItem({ kind: 's', box: c, key: s.name, scope: undefined, group: undefined, full: undefined, cls: 'mo mo-s', label: s.label ?? s.name, shown: () => names, saved: () => orderLoad().s, save: (ids) => { orderSave(withOrder(orderLoad(), 's', '', ids)); ctx.rerender(); }, ctx }));
  const flat = vis.map((m) => m.id), saved = () => metricIds(orderLoad(), s.name);
  const full = () => [...flat, ...saved().filter((k) => !flat.includes(k))]; // headers on: the whole order; a cross-group drop hops the whole group to the target boundary, an Alt+Arrow nudge stays inside its group
  const rows = c._rows = new Map(); // metric id -> row element: the poll update walks them in the drawn order
  const tile = (m) => {
    const r = row(m, st), g = groups ? m.group || '' : undefined;
    r.prepend(dragItem({ kind: 'm', box: r, grab: r, key: m.id, scope: s.name, group: g, label: String(m.label ?? m.id), shown: () => (groups ? vis.filter((x) => (x.group || '') === g).map((x) => x.id) : flat), saved, full: groups ? full : undefined, save: (ids) => { orderSave(withOrder(orderLoad(), 'm', s.name, ids)); ctx.rerender(); }, ctx }));
    rows.set(m.id, r);
    return r;
  };
  if (groups) {
    for (const [g, ms] of groupsOf(vis)) {
      if (g) c.append(h('div', 'grp', h('span', '', String(g))));
      for (const m of ms) c.append(tile(m));
    }
  } else for (const m of vis) c.append(tile(m)); // no headers: the metrics in the saved order, else the script's own
  // The poll update: the tag time, the values, the states and the plots move in place. The shape (the
  // metric set and order, the groups, the label, the state, the names the drag closures capture) is the
  // render's signature: it rebuilds the card when it changes, this runs on every other poll.
  c._upd = (s2, over2) => {
    const vis2 = applyOrder(visibleOf(s2, over2), metricIds(orderLoad(), s2.name), (m) => m.id);
    if (vis2.length !== rows.size || vis2.some((m) => !rows.has(m.id))) return false; // the shape sig missed something: rebuild
    if (tm) tm.childNodes[0].textContent = fmtMoment(s2.at); // the tm children: the time text, then the ago span
    if (ago) { ago.textContent = `, ${agoText(s2.at)}`; ago.dataset.at = String(s2.at); }
    for (const m2 of vis2) if (!rows.get(m2.id)?._upd(m2)) return false;
    return true;
  };
  return c;
}
setInterval(() => { document.querySelectorAll('#panels .ms .ago[data-at]').forEach((e) => { e.textContent = `, ${agoText(Number(e.dataset.at))}`; }); }, 30000); // "14 min ago" moves without a new poll

// The MORE popover of a cut text tile: one popover for the whole page, closed by an outside press or Escape.
const pop = { el: null, btn: null };
function popEnsure() {
  if (pop.el) return;
  const el = pop.el = h('div', 'ms-pop');
  el.setAttribute('role', 'dialog'); el.hidden = true; document.body.append(el);
  addEventListener('pointerdown', (ev) => { if (!el.hidden && !el.contains(ev.target) && !pop.btn?.contains(ev.target)) popClose(false); }, true); // the trigger's own press is left to its click, so the button toggles instead of reopening
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !el.hidden) { ev.stopPropagation(); popClose(true); } }, true); // capture: the page's own Escape (leave the agent) must not also fire
  addEventListener('resize', () => { if (!el.hidden) popPlace(); });
}
function popClose(refocus) { pop.el.hidden = true; const b = pop.btn; pop.btn = null; if (refocus && b?.isConnected) b.focus(); }
function popPlace() {
  const r = pop.btn.getBoundingClientRect(), el = pop.el;
  el.style.left = `${Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, r.bottom + 4 + el.offsetHeight > innerHeight - 4 ? r.top - 4 - el.offsetHeight : r.bottom + 4)}px`; // 4px gap under the trigger
}
function popOpen(btn, text) {
  popEnsure();
  pop.btn = btn;
  pop.el.replaceChildren(h('p', '', text));
  pop.el.hidden = false;
  popPlace();
  btn.focus();
}

// The settings popover of the head gear (Q9-C): the panel's own switches - group headers (with its drag effect), graphs - and one box per source, the section that moved out of the View menu. One popover on the body, synced after every redraw of the panel like the columns popover.
const mpop = { el: null, btn: null, ctx: null, names: [], sig: '', ws: '' };
function mpopEnsure() {
  if (mpop.el) return;
  const el = mpop.el = h('div', 'ms-cfg');
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Metrics panel settings'); el.hidden = true; document.body.append(el);
  addEventListener('pointerdown', (ev) => { if (mpop.btn && !el.contains(ev.target) && !mpop.btn.contains(ev.target)) mpopClose(false); }, true);
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && mpop.btn) { ev.stopPropagation(); mpopClose(true); } }, true); // capture: the page's own Escape (leave the agent) must not also fire
  addEventListener('resize', () => { if (mpop.btn) mpopPlace(); });
}
function mpopClose(refocus) { const b = mpop.btn; mpop.btn = null; mpop.sig = ''; if (mpop.el) mpop.el.hidden = true; b?.setAttribute('aria-expanded', 'false'); if (refocus && b?.isConnected) b.focus(); }
function mpopPlace() {
  const r = mpop.btn.getBoundingClientRect(), el = mpop.el;
  el.style.left = `${Math.max(4, Math.min(r.right - el.offsetWidth, innerWidth - el.offsetWidth - 4))}px`; // right-aligned with the trigger
  el.style.top = `${Math.max(4, r.bottom + 4 + el.offsetHeight > innerHeight - 4 ? r.top - 4 - el.offsetHeight : r.bottom + 4)}px`; // 4px gap under the trigger
}
// Rebuilds the rows only when what they show changed (a poll redraw leaves the boxes alone, so a click is never lost), and puts the focus back on the same control.
function mpopFill() {
  const { el, ctx, names } = mpop, groups = groupsOn(), graphs = graphsOn(), hid = hiddenSrc();
  const sig = JSON.stringify([groups, graphs, hid, names]);
  if (sig === mpop.sig) return;
  mpop.sig = sig;
  const focus = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const toggle = (k, on, set, label, hint) => {
    const box = h('input'); box.type = 'checkbox'; box.checked = on; box.dataset.k = k;
    box.onchange = () => { set(box.checked); ctx.rerender(); };
    // a bare label row like the source boxes below: one shared structure, one shared left edge, the hint a sibling under it
    return [h('label', '', box, h('span', '', label)), h('p', 'hint', hint)];
  };
  const rows = [
    ...toggle('groups', groups, setGroupsOn, 'Group headers', 'Heading lines inside each metric card; while on, a dragged tile stays inside its group'),
    ...toggle('graphs', graphs, setGraphs, 'Show graphs', 'Sparkline plots on every metric tile; the setting is this workspace\'s own'),
  ];
  if (names.length) {
    rows.push(h('h3', '', 'Sources'));
    for (const n of names) { // one box per source, for this workspace only
      const box = h('input'); box.type = 'checkbox'; box.checked = !hid.includes(n); box.dataset.k = `s:${n}`;
      box.onchange = () => { setSrcHidden(n, !box.checked); ctx.rerender(); };
      const l = h('label', '', box, h('span', '', n)); l.dataset.src = n; // flush with the toggles above: no View-menu subgroup indent carries over
      rows.push(l);
    }
  }
  el.replaceChildren(...rows);
  if (focus) el.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus();
}
function mpopOpen(btn, ctx, names) {
  mpopEnsure();
  mpop.btn = btn; mpop.ctx = ctx; mpop.names = names; mpop.sig = ''; mpop.ws = WS;
  btn.setAttribute('aria-expanded', 'true');
  mpopFill();
  mpop.el.hidden = false;
  mpopPlace();
  mpop.el.querySelector('input')?.focus();
}
// The gear icon button of the head (Q9-C): the square cyan icon look of the dialog gear, on the shared .pn-btn frame, the words in the label and title only.
function gearBtn(ctx, names) {
  const b = h('button', 'pn-btn ms-gear');
  b.type = 'button'; b.dataset.fk = 'b:Metrics panel settings';
  b.setAttribute('aria-label', 'Metrics panel settings'); b.title = 'Metrics panel settings';
  b.setAttribute('aria-haspopup', 'dialog');
  b.setAttribute('aria-expanded', String(!!mpop.btn));
  const svg = sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(sv('path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }), sv('circle', { cx: '12', cy: '12', r: '3' }));
  b.append(svg);
  b.onclick = () => (mpop.btn === b ? mpopClose(true) : mpopOpen(b, ctx, names));
  return b;
}
// The summary of the section head: failed and stale collectors, metrics above their threshold, and the collectors that are fine. The failed chip opens the collectors dialog on the failing collector, with the error in its tooltip (Q6/M8).
function summaryParts(data) {
  const shown = shownSources(sources(data), hiddenSrc());
  const failed = shown.filter((x) => x.state === 'failed'), live = shown.filter((x) => x.state !== 'failed');
  const vis = live.filter((x) => x.state === 'ok').map((s) => visibleOf(s, overOf()));
  const crit = vis.flat().filter((m) => m.state === 'bad').length, warn = vis.flat().filter((m) => m.state === 'warn').length, ok = live.filter((x) => x.state === 'ok').length;
  const parts = [];
  if (failed.length) parts.push({ n: failed.length, word: 'failed', sev: 'crit', act: () => openMetricCollectors(wsOf(), failed[0].name), title: failed.map((x) => `Last poll failed: ${x.err ?? 'no error text'}`).join('\n') });
  if (crit) parts.push({ n: crit, word: 'critical', sev: 'crit' });
  const stale = live.filter((x) => x.state === 'stale').length;
  if (stale) parts.push({ n: stale, word: 'stale', sev: 'warn' });
  if (warn) parts.push({ n: warn, word: 'warning', sev: 'warn' });
  if (parts.length && ok) parts.push({ n: ok, word: 'ok', sev: 'ok' });
  if (!parts.length) parts.push({ n: shown.length, word: shown.length === 1 ? 'collector' : 'collectors', sev: 'n' });
  return parts;
}

export const metrics = {
  rank: 12,
  // The zone snaps to the metric rows (tiles of one grid row share a bottom) and the group lines; the identity tag is an overlay with no row of its own.
  rowSel: '.mt, .grp',
  // The auto height: two tile rows in tile mode (the 640px container), ten rows in list mode; the full content when there is less.
  zoneRows(body, cands) {
    const list = body.querySelector('.ms-list'), cont = document.getElementById('panels');
    if (!list || !cont || cont.clientWidth < 640) return cands.length > 10 ? cands[9] : null; // the container, not the list: the scrollbar gutter does not shift the breakpoint
    const bt = body.getBoundingClientRect().top, st = body.scrollTop;
    const tr = [...new Set([...body.querySelectorAll('.mt')].map((m) => { const b = m.getBoundingClientRect(); return b.height > 0 ? Math.round(b.bottom - bt + st) : 0; }))].filter((y) => y > 0).sort((a, b) => a - b);
    return tr.length > 2 ? tr[1] : null;
  },
  sumNarrow: true, // below a 520px container the count chips collapse into one "N issues" chip (C5)
  summary(data) { return summaryParts(data); },
  buttons(data, status, act, ctx) {
    const w = wsOf(), out = [];
    if (!ctx.collapsed) { // a folded section is its header row: no controls in it
      const st = pnBtn('Panel metrics', () => openWsSetup(w, 'metrics')); // Q11/S5: it opens the panel-layout tab, not the collectors dialog
      st.title = 'Metrics settings';
      out.push(st);
      out.push(gearBtn(ctx, sources(data).map((s) => s.name)));
    }
    return out;
  },
  deps: () => metricsUiSig(), // the workspace config (overrides, hidden sources, order, groups, graphs) is part of the redraw signature
  keepRows: true, // render reuses the cards across redraws (the jobs list pattern): a poll tick must not destroy a hovered row or an open sparkline tip
  render(el, data, status, act, ctx) {
    // a rebuilt plot's fixed tip must not linger on the body; a reused card keeps its hover and its open tip
    for (const e of document.querySelectorAll('.sp-tip')) { const t = /** @type {HTMLElement & { _box?: Element }} */ (e); if (!t._box?.isConnected) t.remove(); }
    const graphs = graphsOn(), all = applyOrder(cardSources(data), orderLoad().s, (x) => x.name), names = all.map((x) => x.name), over = overOf(), groups = groupsOn();
    const list = el.querySelector(':scope > .ms-list') ?? h('div', 'ms-list');
    list.className = `ms-list${graphs ? '' : ' no-spark'}`; // the graphs toggle is a class of the list: no row depends on it
    list.ondragleave = (ev) => { if (!list.contains(ev.relatedTarget)) list.querySelectorAll('.mo-before, .mo-after').forEach((x) => x.classList.remove('mo-before', 'mo-after')); }; // the pointer left the panel: no stale drop mark
    listMargins(list, ctx); // the margins between cards take the drop of the strip that paints in them (metrics-drag.js)
    // The cards live across renders: a poll redraw reuses every collector whose shape did not change
    // and moves its values, states and plots in place, so a block the pointer rests on keeps its
    // element, its :hover and its open tip. The cache on the list holds the last card per collector
    // with the shape it was drawn from - the metric set and order, the groups, the label, the state,
    // the source names the drag closures capture - everything but the per-poll values, the plot
    // histories and the poll time, which the card's own update path moves in place.
    const cache = list._ms ?? (list._ms = new Map());
    const shown = all.map((s) => {
      const vis = applyOrder(visibleOf(s, over), metricIds(orderLoad(), s.name), (m) => m.id);
      const sig = JSON.stringify([s.label ?? null, s.script ?? null, s.state, s.err ?? null, s.failAt ?? null, Number.isFinite(s.at), names, groups, vis.map((m) => [m.id, m.group || '', !!m.text, typeof m.value, m.unit ?? null, m.range ?? null, m.hint ?? null, m.label ?? null, m.pollS ?? null])]);
      let c = cache.get(s.name);
      if (!c || c.sig !== sig) cache.set(s.name, c = { node: card(s, graphs, over, groups, ctx, names), sig });
      else if (!c.node._upd(s, over)) cache.set(s.name, c = { node: card(s, graphs, over, groups, ctx, names), sig }); // a plot's data presence flipped (the first history points): redraw the whole card
      return c.node;
    });
    let at = list.firstChild; // place the cards in order, touching only what moved: a source drag moves nodes, it never rebuilds the section
    for (const n of shown) { if (n === at) at = at.nextSibling; else list.insertBefore(n, at); }
    while (at) { const n = at.nextSibling; at.remove(); at = n; } // the children this render does not show (the stub of the empty state, a hidden card)
    for (const k of cache.keys()) if (!all.some((s) => s.name === k)) cache.delete(k); // a collector the workspace lost
    if (!sources(data).length) { // Q5: the stub of a collector-free workspace (the feature off means no panel at all)
      const b = h('button', 'btn sm quiet', 'Open collectors dialog');
      b.type = 'button';
      b.onclick = () => openMetricCollectors(wsOf());
      // the server says how many collectors exist at all: nothing approved yet, or none enabled in this workspace
      const total = typeof data?.total === 'number' ? data.total : 0;
      list.append(h('div', 'ms-empty', h('p', '', total ? 'No collector is enabled in this workspace.' : 'No collectors yet.'), b));
    }
    // every collector the panel shows failed, so there is no card: the body says why instead of staying blank
    const failed = shownSources(sources(data), hiddenSrc());
    if (failed.length && !all.length) {
      const b = h('button', 'btn sm quiet', 'Open collectors dialog');
      b.type = 'button';
      b.onclick = () => openMetricCollectors(wsOf(), failed[0].name);
      list.append(h('div', 'ms-empty ms-fail', ...failed.map((s) => h('p', '', h('b', '', s.label || s.name), ` Last poll failed: ${s.err ?? 'no error text'}`)), b));
    }
    for (const c of [...el.children]) if (c !== list) c.remove(); // a keepRows kind clears everything but its own list
    if (list.parentElement !== el) el.append(list);
  },
  after(p) { // a text tile cut by the two-line clamp gets a MORE button with the full text in a popover
    if (mpop.btn) { // the open settings popover follows the panel across a redraw (the cpop pattern): a folded section has no gear any more, and a workspace switch closes it, its toggles and source boxes belong to the workspace it opened on
      const btn = p.el.querySelector('.ms-gear');
      if (mpop.ws !== WS || p.el.classList.contains('collapsed') || !btn) mpopClose(false);
      else { mpop.btn = btn; mpopFill(); mpopPlace(); }
    }
    if (p.el.classList.contains('collapsed')) return;
    for (const t of p.body.querySelectorAll('.ms .txt')) {
      if (t.scrollHeight <= t.clientHeight + 1 || t.parentElement.querySelector('.more')) continue;
      const b = h('button', 'btn sm quiet more', 'More');
      b.type = 'button'; b.title = 'Show the full text';
      b.onclick = () => (pop.el && !pop.el.hidden && pop.btn === b ? popClose(true) : popOpen(b, t.textContent));
      t.parentElement.append(b);
    }
  },
};
