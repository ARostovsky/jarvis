import { $, arr, el, h, loadJson, saveJson } from './util/dom.js';
import { onIdleEscape, openDlg } from './dlgkit.js';
import { renderMd } from './markdown.js';
import { ui } from './ui.js';
import { WS } from './state.js';

// The docs dialog (#mdview): every served .md link opens a tab here instead of the system program
// (markdown.js openFile), one rail tab and one pane per open file, exactly one pane visible. The
// chevron, the cross and Escape close the dialog to the #docsPill corner pill without losing
// anything; the registry lives in the page only (the ask dialog pattern: rendered content never
// goes into localStorage), the geometry is global: one box shared by every workspace, persisted in
// localStorage at every drag and resize end. The registry is per workspace:
// a switch swaps the rail and panes to the other workspace's own files (nothing is cleared), a
// reconnect on the same workspace keeps everything, and a reload starts empty.
// Under the open-file tabs the rail holds the unread group: the report files sent to the user
// (send_report) and not opened yet (the tab dot's own set, from the 2 s workspaces poll), one row
// per file; a click serves the file (the serve takes it out of the queue) and it becomes a normal open pane.
const dlg = $('mdview'), rail = $('mdRail'), panesBox = $('mdPanes'), sub = $('mdSub'), fold = $('mdCollapse'), grip = $('mdGrip'), pill = $('docsPill'), pillN = $('docsPillN');
// wsId -> { files: Map (abs path -> { tab, num, pane, seq, scroll }, arrival order), unread: [{file, mtime, path, title?}], active: path|null, open: boolean }
const byWs = new Map();
const wsOf = (id) => { let w = byWs.get(id); if (!w) { w = { files: new Map(), unread: [], active: null, open: false }; byWs.set(id, w); } return w; };
let w = wsOf(WS), lastWs = WS; // w: the open workspace's state; seq: only the last fetch of an entry renders
const BOX_KEY = 'jarvis.mdbox'; // the geometry's global home: one setup for every workspace, no per-ws suffix
let box = null; // the window geometry, one shared value for all workspaces, restored from BOX_KEY at the first open
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
function apply() {
  dlg.style.left = `${box.x}px`;
  dlg.style.top = `${box.y}px`;
  dlg.style.width = `${box.w}px`;
  dlg.style.height = `${box.h}px`;
}
// The house drag pattern (panelgeom.js): pointerdown, capture, delta, clamped.
function drag(el, on) {
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button')) return;
    ev.preventDefault();
    const x0 = ev.clientX, y0 = ev.clientY, p0 = { ...box };
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => { box = { ...p0, ...on(p0, e.clientX - x0, e.clientY - y0) }; apply(); };
    el.addEventListener('pointermove', move);
    const up = () => { el.removeEventListener('pointermove', move); el.classList.remove('dragging'); saveJson(BOX_KEY, box); }; // the drag end persists the geometry
    el.addEventListener('pointerup', up, { once: true });
    el.addEventListener('pointercancel', up, { once: true }); // a canceled drag frees the listener and still keeps the applied geometry
  });
}
drag(dlg.querySelector('.dlg-head'), (p, dx, dy) => ({ x: clamp(p.x + dx, 0, innerWidth - p.w), y: clamp(p.y + dy, 0, innerHeight - p.h) }));
drag(grip, (p, dx, dy) => ({ // the .dlg.wide clamp of dialog.css, kept inside the viewport
  w: clamp(p.w + dx, Math.min(900, innerWidth - 16), Math.min(1600, innerWidth - 16)),
  h: clamp(p.h + dy, 200, innerHeight - 16),
}));
// The head's dock-to-pill seat: the same close as the cross and Escape, the files stay docked and
// the pill keeps their count (the ask dock pattern, ask.js).
fold.onclick = () => dlg.close();

// Docking keeps the visible pane's scroll, a reopen restores it; the pane DOM survives every close.
// The scroll is tracked live: the close event fires as a queued task, after the closed dialog's tree
// is display:none and its scrollTop reads 0. A dialog fires no "open" event either, so the opener
// paths sync the pill themselves.
dlg.addEventListener('close', syncPill);
panesBox.addEventListener('scroll', () => { if (w.active != null) { const d = w.files.get(w.active); if (d) d.scroll = panesBox.scrollTop; } }, { passive: true });

