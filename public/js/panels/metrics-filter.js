import { WS } from '../state.js';
import { ui } from '../ui.js';
import { h } from '../util/dom.js';
import { dflt, hiddenCount, isOn, mkey, orderEmpty, shownSources, withOn, withoutOrder, withReset, withSrcHidden } from './metrics-model.js';

// Which metrics a panel shows: the layout lives on the server, one metrics-ui.json per workspace (the panel switch, hidden sources, the overrides against the script's defaults, the order, group headers, graphs; the server side is metric-collectors-ui.ts). The client keeps the config of the open workspace in memory and PATCHes it debounced: two open workspaces of one project do not see each other's changes live, a new one gets the latest at open. Two entry points open the one popover (mirrors the pipeline's column popover in columns.js, with its own singleton): the dots button in the panel header (every source) and the "N of M shown" link of a card (that source only, placed beside the panel with a notch pointing at the link).
const DEFAULTS = { panel: false, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true };
let cfg = DEFAULTS, have = ''; // have: the workspace whose config `cfg` is, '' while its GET is in flight or has failed (the next render retries)
let ver = 0, timer = 0, pending = null; // pending: { ws, ui } of a save the debounce has not sent; `ver` feeds the redraw signature
export const metricsUi = () => (have !== WS && load(), cfg);
export const metricsUiSig = () => `${ver}:${JSON.stringify(cfg)}`;
const send = () => { timer = 0; const p = pending; pending = null; if (p) void fetch('/api/metric-collectors/ui', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p), keepalive: true }); };
addEventListener('pagehide', send); // a reload or a close must not drop a save still in the debounce; keepalive lets the request outlive the page
function load() {
  const ws = WS;
  send(); // a pending save of the workspace just left must not land after its config was dropped
  have = ws; cfg = DEFAULTS;
  if (!ws) return;
  fetch(`/api/metric-collectors/ui?ws=${encodeURIComponent(ws)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c) => { if (WS === ws) { cfg = { ...DEFAULTS, ...c }; ver++; ui.schedulePanels?.(); } })
    .catch(() => { if (WS === ws) have = ''; }); // a failed load retries at the next render
}
// Every change saves at once; a burst (a drag, filter clicks) shares one PATCH. An edit that changes nothing (a refused drop, a reset of an empty order) sends nothing: the server writes only on a diff anyway.
// shortcut: an edit before the GET of a just opened workspace resolves is sent as a patch on the defaults and overwrites the server file; the panel renders the defaults until the GET lands, so nothing is clickable that early.
function edit(fn) {
  metricsUi();
  const was = JSON.stringify(cfg);
  fn();
  if (JSON.stringify(cfg) === was) return;
  ver++; pending = { ws: have, ui: cfg };
  clearTimeout(timer); timer = setTimeout(send, 300);
}
export const setPanelOn = (on) => edit(() => { cfg.panel = on; });
// Sources this workspace hides in the panel: a list of names (not the visible ones, so a new source shows by default).
export const hiddenSrc = () => metricsUi().hidden;
export const setSrcHidden = (name, hide) => edit(() => { cfg.hidden = withSrcHidden(cfg.hidden, name, hide); });
// What the user changed against the script's own defaults: { "<source>/<metric id>": true | false }.
export const overOf = () => metricsUi().over;
export const setOver = (o) => edit(() => { cfg.over = o; });
// The order of the cards and of the tiles in them: { s: [source names], m: { "<source>": [metric ids] } }.
export const orderLoad = () => metricsUi().order;
export const orderSave = (o) => edit(() => { cfg.order = o; });
// Group headers in the cards (off by default) and the sparklines (on by default).
export const groupsOn = () => metricsUi().groups;
export const setGroupsOn = (on) => edit(() => { cfg.groups = on; });
export const graphsOn = () => metricsUi().graphs;
export const setGraphs = (on) => edit(() => { cfg.graphs = on; });

// id: panel id of the open popover, ctx: the panel's render context (rerender), sources: the latest panel data, sig: what the list shows now.
export const mpop = { el: null, id: null, ctx: null, sources: [], sig: '' };
let ttl, srch, lst, showAll, reset, resetOrd;
const panelEl = (id = mpop.id) => document.querySelector(`#panels [data-panel="${CSS.escape(id ?? '')}"]`);
const btnOf = (id = mpop.id) => panelEl(id)?.querySelector('.mf');
const mine = () => mpop.sources;
const items = (srcs) => srcs.flatMap((s) => s.metrics.map((m) => [s, m]));

// The dots button of the panel header: a badge counts the hidden metrics (9+ above nine).
export function mfButton(id, sources, ctx) {
  const n = hiddenCount(sources, overOf());
  const b = h('button', `mf${n ? ' has' : ''}`, h('i'), Object.assign(h('b', '', n > 9 ? '9+' : String(n)), { hidden: !n }));
  b.type = 'button'; b.dataset.fk = 'mf'; b.title = 'Choose the metrics to show'; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'mpop');
  b.setAttribute('aria-expanded', String(mpop.id === id)); b.setAttribute('aria-label', n ? `Metrics, ${n} hidden` : 'Metrics');
  b.onclick = () => (mpop.id === id ? mpopClose(false) : mpopOpen(id, sources, ctx));
  return b;
}
export const mfTrack = (ctx) => { if (mpop.id === ctx.panelId) mpop.ctx = ctx; }; // a redraw hands over its new context

function build() {
  const el = mpop.el = h('div', 'mpop'); el.id = 'mpop'; el.setAttribute('role', 'dialog'); el.hidden = true;
  ttl = h('h3', '', 'Metrics'); ttl.id = 'mpop-title'; el.setAttribute('aria-labelledby', 'mpop-title');
  srch = h('input', 'srch'); srch.type = 'search'; srch.placeholder = 'Find a metric'; srch.setAttribute('aria-label', 'Find a metric'); srch.dataset.k = '@q'; srch.oninput = () => fill();
  lst = h('div', 'lst');
  showAll = h('button', 'rs', 'Show all'); showAll.type = 'button'; showAll.dataset.k = '@all';
  reset = h('button', 'rs', 'Reset to defaults'); reset.type = 'button'; reset.dataset.k = '@reset'; reset.title = 'Back to the metrics each script shows by default';
  resetOrd = h('button', 'rs', 'Reset order'); resetOrd.type = 'button'; resetOrd.dataset.k = '@order';
  resetOrd.onclick = () => { if (resetOrd.getAttribute('aria-disabled') !== 'true') { orderSave(withoutOrder(orderLoad())); mpop.ctx.rerender(); } };
  showAll.onclick = () => commit(withOn(overOf(), mpop.sources, items(mine()), true));
  reset.onclick = () => { if (reset.getAttribute('aria-disabled') !== 'true') commit(withReset(overOf(), mpop.sources, mine())); };
  el.append(ttl, srch, lst, h('hr'), showAll, reset, resetOrd); document.body.append(el);
  el.addEventListener('keydown', (ev) => {
    const fs = [...el.querySelectorAll('input:not(:disabled), .rs')], i = fs.indexOf(document.activeElement);
    if (ev.key === 'Tab' && i >= 0 && (ev.shiftKey ? i === 0 : i === fs.length - 1)) { ev.preventDefault(); mpopClose(true); } // Tab out closes
    else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && fs.length) { ev.preventDefault(); fs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + fs.length) % fs.length].focus(); }
  });
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && mpop.id) { ev.stopPropagation(); mpopClose(true); } }, true); // capture phase: the page's own Escape (leave the agent) must not also fire
  addEventListener('pointerdown', (ev) => { if (mpop.id && !el.contains(ev.target) && !ev.target.closest?.('.mf')) mpopClose(false); }, true);
  addEventListener('resize', () => { if (mpop.id) place(); });
  addEventListener('scroll', () => { if (mpop.id) place(); }, true);
}
function commit(next) {
  if (!panelEl()?.isConnected) return mpopClose(false); // the panel is gone or hidden: `sources` are stale, save nothing
  setOver(next); mpop.ctx.rerender(); }
