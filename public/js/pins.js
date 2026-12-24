import { busyClick, post, wsPost } from './api.js';
import { openDlg } from './dlgkit.js';
import { closeMenu, menu } from './menu.js';
import { agents, ARBITER, nameOf, WS } from './state.js';
import { $, short } from './util/dom.js';
import { choose } from './util/choose.js';
import { toast } from './util/toast.js';
import { orbit } from './viewport.js';

// Pins: the saved messages of the open workspace's project (server: /pins?ws=, one list per project, the global list for a workspace without one), drawn as tags on a dotted orbit around the Jarvis circle; a click always sends to Jarvis, whatever is selected.
// The orbit is an SVG group in #world, so it pans and zooms with the map like the circles.
const NS = 'http://www.w3.org/2000/svg';
const PITCH = 30, LONG = 200; // row distance; a longer pin asks before it is deleted
const svg = $('view');
let pins = [];
let flash = null, flashTimer = 0; // id of the tag that just sent
let want = null; // {id, until}: the tag that had the keyboard focus before the orbit was rebuilt
const busy = new Set(); // pin ids with a /send in flight
let lastSig = '', queued = false;
let pinsWs = null; // the workspace `pins` belongs to
let quiet = false; // set by a drop or a move: the next change of the orbit's size is the user's own and does not refit the view
let maxPins = 12; // the server's limit, sent with the list
let loadSeq = 0; // numbers the loads: only the newest response is used
let menuPin = null; // id of the pin whose right-click menu is open: its side stays lit while the pointer is on the menu
const markMenu = () => document.querySelectorAll('#orbit .col').forEach((c) => c.classList.toggle('ctx-open', !!menuPin && !!c.querySelector(`[data-pin="${menuPin}"]`)));

const s = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.appendChild(e); return e; };
// A failed fetch is a result like a refused request, so each caller shows it and keeps its state.
const req = (path, data) => wsPost(path, { ws: WS, ...data }).catch((e) => ({ ok: false, status: 0, text: e.message }));
const labelOf = (p) => short(p.label || p.text.split('\n')[0], 24); // a long label is cut on the tag; the tooltip and the dialog show it whole

export async function loadPins() {
  const ws = WS, n = ++loadSeq;
  if (!ws) return;
  const r = await fetch(`/api/pins?ws=${encodeURIComponent(ws)}`).catch(() => null);
  if (!r?.ok || ws !== WS || n !== loadSeq) return; // the user switched workspace meanwhile: that one loads its own; a newer load replaces this one
  const j = await r.json().catch(() => ({}));
  if (n !== loadSeq) return;
  pinsWs = ws;
  pins = j.pins ?? [];
  maxPins = j.max ?? maxPins;
  schedule();
}

async function sendPin(p) {
  const id = ARBITER;
  if (busy.has(p.id)) return;
  busy.add(p.id);
  schedule();
  try {
    if (await post('/api/send', { id, text: p.text })) { flash = p.id; clearTimeout(flashTimer); flashTimer = setTimeout(() => { flash = null; schedule(); }, 700); }
  } finally { busy.delete(p.id); schedule(); }
}