function syncPill() {
  const n = w.files.size, un = w.unread.length;
  pill.hidden = (n === 0 && un === 0) || dlg.open; // the pill stands in for the closed dialog, so it hides while the dialog is open; unread files alone keep it up
  pillN.textContent = String(n);
  pillN.hidden = n === 0; // with unread files only, the pill carries the dot and no count
  pill.classList.toggle('unopened', un > 0); // the ask pill's amber dot: the same "something new" mark
  const say = `${un} sent report file${un === 1 ? '' : 's'} to read`; // the tab dot's own wording
  if (un) pill.title = say;
  else pill.removeAttribute('title');
  pill.setAttribute('aria-label', `Docs${n ? `, ${n} open` : ''}${un ? `, ${say}` : ''}`);
  sub.textContent = n ? `${n} open` : '';
}

const renumber = () => { let i = 1; for (const d of w.files.values()) d.num.textContent = String(i++); };

// One pane becomes the visible one; switching in restores its saved scroll (the live tracking above
// keeps every entry current, a reselect of the open pane keeps its live position).
function select(key, focus) {
  const changed = w.active !== key;
  w.active = key;
  for (const [k, d] of w.files) {
    const on = k === key;
    d.tab.classList.toggle('on', on);
    d.tab.setAttribute('aria-selected', String(on));
    d.pane.hidden = !on;
  }
  if (changed && key != null) panesBox.scrollTop = w.files.get(key)?.scroll ?? 0;
  if (focus) w.files.get(key)?.tab.focus();
}

// The per-file remove: the tab's hover-revealed cross (the ask tabs have no remove of their own,
// their items leave by being answered). Removing the active file selects a remaining one; the last
// one closes the dialog and the pill with it.
function removeDoc(key) {
  const d = w.files.get(key);
  if (!d) return;
  w.files.delete(key);
  d.tab.remove();
  d.pane.remove();
  renumber();
  if (w.active === key) {
    const next = w.files.keys().next().value ?? null;
    if (next != null) select(next, false);
    else { w.active = null; if (dlg.open) dlg.close(); } // the last file is gone: no pill, no dialog
  }
  syncPill();
}

// ---- the unread group ----

// The rail's second section, under the open-file tabs: the report files sent to the user (send_report)
// and not opened yet of the open workspace (the tab dot's own set, summary().reportFiles of the 2 s
// workspaces poll that tabs.js broadcasts), one row per file labeled by the send's title when it has
// one, else its base name. Every workspace's list is kept, so a switch swaps the group with the rail
// and the panes; a click serves the file (the serve is the view, it dequeues it server-side) and it
// becomes a normal open-pane entry.
const unreadBox = h('div', 'md-unread');
unreadBox.setAttribute('role', 'group'); // the rail's tablist owns the open-file tabs only: the unread rows are a named group of their own, not tabs
unreadBox.setAttribute('aria-label', 'Unread report files');
const unreadHead = h('div', 'md-uh', 'Unread');
const servedLocal = new Map(); // abs path -> the mtime its own click served: a poll answer already in flight may still list the file
let unreadSig = '';
function renderUnread() {
  const sig = `${WS}|${JSON.stringify(w.unread)}`; // the workspace id in the key: a swap re-renders even when the two lists match
  if (sig === unreadSig) return; // unchanged: a rebuild every poll would swallow a click whose mousedown and mouseup straddle it (the tabsSig pattern)
  unreadSig = sig;
  unreadBox.replaceChildren(unreadHead, ...w.unread.map((r) => {
    const base = r.file.split('/').pop() ?? r.file;
    const label = r.title || base; // the sender's short title when it gave one, else the file name
    const b = h('button', 'md-ur', label);
    b.type = 'button';
    b.title = r.file; // the file's own name stays one hover away
    b.setAttribute('aria-label', label);
    b.onclick = () => {
      w.unread = w.unread.filter((x) => x.path !== r.path); // the row leaves at once, the pill with it; the next poll confirms
      servedLocal.set(r.path, r.mtime);
      renderUnread();
      syncPill();
      void openMdViewer(r.path, true); // a real serve even for an already-open file: the refetch is what marks it seen again
    };
    return b;
  }));
  unreadBox.hidden = !w.unread.length;
  rail.classList.toggle('has-unread', !!w.unread.length);
}
window.addEventListener('workspaces-poll', (ev) => {
  const poll = /** @type {CustomEvent} */ (ev).detail;
  const present = new Set(), ids = new Set();
  for (const ws of arr(poll?.workspaces)) {
    ids.add(ws.id);
    for (const r of arr(ws.reportFiles)) present.add(r.path);
    // the file a click served stays out until a poll names a newer mtime (the file changed and was sent again); a resend of an unchanged file inside that window lights the tab dot while this filtered row stays hidden
    wsOf(ws.id).unread = arr(ws.reportFiles).filter((r) => (servedLocal.get(r.path) ?? 0) < r.mtime);
  }
  for (const p of [...servedLocal.keys()]) if (!present.has(p)) servedLocal.delete(p); // a poll without it confirmed the serve
  if (!ids.has(WS)) w.unread = []; // the workspace left (archived, deleted): no stale row keeps the pill lit on the empty screen
  renderUnread();
  syncPill();
});

