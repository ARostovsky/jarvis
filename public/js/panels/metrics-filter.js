import { WS } from '../state.js';
import { h } from '../util/dom.js';
import { dflt, hiddenCount, isOn, mkey, metricIds, orderEmpty, readHiddenSrc, readOrder, readOver, shownSources, withOn, withoutOrder, withReset, withSrcHidden } from './metrics-model.js';

// Which metrics a panel shows: the overrides against the script's defaults live per workspace in localStorage `jarvis.metrics.<workspace>.<panelId>` as { "<source>/<id>": true | false } (see metrics-model.js). Two entry points open the one popover (mirrors the pipeline's column popover in columns.js, with its own singleton): the dots button in the panel header (every source) and the "N of M shown" link of a card (that source only, placed beside the panel with a notch pointing at the link).
const okey = (id) => `jarvis.metrics.${WS}.${id}`;
export const ovRaw = (id) => { try { return localStorage.getItem(okey(id)) ?? ''; } catch { return ''; } };
export const ovLoad = (id) => readOver(ovRaw(id));
// Sources this workspace hides in the panel (`jarvis.metricsHidden.<workspace>`, a list of names).
const hkey = (ws) => `jarvis.metricsHidden.${ws}`;
export const hiddenRaw = (ws = WS) => { try { return localStorage.getItem(hkey(ws)) ?? ''; } catch { return ''; } };
export const hiddenSrc = (ws = WS) => readHiddenSrc(hiddenRaw(ws));
export const setSrcHidden = (name, hide, ws = WS) => { const n = withSrcHidden(hiddenSrc(ws), name, hide); try { n.length ? localStorage.setItem(hkey(ws), JSON.stringify(n)) : localStorage.removeItem(hkey(ws)); } catch {} };
// The order of the cards and of the tiles in them (`jarvis.metricsOrder.<workspace>`, ids only, see readOrder).
const rkey = (ws) => `jarvis.metricsOrder.${ws}`;
export const orderRaw = (ws = WS) => { try { return localStorage.getItem(rkey(ws)) ?? ''; } catch { return ''; } };
export const orderLoad = (ws = WS) => readOrder(orderRaw(ws));
export const orderSave = (o, ws = WS) => { try { orderEmpty(o) ? localStorage.removeItem(rkey(ws)) : localStorage.setItem(rkey(ws), JSON.stringify(o)); } catch {} };
// Group headers in the cards: one global preference, `jarvis.metricsGroups` = "1" shows them (off by default).
const GKEY = 'jarvis.metricsGroups';
export const groupsRaw = () => { try { return localStorage.getItem(GKEY) ?? ''; } catch { return ''; } };
export const groupsOn = () => groupsRaw() === '1';
export const setGroupsOn = (on) => { try { on ? localStorage.setItem(GKEY, '1') : localStorage.removeItem(GKEY); } catch {} };
const ovSave = (id, o) => { try { Object.keys(o).length ? localStorage.setItem(okey(id), JSON.stringify(o)) : localStorage.removeItem(okey(id)); } catch {} };

// id: panel id of the open popover, scope: source name or null (all), ctx: the panel's render context (rerender), sources: the latest panel data, sig: what the list shows now.
export const mpop = { el: null, id: null, scope: null, ctx: null, sources: [], sig: '' };
let ttl, srch, lst, showAll, reset, resetOrd;
const panelEl = (id = mpop.id) => document.querySelector(`#panels [data-panel="${CSS.escape(id ?? '')}"]`);
const linkOf = (name, id = mpop.id) => panelEl(id)?.querySelector(`.ft .hint[data-src="${CSS.escape(name)}"]`);
const btnOf = (id = mpop.id) => panelEl(id)?.querySelector('.mf');
const mine = () => (mpop.scope ? mpop.sources.filter((s) => s.name === mpop.scope) : mpop.sources);
const items = (srcs) => srcs.flatMap((s) => s.metrics.map((m) => [s, m]));

