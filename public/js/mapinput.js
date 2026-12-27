import { layout } from './graph.js';
import { select } from './select.js';
import { agents } from './state.js';
import { $ } from './util/dom.js';
import { applyVB, posKey, savePos, screenAspect, setUserView, userView, vb } from './viewport.js';
// Pointer input of the map: drag a node, pan, zoom, resize, reset.
const svg = $('view');
const toWorld = (ev) => {
  const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svg.getScreenCTM().inverse());
  return { x: p.x, y: p.y };
};

// Drag a node; a press without movement still counts as a click.
export function draggable(g, id) {
  g.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    if (ev.button) return; // right-click opens the menu; selecting here would refit the map under it
    const a = agents.get(id), start = toWorld(ev), p0 = { ...(a.p ?? { x: 0, y: 0 }) };
    let moved = false;
    g.setPointerCapture(ev.pointerId);
    const move = (e) => {
      const w = toWorld(e), dx = w.x - start.x, dy = w.y - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      g.classList.add('dragging');
      a.p = { x: p0.x + dx, y: p0.y + dy };
      a.pinned = true;
      layout();
    };
    const up = () => {
      g.removeEventListener('pointermove', move);
      g.classList.remove('dragging');
      if (moved) savePos(id, a.p);
      else select(id);
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up, { once: true });
  });
}

svg.addEventListener('pointerdown', (ev) => {
  if (ev.button || ev.target.closest('#core')) return;
  const start = toWorld(ev);
  svg.setPointerCapture(ev.pointerId);
  svg.classList.add('panning');
  const move = (e) => {
    const w = toWorld(e);
    vb.x -= w.x - start.x;
    vb.y -= w.y - start.y;
    setUserView(true);
    applyVB();
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', () => { svg.removeEventListener('pointermove', move); svg.classList.remove('panning'); }, { once: true });
});

svg.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const w = toWorld(ev), k = Math.exp(ev.deltaY * 0.0015);
  const nw = Math.min(Math.max(vb.w * k, 400), 4000), f = nw / vb.w;
  vb.x = w.x - (w.x - vb.x) * f;
  vb.y = w.y - (w.y - vb.y) * f;
  vb.w = nw;
  vb.h *= f;
  setUserView(true);
  applyVB();
}, { passive: false });

// Window or panel resize: refit, or keep the user's zoom and center while matching the new shape.
new ResizeObserver(() => {
  if (!userView) return layout();
  const cx = vb.x + vb.w / 2;
  vb.w = vb.h * screenAspect();
  vb.x = cx - vb.w / 2;
  applyVB();
}).observe(svg);

svg.addEventListener('dblclick', (ev) => {
  if (ev.target.closest('.badge')) return; // a badge press is its own click control; a double click on one must not also reset the view
  setUserView(false); // a double click anywhere on the map, a node or the core included, refits: the tree then fills the canvas
  agents.forEach((a) => { a.pinned = false; });
  try { localStorage.removeItem(posKey()); } catch {}
  layout();
});