// aria-expanded of the dots button.
function mark(id = mpop.id) {
  panelEl(id)?.querySelector('.mf')?.setAttribute('aria-expanded', String(!!mpop.id));
}
export function mpopOpen(id, sources, ctx) {
  if (mpop.id) mpopClose(false);
  if (!mpop.el) build();
  Object.assign(mpop, { id, sources, ctx, sig: '' }); srch.value = '';
  mark(); fill(); mpop.el.hidden = false; place();
  srch.focus({ preventScroll: true });
}
export function mpopClose(refocus) {
  if (!mpop.id) return;
  const { id } = mpop; mpop.el.hidden = true; mpop.id = null; mpop.sig = ''; mark(id);
  if (refocus) btnOf(id)?.focus();
}
// After a redraw of the panel: follow the new buttons, refresh the list; close when the panel folded or the source is gone.
export function mpopSync(p) {
  if (mpop.id !== p.panel.panelId) return;
  const srcs = p.panel.data?.sources;
  if (p.el.classList.contains('collapsed') || !Array.isArray(srcs)) return mpopClose(false);
  mpop.sources = shownSources(srcs, hiddenSrc()); mark(); fill(); place();
}
function place() {
  const el = mpop.el, w = el.offsetWidth, hh = el.offsetHeight, a = btnOf();
  if (!(a instanceof HTMLElement) || !a.offsetParent) return mpopClose(false); // the button is gone (panel hidden, other agent)
  const r = a.getBoundingClientRect(); // under the header button, like the pipeline's column popover
  el.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
  el.style.top = `${Math.max(4, r.bottom + 2 + hh > innerHeight - 4 ? r.top - 2 - hh : r.bottom + 2)}px`;
}
const box = (checked, indet, disabled, k, onchange) => { const b = h('input'); b.type = 'checkbox'; b.checked = checked; b.indeterminate = indet; b.disabled = disabled; b.dataset.k = k; b.onchange = onchange; return b; };
// The row of a section: the mouse selects all its metrics (click) or clears them (right click, `always` ones stay); the keyboard (Space on the box, no mouse detail) still toggles. Hidden sources are not in mpop.sources, so they are never touched.
function secRow(g, n, ms, set, s) {
  const its = ms.map((m) => [s, m]), r = h('label', 'g', box(n === ms.length, n > 0 && n < ms.length, ms.every((m) => m.always), `g:${s.name}/${g}`, () => set(its, n !== ms.length)), h('span', '', g), h('span', 'hint', `${n}/${ms.length}`));
  r.title = 'Click: select all, right click: clear';
  r.onclick = (e) => { if (e.detail) { e.preventDefault(); set(its, true); } };
  r.oncontextmenu = (e) => { e.preventDefault(); set(its, false); };
  return r;
}
// Rebuilds the list only when what it shows changed (a poll redraw of the panel leaves the boxes alone, so a click is never lost), and puts the focus back on the same control.
function fill() {
  const { id } = mpop, over = overOf(), q = srch.value.trim().toLowerCase(), srcs = mine();
  const spec = srcs.map((s) => {
    const srcHit = !q || s.name.toLowerCase().includes(q);
    const blocks = [...new Set(s.metrics.map((m) => m.group || ''))].map((g) => {
      const all = s.metrics.filter((m) => (m.group || '') === g), ms = srcHit || g.toLowerCase().includes(q) ? all : all.filter((m) => String(m.label ?? m.id).toLowerCase().includes(q));
      return { g, ms };
    }).filter((b) => b.ms.length);
    return { s, blocks };
  }).filter((x) => x.blocks.length);
  const ord = orderLoad(), ordSet = !orderEmpty(ord);
  resetOrd.title = 'Back to the order of the scripts for the cards and their metrics';
  const changed = srcs.some((s) => s.metrics.some((m) => Object.hasOwn(over, mkey(s, m))));
  const sig = JSON.stringify([id, q, spec.map(({ s, blocks }) => [s.name, s.metrics.filter((m) => isOn(s, m, over)).length, s.metrics.length, blocks.map(({ g, ms }) => [g, ms.map((m) => [m.id, m.label, isOn(s, m, over), !!m.always, dflt(m)])])]), changed, ordSet]);
  if (sig === mpop.sig) return;
  mpop.sig = sig;
  const focus = mpop.el.contains(document.activeElement) ? document.activeElement.dataset.k : null, top = lst.scrollTop;
  const set = (its, on) => commit(withOn(overOf(), mpop.sources, its, on));
  const rows = spec.flatMap(({ s, blocks }) => [
    h('h3', 'src', s.name, h('span', 'hint', `${s.metrics.filter((m) => isOn(s, m, over)).length} of ${s.metrics.length}`)),
    ...blocks.flatMap(({ g, ms }) => {
      const n = ms.filter((m) => isOn(s, m, over)).length;
      return [
        g && secRow(g, n, ms, set, s),
        ...ms.map((m) => h('label', g ? 'm' : 'm flat', box(isOn(s, m, over), false, !!m.always, mkey(s, m), (e) => set([[s, m]], e.target.checked)), h('span', '', String(m.label ?? m.id)), m.always ? h('span', 'hint', 'always') : !dflt(m) ? h('span', 'hint', 'off by default') : null)),
      ];
    }),
  ]);
  lst.replaceChildren(...(rows.some(Boolean) ? rows.filter(Boolean) : [h('div', 'none', 'No metric matches')]));
  lst.scrollTop = top;
  reset.setAttribute('aria-disabled', String(!changed)); resetOrd.setAttribute('aria-disabled', String(!ordSet));
  if (focus) (mpop.el.querySelector(`[data-k="${CSS.escape(focus)}"]`) ?? srch).focus();
}