// stream.js empties #asks on every connect and reconnect (a workspace switch, a link that came
// back); the invisible sentinel goes with it. Its removal is the one trigger, and the workspace id
// tells the two cases apart: a different id swaps to that workspace's own registry, the same id is
// a reconnect that keeps everything. The sentinel sits in #asks from the start, so the trigger
// fires on every connect, not only after a first opened file.
const sentinel = h('i');
sentinel.hidden = true;
$('asks').append(sentinel);
let sentinelSeen = true;
new MutationObserver(() => {
  const has = sentinel.isConnected;
  if (sentinelSeen && !has) swap();
  sentinelSeen = has;
  if (!has) $('asks').append(sentinel); // re-arm at once: the next connect must trigger again
}).observe($('asks'), { childList: true });

function swap() {
  if (WS === lastWs) return; // a reconnect on the same workspace: the registry stays as it is
  if (dlg.open && w.active != null) { const d = w.files.get(w.active); if (d) d.scroll = panesBox.scrollTop; } // the leaving pane's live position; docked, the live tracking already holds it (a closed dialog's scrollTop reads 0)
  w.open = dlg.open;
  const wasOpen = dlg.open;
  w = wsOf(WS);
  lastWs = WS;
  const entries = [...w.files.values()];
  rail.replaceChildren(...entries.map((d) => d.tab), unreadBox); // the unread group swaps with the tabs
  panesBox.replaceChildren(...entries.map((d) => d.pane));
  renderUnread();
  if (w.files.size && w.open) { // the target had it open with files: its dialog, pane and scroll come back
    if (!wasOpen) openDlg(dlg, { nonModal: true });
    apply();
    if (w.active != null) panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0;
  } else if (wasOpen) dlg.close();
  syncPill();
}

// The pill and the idle Escape reopen the docked dialog on the last active pane with its saved
// scroll, non-modal and without stealing the focus.
// The centered .dlg.wide defaults (dialog.css) for the first open, whichever path opens it: a file or
// the pill on the unread group alone (before any file set the geometry).
function defBox() {
  const bw = Math.round(clamp(innerWidth * .86, Math.min(900, innerWidth * .96), 1600));
  const bh = Math.round(Math.min(860, innerHeight * .92));
  box = { w: bw, h: bh, x: (innerWidth - bw) >> 1, y: (innerHeight - bh) >> 1 };
}
// The stored geometry, restored at the first open so the clamp sees the live viewport (a stored box
// from a bigger screen must not park the dialog off-screen); junk or nothing stored keeps the defaults.
function ensureBox() {
  if (box) return;
  const s = loadJson(BOX_KEY);
  if ([s.x, s.y, s.w, s.h].every((v) => Number.isFinite(v))) {
    const bw = clamp(s.w, Math.min(900, innerWidth - 16), Math.min(1600, innerWidth - 16)); // the .dlg.wide clamp of dialog.css, the resize grip's own bounds
    const bh = clamp(s.h, 200, innerHeight - 16);
    box = { w: bw, h: bh, x: clamp(s.x, 0, innerWidth - bw), y: clamp(s.y, 0, innerHeight - bh) };
  } else defBox();
}