// The dots button of the panel header: a badge counts the hidden metrics (9+ above nine).
export function mfButton(id, sources, ctx) {
  const n = hiddenCount(sources, ovLoad(id));
  const b = h('button', `mf${n ? ' has' : ''}`, h('i'), Object.assign(h('b', '', n > 9 ? '9+' : String(n)), { hidden: !n }));
  b.type = 'button'; b.dataset.fk = 'mf'; b.title = 'Choose the metrics to show'; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'mpop');
  b.setAttribute('aria-expanded', String(mpop.id === id && !mpop.scope)); b.setAttribute('aria-label', n ? `Metrics, ${n} hidden` : 'Metrics');
  b.onclick = () => (mpop.id === id && !mpop.scope ? mpopClose(false) : mpopOpen(id, null, sources, ctx));
  return b;
}
// The footer link of a card.
export function mfLink(id, src, shown, ctx, sources) {
  const b = h('button', 'hint', shown === src.metrics.length ? `all ${shown} shown` : `${shown} of ${src.metrics.length} shown`);
  b.type = 'button'; b.dataset.src = src.name; b.dataset.fk = `ft:${src.name}`; b.title = `Choose the metrics of ${src.name}`; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'mpop');
  b.setAttribute('aria-expanded', String(mpop.id === id && mpop.scope === src.name));
  b.onclick = () => (mpop.id === id && mpop.scope === src.name ? mpopClose(false) : mpopOpen(id, src.name, sources, ctx));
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
  resetOrd.onclick = () => { if (resetOrd.getAttribute('aria-disabled') !== 'true') { orderSave(withoutOrder(orderLoad(), mpop.scope ?? undefined)); mpop.ctx.rerender(); } };
  showAll.onclick = () => commit(withOn(ovLoad(mpop.id), mpop.sources, items(mine()), true));
  reset.onclick = () => { if (reset.getAttribute('aria-disabled') !== 'true') commit(withReset(ovLoad(mpop.id), mpop.sources, mine())); };
  el.append(ttl, srch, lst, h('hr'), showAll, reset, resetOrd); document.body.append(el);
  el.addEventListener('keydown', (ev) => {
    const fs = [...el.querySelectorAll('input:not(:disabled), .rs')], i = fs.indexOf(document.activeElement);
    if (ev.key === 'Tab' && i >= 0 && (ev.shiftKey ? i === 0 : i === fs.length - 1)) { ev.preventDefault(); mpopClose(true); } // Tab out closes
    else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && fs.length) { ev.preventDefault(); fs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + fs.length) % fs.length].focus(); }
  });
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && mpop.id) { ev.stopPropagation(); mpopClose(true); } }, true); // capture phase: the page's own Escape (leave the agent) must not also fire
  addEventListener('pointerdown', (ev) => { if (mpop.id && !el.contains(ev.target) && !ev.target.closest?.('.mf, .ft .hint[data-src]')) mpopClose(false); }, true);
  addEventListener('resize', () => { if (mpop.id) place(); });
  addEventListener('scroll', () => { if (mpop.id) place(); }, true);
}
function commit(next) {
  if (!panelEl()?.isConnected) return mpopClose(false); // the panel is gone or hidden: `sources` are stale, save nothing
  ovSave(mpop.id, next); mpop.ctx.rerender(); }
