import { busyTree, hiddenByHand, isFolded } from './fold.js';
import { agents, ARBITER, kidsOf, parentOf, pos, R, replaying, selected } from './state.js';
import { $ } from './util/dom.js';
import { applyVB, orbit, screenAspect, userView, vb } from './viewport.js';

 // Jarvis has no p: it sits at the origin


// Jarvis's agents sit on an inner ring, sub-agents on an outer ring inside their lead's own sector, so fans never cross.
// Both rings grow until every node is GAP from its neighbours; the x axis is stretched to the window's shape.
const GAP = 165; // node plus its labels, measured along the ring's short (vertical) axis
const RING_GAP = 230; // inner ring to outer ring
export function layout() {
  if (replaying) return; // the snapshot replay lays out once, at `ready`: per event it would fold and unfold groups that settle later and cost O(agents) each
  const all = kidsOf(ARBITER), foldJ = isFolded(ARBITER), hand = hiddenByHand();
  const keep = (a) => !hand[a.agent.id] && (!foldJ || busyTree(a) || a.agent.id === selected || a.agent.id === parentOf(selected));
  const tops = all.filter(keep);
  all.filter((a) => !tops.includes(a)).forEach((a) => {
    for (const n of [a, ...kidsOf(a.agent.id)]) {
      if (!n.pinned) n.p = { x: 0, y: 0 };
      n.hidden = true;
      n.g.classList.add('folded');
      n.link.classList.add('folded');
    }
  });
  tops.forEach((a) => { a.hidden = false; a.g.classList.remove('folded'); a.link.classList.remove('folded'); });
  $('coreBadge').classList.toggle('folded', !all.length);
  $('coreBadge').lastChild.textContent = all.length > tops.length ? `+${all.length - tops.length}` : '−';
  const subsOf = new Map(tops.map((a) => [a, kidsOf(a.agent.id)]));
  const shownSubs = (a) => (isFolded(a.agent.id) ? 0 : subsOf.get(a).length);
  // Angle each top agent needs: room for itself on the inner ring, or for its fan on the outer one.
  const need = (r1) => tops.map((a) => Math.max(GAP / r1, (shownSubs(a) * GAP) / (r1 + RING_GAP)));
  let r1 = R;
  while (need(r1).reduce((x, y) => x + y, 0) > 2 * Math.PI) r1 += 20;
  const want = need(r1), scale = (2 * Math.PI) / (want.reduce((x, y) => x + y, 0) || 1);
  const sx = Math.min(Math.max(screenAspect() * 0.85, 1.2), 2.4);
  const at = (t, r) => ({ x: Math.cos(t) * r * sx, y: Math.sin(t) * r });
  let t0 = -Math.PI / 2 - (want[0] ?? 0) * scale / 2; // first agent straight above Jarvis
  tops.forEach((a, i) => {
    const span = want[i] * scale, mid = t0 + span / 2;
    if (!a.pinned) a.p = at(mid, r1);
    place(a);
    const subs = subsOf.get(a), fold = isFolded(a.agent.id);
    a.badge.classList.toggle('folded', !subs.length);
    a.badge.lastChild.textContent = fold ? `+${subs.length}` : '−';
    a.badge.firstChild.setAttribute('r', fold && subs.length > 9 ? 15 : 12);
    subs.forEach((c, j) => {
      if (!c.pinned) c.p = fold ? { ...a.p } : at(t0 + ((j + 0.5) * span) / subs.length, r1 + RING_GAP);
      c.hidden = fold;
      c.g.classList.toggle('folded', fold);
      c.link.classList.toggle('folded', fold);
      place(c);
    });
    t0 += span;
  });
  fit();
}

orbit.refit = () => fit();
function fit() {
  if (userView) return;
  // Fit the actual content (core with its label, nodes with theirs) plus a margin, not a fixed home box.
  let x0 = -150, y0 = -140, x1 = 150, y1 = 170;
  agents.forEach((a) => {
    if (!a.p || a.hidden || a.agent.id === ARBITER) return;
    x0 = Math.min(x0, a.p.x - 110); x1 = Math.max(x1, a.p.x + 110);
    y0 = Math.min(y0, a.p.y - 70); y1 = Math.max(y1, a.p.y + 100);
  });
  // The orbit box is in the orbit's own units; its tags are drawn at scale `k = max(1, 0.95 * view width / pixels)` (see pins.js), so the box and the view depend on each other.
  // Solved by a few rounds; when the orbit cannot fit at a readable size (a very narrow window) the view is fitted with the tags at their nominal size and the user zooms out by hand.
  const px = $('view').getBoundingClientRect().width || 1, asp = screenAspect();
  const view = (k) => {
    let a0 = x0, b0 = y0, a1 = x1, b1 = y1;
    if (orbit.box) { a0 = Math.min(a0, orbit.box.x0 * k); b0 = Math.min(b0, orbit.box.y0 * k); a1 = Math.max(a1, orbit.box.x1 * k); b1 = Math.max(b1, orbit.box.y1 * k); }
    const pad = Math.max(40, 0.05 * Math.max(a1 - a0, b1 - b0));
    a0 -= pad; b0 -= pad; a1 += pad; b1 += pad;
    // Never zoom in so far that a lone core fills the screen.
    const minH = 560;
    if (b1 - b0 < minH) { const c = (b0 + b1) / 2; b0 = c - minH / 2; b1 = c + minH / 2; }
    // Grow the short side so the viewBox matches the window: no letterboxing.
    let w = a1 - a0, h = b1 - b0;
    if (w / h < asp) w = h * asp; else h = w / asp;
    return { x: (a0 + a1 - w) / 2, y: (b0 + b1 - h) / 2, w, h };
  };
  let k = 1, v = view(1), settled = false;
  for (let i = 0; i < 8 && !settled; i++) { const nk = Math.max(1, 0.95 * v.w / px); settled = Math.abs(nk - k) < 0.01; k = nk; if (!settled) v = view(k); }
  Object.assign(vb, settled ? v : view(1));
  applyVB();
}
function place(a) {
  a.g.style.transform = `translate(${a.p.x}px, ${a.p.y}px)`;
  const parentId = a.agent.parentId ?? ARBITER, o = pos(parentId);
  const dx = a.p.x - o.x, dy = a.p.y - o.y, d = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, (parentId === ARBITER ? 100 : 50) / d); // start at the parent's edge, not its center
  a.link.setAttribute('x1', o.x + dx * k);
  a.link.setAttribute('y1', o.y + dy * k);
  a.link.setAttribute('x2', a.p.x);
  a.link.setAttribute('y2', a.p.y);
}
