import { $, loadJson, saveJson } from './util/dom.js';
import { WS } from './state.js';

// Panel geometry: drag the edges to resize, the header to move; remembered per workspace, double-click resets to the stepped default.
const PANEL_MIN_W = 440; // the header row of the arbiter (JARVIS, VIEW, COMPACT, RESET, close) and the input row fit on one line; a narrower window overlays the panel at the window width (CSS) instead of squeezing it
// The default width steps with the viewport so the metric tiles fill whole columns: 3 under 1600, 4 at 1600-2199, 5 from 2200 (a column needs 188n+22 panel px: tile 180, gap 8, padding 20, scrollbar 8, borders 2; wide mode starts at the 650 step).
export const steppedW = (vw) => (vw >= 2200 ? 962 : vw >= 1600 ? 774 : 650);
const PANEL0 = () => ({ w: steppedW(innerWidth), x: 16, t: 56, b: 16 }); // t clears LINK and the DRAG hint
const panelKey = (ws = WS) => `jarvis.panel.${ws}`; // one geometry per workspace: a new workspace (no key) starts at the stepped default
function loadPanel() {
  const own = { ...loadJson(panelKey()) }; // the spread also guards a corrupt value (a JSON primitive): it reads as empty, the render never breaks
  // One-time migration from the old global jarvis.panel key: only the workspace open at the upgrade keeps the dragged geometry, every other workspace starts at the stepped default.
  const legacy = { ...loadJson('jarvis.panel') };
  try { localStorage.removeItem('jarvis.panel'); } catch {} // one-way: a dormant legacy key can never re-seed over a double-click reset
  if (WS && !('w' in own) && 'w' in legacy) { saveJson(panelKey(), legacy); return { ...PANEL0(), ...legacy }; } // only a real workspace id may consume the legacy geometry, never a null jarvis.ws
  return { ...PANEL0(), ...own };
}
export let panelBox = loadPanel();
// The top band (#tabs with the SETTINGS #gear beside it, two DOM objects on one fixed band) is the
// hard ceiling of every free window: the panel below and the docs dialog (mdview.js, the same bound)
// clamp their top edge under it, so no drag, resize or stored geometry can cover or rise past it.
// Measured live, never cached: the strip only grows as its tabs render, and a value pinned at boot
// (the empty strip) would seat a window over the band's bottom edge.
export function barBottom() {
  const t = $('tabs').getBoundingClientRect(), g = $('gear').getBoundingClientRect();
  return Math.ceil(Math.max(t.bottom, g.bottom));
}
export function setPanel(p) {
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const w = clamp(p.w, PANEL_MIN_W, innerWidth - 240), t = clamp(p.t, barBottom(), innerHeight - p.b - 200);
  panelBox = { w, t, x: clamp(p.x, 0, innerWidth - w), b: clamp(p.b, 0, innerHeight - t - 200) };
  for (const k in panelBox) document.documentElement.style.setProperty(`--panel-${k}`, `${Math.round(panelBox[k])}px`);
}
export const applyWsPanel = () => { panelBox = loadPanel(); setPanel(panelBox); }; // a workspace switch re-applies the geometry the new workspace remembers
setPanel(panelBox);
addEventListener('resize', () => setPanel(panelBox));
function panelDrag(el, apply) {
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button')) return;
    ev.preventDefault();
    const p0 = { ...panelBox }, x0 = ev.clientX, y0 = ev.clientY;
    const key = panelKey(); // a workspace switch mid-drag must not save the old workspace's geometry under the new workspace's key
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => setPanel({ ...p0, ...apply(p0, e.clientX - x0, e.clientY - y0) });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => {
      el.removeEventListener('pointermove', move);
      el.classList.remove('dragging');
      saveJson(key, panelBox);
    }, { once: true });
  });
  el.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button')) return;
    setPanel(PANEL0());
    try { localStorage.removeItem(panelKey()); } catch {}
  });
}
panelDrag($('pgrip'), (p, dx) => ({ w: p.w - dx }));
panelDrag($('pgripT'), (p, dx, dy) => ({ t: p.t + dy }));
panelDrag($('pgripB'), (p, dx, dy) => ({ b: p.b - dy }));
panelDrag($('pgripR'), (p, dx) => { dx = Math.min(Math.max(dx, PANEL_MIN_W - p.w), p.x, Math.max(PANEL_MIN_W, innerWidth - 240) - p.w); return { w: p.w + dx, x: p.x - dx }; }); // the left edge stays put
// Moving keeps the height: the vertical shift is limited by the free space above and below.
panelDrag($('panel').querySelector('header'), (p, dx, dy) => {
  dy = Math.min(Math.max(dy, -p.t), p.b);
  return { x: p.x - dx, t: p.t + dy, b: p.b - dy };
});
