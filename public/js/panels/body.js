import { post } from '../api.js';
import { colResize, colsFor, colsApply, colsDef, colsEmpty, colsHidden, colsLoad, colsSaved, colsTouched, cpop, cpopClose, cpopSync } from './columns.js';
import { mpop, mpopClose } from './metrics-filter.js';
import { panelHidden, panelUiKey, pdrag, setPanelUi } from './jobrows.js';
import { PANEL_KINDS } from './kinds.js';
import { pipelinesTick } from '../pipelines-dialog.js';
import { ARBITER, runnerSrcList, panelMap, panelStatus, replaying, selected } from '../state.js';
import { $, h, loadJson } from '../util/dom.js';
import { fmtTs } from '../util/time.js';
import { ui } from '../ui.js';

const UNKNOWN_KIND = { rank: 90, summary: () => '', render: (el) => el.append(h('div', 'pn-note', 'This Jarvis version cannot show this panel')) };
const kindOf = (p) => PANEL_KINDS[p.panel.kind] ?? UNKNOWN_KIND;
const statusSig = (s) => s && [s.ok, s.error, s.at && fmtTs(s.at), s.detail?.map?.((d) => [d.source, d.ok, d.error, d.errorKind, d.at && fmtTs(d.at)])];

// Counts in colour as in the mockup: running and open counts, and the whole failed or stale part. The text stays the plain summary.
function sumParts(sum) {
  return sum.split(' · ').flatMap((t, i) => {
    const m = /^(\d+)( running| failed| open| stale)(.*)$/.exec(t), n = m?.[2].trim();
    return [i ? ' · ' : null, t === 'paused' ? h('span', 'sc-open', t) : !m ? t : n === 'failed' || n === 'stale' ? h('span', `sc-${n}`, t) : [h('span', `sc-${n}`, m[1]), m[2] + m[3]]].flat();
  });
}
// Drag the bottom edge to set the body height (one row .. 60% of the window); double-click returns to content height. Kept per panel with the other panel prefs.
function gripBody(p) {
  const id = () => p.panel.panelId;
  p.grip.addEventListener('pointerdown', (ev) => {
    if (ev.button) return;
    ev.preventDefault();
    const h0 = p.body.getBoundingClientRect().height, y0 = ev.clientY, lo = p.body.querySelector('li:not(.ch)')?.offsetHeight ?? 32;
    let h = h0;
    p.grip.setPointerCapture(ev.pointerId);
    p.grip.classList.add('dragging'); p.el.classList.add('dragging');
    const move = (e) => { h = Math.round(Math.max(h0 + e.clientY - y0, lo)); p.body.style.height = `${h}px`; const st = $('panels'), ex = st.scrollHeight - st.clientHeight; if (ex > 0) { h = Math.max(h - ex, lo); p.body.style.height = `${h}px`; } };
    p.grip.addEventListener('pointermove', move);
    const end = () => { p.grip.removeEventListener('pointermove', move); p.grip.removeEventListener('pointerup', end); p.grip.removeEventListener('lostpointercapture', end); p.grip.classList.remove('dragging'); p.el.classList.remove('dragging'); h = Math.round(p.body.getBoundingClientRect().height); setPanelUi(id(), { h }); p.sig = ''; };
    p.grip.addEventListener('pointerup', end); p.grip.addEventListener('lostpointercapture', end);
  });
  p.grip.addEventListener('dblclick', () => { setPanelUi(id(), { h: undefined }); p.sig = ''; p.body.style.height = ''; });
}
function updateBlock(p, ui) {
  const { panelId, title, data } = p.panel, kind = kindOf(p), status = panelStatus.get(panelId);
  const collapsed = ui.collapsed ?? kind.collapsed?.(data, status) ?? false, cols = colsFor(p.panel.kind, data), cid = kind.colsId?.(data, ui, panelId) ?? panelId; // cid: the key of the column state (per runner source for Jobs)
  const sig = JSON.stringify([p.panel, statusSig(status), ui, cid, colsLoad(cid), colsSaved(cid), [...colsHidden(cols, cid)], collapsed, replaying, runnerSrcList.map((x) => [x.name, x.status]), kind.deps?.(data, panelId)]);
  if (sig === p.sig) return;
  p.sig = sig;
  if (!p.el) {
    p.el = h('section', 'pn'); p.el.dataset.panel = panelId; p.el.dataset.kind = p.panel.kind;
    p.head = h('div', 'pn-h'); p.body = h('div', 'pn-body'); p.body.id = `pnb-${panelId}`;
    p.body.setAttribute('role', 'region');
    p.grip = h('div', 'pn-grip'); p.grip.title = 'Drag to resize · double-click to reset';
    const wrap = h('div', 'pn-wrap', p.body);
    p.el.append(p.head, wrap, p.grip);
    gripBody(p);
    p.body.addEventListener('scroll', () => p.body.classList.toggle('scrolled', p.body.scrollTop > 0), { passive: true }); // a soft shadow under the sticky column header
  }
  const ck = cols.map((c) => c.key).join(' '); // the resize handles follow the columns (they change with the pipeline spec)
  if (p.colKeys !== `${ck}|${cid}` && !p.body.parentElement.querySelector('.pn-cr.dragging')) {
    const wrap = p.body.parentElement; wrap.stop?.(); wrap.querySelectorAll('.pn-cr').forEach((e) => e.remove());
    if (cols.length) wrap.append(...colResize(wrap, p.body, cid, cols));
    p.colKeys = `${ck}|${cid}`;
  }
  if (!p.el.classList.contains('dragging') && !p.body.parentElement.querySelector('.pn-cr.dragging')) { // a re-render mid-drag must not overwrite the unsaved size
    p.body.style.height = ui.h ? `${ui.h}px` : '';
    colsApply(p.body, cols, colsLoad(cid), cid);
  }
  const fk = p.el.contains(document.activeElement) ? document.activeElement.dataset?.fk : null, top = p.body.scrollTop;
  p.el.classList.toggle('collapsed', collapsed);
  if (p.panel.kind === 'pipeline') p.el.dataset.status = data.status; // CSS hook: the paused look
  p.el.classList.toggle('stale', !!kind.stale?.(data, status));
  p.body.setAttribute('aria-label', title);
  const act = (action, args) => post('/panels/action', { panelId, action, ...args });
  const ctx = { panelId, colsId: cid, ui, collapsed, setUi: (patch) => setPanelUi(panelId, patch), rerender: () => { p.sig = ''; renderPanels(); } };
  const sum = kind.summary(data, status), meta = kind.meta?.(data, status), tog = h('button', 'pn-tog', ...(kind.open ? [] : [h('i', 'chev')]), h('span', 'pn-title', title), sum && h('span', 'pn-sep', '·'), h('span', 'pn-sum', ...sumParts(sum)), !collapsed && meta && h('span', 'pn-meta', meta));
  tog.type = 'button'; tog.dataset.fk = 'tog'; tog.title = kind.tip?.(data, sum) ?? sum;
  const fold = () => { setPanelUi(panelId, { collapsed: !collapsed }); ctx.rerender(); };
  tog.setAttribute('aria-expanded', String(!collapsed)); tog.setAttribute('aria-controls', p.body.id);
  tog.onclick = fold;
  p.head.replaceChildren(tog, ...(kind.buttons?.(data, status, act, ctx) ?? []));
  p.body.replaceChildren();
  kind.render(p.body, data, status, act, ctx);
  if (p.panel.kind === 'pipeline') { // a new pipeline view starts with its empty columns unchecked; an explicit choice (even all checked) keeps the saved list
    const cs = cols, def = colsTouched(cid) ? [] : cs.filter((c) => !c.pin && !c.essential && c.cell && colsEmpty(p.body, c)).map((c) => c.key);
    if (def.join() !== [...(colsDef.get(cid) ?? [])].join()) { colsDef.set(cid, new Set(def)); ctx.rerender(); } // shortcut: one redraw; the cells stay in the DOM when hidden, so the second pass finds the same set
  }
  p.body.style.setProperty('--cnt', `${Math.max(0, ...[...p.body.querySelectorAll('.cnt')].map((c) => c.textContent.length))}ch`); // every counter is as wide as the longest one in the panel: the bars end at one x
  p.body.scrollTop = top;
  if (fk) [...p.el.querySelectorAll('[data-fk]')].find((e) => e.dataset.fk === fk)?.focus();
  if (cpop.id === cid) cpopSync(p); else if (cpop.panel === panelId) cpopClose(false); // another runner source tab: the popover shows the old one
  pipelinesTick(); // an open Pipelines dialog follows the panel data
  kind.after?.(p);
  p.body.parentNode.place?.();
}
// Shown only with the arbiter selected and at least one panel not hidden by hand.
export function renderPanels() {
  const box = $('panels'), all = loadJson(panelUiKey());
  const vis = selected === ARBITER ? [...panelMap.values()].filter((p) => !panelHidden(p.panel.panelId, all)) : [];
  vis.sort((a, b) => kindOf(a).rank - kindOf(b).rank || (a.panel.panelId < b.panel.panelId ? -1 : 1));
  box.hidden = !vis.length;
  if (pdrag) return;
  for (const p of vis) updateBlock(p, all[p.panel.panelId] ?? {});
  [...box.children].filter((c) => !vis.some((p) => p.el === c)).forEach((c) => c.remove());
  if (mpop.id && !vis.some((p) => p.panel.panelId === mpop.id)) mpopClose(false); // its panel was removed or hidden
  vis.forEach((p, i) => { if (box.children[i] !== p.el) box.insertBefore(p.el, box.children[i] ?? null); });
}
let panelTimer = 0; // replay delivers many events at once: render after the burst
export const schedulePanels = () => { if (!panelTimer) panelTimer = setTimeout(() => { panelTimer = 0; renderPanels(); }, 0); };
Object.assign(ui, { schedulePanels });