// aria-expanded of both entry points and the dashed mark on the card the popover is about.
function mark(id = mpop.id) {
  const p = panelEl(id); if (!p) return;
  p.querySelector('.mf')?.setAttribute('aria-expanded', String(!!mpop.id && !mpop.scope));
  p.querySelectorAll('.ft .hint[data-src]').forEach((b) => b.setAttribute('aria-expanded', String(!!mpop.id && b.dataset.src === mpop.scope)));
  p.querySelectorAll('.ms[data-src]').forEach((c) => c.classList.toggle('target', !!mpop.id && c.dataset.src === mpop.scope));
}
export function mpopOpen(id, scope, sources, ctx) {
  if (mpop.id) mpopClose(false);
  if (!mpop.el) build();
  Object.assign(mpop, { id, scope, sources, ctx, sig: '' }); srch.value = '';
  ttl.textContent = scope ? `Metrics of ${scope}` : 'Metrics'; mpop.el.classList.toggle('scoped', !!scope);
  mark(); fill(); mpop.el.hidden = false; place();
  (scope ? lst.querySelector('input:not(:disabled)') : srch)?.focus({ preventScroll: true });
}
export function mpopClose(refocus) {
  if (!mpop.id) return;
  const { id, scope } = mpop; mpop.el.hidden = true; mpop.id = null; mpop.sig = ''; mark(id);
  if (refocus) (scope ? linkOf(scope, id) : btnOf(id))?.focus();
}
// After a redraw of the panel: follow the new buttons, refresh the list; close when the panel folded or the source is gone.
export function mpopSync(p) {
  if (mpop.id !== p.panel.panelId) return;
  const srcs = p.panel.data?.sources;
  if (p.el.classList.contains('collapsed') || !Array.isArray(srcs) || (mpop.scope && !srcs.some((s) => s?.name === mpop.scope))) return mpopClose(false);
  mpop.sources = shownSources(srcs, hiddenSrc()); mark(); fill(); place();
}
function place() {
  const el = mpop.el, w = el.offsetWidth, hh = el.offsetHeight, a = mpop.scope ? linkOf(mpop.scope) : btnOf();
  if (!(a instanceof HTMLElement) || !a.offsetParent) return mpopClose(false); // the entry point is gone (panel hidden, other agent)
  el.classList.remove('side', 'sideL');
  if (!mpop.scope) { // global: under the header button, like the pipeline's column popover
    const r = a.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
    el.style.top = `${Math.max(4, r.bottom + 2 + hh > innerHeight - 4 ? r.top - 2 - hh : r.bottom + 2)}px`;
    return;
  }
  // one card: beside the panel level with the card (right, else left), with a notch at the link; no room on either side: under the card
  const p = panelEl().getBoundingClientRect(), c = a.closest('.ms').getBoundingClientRect(), r = a.getBoundingClientRect();
  const right = p.right + 10 + w <= innerWidth - 4, left = p.left - 10 - w >= 4;
  if (!right && !left) {
    el.style.left = `${Math.max(4, Math.min(c.left, innerWidth - w - 4))}px`;
    el.style.top = `${Math.max(4, c.bottom + 2 + hh > innerHeight - 4 ? c.top - 2 - hh : c.bottom + 2)}px`;
    return;
  }
  const top = Math.max(4, Math.min(c.top, innerHeight - hh - 4));
  el.classList.add(right ? 'side' : 'sideL');
  el.style.left = `${right ? p.right + 10 : p.left - 10 - w}px`; el.style.top = `${top}px`;
  el.style.setProperty('--notch', `${Math.max(14, Math.min(r.top + r.height / 2 - top, hh - 14))}px`);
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
  const { id } = mpop, over = ovLoad(id), q = srch.value.trim().toLowerCase(), srcs = mine();
  const spec = srcs.map((s) => {
    const srcHit = !q || s.name.toLowerCase().includes(q);
    const blocks = [...new Set(s.metrics.map((m) => m.group || ''))].map((g) => {
      const all = s.metrics.filter((m) => (m.group || '') === g), ms = srcHit || g.toLowerCase().includes(q) ? all : all.filter((m) => String(m.label ?? m.id).toLowerCase().includes(q));
      return { g, ms };
    }).filter((b) => b.ms.length);
    return { s, blocks };
  }).filter((x) => x.blocks.length);
  const ord = orderLoad(), ordSet = mpop.scope ? !!metricIds(ord, mpop.scope).length : !orderEmpty(ord);
  resetOrd.title = mpop.scope ? 'Back to the order of the script for the metrics of this card' : 'Back to the order of the scripts for the cards and their metrics';
  const changed = srcs.some((s) => s.metrics.some((m) => Object.hasOwn(over, mkey(s, m))));
  const sig = JSON.stringify([id, mpop.scope, q, spec.map(({ s, blocks }) => [s.name, s.metrics.filter((m) => isOn(s, m, over)).length, s.metrics.length, blocks.map(({ g, ms }) => [g, ms.map((m) => [m.id, m.label, isOn(s, m, over), !!m.always, dflt(m)])])]), changed, ordSet]);
  if (sig === mpop.sig) return;
  mpop.sig = sig;
  const focus = mpop.el.contains(document.activeElement) ? document.activeElement.dataset.k : null, top = lst.scrollTop;
  const set = (its, on) => commit(withOn(ovLoad(id), mpop.sources, its, on));
  const rows = spec.flatMap(({ s, blocks }) => [
    !mpop.scope && h('h3', 'src', s.name, h('span', 'hint', `${s.metrics.filter((m) => isOn(s, m, over)).length} of ${s.metrics.length}`)),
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
