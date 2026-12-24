import { active, busyTree, grayN, grayOf, grayLabel, hideableIdle, hiddenByHand, isFolded, newestFirst } from './fold.js';
import { agents, ARBITER, kidsOf, parentOf, pos, R, replaying, selected } from './state.js';
import { $ } from './util/dom.js';
import { applyVB, orbit, screenAspect, userView, vb } from './viewport.js';

 // Jarvis has no p: it sits at the origin


// Jarvis's agents sit on an inner ring, sub-agents on an outer ring inside their lead's own sector, so fans never cross.
// Both rings grow until every node is GAP from its neighbours; the x axis is stretched to the window's shape.
// Long-stopped agents (the gray pool, fold.js) sit one ring further out: an unfolded fan reads as a bright
// inner arc of fresh moons and a gray outer arc of stopped ones. Every pool carries two gray controls by
// zero rule: the rim badge on its parent's rim (parked +N while closed, the closing minus while open)
// and, while an open pool still hides someone, the arc-end remainder +N, with the dotted trail of
// #grayArcs threading the revealed moons and ending at it. The top-level pool never joins the ring:
// it sits behind the core's gray handle until a click opens its own gray tail.
const GAP = 165; // node plus its labels, measured along the ring's short (vertical) axis
const RING_GAP = 230; // inner ring to outer ring
const HANDLE = 30; // a gray +N handle at the end of a gray arc
export const GRAY_CAP = 3; // stopped moons one gray-handle click reveals
const badgeR = (n) => (n > 99 ? 22 : n > 9 ? 19 : 15); // the +N glyphs must fit the circle
export function layout() {
  if (replaying) return; // the snapshot replay lays out once, at `ready`: per event it would fold and unfold groups that settle later and cost O(agents) each
  const all = kidsOf(ARBITER), foldJ = isFolded(ARBITER), hand = hiddenByHand();
  const gry = all.filter(grayOf); // the whole top-level pool, hand-hidden ones included
  // What the core's handle can reveal, newest first: a hand-hidden gray top is out of the pool (its
  // hide is its own), so the handle never shows a count it cannot expand, the dead-click bug.
  const corePool = newestFirst(gry.filter((a) => !hand[a.agent.id]));
  // The core's gray arc: the newest GRAY_CAP per revealed page of the pool while it is open (fold.js
  // keeps the pages per workspace), plus a gray top whose chat is open, so the pool never swallows a
  // selected agent. The zero rules of the core's gray controls: the rim badge (#coreGray) is the
  // parked +N while nothing is open and the minus while anything is, the arc-end remainder
  // (#coreGrayMore) shows while the open pool still hides someone.
  const shown = new Set([...corePool.slice(0, GRAY_CAP * grayN(ARBITER)), ...corePool.filter((a) => a.agent.id === selected || a.agent.id === parentOf(selected))]);
  const coreOpen = grayN(ARBITER) > 0, coreRest = Math.max(0, corePool.length - shown.size), coreSlot = coreOpen && shown.size > 0 && coreRest > 0;
  // The fresh tops keep the ring; the gray ones never join it, open arc or not, so the two groups never share state.
  const keep = (a) => !grayOf(a) && !hand[a.agent.id] && (!foldJ || busyTree(a) || a.agent.id === selected || a.agent.id === parentOf(selected));
  const tops = all.filter(keep);
  all.filter((a) => !tops.includes(a) && !shown.has(a)).forEach((a) => {
    for (const n of [a, ...kidsOf(a.agent.id)]) {
      if (!n.pinned) n.p = { x: 0, y: 0 };
      n.hidden = true;
      n.g.classList.add('folded');
      n.link.classList.add('folded');
      n.g.classList.toggle('gray', grayOf(n));
      n.link.classList.toggle('gray', grayOf(n));
    }
  });
  // The fresh tops keep the ring; the open gray ones follow them as one outer tail, so the two arcs never interleave.
  const order = [...tops, ...corePool.filter((a) => shown.has(a))];
  order.forEach((a) => { a.hidden = false; a.g.classList.remove('folded'); a.link.classList.remove('folded'); });
  gry.forEach((a) => { // the pool carries its gray ink open or closed, so a class assert never depends on visibility
    a.g.classList.add('gray');
    a.link.classList.add('gray');
  });
  const subsOf = new Map(order.map((a) => [a, kidsOf(a.agent.id)]));
  const fan = (a) => {
    const subs = subsOf.get(a), fold = isFolded(a.agent.id);
    // a folded fan reserves nothing: the sector is sized for the node itself (ARCHITECTURE: itself or its visible sub-agents)
    const rec = fold ? [] : subs.filter((c) => !hand[c.agent.id] && !grayOf(c)); // fresh moons on the bright inner arc
    const fGry = subs.filter(grayOf); // the whole pool, hand-hidden moons included
    const pool = fold ? [] : newestFirst(fGry.filter((c) => !hand[c.agent.id])); // what the handles can expand, newest first
    const vis = fold ? [] : pool.slice(0, GRAY_CAP * grayN(a.agent.id)); // the newest GRAY_CAP per revealed page while the pool is open
    return { subs, fold, rec, gry: fGry, pool, vis, rest: pool.length - vis.length };
  };
  // The gray block of a fan: its revealed moons packed GAP apart plus, while an arc-end badge sits in
  // its last slot (the parked +N of a closed pool, the remainder of an open one with more to reveal),
  // that badge's slice.
  const grayBlock = (f, rTop) => {
    const hAng = HANDLE / (rTop + 2 * RING_GAP);
    const slot = !f.fold && f.pool.length && (!f.vis.length || f.rest > 0) ? hAng : 0;
    return { gb: (f.vis.length * GAP) / (rTop + 2 * RING_GAP) + slot, hAng, slot };
  };
  // Angle each top agent needs: its own slot, or its two packed fan rows side by side, the fresh
  // block and the gray block with its badge slot.
  const need = (r1) => order.map((a) => {
    const f = fan(a), rTop = grayOf(a) ? r1 + RING_GAP : r1;
    const fb = (f.rec.length * GAP) / (rTop + RING_GAP); // the fresh block, packed GAP apart
    return Math.max(GAP / rTop, fb + grayBlock(f, rTop).gb);
  });
  const coreHAng = (r1) => HANDLE / (r1 + RING_GAP); // the core remainder's slice at the gray tail's end
  let r1 = R, want = need(r1);
  while (want.reduce((x, y) => x + y, 0) + (coreSlot ? coreHAng(r1) : 0) > 2 * Math.PI) { r1 += 20; want = need(r1); }
  // The fresh tops stretch to fill the ring; every gray row keeps its packed arc unstretched, so a
  // pool reads as one compact fan around its parent, never a scatter of lone stretched sectors.
  const grayW = want.reduce((x, y, i) => x + (grayOf(order[i]) ? y : 0), 0) + (coreSlot ? coreHAng(r1) : 0);
  const scale = (2 * Math.PI - grayW) / (want.reduce((x, y, i) => x + (grayOf(order[i]) ? 0 : y), 0) || 1);
  const spans = want.map((w, i) => w * (grayOf(order[i]) ? 1 : scale));
  const sx = Math.min(Math.max(screenAspect() * 0.85, 1.2), 2.4);
  const at = (t, r) => ({ x: Math.cos(t) * r * sx, y: Math.sin(t) * r });
  // The dotted trail of an open gray block (#grayArcs): one ellipse segment per block, from its first
  // revealed moon through the rest to the handle, so the badge visibly terminates the arc.
  const segs = [];
  const trail = (a, b, r) => {
    if (b <= a) return;
    const p = at(a, r), q = at(b, r); // the x-stretched world turns every radius into an ellipse
    segs.push(`M ${p.x.toFixed(1)} ${p.y.toFixed(1)} A ${(r * sx).toFixed(1)} ${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${q.x.toFixed(1)} ${q.y.toFixed(1)}`);
  };
  let t0 = -Math.PI / 2 - (spans[0] ?? 0) / 2; // first agent straight above Jarvis
  const handles = []; // world points of the shown gray handles, so fit() keeps them on screen
  let coreT; // the lead angle of the gray tail's first revealed top, where the core trail starts
  let lastCoreT; // the lead angle of its last revealed top, where the trail ends when nothing remains
  order.forEach((a, i) => {
    const f = fan(a), stale = grayOf(a), span = spans[i], rTop = stale ? r1 + RING_GAP : r1;
    a.g.classList.toggle('gray', stale);
    a.link.classList.toggle('gray', stale);
    const lead = t0 + span / 2; // the node sits at the centre of its sector
    if (stale && coreT === undefined) coreT = lead;
    if (stale) lastCoreT = lead;
    if (!a.pinned) a.p = at(lead, rTop);
    place(a);
    fitName(a);
    if (stale) a.sub.textContent = grayLabel(a);
    const hid = f.subs.filter((c) => hand[c.agent.id] && !grayOf(c)).length; // idle moons hidden by hand fold into the cyan badge
    const idle = f.fold ? 0 : f.subs.filter((c) => !hand[c.agent.id] && !active(c)).length; // every moon Hide idle agents would still take, dimmed or not
    // the cyan zero rule: a folded fan keeps its expand badge, an open one shows its hidden count or a
    // minus only while Hide idle agents would still take a moon; a fully clean fan carries no badge
    a.badge.classList.toggle('folded', f.fold ? !f.subs.length : !(hid || idle));
    const cnt = f.fold ? f.subs.length : hid, bR = cnt > 9 ? 20 : 15;
    a.badge.children[0].setAttribute('r', bR);
    if (cnt) {
      a.badge.children[1].textContent = `+${cnt}`;
      a.badge.children[1].classList.remove('folded');
      a.badge.children[2].classList.add('folded');
    } else { // the collapse state draws its dash instead of the thin minus glyph; the hidden text keeps the DOM meaning
      a.badge.children[1].textContent = '−';
      a.badge.children[1].classList.add('folded');
      a.badge.children[2].classList.remove('folded');
      a.badge.children[2].setAttribute('x1', 36 - bR * 0.6);
      a.badge.children[2].setAttribute('x2', 36 + bR * 0.6);
      a.badge.children[2].setAttribute('y1', -36);
      a.badge.children[2].setAttribute('y2', -36);
    }
    // The fan's gray controls, by zero rule. The rim badge (a.gray): the parked '+N' in the gray
    // block's last slot next to the fan while the pool is closed, and the '−' that closes the pool
    // fully while it is open - parked on the lead's own rim, the cyan badge's corner mirrored below
    // it, like the core's handle on the arbiter's rim. The arc-end remainder (a.more): '+N' with
    // what the open pool still hides, next to the last revealed moon, one click three more out; gone
    // when nothing remains. With nothing expandable (the pool hidden by hand) neither renders.
    a.gray.classList.toggle('folded', f.fold || !f.pool.length);
    a.more.classList.toggle('folded', f.fold || !f.vis.length || !f.rest);
    const { gb, hAng, slot } = grayBlock(f, rTop);
    const spread = gb - slot; // the packed arc the revealed moons share
    if (!f.fold && f.pool.length) {
      a.gray.children[0].setAttribute('r', badgeR(f.vis.length ? 0 : f.pool.length));
      if (f.vis.length) { // open: the minus on the lead's rim, the collapse dash instead of the thin glyph
        a.gray.children[0].setAttribute('cx', 36);
        a.gray.children[0].setAttribute('cy', 36);
        a.gray.children[1].setAttribute('x', 36);
        a.gray.children[1].setAttribute('y', 42);
        a.gray.children[1].textContent = '−';
        a.gray.children[1].classList.add('folded');
        a.gray.children[2].classList.remove('folded');
        a.gray.children[2].setAttribute('x1', 27);
        a.gray.children[2].setAttribute('x2', 45);
        a.gray.children[2].setAttribute('y1', 36);
        a.gray.children[2].setAttribute('y2', 36);
      } else { // parked next to the fan with the whole count: one click reveals the newest GRAY_CAP
        const hp = at(lead + gb / 2 - hAng / 2, rTop + 2 * RING_GAP); // the arc's last slot, next to the last gray moon
        handles.push(hp);
        a.gray.children[0].setAttribute('cx', hp.x - a.p.x);
        a.gray.children[0].setAttribute('cy', hp.y - a.p.y);
        a.gray.children[1].setAttribute('x', hp.x - a.p.x);
        a.gray.children[1].setAttribute('y', hp.y - a.p.y + 6);
        a.gray.children[1].textContent = `+${f.pool.length}`;
        a.gray.children[1].classList.remove('folded');
        a.gray.children[2].classList.add('folded');
      }
    }
    if (!f.fold && f.vis.length) { // the trail threads the packed moons from the first one
      const first = lead - gb / 2 + (0.5 * spread) / f.vis.length;
      const end = f.rest ? lead + gb / 2 - slot / 2 : lead - gb / 2 + ((f.vis.length - 0.5) * spread) / f.vis.length; // at the remainder, or the last moon when nothing remains
      trail(first, end, rTop + 2 * RING_GAP);
      if (f.rest) { // the remainder badge ends the arc, next to the last revealed moon
        const hp = at(end, rTop + 2 * RING_GAP);
        handles.push(hp);
        a.more.children[0].setAttribute('cx', hp.x - a.p.x);
        a.more.children[0].setAttribute('cy', hp.y - a.p.y);
        a.more.children[0].setAttribute('r', badgeR(f.rest));
        a.more.children[1].setAttribute('x', hp.x - a.p.x);
        a.more.children[1].setAttribute('y', hp.y - a.p.y + 6);
        a.more.children[1].textContent = `+${f.rest}`;
      }
    }
    f.subs.forEach((c) => {
      const vis = !f.fold && !hand[c.agent.id] && (!grayOf(c) || f.vis.includes(c));
      const row = grayOf(c) ? f.vis : f.rec, r = grayOf(c) ? rTop + 2 * RING_GAP : rTop + RING_GAP;
      c.hidden = !vis;
      c.g.classList.toggle('folded', !vis);
      c.link.classList.toggle('folded', !vis);
      c.g.classList.toggle('gray', grayOf(c));
      c.link.classList.toggle('gray', grayOf(c));
      if (!c.pinned) {
        if (!vis) c.p = { ...a.p };
        else if (grayOf(c)) c.p = at(lead - gb / 2 + ((row.indexOf(c) + 0.5) * spread) / row.length, r); // the packed gray arc around the lead
        else if (f.gry.length) c.p = at(lead - gb / 2 - (row.indexOf(c) + 0.5) * GAP / (rTop + RING_GAP), r); // the fresh block packed before the gray one, so the two rows' links never cross
        else c.p = at(t0 + ((row.indexOf(c) + 0.5) * span) / row.length, r); // no pool: the fresh row keeps the sector's spread
      }
      place(c);
      fitName(c);
      if (vis && grayOf(c)) c.sub.textContent = grayLabel(c);
    });
    t0 += span;
  });
  // The core's gray controls, the same zero rules as a fan's. The rim badge (#coreGray): parked on the
  // core's rim, under the cyan badge, no line across the map - '+N' with the whole pool while closed
  // (hand-hidden grays are out of it, so the parked badge is never dead) and the '−' that closes the
  // pool fully while open, the same rim spot at any depth of the reveal. The arc-end remainder
  // (#coreGrayMore): '+N' with what the open pool still hides, the last slot of the gray tail, one
  // click three more out. Neither click ever touches the cyan fold state or the hand-hides.
  const coreH = $('coreGray'), coreM = $('coreGrayMore'), coreGry = corePool.length;
  coreH.classList.toggle('folded', !coreGry);
  if (coreGry) {
    const gR = badgeR(coreOpen ? 0 : coreGry);
    coreH.children[0].setAttribute('cx', 90);
    coreH.children[0].setAttribute('cy', 90);
    coreH.children[0].setAttribute('r', gR);
    coreH.children[1].setAttribute('x', 90);
    coreH.children[1].setAttribute('y', 96);
    if (coreOpen) { // the open pool's close affordance on the rim; the collapse dash instead of the thin glyph
      coreH.children[1].textContent = '−';
      coreH.children[1].classList.add('folded');
      coreH.children[2].classList.remove('folded');
      coreH.children[2].setAttribute('x1', 90 - gR * 0.6);
      coreH.children[2].setAttribute('x2', 90 + gR * 0.6);
      coreH.children[2].setAttribute('y1', 90);
      coreH.children[2].setAttribute('y2', 90);
    } else { // parked with the whole count: one click reveals the newest GRAY_CAP
      coreH.children[1].textContent = `+${coreGry}`;
      coreH.children[1].classList.remove('folded');
      coreH.children[2].classList.add('folded');
    }
  }
  coreM.classList.toggle('folded', !coreSlot);
  if (coreSlot) {
    const p = at(t0 + coreHAng(r1) / 2, r1 + RING_GAP); // the tail's last slot, next to the last revealed top
    handles.push(p);
    coreM.children[0].setAttribute('cx', p.x);
    coreM.children[0].setAttribute('cy', p.y);
    coreM.children[0].setAttribute('r', badgeR(coreRest));
    coreM.children[1].setAttribute('x', p.x);
    coreM.children[1].setAttribute('y', p.y + 6);
    coreM.children[1].textContent = `+${coreRest}`;
  }
  if (coreOpen && coreT !== undefined) trail(coreT, coreSlot ? t0 + coreHAng(r1) / 2 : lastCoreT, r1 + RING_GAP); // the tail's trail, to the remainder or the last revealed top
  const hiddenFresh = all.filter((a) => !tops.includes(a) && !grayOf(a)).length; // the gray hidden ones live in the handle count
  const cb = $('coreBadge');
  if (hiddenFresh) {
    cb.classList.remove('folded');
    cb.children[1].textContent = `+${hiddenFresh}`;
    cb.children[1].classList.remove('folded');
    cb.children[2].classList.add('folded');
  } else if (hideableIdle()) { // the minus renders while the hide would still take someone: a fresh idle at any level, or an open gray pool the cyan click closes too
    cb.classList.remove('folded');
    cb.children[1].textContent = '−';
    cb.children[1].classList.add('folded');
    cb.children[2].classList.remove('folded');
  } else {
    cb.classList.add('folded');
  }
  $('grayArcs').setAttribute('d', segs.join(' ')); // an empty d draws nothing: closed pools carry no trail
  fit(handles);
}

