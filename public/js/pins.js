import { post, wsPost } from './api.js';
import { closeMenu, menu } from './menu.js';
import { agents, ARBITER, nameOf, WS } from './state.js';
import { $, short } from './util/dom.js';
import { choose } from './util/choose.js';
import { toast } from './util/toast.js';
import { orbit, vb } from './viewport.js';

// Pins: the saved messages of the open workspace's project (server: /pins?ws=, one list per project, the global list for a workspace without one), drawn as tags on a dotted orbit around the Jarvis circle; a click always sends to Jarvis, whatever is selected.
// The orbit is an SVG group in #world, so it pans and zooms with the map; below a minimum screen size it scales up so the tags stay readable.
const NS = 'http://www.w3.org/2000/svg';
const MIN_SCALE = .95; // smallest screen size of a tag, as a share of its nominal size
const PITCH = 30, LONG = 200, MAX_ONE_SIDE = 7; // row distance; a longer pin asks before it is deleted; more tags than this may also use both sides
const svg = $('view');
let pins = [];
let flash = null, flashTimer = 0; // id of the tag that just sent
let want = null; // {id, until}: the tag that had the keyboard focus before the orbit was rebuilt
const busy = new Set(); // pin ids with a /send in flight
let lastSig = '', queued = false;
let pinsWs = null; // the workspace `pins` belongs to
let refits = 0; // consecutive auto-fits caused by the orbit changing size: bounded, so a placement that depends on the view cannot make the view chase it
let loadSeq = 0; // numbers the loads: only the newest response is used

const s = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.appendChild(e); return e; };
// A failed fetch is a result like a refused request, so each caller shows it and keeps its state.
const req = (path, data) => wsPost(path, { ws: WS, ...data }).catch((e) => ({ ok: false, status: 0, text: e.message }));
const labelOf = (p) => short(p.label || p.text.split('\n')[0], 24); // a long label is cut on the tag; the tooltip and the dialog show it whole

export async function loadPins() {
  const ws = WS, n = ++loadSeq;
  if (!ws) return;
  const r = await fetch(`/pins?ws=${encodeURIComponent(ws)}`).catch(() => null);
  if (!r?.ok || ws !== WS || n !== loadSeq) return; // the user switched workspace meanwhile: that one loads its own; a newer load replaces this one
  const list = (await r.json().catch(() => ({}))).pins ?? [];
  if (n !== loadSeq) return;
  pinsWs = ws;
  pins = list;
  refits = 0;
  schedule();
}

async function sendPin(p) {
  const id = ARBITER;
  if (busy.has(p.id)) return;
  busy.add(p.id);
  schedule();
  try {
    if (await post('/send', { id, text: p.text })) { flash = p.id; clearTimeout(flashTimer); flashTimer = setTimeout(() => { flash = null; schedule(); }, 700); }
  } finally { busy.delete(p.id); schedule(); }
}

async function move(p, by) {
  const ids = pins.map((x) => x.id), i = ids.indexOf(p.id), j = i + by;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  const r = await req('/pins/reorder', { ids });
  if (!r.ok) toast(`pins failed: ${r.text || r.status}`);
  loadPins();
}

async function remove(p) {
  if (p.text.length > LONG && await choose('DELETE PIN', short(p.text, 400), 'Delete this pin?', [{ value: 'delete', label: 'DELETE', danger: true }]) !== 'delete') return;
  const r = await req('/pins/delete', { id: p.id });
  if (!r.ok) toast(`pins failed: ${r.text || r.status}`);
  loadPins();
}

const tagMenu = (ev, p) => { // p may be an older copy of the pin (tags are not rebuilt when a reload brings the same list): look it up by id
  const i = pins.findIndex((x) => x.id === p.id), keep = (f) => () => { want = { id: p.id, until: Date.now() + 3000 }; f(); }; // the tag is rebuilt after the action: it gets the focus back
  menu(ev, [
    ['Edit…', keep(() => openDialog(pins[i] ?? p))],
    ['Move up', i > 0 ? keep(() => move(p, -1)) : null, false, 'Already first'],
    ['Move down', i >= 0 && i < pins.length - 1 ? keep(() => move(p, 1)) : null, false, 'Already last'],
    ['Delete', () => remove(pins[i] ?? p), true],
  ]);
};

