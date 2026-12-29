import { WS } from '../state.js';
import { h, loadJson } from '../util/dom.js';

// One column system for every panel with a grid (the first track also holds the row's 13px left padding, ROW_PAD, so a width is the column's own whatever place it has): a panel kind lists its columns in default order as { key, v: CSS variable of its grid track, def: the track's default width, label: header text, pin: stays last and cannot be moved }. Each column gets a handle on its track's right edge (wide layout), also a column without cells (its track is then only its header floor wide, 0 wide with a stored 0 width; the handles then overlap exactly on the shared edge (the keyboard reaches both)); a drag sets the track width for all rows, double-click fits it to its content (the columns button's Reset restores the default). Widths are kept per panel in localStorage `jarvis.cols.<workspace>.<panelId>` as { key: px }, the order of the columns in `jarvis.colorder.<workspace>.<panelId>` as [key] (all by column name). Reordering: the header row (colHead) shows one label per column, dragging a label moves the whole column; colsApply writes the track list (`--tracks`) and each column's number (`--g-<key>`) on the panel body, the CSS of the cells reads them.
export const COLS = {
  // The jobs tracks: the Job column is the one flexible track (its 200px floor keeps a label readable at
  // any width, the 2fr share takes the rest); Runner and Step size to their cells (source names and step
  // words vary from three to twenty characters, a fixed track always wastes half of somebody's rows);
  // the Id track keeps a 90px floor so a run id never clips, and grows past it when the ids run longer.
  // The jobs cb track is wider than the pipeline's (31px against 24px): besides the header's # chip it
  // carries each row's remove cross directly under the chip. The row and the header share the same 4px
  // of right padding, so the 31px track leaves both a 27px slot: the chip's 24px with its 3px of air,
  // and the cross's 24px with the same 3px anchor, their right edges meeting.
  jobs: [{ key: 'name', v: '--col-name', def: 'minmax(200px, 2fr)', label: 'Job', essential: true, cell: '.jr .lab' }, { key: 'runnerSource', v: '--col-runner-source', def: 'auto', label: 'Runner', cell: '.jr .runner-source' }, { key: 'id', v: '--col-id', def: 'minmax(90px, auto)', label: 'Id', cell: '.jr .l2 > .id, .jr .l2 > a' }, { key: 'step', v: '--col-step', def: 'auto', label: 'Step', cell: '.jr .step' }, { key: 'det', v: '--col-det', def: 'minmax(180px, 1fr)', label: 'Detail', cell: '.jr .jx' }, { key: 'prog', v: '--col-prog', def: '80px', label: 'Progress', cell: '.jr .prog' }, { key: 'dur', v: '--col-dur', def: 'minmax(90px, max-content)', label: 'Time', cell: '.jr .dur' }, { key: 'cost', v: '--col-cost', def: '72px', label: 'Cost', cell: '.jr .cost' }, { key: 'cb', v: '--col-cb', def: '31px', pin: true }],
  // The pipeline Time track is content-locked (its min is max-content too): at a narrow dock a max-content MAX alone never grows once the track minimums together exceed the room, so the one-line time would still cut. The content-locked min keeps it whole, the zone scrolls instead; only a width the user chooses can cut it again.
  pipeline: [{ key: 'ticket', v: '--col-ticket', def: 'auto', label: 'Ticket', cell: '.pi .ptk' }, { key: 'status', v: '--col-status', def: 'auto', label: 'Step', cell: '.pi .pst' }, { key: 'retry', v: '--col-retry', def: 'auto', label: 'Retry', cell: '.pi .prt' }, { key: 'prog', v: '--col-prog', def: '80px', label: 'Steps', cell: '.pi .prog' }, { key: 'who', v: '--col-who', def: 'auto', label: 'Agent / run', cell: '.pi .pwho' }, { key: 'title', v: '--col-title', def: 'minmax(240px, 1fr)', label: 'Title', cell: '.pi .pt' }, { key: 'dur', v: '--col-dur', def: 'minmax(max-content, max-content)', label: 'Time', cell: '.pi .dur' }, { key: 'act', v: '--col-act', def: 'minmax(auto, max-content)', pin: true, cell: '.pi .pdecide' }, { key: 'cb', v: '--col-cb', def: '24px', pin: true }],
};
// The columns of one panel. The jobs panel adds one column per key of its rows' `fields` (the free
// key/value cells a runner prints, the same cells a pipeline check reads): the union of every row
// without a parent, first-seen order, at most eight (the server caps a row at twenty keys; eight
// columns is the most the table has room for). The pipeline panel adds one column per entry of the
// spec's `checks` (data.columns, from the server) before its title; each is { key: `c-<check>-<key>`, v, def: 'auto', label, cell: its cells (data-ck) }.
// A column removed from the spec simply is not in the list: its saved width, place and hidden name are ignored.
const JOB_FIELD = /^[a-z][a-z0-9_]{0,23}$/; // the server's own field-key rule (runner-process.ts): keys outside it never leave the server
export function colsFor(kind, d) {
  const base = COLS[kind] ?? [];
  if (kind === 'jobs') {
    const seen = new Set(), keys = [];
    for (const r of (Array.isArray(d?.rows) ? d.rows : [])) {
      if (!r || r.parent || !r.fields || typeof r.fields !== 'object') continue; // a check row of a pipeline item never shows in the Jobs panel
      for (const k of Object.keys(r.fields)) if (JOB_FIELD.test(k) && !seen.has(k)) { seen.add(k); if (keys.length < 8) keys.push(k); }
    }
    if (!keys.length) return base;
    const dyn = keys.map((k) => { const key = `f-${k}`; hideRule(key); return { key, v: `--col-${key}`, def: 'auto', label: k, cell: `.jr [data-ck="${key}"]`, field: k }; }); // auto like a check column: the track sizes to the cells, the raw key is the label
    const at = base.findIndex((c) => c.key === 'prog');
    return [...base.slice(0, at), ...dyn, ...base.slice(at)];
  }
  if (kind !== 'pipeline' || !Array.isArray(d?.columns) || !d.columns.length) return base;
  const dyn = d.columns.filter((c) => c && /^[a-z0-9-]+$/.test(c.check) && /^[a-z][a-z0-9_]*$/.test(c.key)).map((c) => { const key = `c-${c.check}-${c.key}`; hideRule(key); return { key, v: `--col-${key}`, def: 'auto', label: String(c.label), cell: `.pi [data-ck="${key}"]`, check: c.check, field: c.field }; }); // auto: the track sizes to the cells' content with the header label as its floor (colsApply), so a narrow dock scrolls sideways instead of squeezing the label; only a width the user chooses can cut it
  const at = base.findIndex((c) => c.key === 'title');
  return [...base.slice(0, at), ...dyn, ...base.slice(at)];
}
const ROW_PAD = 13;
// The readable floor of a content-sized column (def 'auto'): its full header label plus the label
// indent and the right air, so the header never truncates while the track still sizes to the cells
// (the floor keeps "Pods ready" whole; only a width the user chooses can cut it again). The cells
// carry it as their min-width (--ckmin-<key>), the contained header itself never widens the track.
const headMeasure = document.createElement('canvas');
const headW = (t) => { const ctx = headMeasure.getContext('2d'); ctx.font = `600 12px ${getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim()}`; return Math.ceil(ctx.measureText(t).width); };
const headFloor = (c) => (c.def === 'auto' ? headW(String(c.label ?? '')) + 20 : 0);
const colsKey = (id) => `jarvis.cols.${WS}.${id}`, colsOrderKey = (id) => `jarvis.colorder.${WS}.${id}`;
export const colsLoad = (id) => { const o = loadJson(colsKey(id)); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; }; // junk in storage reads as no widths
const colsOk = (w) => typeof w === 'number' && Number.isFinite(w) && w >= 0;
export const colsSaved = (id) => { const o = loadJson(colsOrderKey(id)); return Array.isArray(o) ? o : []; }; // junk reads as the default order
// The column keys in track order: the saved names that are still columns (twice or unknown: ignored), then the others in default order; a pinned column stays last.
const colsOrder = (cols, saved) => { const mv = cols.filter((c) => !c.pin).map((c) => c.key), got = [...new Set(saved)].filter((k) => mv.includes(k)); return [...got, ...mv.filter((k) => !got.includes(k)), ...cols.filter((c) => c.pin).map((c) => c.key)]; };
const colsOrderSave = (id, ord, cols) => { try { ord.join() === colsOrder(cols, []).join() ? localStorage.removeItem(colsOrderKey(id)) : localStorage.setItem(colsOrderKey(id), JSON.stringify(ord)); } catch {} };
// Hidden columns: the names a user hid with the columns button, per panel in `jarvis.colhidden.<workspace>.<panelId>` as [key]. Unknown names, pinned and essential columns are ignored (a column never hides the row's identity or its cross), junk reads as nothing hidden.
const colsHidKey = (id) => `jarvis.colhidden.${WS}.${id}`;
export const colsDef = new Map(); // panel id -> the empty columns of a pipeline panel nobody has touched yet (set by updateBlock): hidden until the user makes a choice
export const colsTouched = (id) => { try { return colsHidKey(id) in localStorage; } catch { return false; } }; // a hidden-columns key is saved, whatever it holds (even [] or junk): the user's choice, it replaces the default and Reset has something to remove
export const colsHidden = (cols, id) => { let raw = null; try { raw = localStorage.getItem(colsHidKey(id)); } catch {} const o = raw === null ? [...(colsDef.get(id) ?? [])] : loadJson(colsHidKey(id)); return new Set(Array.isArray(o) ? o.filter((k) => cols.some((c) => c.key === k && !c.pin && !c.essential)) : []); };
const colsHiddenSave = (id, set) => { try { localStorage.setItem(colsHidKey(id), JSON.stringify([...set])); } catch {} };
const colsShown = (cols, id) => { const hid = colsHidden(cols, id); return colsOrder(cols, colsSaved(id)).filter((k) => !hid.has(k)); }; // the keys that have a track, in order
// The hiding CSS comes from the same `cell` selectors the popover uses to find an empty column; wide layout only, the narrow layout shows every column.
document.head.append(Object.assign(document.createElement('style'), { textContent: `@container panels (min-width: 640px) { ${Object.values(COLS).flat().filter((c) => c.cell).map((c) => `.pn-body[data-hide~="${c.key}"] :is(${c.cell}) { display: none; }`).join(' ')} }` }));
// The same rule for a dynamic column, added once when its key first shows up (the keys are not known when the page loads).
const hideSheet = Object.assign(document.createElement('style'), { textContent: '' }), hideDone = new Set();
document.head.append(hideSheet);
function hideRule(key) { if (hideDone.has(key)) return; hideDone.add(key); hideSheet.textContent += `@container panels (min-width: 640px) { .pn-body[data-hide~="${key}"] [data-ck="${key}"] { display: none; } }\n`; }
// Where an extra 1fr track goes (index in the visible order) when no visible column is flexible (the flexible column hidden, or given a width by the user): the freed width then stays in it, so an empty column keeps 0 width. It sits before a pinned column, else last; -1 when a column is flexible.
const colsFlex = (c) => /fr/.test(c.def); // a track with a flex part takes the free room
const colsFill = (cols, ord, id) => { const by = (k) => cols.find((c) => c.key === k), saved = colsLoad(id); if (ord.some((k) => colsFlex(by(k)) && !colsOk(saved[k]))) return -1; const i = ord.findIndex((k) => by(k).pin); return i < 0 ? ord.length : i; };
// The default track of a column: a minmax() default is used as is (a `fr` inside keeps the column flexible), any other default keeps the `minmax(0, ...)` shrink guard. Only the first track also holds the row's left padding.
const colsDefTrack = (def, pad) => (/^minmax\(([\d.]+)px/.test(def) && pad ? def.replace(/^minmax\(([\d.]+)px/, (_, l) => `minmax(${+l + pad}px`) : def);
const colsTrackOf = (cols, ord, key, id) => { const i = ord.indexOf(key), f = colsFill(cols, ord, id); return i >= 0 && f >= 0 && i >= f ? i + 1 : i; }; // the track index of a column (-1: hidden)
export function colsApply(body, cols, saved, id) {
  const ord = colsShown(cols, id), hid = colsHidden(cols, id), by = (k) => cols.find((c) => c.key === k), pins = cols.filter((c) => c.pin).length, span = pins ? `1 / -${pins + 1}` : '1 / -1';
  hid.forEach((k) => { body.style.removeProperty(by(k).v); body.style.setProperty(`--g-${k}`, span); }); // a hidden column has no track: its cells are display: none; the Detail cell is the whole .jx box, so its error, chip and stale note hide with the column (a full-row span would paint them over the title and the time cell)
  if (hid.size) body.dataset.hide = [...hid].join(' '); else delete body.dataset.hide;
  const tracks = ord.map((k, i) => {
    const { v, def } = by(k), pad = i ? 0 : ROW_PAD, sv = colsOk(saved[k]) ? saved[k] + pad : null;
    if (sv != null) body.style.setProperty(v, `${sv}px`); else body.style.removeProperty(v);
    if (/^minmax\(/.test(def)) return `var(${v}, ${colsDefTrack(def, pad)})`; // the default track as the author wrote it
    if (sv != null || /^\d+px$/.test(def)) return `var(${v}, ${sv ?? parseFloat(def) + pad}px)`; // a px default or a chosen width is a fixed track: the zone scrolls instead of squeezing
    return `var(${v}, minmax(${headFloor(by(k)) + pad}px, ${def}))`; // a content-sized column hugs its content and never drops below its header label (the same floor as --ckmin): a narrow dock scrolls sideways instead of squeezing it to letters. A width set on it (the branch above, or a live drag that writes the var directly) is a fixed track, so the var sits outside: inside a minmax it would only cap the track, never overflow the room.
  }), fill = colsFill(cols, ord, id);
  if (fill >= 0) tracks.splice(fill, 0, 'minmax(0, 1fr)');
  body.style.setProperty('--tracks', tracks.join(' '));
  ord.forEach((k) => { body.style.setProperty(`--g-${k}`, String(colsTrackOf(cols, ord, k, id) + 1)); const c = by(k); if (colsOk(saved[k])) body.style.setProperty(`--ckmin-${k}`, '0px'); else { const fl = headFloor(c); fl ? body.style.setProperty(`--ckmin-${k}`, `${fl}px`) : body.style.removeProperty(`--ckmin-${k}`); } }); // a width the user chose frees a check column from its readable floor; by default the floor keeps the full header label visible
}
// The header row of a panel's first grid list (when it has rows): one label per movable column, in track order. Press a label and move to drag its column: a line shows where it lands, release drops it, Escape cancels; Alt+Arrow moves it a place, double-click restores the default order. `ctx.rerender` redraws the panel.
let cdrag = null; // the column being dragged ({ id: panel, key }), so a redraw mid-drag keeps its label marked
// A re-render of a panel wipes any drop line a column drag left behind (a redraw mid-drag or a lost pointerup); the bar of a drag still live on this panel stays.
export const cdClean = (wrap, id) => { if (cdrag && cdrag.id === id) return; wrap.querySelectorAll('.pn-cd').forEach((e) => e.remove()); };
export function colHead(el, ctx, cols) {
  const list = el.querySelector('.pn-list'), id = ctx.colsId ?? ctx.panelId;
  if (!list?.querySelector(':scope > li.jr')) return;
  const measure = ctx.measure ?? el; // the kind may measure against a detached list with every row (Jobs under a runner filter, C4)
  const ord = colsOrder(cols, colsSaved(id)), hid = colsHidden(cols, id), movable = ord.filter((k) => !cols.find((c) => c.key === k).pin);
  const put = (key, before) => { const o = ord.filter((k) => k !== key); o.splice(before ? o.indexOf(before) : o.length - (ord.length - movable.length), 0, key); colsOrderSave(id, o, cols); ctx.rerender(); }; // before: the column it goes in front of, none = last of the movable ones
  const head = h('li', 'ch'); head.setAttribute('role', 'presentation');
  for (const key of movable.filter((k) => !hid.has(k))) { // a hidden column has no label: it is not a drag or drop target
    const col = cols.find((c) => c.key === key), { label } = col;
    // A check column whose filled cells are all numbers or money right-aligns its header like the
    // cells (W10): a left header over right values read as a misalignment. Same predicate as the
    // cells, judged on the measured rows so a text column stays left.
    const vals = col.check ? [...measure.querySelectorAll(`[data-ck="${CSS.escape(key)}"]`)].map((x) => (x.textContent ?? '').trim()).filter((t) => t && t !== '-') : [];
    const num = !!vals.length && vals.every((t) => /^-?[$\d]/.test(t));
    const c = h('span', `chc${num ? ' num' : ''}${cdrag?.id === id && cdrag.key === key ? ' dragging' : ''}`, label);
    c.setAttribute('role', 'button'); c.dataset.col = key; c.dataset.fk = `ch:${key}`; c.tabIndex = 0; c.style.gridColumn = `var(--g-${key})`;
    c.title = `${label} · drag to move the column · Alt+←/→ moves it · double-click restores the default order`; c.setAttribute('aria-label', `Column ${label}. Drag or press Alt+Left or Alt+Right to move it`); // the label first: a truncated header carries its full text in the title
    c.addEventListener('dblclick', () => { colsOrderSave(id, colsOrder(cols, []), cols); ctx.rerender(); });
    c.addEventListener('keydown', (ev) => { // Alt+Arrow swaps with the next visible label: a hidden column (0 wide) is skipped
      const d = ev.altKey && { ArrowLeft: -1, ArrowRight: 1 }[ev.key]; if (!d) return;
      const vis = [...head.querySelectorAll('.chc')].filter((x) => x.offsetWidth).map((x) => x.dataset.col), t = vis[vis.indexOf(key) + d];
      ev.preventDefault(); // also at the ends: Alt+Arrow is browser Back/Forward
      if (t === undefined) return;
      const o = ord.filter((k) => k !== key); put(key, d < 0 ? t : o[o.indexOf(t) + 1]);
    });
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button) return;
      const wrap = list.closest('.pn-wrap'), x0 = ev.clientX; let on = false, bar = null, to = null;
      const cells = () => [...wrap.querySelectorAll('.ch > .chc')].filter((x) => x.offsetWidth);
      const move = (e) => {
        if (!on && Math.abs(e.clientX - x0) < 4) return;
        if (!on) { on = true; cdrag = { id, key }; wrap.querySelector(`.chc[data-col="${CSS.escape(key)}"]`)?.classList.add('dragging'); bar = h('div', 'pn-cd'); wrap.append(bar); }
        const cs = cells(), next = cs.find((x) => x.dataset.col !== key && e.clientX < x.getBoundingClientRect().left + x.offsetWidth / 2), edge = next ? next.getBoundingClientRect().left : cs.at(-1)?.getBoundingClientRect().right ?? 0;
        to = next?.dataset.col ?? null; bar.style.left = `${Math.round(edge - wrap.getBoundingClientRect().left)}px`;
      };
      const end = (e, drop = e.type === 'pointerup') => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('keydown', esc, true);
        bar?.remove(); wrap.querySelector('.chc.dragging')?.classList.remove('dragging');
        if (!on) return;
        cdrag = null;
        if (drop) put(key, to); else ctx.rerender();
      };
      const esc = (e) => { if (e.key === 'Escape' && on) { e.stopPropagation(); end(e, false); } }; // capture phase: the page's own Escape (leave the agent) must not also fire
      addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('keydown', esc, true);
    });
    head.append(c);
  }
  head.append(colsButton(id, cols, ctx, [...hid].filter((k) => !colsEmpty(measure, cols.find((c) => c.key === k))).length)); // the badge counts only hidden columns some row fills, of any runner (C4)
  list.prepend(head);
}
// The columns button (a compact icon-slot in the pinned last track: a fixed 24px track that never widens the grid, a centered "#" glyph with the hidden count as a round notification dot overhanging its top-right corner, the word "Columns" in the aria-label and title only) and its popover: one checkbox per column in the current order, applied at once; the essential column is checked and disabled; Reset restores order, widths and hidden columns of the panel. One popover for all panels (a child of body), `cpop` = { id, cols, ctx, btn } of the panel it serves.
export const cpop = { el: null, id: null, panel: null, cols: null, ctx: null, btn: null, sig: '' };
export const colsEmpty = (body, c) => !c.cell || ![...body.querySelectorAll(c.cell)].some((e) => e.textContent.trim() || e.children.length);
const colsChanged = (cols, id) => !!(colsTouched(id) || colsSaved(id).length || Object.keys(colsLoad(id)).length);
function colsButton(id, cols, ctx, n) {
  const b = h('button', 'cb', '#'); // a compact icon-slot: the glyph, the round badge at its top-right carries the hidden count (C4), the words live in the label and title
  b.type = 'button'; b.dataset.fk = 'cb'; b.title = 'Columns'; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'cpop'); b.setAttribute('aria-expanded', String(cpop.id === id)); b.setAttribute('aria-label', 'Columns');
  b.onclick = () => (cpop.id === id ? cpopClose(false) : cpopOpen(id, cols, ctx, b));
  const badge = h('b', '', String(n)); badge.hidden = !n; b.append(badge); // the count of hidden columns some row fills, a round badge over the glyph's corner
  return h('span', 'cb-slot', b);
}
function cpopOpen(id, cols, ctx, btn) {
  if (cpop.id) cpopClose(false);
  if (!cpop.el) {
    const el = cpop.el = h('div', 'cpop'); el.id = 'cpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Columns'); el.hidden = true; document.body.append(el);
    el.addEventListener('keydown', (ev) => {
      const fs = [...el.querySelectorAll('input:not(:disabled), .rs')], i = fs.indexOf(document.activeElement);
      if (ev.key === 'Tab' && i >= 0 && (ev.shiftKey ? i === 0 : i === fs.length - 1)) { ev.preventDefault(); cpopClose(true); } // Tab out closes
      else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && fs.length) { ev.preventDefault(); fs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + fs.length) % fs.length].focus(); }
    });
    addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && cpop.id) { ev.stopPropagation(); cpopClose(true); } }, true); // capture phase: the page's own Escape (leave the agent) must not also fire
    addEventListener('pointerdown', (ev) => { if (cpop.id && !el.contains(ev.target) && !cpop.btn?.contains(ev.target)) cpopClose(false); }, true);
    addEventListener('resize', () => { if (cpop.id) cpopPlace(); });
  }
  Object.assign(cpop, { id, panel: ctx.panelId, cols, ctx, btn, sig: '' }); btn.setAttribute('aria-expanded', 'true');
  cpopFill(); cpop.el.hidden = false; cpopPlace();
  cpop.el.querySelector('input:not(:disabled)')?.focus();
}
export function cpopClose(refocus) {
  if (!cpop.id) return;
  const btn = document.querySelector(`#panels [data-panel="${CSS.escape(cpop.panel)}"] .cb`); // the button may have been redrawn since it opened
  cpop.el.hidden = true; cpop.id = null; cpop.btn = null; cpop.sig = ''; btn?.setAttribute('aria-expanded', 'false'); if (refocus) btn?.focus();
}
// After a redraw of the panel: follow the new button, refresh the list; close when the panel has no button any more (folded, narrow, no rows).
export function cpopSync(p) {
  const btn = p.el.querySelector('.cb');
  if (!btn || p.el.classList.contains('collapsed')) return cpopClose(false); // a panel that folded itself (an ended pipeline) has no popover either
  if (cpop.ctx) cpop.ctx.measure = p.measure ?? null; // the redraw built a fresh detached measure list: the picker hints follow it
  cpop.btn = btn; btn.setAttribute('aria-expanded', 'true'); cpopFill(); cpopPlace();
}
function cpopPlace() {
  const r = cpop.btn.getBoundingClientRect(), el = cpop.el, w = el.offsetWidth, hh = el.offsetHeight;
  el.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
  el.style.top = `${Math.max(4, r.bottom + 4 + hh > innerHeight - 4 ? r.top - 4 - hh : r.bottom + 4)}px`; // 4px gap under the trigger (M16)
}
// Rebuilds the list only when what it shows changed (a poll redraw of the panel leaves the boxes alone, so a click is never lost), and puts the focus back on the same control.
function cpopFill() {
  const { id, cols, ctx, el } = cpop, hid = colsHidden(cols, id), body = ctx?.measure ?? cpop.btn.closest('.pn-body'), focus = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const spec = colsOrder(cols, colsSaved(id)).map((k) => cols.find((c) => c.key === k)).filter((c) => !c.pin).map((c) => ({ c, on: !hid.has(c.key), hint: c.essential ? 'always' : colsEmpty(body, c) ? 'empty' : '' })), changed = colsChanged(cols, id);
  const sig = JSON.stringify([id, spec.map((r) => [r.c.key, r.on, r.hint]), changed]);
  if (sig === cpop.sig) return;
  cpop.sig = sig;
  const rows = spec.map(({ c, on, hint }) => {
    const box = h('input'); box.type = 'checkbox'; box.checked = on; box.dataset.k = c.key;
    if (c.essential) box.disabled = true;
    box.onchange = () => { // the guard is in code too: an essential column never hides
      const now = colsHidden(cols, id); if (c.essential) return;
      box.checked ? now.delete(c.key) : now.add(c.key); colsHiddenSave(id, now); ctx.rerender();
    };
    return h('label', '', box, h('span', '', c.label), hint && h('span', 'hint', hint));
  });
  const rs = h('button', 'rs', 'Reset columns'); rs.type = 'button'; rs.dataset.k = '@reset'; rs.title = 'Resets order, widths and hidden columns'; rs.setAttribute('aria-disabled', String(!changed));
  rs.onclick = () => { if (rs.getAttribute('aria-disabled') === 'true') return; for (const k of [colsHidKey(id), colsOrderKey(id), colsKey(id)]) try { localStorage.removeItem(k); } catch {} ctx.rerender(); };
  el.replaceChildren(h('h3', '', 'Columns'), ...rows, h('hr'), rs);
  if (focus) (el.querySelector(`[data-k="${CSS.escape(focus)}"]`) ?? rs).focus();
}
export function colResize(wrap, body, id, cols) {
  let ord = null; // the order is read from storage once per placement, not per comparison
  const pos = (key) => colsTrackOf(cols, (ord ??= colsShown(cols, id)), key, id), pad = (key) => (pos(key) ? 0 : ROW_PAD); // the track a column is on; the first track holds the row's left padding
  const grid = () => { const l = body.querySelector('.pn-list'), cs = l && getComputedStyle(l), t = cs?.gridTemplateColumns; if (!t || t === 'none') return null; const pl = parseFloat(cs.paddingLeft) + l.clientLeft; const ch = l.querySelector(':scope > .ch'); const raw = ch ? Math.round(ch.getBoundingClientRect().top - wrap.getBoundingClientRect().top) : 0; return { l, xs: t.split(' ').map(parseFloat), left: l.getBoundingClientRect().left + pl, room: l.clientWidth - pl - parseFloat(cs.paddingRight), top: Math.max(raw, 0), off: raw < 0 }; }; // the resolved tracks, the x they start at, the width they may fill; top: where the header row sits inside the wrap, clamped at 0 (the at-rest marker of a handle never leaves it, also not over a .pn-note above the list); off: the header scrolled above the wrap (jobs and pipeline headers are not sticky), the marker hides
  const save = (key, w) => { const { [key]: _, ...rest } = colsLoad(id); const all = w === undefined ? rest : { ...rest, [key]: w }; try { Object.keys(all).length ? localStorage.setItem(colsKey(id), JSON.stringify(all)) : localStorage.removeItem(colsKey(id)); } catch {} };
  const hs = cols.filter((c) => !c.pin).map(({ key, v }) => {
    const cr = h('div', 'pn-cr'); let i = 0;
    cr.key = key; cr.dataset.col = key; cr.tabIndex = 0; cr.setAttribute('role', 'separator'); cr.setAttribute('aria-orientation', 'vertical'); cr.setAttribute('aria-label', `Resize column ${key}`);
    cr.place = (g = grid()) => {
      i = pos(key); cr.i = i; const extra = pad(key);
      cr.hidden = !g || i < 0 || g.xs.length <= i; // a hidden column (-1) has no handle
      if (cr.hidden) return;
      cr.setAttribute('aria-valuemin', '0'); cr.setAttribute('aria-valuemax', String(Math.max(Math.floor(g.room - extra), 0))); cr.setAttribute('aria-valuenow', String(Math.max(Math.round(g.xs[i] - extra), 0)));
      const x = g.left + g.xs.slice(0, i + 1).reduce((a, b) => a + b, 0) - wrap.getBoundingClientRect().left;
      // a 0-wide column shares its edge with the previous one: the handles then overlap exactly on
      // the boundary (the keyboard reaches both); nudging one aside would park a line mid-column
      cr.style.left = `${Math.round(x)}px`;
      // the columns button's opaque box covers the edge this handle sits on when they are neighbours:
      // the handle paints above the header row, so its marker and hover line stay off the button (over-cb); the drag itself is untouched
      const cb = wrap.querySelector('.cb'), cbx = cb ? cb.getBoundingClientRect().left - wrap.getBoundingClientRect().left : null, cbw = cb ? cb.getBoundingClientRect().width : 0;
      cr.classList.toggle('over-cb', cbx != null && x - 2 < cbx + cbw && x > cbx);
      cr.classList.toggle('off', g.off); // a header scrolled out of the wrap hides the at-rest marker: the wrap does not clip, it would paint over the tiles above
      cr.style.setProperty('--cr-top', `${g.top}px`); // the visible marker stays inside the header row, never over a note row above the list
    };
    // Sets the width and returns the one that fits: a track is capped by the room next to the other columns (the flexible column gives way first), so the stored width is the one on screen. A resize has NO header floor (the user asked for no restriction at all): 0 is the only bound, the header label then truncates like any cell.
    const fit = (w) => {
      const extra = pad(key); w = Math.round(Math.max(w, 0)); body.style.setProperty(v, `${w + extra}px`); body.style.setProperty(`--ckmin-${key}`, '0px'); // like colsApply: a width the user sets frees a check column from its label-wide minimum, live too
      const g = grid(); if (g) w = Math.min(w, Math.max(Math.floor(g.xs[i] - extra), 0));
      body.style.setProperty(v, `${w + extra}px`); placeAll(); return w;
    };
    cr.addEventListener('pointerdown', (ev) => {
      if (ev.button || cr.hidden) return;
      ev.preventDefault(); ord = null; i = pos(key);
      const w0 = Math.max(grid().xs[i] - pad(key), 0), x0 = ev.clientX;
      let w = w0;
      cr.setPointerCapture(ev.pointerId); cr.classList.add('dragging');
      const move = (e) => { w = fit(w0 + e.clientX - x0); };
      cr.addEventListener('pointermove', move);
      const end = () => { cr.removeEventListener('pointermove', move); cr.removeEventListener('pointerup', end); cr.removeEventListener('lostpointercapture', end); cr.classList.remove('dragging'); if (w !== Math.round(w0)) save(key, w); };
      cr.addEventListener('pointerup', end); cr.addEventListener('lostpointercapture', end);
    });
    cr.addEventListener('keydown', (ev) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
      if (!d || cr.hidden) return;
      ev.preventDefault(); ord = null; i = pos(key);
      save(key, fit(grid().xs[i] - pad(key) + d * (ev.shiftKey ? 32 : 8)));
    });
    // Excel-style autofit: the width of the widest of the header label (its indent and right air
    // included, the same 20px a content-sized column's floor adds) and every rendered cell of the
    // column. A DOM Range over the cell's contents measures text a clip or an ellipsis hides (a
    // scrollWidth would stay at the clipped box), plus the cell's own padding; an empty cell counts
    // as nothing, so the header alone holds the column. fit() clamps the result like a drag (0 the
    // only floor, the room next to the other columns the ceiling) and saves it the same way.
    cr.addEventListener('dblclick', () => {
      ord = null; i = pos(key);
      const col = cols.find((c) => c.key === key) ?? {};
      let w = headW(String(col.label ?? '')) + 20;
      if (col.cell) {
        const r = document.createRange();
        for (const e of body.querySelectorAll(col.cell)) {
          r.selectNodeContents(e);
          const b = r.getBoundingClientRect();
          if (b.width > 0) { const cs = getComputedStyle(e); w = Math.max(w, Math.ceil(b.width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)); }
        }
      }
      save(key, fit(w));
    });
    return cr;
  });
  const placeAll = () => { ord = null; const g = grid(); const labels = [...wrap.querySelectorAll('.chc')]; labels.forEach((c) => { c.tabIndex = c.offsetWidth ? 0 : -1; c.classList.remove('first'); }); labels.find((c) => c.offsetWidth)?.classList.add('first'); if (cpop.btn && wrap.contains(cpop.btn) && !cpop.btn.offsetParent) cpopClose(false); [...hs].sort((a, b) => pos(a.key) - pos(b.key)).forEach((c) => c.place(g)); };
  const ro = new ResizeObserver(placeAll); ro.observe(body);
  wrap.place = placeAll; wrap.stop = () => ro.disconnect(); // the columns of a pipeline panel can change: the handles are built again
  return hs;
}