// Idle time crosses the 10-minute line without events: relayout when a visible agent joins or leaves the
// gray pool, or a visible gray agent's age label ticks.
export const grayDirty = () => [...agents.values()].some((a) => a.agent.id !== ARBITER && !a.hidden && a.sub && (a.g.classList.contains('gray') !== grayOf(a) || (grayOf(a) && a.sub.textContent !== grayLabel(a))));

orbit.refit = () => fit();
function fit(handles = []) {
  if (userView) return;
  // Fit the actual content (core with its label, nodes with theirs) plus a margin, not a fixed home box.
  let x0 = -150, y0 = -140, x1 = 150, y1 = 170;
  agents.forEach((a) => {
    if (!a.p || a.hidden || a.agent.id === ARBITER) return;
    x0 = Math.min(x0, a.p.x - 110); x1 = Math.max(x1, a.p.x + 110);
    y0 = Math.min(y0, a.p.y - 70); y1 = Math.max(y1, a.p.y + 100);
  });
  for (const p of handles) {
    x0 = Math.min(x0, p.x - 30); x1 = Math.max(x1, p.x + 30);
    y0 = Math.min(y0, p.y - 30); y1 = Math.max(y1, p.y + 30);
  }
  const asp = screenAspect();
  const view = () => { // the pins orbit is in world units like the nodes: it zooms with the view
    let a0 = x0, b0 = y0, a1 = x1, b1 = y1;
    if (orbit.box) { a0 = Math.min(a0, orbit.box.x0); b0 = Math.min(b0, orbit.box.y0); a1 = Math.max(a1, orbit.box.x1); b1 = Math.max(b1, orbit.box.y1); }
    // The core sits at the world origin, and an empty or one-sided orbit (the hint arc and the add
    // slot default to the right) widens the union on one side only, shifting the core off center:
    // mirror the wider side so it stays horizontally centered. The vertical union is untouched.
    const hw = Math.max(-a0, a1);
    a0 = -hw; a1 = hw;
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
  Object.assign(vb, view());
  applyVB();
}
// A node's name sits inside its ring: the 12-char cut can still run wide, so squeeze the glyphs to fit.
const NAME_W = 62; // the ring's inner width (r 38)
const fitName = (a) => {
  a.name.removeAttribute('textLength'); // measure the natural width, never the squeezed one, or the two would oscillate per layout
  a.name.removeAttribute('lengthAdjust');
  if (a.name.getComputedTextLength() > NAME_W) { a.name.setAttribute('textLength', NAME_W); a.name.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
};
// Liang-Barsky: the [t0, t1] span of the segment inside the rect, or null when it misses it.
const clip = (x1, y1, x2, y2, x0, y0, x3, y3) => {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, x1 - x0], [dx, x3 - x1], [-dy, y1 - y0], [dy, y3 - y1]]) {
    if (!p) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [t0, t1];
};
function place(a) {
  a.g.style.transform = `translate(${a.p.x}px, ${a.p.y}px)`;
  const parentId = a.agent.parentId ?? ARBITER, o = pos(parentId);
  const dx = a.p.x - o.x, dy = a.p.y - o.y, d = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, (parentId === ARBITER ? 100 : 50) / d); // start at the parent's edge, not its center
  let x1 = o.x + dx * k, y1 = o.y + dy * k, x2 = a.p.x, y2 = a.p.y;
  // A gray pool link never runs under the core's own name (the fresh cyan links keep their historic
  // crossing, accepted product behavior), and no link at all runs under its own node's caption lines
  // below the ring. Each trimmed end stops at the label's edge.
  if (parentId === ARBITER && grayOf(a)) {
    const c = clip(o.x, o.y, x2, y2, -72, 128, 72, 162); // the JARVIS label: 22px, wide letter spacing, baseline at y 150; t runs on the whole o-to-node span, so the trimmed start can never fall back toward the core
    if (c) { const t = Math.min(1, c[1] + 6 / d); x1 = o.x + dx * t; y1 = o.y + dy * t; }
  }
  const c = clip(x1, y1, x2, y2, a.p.x - 96, a.p.y + 56, a.p.x + 96, a.p.y + 100); // the sub and act lines
  if (c && c[0] > 0) { const t = Math.max(0, c[0] - 6 / d); x2 = x1 + (a.p.x - x1) * t; y2 = y1 + (a.p.y - y1) * t; }
  a.link.setAttribute('x1', x1);
  a.link.setAttribute('y1', y1);
  a.link.setAttribute('x2', x2);
  a.link.setAttribute('y2', y2);
}
