import { $, loadJson, saveJson } from './util/dom.js';

// Panel geometry: drag the edges to resize, the header to move; remembered across reloads, double-click resets.
const PANEL_MIN_W = 440; // the header row of the arbiter (JARVIS, VIEW, COMPACT, RESET, close) and the input row fit on one line; a narrower window overlays the panel at the window width (CSS) instead of squeezing it
const PANEL0 = { w: 440, x: 16, t: 56, b: 16 }; // t clears LINK and the DRAG hint
export let panelBox = { ...PANEL0, ...loadJson('jarvis.panel') };
export function setPanel(p) {
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const w = clamp(p.w, PANEL_MIN_W, innerWidth - 240), t = clamp(p.t, 0, innerHeight - p.b - 200);
  panelBox = { w, t, x: clamp(p.x, 0, innerWidth - w), b: clamp(p.b, 0, innerHeight - t - 200) };
  for (const k in panelBox) document.documentElement.style.setProperty(`--panel-${k}`, `${Math.round(panelBox[k])}px`);
}
setPanel(panelBox);
addEventListener('resize', () => setPanel(panelBox));
function panelDrag(el, apply) {
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button')) return;
    ev.preventDefault();
    const p0 = { ...panelBox }, x0 = ev.clientX, y0 = ev.clientY;
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => setPanel({ ...p0, ...apply(p0, e.clientX - x0, e.clientY - y0) });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => {
      el.removeEventListener('pointermove', move);
      el.classList.remove('dragging');
      saveJson('jarvis.panel', panelBox);
    }, { once: true });
  });
  el.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button')) return;
    setPanel(PANEL0);
    try { localStorage.removeItem('jarvis.panel'); } catch {}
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