// ---- dialog ----
let editing = null;
const err = (msg) => { $('pinErr').textContent = msg ?? ''; $('pinErr').hidden = !msg; };
function openDialog(p = null) {
  editing = p;
  $('pinTitle').textContent = p ? 'EDIT PIN' : 'NEW PIN';
  $('pinText').value = p?.text ?? '';
  $('pinLabel').value = p?.label ?? '';
  err();
  $('pinDlg').showModal();
  $('pinText').focus();
}
$('pinText').addEventListener('input', () => err());
$('pinForm').onsubmit = async (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  ev.preventDefault();
  const text = $('pinText').value.trim();
  if (!text) { err('Write the text to send.'); return $('pinText').focus(); }
  const body = { text, label: $('pinLabel').value };
  const r = editing ? await req('/pins/update', { id: editing.id, ...body }) : await req('/pins/add', body);
  if (!r.ok) return err(r.text || 'The pin was not saved.');
  $('pinDlg').close();
  loadPins();
};

// ---- orbit geometry ----
const inRect = (x, y, r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
// Whether a segment crosses the rect: 17 sample points, so a segment shorter than a rect's gap can slip through.
const segHits = (l, r) => { for (let t = 0; t <= 1; t += 1 / 16) if (inRect(l.x1 + (l.x2 - l.x1) * t, l.y1 + (l.y2 - l.y1) * t, r)) return true; return false; };

// Rectangles (world units) a tag should not cover: other circles with their labels, Jarvis, the open chat panel and the fixed page chrome.
// The page chrome a tag should not cover, in screen pixels: it does not move with the map.
const chrome = () => [$('panel'), $('hint'), $('status'), $('tabs'), $('asks')]
  .filter((e) => !((e.id === 'panel' && !e.classList.contains('open')) || (e.id === 'asks' && !e.children.length)))
  .map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); });

function obstacles(screen) {
  const out = [], box = (p, x0, y0, x1, y1, w) => out.push({ x0: p.x + x0, y0: p.y + y0, x1: p.x + x1, y1: p.y + y1, w });
  agents.forEach((a, aid) => {
    if (aid === ARBITER || a.hidden || !a.p) return;
    box(a.p, -64, -64, 64, 100, 6);
  });
  box({ x: 0, y: 0 }, 66, -120, 125, -62, 6); // Jarvis's fold button
  box({ x: 0, y: 0 }, -70, 118, 70, 165, 3); // Jarvis's label
  const m = svg.getScreenCTM()?.inverse();
  if (m) for (const [l, tp, r, b] of screen) {
    const a = new DOMPoint(l, tp).matrixTransform(m), c = new DOMPoint(r, b).matrixTransform(m);
    out.push({ x0: a.x, y0: a.y, x1: c.x, y1: c.y, w: 6 });
  }
  return out;
}

// One placement: tags in a column per side of the circle on a circle of radius `R` (the column flattens near the poles), `shift` moves the rows up or down.
function place(items, plan, shift, R0) {
  const cols = plan.map((side, ci) => {
    const half = Math.ceil(items.length / 2);
    const mine = items.filter((_, k) => plan.length === 1 || (ci === 0 ? k < half : k >= half));
    const ys = mine.map((_, k) => shift + (k - (mine.length - 1) / 2) * PITCH);
    return { side, mine, ys };
  });
  return cols.flatMap((c) => c.mine.map((it, k) => ({ it, side: c.side, y: c.ys[k], x: c.side * Math.sqrt(Math.max(R0 * R0 - c.ys[k] ** 2, (0.42 * R0) ** 2)), R: R0 })));
}

// Where the "+ PIN" tag sits: one row below the column of the last tag (on the same arc), or at the middle of the right side without tags.
function addSlot(tags, R) {
  const side = tags.length ? tags[tags.length - 1].side : 1, ys = tags.filter((t) => t.side === side).map((t) => t.y), y = ys.length ? Math.max(...ys) + PITCH : 0;
  return { it: null, side, y, R, x: side * Math.sqrt(Math.max(R * R - y * y, (.42 * R) ** 2)) };
}