async function move(p, by) { // one row up or down on its own side
  if (busy.has(p.id)) return; // the shared in-flight set: one reorder or delete per pin, like the send
  busy.add(p.id);
  try {
    const peers = pins.filter((x) => sideOf(x) === sideOf(p)), q = peers[peers.indexOf(p) + by];
    if (!q) return;
    const ids = pins.map((x) => x.id), i = ids.indexOf(p.id), j = ids.indexOf(q.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const r = await req('/api/pins/reorder', { ids });
    if (!r.ok) toast(`pins failed: ${r.text || r.status}`);
    loadPins();
  } finally { busy.delete(p.id); }
}

async function moveSide(p) { // to the end of the other side
  if (busy.has(p.id)) return;
  busy.add(p.id);
  try {
    const to = sideOf(p) < 0 ? 'right' : 'left', ids = pins.filter((x) => x.id !== p.id).map((x) => x.id);
    const at = pins.findLastIndex((x) => x.id !== p.id && x.side === to);
    ids.splice(at < 0 ? ids.length : ids.indexOf(pins[at].id) + 1, 0, p.id);
    quiet = true;
    const r = await req('/api/pins/reorder', { ids, sides: { [p.id]: to } });
    if (!r.ok) { quiet = false; toast(`pins failed: ${r.text || r.status}`); }
    loadPins();
  } finally { busy.delete(p.id); }
}

async function remove(p) {
  if (busy.has(p.id)) return;
  busy.add(p.id);
  try {
    if (p.text.length > LONG && await choose('DELETE PIN', short(p.text, 400), 'Delete this pin?', [{ value: 'delete', label: 'DELETE', danger: true }]) !== 'delete') return;
    const r = await req('/api/pins/delete', { id: p.id });
    if (!r.ok) toast(`pins failed: ${r.text || r.status}`);
    loadPins();
  } finally { busy.delete(p.id); }
}

const tagMenu = (ev, p) => { // p may be an older copy of the pin (tags are not rebuilt when a reload brings the same list): look it up by id
  const cur = pins.find((x) => x.id === p.id) ?? p, peers = pins.filter((x) => sideOf(x) === sideOf(cur)), i = peers.indexOf(cur), keep = (f) => () => { want = { id: p.id, until: Date.now() + 3000 }; f(); }; // the tag is rebuilt after the action: it gets the focus back
  menu(ev, [
    ['Edit…', keep(() => openDialog(cur))],
    ['Move up', i > 0 ? keep(() => move(cur, -1)) : null, false, 'Already first'],
    ['Move down', i >= 0 && i < peers.length - 1 ? keep(() => move(cur, 1)) : null, false, 'Already last'],
    [`Move to the ${sideOf(cur) < 0 ? 'right' : 'left'} side`, keep(() => moveSide(cur)), false],
    ['Delete', () => remove(cur), true],
  ], () => { menuPin = null; markMenu(); });
  menuPin = p.id; markMenu(); // after menu(): it runs the close callback of a menu it replaces
};

// ---- dialog ----
let editing = null, newSide = 'right'; // newSide: the side a new pin joins, the one the + PIN tag was shown on
const err = (msg) => { $('pinErr').textContent = msg ?? ''; $('pinErr').hidden = !msg; };
function openDialog(p = null, side = 'right') {
  editing = p;
  newSide = side;
  $('pinTitle').textContent = p ? 'Edit pin' : 'New pin';
  $('pinText').value = p?.text ?? '';
  $('pinLabel').value = p?.label ?? '';
  err();
  openDlg($('pinDlg'));
  $('pinText').focus();
}
$('pinText').addEventListener('input', () => err());
$('pinForm').onsubmit = (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  ev.preventDefault();
  const text = $('pinText').value.trim();
  if (!text) { err('Write the text to send.'); return $('pinText').focus(); }
  busyClick(ev.submitter, async () => {
    const body = { text, label: $('pinLabel').value };
    const r = editing ? await req('/api/pins/update', { id: editing.id, ...body }) : await req('/api/pins/add', { ...body, side: newSide });
    if (!r.ok) return err(r.text || 'The pin was not saved.');
    $('pinDlg').close();
    loadPins();
  });
};

// ---- orbit geometry ----
// A pin's place comes from the saved order and side alone: the pins of a side are rows of PITCH, centered on the circle, on an arc of radius R0. Agents, the chat panel, the window and the zoom never move a tag relative to the circle.
const R0 = 150;
const sideOf = (p) => (p.side === 'left' ? -1 : 1);
const arcX = (side, y) => side * Math.sqrt(Math.max(R0 * R0 - y * y, (0.42 * R0) ** 2));
function layout() {
  return [1, -1].flatMap((side) => {
    const mine = pins.filter((p) => sideOf(p) === side);
    return mine.map((it, k) => { const y = (k - (mine.length - 1) / 2) * PITCH; return { it, side, y, x: arcX(side, y), R: R0 }; });
  });
}
// Where the "+ PIN" tag sits: one row below the column of the last pin in the saved order (the right side without pins); none at the limit.
function addSlot(tags) {
  if (pins.length >= maxPins) return null;
  const side = pins.length ? sideOf(pins[pins.length - 1]) : 1, ys = tags.filter((t) => t.side === side).map((t) => t.y), y = ys.length ? Math.max(...ys) + PITCH : 0;
  return { it: null, side, y, R: R0, x: arcX(side, y) };
}

// ---- drag: a tag follows the pointer; on release it takes the row nearest to the drop point, on either side of the circle ----
let dragging = false; // a press or a drag is in progress, the orbit is not rebuilt under it
function dropAt(tags, p, id) { // p: point in the orbit's own coordinates
  const side = p.x < 0 ? -1 : 1, others = tags.filter((t) => t.side === side && t.it.id !== id), n = others.filter((t) => t.y < p.y).length;
  const y = !others.length ? 0 : n === 0 ? others[0].y - PITCH / 2 : n === others.length ? others[n - 1].y + PITCH / 2 : (others[n - 1].y + others[n].y) / 2;
  return { side, others, n, y };
}
async function commitDrop(p, d) {
  if (busy.has(p.id)) return; // a second drop of the same pin while the first reorder is in flight
  busy.add(p.id);
  try {
    const ids = pins.map((x) => x.id).filter((x) => x !== p.id);
    ids.splice(d.others.length ? ids.indexOf(d.others[Math.min(d.n, d.others.length - 1)].it.id) + (d.n < d.others.length ? 0 : 1) : ids.length, 0, p.id);
    const sides = Object.fromEntries(pins.map((x) => [x.id, (x.id === p.id ? d.side : sideOf(x)) < 0 ? 'left' : 'right']));
    if (ids.every((x, i) => x === pins[i].id) && sides[p.id] === p.side) return;
    const by = new Map(pins.map((x) => [x.id, x]));
    pins = ids.map((x) => ({ ...by.get(x), side: sides[x] })); // shown at once, the server answer confirms it
    quiet = true; // the view stays where the user has it
    lastSig = ''; schedule();
    const r = await req('/api/pins/reorder', { ids, sides });
    if (!r.ok) { quiet = false; toast(`pins failed: ${r.text || r.status}`); }
    loadPins();
  } finally { busy.delete(p.id); }
}
function startDrag(ev, sat, p, g) {
  const ws = WS, toLocal = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(g.getScreenCTM().inverse());
  const from = toLocal(ev);
  let moved = false, done = false, mark = null, last = from;
  try { sat.setPointerCapture(ev.pointerId); } catch { return; } // no active pointer (a synthetic event): nothing to drag
  dragging = true; // from the press on, so a redraw cannot replace the tag in the user's hand
  const finish = (commit) => {
    if (done) return;
    done = dragging = false;
    for (const [t, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', cancel], ['lostpointercapture', cancel]]) sat.removeEventListener(t, f);
    document.removeEventListener('keydown', esc, true);
    if (moved) {
      // The click the release makes is swallowed, wherever it lands. No timer: it can come in a later task, and after Escape only when the button is let go.
      // The next press disarms it (a release outside the window makes no click); a click with detail 0 (keyboard or script) is no pointer click and passes.
      const stop = (e) => { if (!e.detail) return; e.stopPropagation(); e.preventDefault(); off(); };
      const off = () => { document.removeEventListener('click', stop, true); document.removeEventListener('pointerdown', off, true); };
      document.addEventListener('click', stop, true);
      document.addEventListener('pointerdown', off, true);
      mark?.remove(); sat.removeAttribute('transform'); sat.classList.remove('dragging');
      lastSig = '';
    }
    schedule();
    const cur = pins.find((x) => x.id === p.id); // the list may have changed meanwhile
    if (commit && moved && cur && ws === WS) commitDrop(cur, dropAt(layout(), last, p.id));
  };
  const move = (e) => {
    if (!moved && Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < 6) return;
    moved = true;
    last = toLocal(e);
    sat.setAttribute('transform', `translate(${last.x - from.x} ${last.y - from.y})`);
    sat.classList.add('dragging');
    const drop = dropAt(layout(), last, p.id);
    mark ??= s('line', { class: 'drop' }, g);
    for (const [k, v] of Object.entries({ x1: drop.side * 40, x2: drop.side * 300, y1: drop.y, y2: drop.y })) mark.setAttribute(k, v);
  };
  const up = (e) => { const r = svg.getBoundingClientRect(); finish(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom); }; // released outside the map: cancelled
  const cancel = () => finish(false);
  const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
  sat.addEventListener('pointermove', move);
  sat.addEventListener('pointerup', up);
  sat.addEventListener('pointercancel', cancel);
  sat.addEventListener('lostpointercapture', cancel);
  document.addEventListener('keydown', esc, true);
}

function render() {
  queued = false;
  if (dragging) return; // the tag in the user's hand is not rebuilt
  if (WS !== pinsWs) { pins = []; pinsWs = WS; loadPins(); } // another workspace may have another project: its own list
  let g = $('orbit');
  const id = ARBITER;
  if (document.body.classList.contains('empty') || !agents.get(id)) { orbit.box = null; return void g?.remove(); }
  const sig = JSON.stringify([pins, flash, [...busy]]);
  if (sig === lastSig && g) return;
  lastSig = sig;
  if (!g) { g = s('g', { id: 'orbit' }); $('world').insertBefore(g, $('core')); }
  const focused = document.activeElement?.closest?.('#orbit .sat')?.dataset.pin ?? (want && want.until > Date.now() && (document.activeElement === document.body || !document.activeElement?.isConnected) ? want.id : null);
  g.replaceChildren();
  // measure each label once; the plate is the text plus the cut corner
  // Measured in a plain HTML span, not with getComputedTextLength: the browser lays SVG text out at the zoom it is drawn at, so that width would change with the view and the tags with it.
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:600 12.5px var(--font-ui);letter-spacing:.12em';
  document.body.appendChild(probe);
  const wOf = (t) => { probe.textContent = t; return probe.getBoundingClientRect().width + 22; };
  const texts = pins.map((p) => labelOf(p).toUpperCase()), widths = texts.map(wOf), addW = wOf('+ PIN');
  probe.remove();
  const tags = layout(), addT = addSlot(tags);
  // faint arcs behind the tags, one per column
  for (const side of [1, -1]) {
    const col = tags.filter((t) => t.side === side);
    if (!col.length) continue;
    const ys = col.map((t) => t.y);
    const a0 = Math.asin(Math.max(-.93, (Math.min(...ys) - 22) / R0)), a1 = Math.asin(Math.min(.93, (Math.max(...ys) + 22) / R0));
    const P = (t) => `${side * R0 * Math.cos(t)} ${R0 * Math.sin(t)}`;
    s('path', { class: 'orb-arc', d: `M${P(a0)} A${R0} ${R0} 0 0 ${side > 0 ? 1 : 0} ${P(a1)}` }, g);
  }
  const name = nameOf(id);
  // One zone (`g.col`) per side: a transparent rect over its column, its tags and, on the side of `addT`, the "+ PIN" tag one row below the column (none at the limit). The tags are dimmed at rest and light up while the pointer or the keyboard focus is in the zone; "+ PIN" shows only then. Nothing moves when it does (opacity only). Without pins a faint dotted arc marks the zone on the right.
  const cols = new Map();
  if (!pins.length) s('path', { class: 'orb-arc hint', d: `M${arcX(1, -45)} -45 A${R0} ${R0} 0 0 1 ${arcX(1, 45)} 45` }, g);
  for (const side of [1, -1]) {
    const ts = addT && side === addT.side ? [...tags.filter((t) => t.side === side), addT] : tags.filter((t) => t.side === side);
    if (!ts.length) continue;
    const col = s('g', { class: 'col' }, g), xs = ts.flatMap((t) => [t.x, t.x + side * (16 + (t.it ? widths[pins.indexOf(t.it)] : addW))]), ys = [...ts.map((t) => t.y), ...(pins.length ? [] : [-45, 45])];
    s('rect', { class: 'zone-bg', x: Math.min(...xs) - 12, y: Math.min(...ys) - 18, width: Math.max(...xs) - Math.min(...xs) + 24, height: Math.max(...ys) - Math.min(...ys) + 36 }, col);
    cols.set(side, col);
  }
  [...tags, ...(addT ? [addT] : [])].forEach((t) => {
    const p = t.it, isAdd = !p, i = isAdd ? -1 : pins.indexOf(p), w = isAdd ? addW : widths[i], sent = !!p && flash === p.id;
    const sat = s('g', { class: 'sat' + (isAdd ? ' add' : '') + (sent ? ' sent' : ''), role: 'button', tabindex: '0', 'data-pin': isAdd ? 'add' : p.id, 'aria-label': isAdd ? 'New pin' : `Send pin ${texts[i]} to ${name}`, ...(p && busy.has(p.id) ? { 'aria-busy': 'true' } : {}) }, cols.get(t.side));
    s('title', {}, sat).textContent = isAdd ? 'New pin' : `${p.text}\n\nClick: send to ${name} · drag: move · right-click: edit, move, delete`;
    if (sent) s('line', { class: 'beam', x1: t.x, y1: t.y, x2: 0, y2: 0 }, sat);
    s('circle', { class: 'dot', cx: t.x, cy: t.y, r: 4 }, sat);
    s('line', { class: 'lead', x1: t.x + t.side * 6, y1: t.y, x2: t.x + t.side * 16, y2: t.y }, sat);
    const rx = t.side > 0 ? t.x + 16 : t.x - 16 - w;
    s('path', { class: 'plate', d: `M${rx} ${t.y - 12}h${w - 7}l7 7v17h-${w}z` }, sat);
    s('text', { class: 'lbl', x: rx + 11, y: t.y + 4.5 }, sat).textContent = isAdd ? '+ PIN' : texts[i];
    // the map pans on a press and resets on a double click: a tag must take both
    sat.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); closeMenu(); if (!isAdd && ev.button === 0) startDrag(ev, sat, p, g); });
    sat.addEventListener('dblclick', (ev) => ev.stopPropagation());
    const act = () => { if (isAdd) openDialog(null, addT.side < 0 ? 'left' : 'right'); else sendPin(p); };
    sat.addEventListener('click', act);
    sat.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); act(); } });
    if (!isAdd) sat.addEventListener('contextmenu', (ev) => tagMenu(ev, p));
  });
  // The bounds in world units (they depend on the pins only, not on the view).
  const bb = g.getBBox(), box = { x0: bb.x, y0: bb.y, x1: bb.x + bb.width, y1: bb.y + bb.height };
  if (!orbit.box || Object.keys(box).some((n) => Math.abs(box[n] - orbit.box[n]) > 8)) { orbit.box = box; if (!quiet) orbit.refit(); }
  quiet = false; // consumed by the first render after a drop, whether or not the box changed
  markMenu(); // a rebuild while the menu is open keeps its side lit
  if (focused) g.querySelector(`[data-pin="${focused}"]`)?.focus({ preventScroll: true });
}

function schedule() { if (!queued) { queued = true; requestAnimationFrame(render); } }
// The orbit depends on the pins and whether Jarvis is shown, never on the other circles (render skips when nothing it draws from changed).
new MutationObserver(schedule).observe($('core'), { childList: true });
new MutationObserver(() => { if ($('panel').classList.contains('open')) loadPins(); }).observe($('panel'), { attributes: true, attributeFilter: ['class'] });
new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(schedule).observe($('nodes'), { childList: true }); // the Jarvis circle appears when its agent does
const ro = new ResizeObserver(schedule);
ro.observe(svg);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadPins(); });
loadPins();
document.fonts?.ready.then(() => { lastSig = ''; schedule(); }); // labels are measured: draw again once the web font has replaced the fallback