function reopen() {
  openDlg(dlg, { nonModal: true });
  w.open = true;
  if (!box) ensureBox(); // unread files alone can show the pill before any open file set the geometry
  apply();
  if (w.active != null) panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0;
  syncPill();
}
pill.onclick = () => { if (!dlg.open) reopen(); };
// Docked docs are an idle Escape target: with no dialog open (the dlgkit stack owns the key while
// one is), Escape brings the dialog back on the last active pane; a second Escape docks it again
// through the normal stack close. Ask gets no such hook, only Docs.
onIdleEscape(() => {
  if (!w.files.size || dlg.open) return false;
  reopen();
  return true;
});

// A report image kind opens a plain img pane, not a rendered document: the serve of its src is the
// view (the md pane's own miss line when the file answers 404).
const isImage = (p) => /\.(png|jpe?g|webp|gif|svg|pdf)$/i.test(p);
const imgPane = (abs, d) => {
  const img = document.createElement('img');
  img.src = `/api/local-file?path=${encodeURIComponent(abs)}`;
  img.alt = abs.split('/').pop() ?? abs;
  img.loading = 'lazy';
  img.onerror = () => {
    if (!img.isConnected) return; // a refetch replaced this img: its late error must not clobber the new one
    servedLocal.delete(abs); // the serve failed: no report_seen, the next poll must list the row again
    const line = document.createElement('p');
    line.className = 'md-miss';
    line.textContent = 'file not available';
    d.pane.replaceChildren(line);
  };
  d.pane.replaceChildren(img);
};

async function openMdViewer(abs, refetch) {
  let d = w.files.get(abs);
  const fresh = !d;
  if (fresh) {
    const base = abs.split('/').pop() ?? abs;
    const tab = h('button', 'ask-tab'); // the house rail-tab look (composer.css), the ask dialog pattern
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'false');
    tab.dataset.tab = abs;
    tab.title = base;
    tab.setAttribute('aria-label', base);
    const num = h('span');
    const x = h('span', 'md-x'); // the house cross of the toast dismiss (panel.css .xg), at tab scale
    x.title = `Close ${base}`;
    const svg = el('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' });
    el('path', { d: 'M1 1l12 12M13 1L1 13', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-linecap': 'round', fill: 'none' }, svg);
    x.append(svg);
    tab.append(num, x);
    tab.onclick = (ev) => { if (ev.target.closest('.md-x')) return removeDoc(abs); select(abs, true); };
    const pane = h('div', 'md-pane');
    pane.setAttribute('role', 'tabpanel');
    pane.hidden = true;
    d = { tab, num, pane, seq: 0, scroll: 0 };
    w.files.set(abs, d);
    rail.insertBefore(tab, unreadBox); // the unread group sits under the open-file tabs, as the swap rebuild orders them
    panesBox.append(pane);
    renumber();
  }
  if (!box) ensureBox(); // first open: the stored geometry, clamped into the viewport, or the centered defaults
  const reopenIt = !dlg.open;
  if (reopenIt) { openDlg(dlg, { nonModal: true }); w.open = true; } // no dim, no focus steal: read the file, reply in chat
  apply();
  if (reopenIt && w.active != null) panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0; // a docked dialog reopens on the saved scroll even when the same file was clicked: the select below overwrites it only for a different file
  select(abs, false);
  syncPill();
  if (!fresh && !refetch) return; // an open file just comes back: no refetch, its pane and scroll survived (an unread click passes refetch: the serve must run again)
  if (isImage(abs)) return void imgPane(abs, d);
  const my = ++d.seq;
  const r = await fetch(`/api/local-file?path=${encodeURIComponent(abs)}`).catch(() => null);
  if (my !== d.seq) return;
  if (!r?.ok) {
    servedLocal.delete(abs); // the serve failed: no report_seen, the next poll must list the row again
    const line = document.createElement('p');
    line.className = 'md-miss';
    line.textContent = 'file not available'; // the server answers 404 for denied paths too: no existence leaks
    return void d.pane.replaceChildren(line);
  }
  const text = await r.text();
  if (my !== d.seq) return;
  d.pane.replaceChildren(...renderMd(text, abs.slice(0, abs.lastIndexOf('/')))); // relative image refs resolve against the md file's own directory
}

rail.append(unreadBox); // part of the rail from the start: hidden until a poll names an unread file
Object.assign(ui, { openMdViewer }); // markdown.js: a plain click on a served .md link