function render() {
  queued = false;
  if (WS !== pinsWs) { pins = []; pinsWs = WS; loadPins(); } // another workspace may have another project: its own list
  let g = $('orbit');
  const id = ARBITER, c = { x: 0, y: 0 };
  if (document.body.classList.contains('empty') || !agents.get(id)) { orbit.box = null; return void g?.remove(); }
  const upp = vb.w / (svg.getBoundingClientRect().width || 1), k0 = Math.max(1, upp * MIN_SCALE); // world units per pixel; below the minimum screen size the tags grow
  // Not the pan: the orbit lives in the world and moves with the map, and tags placed once must not change sides while the map is dragged.
  const screen = chrome(), sig = JSON.stringify([k0.toFixed(2), Math.round(vb.w), svg.clientWidth, svg.clientHeight, pins, flash, [...busy], [...agents].map(([i, x]) => [i, x.hidden, x.p?.x | 0, x.p?.y | 0]), screen]);
  if (sig === lastSig && g) return;
  lastSig = sig;
  if (!g) { g = s('g', { id: 'orbit' }); $('world').insertBefore(g, $('core')); }
  const focused = document.activeElement?.closest?.('#orbit .sat')?.dataset.pin ?? (want && want.until > Date.now() && (document.activeElement === document.body || !document.activeElement?.isConnected) ? want.id : null);
  g.replaceChildren();
  // measure each label once; the plate is the text plus the cut corner
  const items = pins;
  const probe = s('text', { class: 'lbl' }, g);
  const wOf = (t) => { probe.textContent = t; return probe.getComputedTextLength() + 22; };
  const texts = items.map((p) => labelOf(p).toUpperCase());
  const widths = texts.map(wOf), addW = wOf('+ PIN');
  probe.remove();
  const R0 = 150, obs = obstacles(screen);
  const links = [];
  agents.forEach((n) => { if (n.link && !n.hidden && n.p) links.push({ x1: +n.link.getAttribute('x1'), y1: +n.link.getAttribute('y1'), x2: +n.link.getAttribute('x2'), y2: +n.link.getAttribute('y2') }); });
  const plans = items.length < MAX_ONE_SIDE ? [[1], [-1]] : [[1, -1], [1], [-1]];
  let best = null;
  // `fit` shrinks the whole orbit when no placement at full size stays in view (a narrow window with the chat open and many pins); the full size wins whenever it fits.
  for (const fit of [1, .85, .72]) for (const grow of [1, 1.25, 1.5]) for (const plan of plans) for (let shift = -150; shift <= 150; shift += 25) {
    const k = k0 * fit, tags = place(items, plan, shift, R0 * grow);
    let score = Math.abs(shift) / 300 + (grow - 1) * 2 + (plan[0] < 0 ? 0.01 : 0) + (1 - fit) * 12;
    for (const t of [...tags, addSlot(tags, R0 * grow)]) {
      const w = t.it ? widths[items.indexOf(t.it)] : addW, x0 = t.side > 0 ? t.x : t.x - 16 - w, x1 = t.side > 0 ? t.x + 16 + w : t.x;
      const r = { x0: c.x + x0 * k, y0: c.y + (t.y - 12) * k, x1: c.x + x1 * k, y1: c.y + (t.y + 12) * k };
      for (const o of obs) if (r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0) score += o.w;
      for (const l of links) if (segHits(l, r)) score += 2;
      if (r.x0 < vb.x || r.x1 > vb.x + vb.w || r.y0 < vb.y || r.y1 > vb.y + vb.h) score += 6;
    }
    if (!best || score < best.score) best = { tags, score, k };
  }
  g.setAttribute('transform', `translate(${c.x} ${c.y}) scale(${best.k})`);
  // faint arcs behind the tags, one per column
  for (const side of [1, -1]) {
    const col = best.tags.filter((t) => t.side === side);
    if (!col.length) continue;
    const R = col[0].R, ys = col.map((t) => t.y);
    const a0 = Math.asin(Math.max(-.93, (Math.min(...ys) - 22) / R)), a1 = Math.asin(Math.min(.93, (Math.max(...ys) + 22) / R));
    const P = (t) => `${side * R * Math.cos(t)} ${R * Math.sin(t)}`;
    s('path', { class: 'orb-arc', d: `M${P(a0)} A${R} ${R} 0 0 ${side > 0 ? 1 : 0} ${P(a1)}` }, g);
  }
  const name = nameOf(id);
  // The "+ PIN" tag is not part of the layout: it sits one row below the column and shows only while the pointer or the keyboard focus is in the zone (a transparent rect over the columns and that row), so nothing moves when it appears.
  const zone = s('g', { class: 'zone' }, g), addT = addSlot(best.tags, best.tags[0]?.R ?? R0), aside = addT.side, col = best.tags.filter((t) => t.side === aside);
  for (const side of [1, -1]) {
    const ts = side === aside ? [...col, addT] : best.tags.filter((t) => t.side === side);
    if (!ts.length) continue;
    const xs = ts.flatMap((t) => { const w = t.it ? widths[items.indexOf(t.it)] : addW; return [t.x, t.x + side * (16 + w)]; }), ys = ts.map((t) => t.y);
    s('rect', { class: 'zone-bg', x: Math.min(...xs) - 12, y: Math.min(...ys) - 18, width: Math.max(...xs) - Math.min(...xs) + 24, height: Math.max(...ys) - Math.min(...ys) + 36 }, zone);
  }
  [...best.tags, addT].forEach((t) => {
    const p = t.it, isAdd = !p, i = isAdd ? -1 : items.indexOf(p), w = isAdd ? addW : widths[i], sent = !!p && flash === p.id;
    const sat = s('g', { class: 'sat' + (isAdd ? ' add' : '') + (sent ? ' sent' : ''), role: 'button', tabindex: '0', 'data-pin': isAdd ? 'add' : p.id, 'aria-label': isAdd ? 'New pin' : `Send pin ${texts[i]} to ${name}`, ...(p && busy.has(p.id) ? { 'aria-busy': 'true' } : {}) }, isAdd ? zone : g);
    s('title', {}, sat).textContent = isAdd ? 'New pin' : `${p.text}\n\nClick: send to ${name} · right-click: edit, move, delete`;
    if (sent) s('line', { class: 'beam', x1: t.x, y1: t.y, x2: 0, y2: 0 }, sat);
    s('circle', { class: 'dot', cx: t.x, cy: t.y, r: 4 }, sat);
    s('line', { class: 'lead', x1: t.x + t.side * 6, y1: t.y, x2: t.x + t.side * 16, y2: t.y }, sat);
    const rx = t.side > 0 ? t.x + 16 : t.x - 16 - w;
    s('path', { class: 'plate', d: `M${rx} ${t.y - 12}h${w - 7}l7 7v17h-${w}z` }, sat);
    s('text', { class: 'lbl', x: rx + 11, y: t.y + 4.5 }, sat).textContent = isAdd ? '+ PIN' : texts[i];
    // the map pans on a press and resets on a double click: a tag must take both
    sat.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); closeMenu(); });
    sat.addEventListener('dblclick', (ev) => ev.stopPropagation());
    const act = () => (isAdd ? openDialog() : sendPin(p));
    sat.addEventListener('click', act);
    sat.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); act(); } });
    if (!isAdd) sat.addEventListener('contextmenu', (ev) => tagMenu(ev, p));
  });
  const bb = g.getBBox(), box = { x0: bb.x * best.k, y0: bb.y * best.k, x1: (bb.x + bb.width) * best.k, y1: (bb.y + bb.height) * best.k };
  const moved = !orbit.box || Object.keys(box).some((n) => Math.abs(box[n] - orbit.box[n]) > 8);
  if (moved) { orbit.box = box; if (refits++ < 3) orbit.refit(); }
  if (focused) g.querySelector(`[data-pin="${focused}"]`)?.focus({ preventScroll: true });
}

function schedule() { if (!queued) { queued = true; requestAnimationFrame(render); } }
// Anything that moves a circle, the view or the shape of the page redraws (render skips when nothing it draws from changed).
new MutationObserver(schedule).observe($('nodes'), { subtree: true, attributes: true, childList: true });
new MutationObserver(schedule).observe($('core'), { childList: true });
new MutationObserver(schedule).observe($('tabs'), { childList: true });
new MutationObserver(schedule).observe($('asks'), { childList: true });
new MutationObserver(schedule).observe(svg, { attributes: true, attributeFilter: ['viewBox'] });
new MutationObserver(() => { if ($('panel').classList.contains('open')) loadPins(); schedule(); }).observe($('panel'), { attributes: true, attributeFilter: ['class'] });
new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'] });
const ro = new ResizeObserver(() => { refits = 0; schedule(); });
for (const e of [svg, $('panel'), $('hint'), $('status'), $('tabs'), $('asks')]) ro.observe(e);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadPins(); });
loadPins();
