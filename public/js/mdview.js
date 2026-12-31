import { $, arr, el, h, loadJson, saveJson } from './util/dom.js';
import { onIdleEscape, openDlg } from './dlgkit.js';
import { renderMd } from './markdown.js';
import { ui } from './ui.js';
import { WS } from './state.js';
import { postJson } from './api.js';
import { barBottom } from './panelgeom.js';

// The docs dialog (#mdview): every served .md link opens a tab here instead of the system program
// (markdown.js openFile). ONE horizontal strip of workspace-style tabs (tabs.css owns the shared
// #tabs button rule): open documents and unread report files are the same tabs, an unread one carries
// the amber dot, one pane per open file, exactly one pane visible. A click on an unread tab serves
// the file (the serve is the view, it dequeues it server-side), opens its pane and clears the dot.
// The chevron and Escape close the dialog to the #docsPill corner pill without losing anything; the
// footer Close All also removes every open tab and takes the dialog down with them; the geometry is
// global: one box shared by every workspace,
// persisted in localStorage at every drag and resize end. The registry is per workspace: a switch
// swaps the strip and panes to the other workspace's own files (nothing is cleared), a reconnect on
// the same workspace keeps everything. The registry itself lives on the server (the docs_* events of
// the log, POST /api/docs): every strip change posts to it, and a fresh page rebuilds the strip
// from summary().docs on the first workspaces poll, so a reload and a browser change both restore.
const dlg = $('mdview'), strip = $('mdStrip'), panesBox = $('mdPanes'), sub = $('mdSub'), fold = $('mdCollapse'), grip = $('mdGrip'), pill = $('docsPill'), pillN = $('docsPillN');
// wsId -> { files: Map (abs path -> { tab, dot, pane, seq, scroll, mtime, recover? }, arrival order), unread: [{file, mtime, path, title?}], urTabs: Map (abs path -> its not-yet-open tab), active: path|null, open: boolean, hydrated?: boolean }
const byWs = new Map();
const wsOf = (id) => { let x = byWs.get(id); if (!x) { x = { files: new Map(), unread: [], urTabs: new Map(), active: null, open: false }; byWs.set(id, x); } return x; };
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
drag(dlg.querySelector('.dlg-head'), (p, dx, dy) => ({ x: clamp(p.x + dx, 0, innerWidth - p.w), y: clamp(p.y + dy, barBottom(), innerHeight - p.h) })); // y never rises past the tab band (panelgeom.js barBottom)
drag(grip, (p, dx, dy) => ({ // the .dlg.wide clamp of dialog.css, kept inside the viewport; the height cap reserves the tab band (barBottom), so a full-height window still seats under it
  w: clamp(p.w + dx, Math.min(900, innerWidth - 16), Math.min(1600, innerWidth - 16)),
  h: clamp(p.h + dy, 200, innerHeight - barBottom()),
}));
// A browser shrink re-clamps the open dialog below the band: the drag and restore clamps run on their own paths only.
addEventListener('resize', () => { if (box && dlg.open) { box = { ...box, y: Math.max(box.y, barBottom()) }; apply(); } });
// The head's dock-to-pill seat: the same close as Escape, the files stay docked and the pill keeps
// their count (the ask dock pattern, ask.js).
fold.onclick = () => dlg.close();
// The footer Close All: every open tab goes, then the whole dialog with them. Unread report tabs
// are server queue state, not closable here: the dialog still closes and the pill keeps their dot.
$('mdClose').onclick = () => { for (const k of [...w.files.keys()]) removeDoc(k); if (dlg.open) dlg.close(); };

// The server registry mirror: every strip change posts to /api/docs (the docs_* events of the log).
// Fire-and-forget, with the server's own same-value guard keeping the journal lean. Keepalive carries
// the post across the page teardown of a quick reload: a docked dialog's close lost there would make
// the fresh page re-read the stale open flag and reopen a dialog the user closed.
const postOp = (id, op) => { if (id) void postJson('/api/docs', { ws: id, op }, 'POST', true).catch(() => {}); };

// Docking keeps the visible pane's scroll, a reopen restores it; the pane DOM survives every close.
// The scroll is tracked live: the close event fires as a queued task, after the closed dialog's tree
// is display:none and its scrollTop reads 0. A dialog fires no "open" event either, so the opener
// paths sync the pill themselves. The close also reaches the server registry (the docked state).
dlg.addEventListener('close', () => { syncPill(); postOp(WS, { kind: 'docs_dlg', open: false }); });
// The close event is a queued task: a reload issued right after the click can preempt it, and the
// docked post would never leave the page. pagehide always runs at teardown, so the last word on the
// dialog's state goes out from there too (dlg.open is already false, close() set it synchronously),
// the server's same-value guard makes the repeat free.
window.addEventListener('pagehide', () => { if (w.files.size) postOp(WS, { kind: 'docs_dlg', open: dlg.open }); });
let scrollT = 0;
const saveScroll = (id, path, top) => { clearTimeout(scrollT); scrollT = setTimeout(() => postOp(id, { kind: 'docs_scroll', path, top }), 750); }; // debounced: the journal takes one line per scroll gesture
panesBox.addEventListener('scroll', () => { if (w.active != null) { const d = w.files.get(w.active); if (d && d.recover == null) { d.scroll = panesBox.scrollTop; saveScroll(WS, w.active, d.scroll); } } }, { passive: true }); // a hydrating entry (recover set) reads its scroll from the server, not from the empty pane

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
  const parts = [];
  if (n) parts.push(`${n} open`);
  if (un) parts.push(`${un} unread`);
  sub.textContent = parts.join(' · ');
}

// ---- the strip: open documents and unread reports as one row of workspace-style tabs ----

const crossSvg = () => {
  const svg = el('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' });
  el('path', { d: 'M1 1l12 12M13 1L1 13', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-linecap': 'round', fill: 'none' }, svg);
  return svg;
};
let dragKey = null;
const clearDrop = () => strip.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
const dropAfter = (ev, b) => ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;

// One tab of the strip: the real workspace tab order inside (name, dot, cross). The cross is
// absolutely placed (no flow seat, no width jump, the tab's 21px right padding holds its air) and
// drawn on the active tab and on hover only. The dot marks an unread report file. withCross is for
// open-file tabs only: an unread-only tab has nothing to close, its file is still queued server-side
// and the next poll would bring the tab right back.
function makeTab(key, label, tip, withCross) {
  const tab = h('button', 'md-tab');
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.dataset.p = key;
  tab.title = tip;
  tab.setAttribute('aria-label', label);
  const dot = h('span', 'md-dot');
  dot.hidden = true; // a fresh tab is read: only a poll naming the file unread lights it
  dot.title = 'unread report';
  dot.setAttribute('aria-label', 'unread report');
  const name = h('span', 'tn', label);
  tab.append(name, dot);
  if (withCross) {
    const x = h('span', 'md-x');
    x.title = `Close ${tip}`;
    x.append(crossSvg());
    tab.append(x);
  }
  tab.draggable = true;
  tab.ondragstart = (ev) => { ev.dataTransfer.setData('text/plain', key); ev.dataTransfer.effectAllowed = 'move'; dragKey = key; };
  tab.ondragend = () => { dragKey = null; clearDrop(); };
  tab.ondragover = (ev) => {
    if (!dragKey || dragKey === key) return;
    ev.preventDefault();
    clearDrop();
    tab.classList.add(dropAfter(ev, tab) ? 'drop-after' : 'drop-before');
  };
  tab.ondrop = (ev) => { ev.preventDefault(); if (!dragKey || dragKey === key) return; clearDrop(); reorder(key, dropAfter(ev, tab)); };
  return tab;
}

// A drop computes the new order (the tabs.js pattern: HTML5 dnd moves nothing by itself), applies it
// to the strip and rewrites the per-kind backing orders from it, the open files' Map and the unread
// list each keeping their relative order. An unread entry that wears its dot on an open tab (no
// strip seat of its own) keeps its place.
function reorder(target, after) {
  if (!dragKey) return;
  const order = [...strip.children].map((t) => t.dataset.p).filter((k) => k !== dragKey);
  const at = order.indexOf(target);
  if (at < 0) return;
  order.splice(at + (after ? 1 : 0), 0, dragKey);
  for (const k of order) strip.append(strip.querySelector(`[data-p="${CSS.escape(k)}"]`));
  const files = new Map();
  for (const k of order) { const d = w.files.get(k); if (d) files.set(k, d); }
  w.files = files;
  const tabbed = [];
  for (const k of order) { const r = w.unread.find((x) => x.path === k); if (r) tabbed.push(r); }
  w.unread = [...w.unread.filter((r) => !tabbed.includes(r)), ...tabbed];
  postOp(WS, { kind: 'docs_order', paths: [...w.files.keys()] });
}
// A drag that leaves a tab for a gap or an edge is refused there: dragenter and dragleave fire where
// dragover does not, and the bubble dragover runs after the hovered tab's own handler (tabs.js).
const refusedDrop = (ev) => { if (!(ev.target instanceof Element) || !ev.target.closest('[draggable]')) clearDrop(); };
strip.addEventListener('dragenter', refusedDrop);
strip.addEventListener('dragleave', refusedDrop);
strip.addEventListener('dragover', (ev) => { if (!ev.defaultPrevented) clearDrop(); });
// Vertical wheel scrolls the strip sideways (tabs.js).
strip.addEventListener('wheel', (ev) => { if (!ev.deltaY) return; ev.preventDefault(); strip.scrollLeft += ev.deltaY; }, { passive: false });

// One pane becomes the visible one; switching in restores its saved scroll (the live tracking above
// keeps every entry current, a reselect of the open pane keeps its live position).
function select(key, focus) {
  const changed = w.active !== key;
  w.active = key;
  for (const [k, d] of w.files) {
    const on = k === key;
    d.tab.classList.toggle('active', on);
    d.tab.setAttribute('aria-selected', String(on));
    d.pane.hidden = !on;
  }
  if (changed && key != null) { panesBox.scrollTop = w.files.get(key)?.scroll ?? 0; postOp(WS, { kind: 'docs_active', path: key }); }
  if (focus) w.files.get(key)?.tab.focus();
}

// The per-file remove: the tab's hover-revealed cross. Removing the active file selects a remaining
// one; the last tab of an empty strip closes the dialog and the pill with it. A removed file whose
// report was sent again (still queued, never served) returns at once as an unread tab.
function removeDoc(key) {
  const d = w.files.get(key);
  if (!d) return;
  w.files.delete(key);
  postOp(WS, { kind: 'docs_close', path: key });
  d.tab.remove();
  d.pane.remove();
  const again = w.unread.find((x) => x.path === key);
  if (again && !w.urTabs.has(key)) strip.append(makeUnreadTab(again));
  if (w.active === key) {
    const next = w.files.keys().next().value ?? null;
    if (next != null) select(next, false);
    else { w.active = null; if (dlg.open && !strip.children.length) dlg.close(); }
  }
  syncPill();
}

// ---- the unread tabs ----

// The report files sent to the user (send_report) and not opened yet of the open workspace (the tab
// dot's own set, summary().reportFiles of the 2 s workspaces poll that tabs.js broadcasts): one tab
// per file, labeled by the send's title when it has one, else its base name. Every workspace's list
// is kept, so a switch swaps the tabs with the strip and the panes; a click serves the file and the
// tab becomes a normal open-pane tab.
const servedLocal = new Map(); // abs path -> the mtime its own click served: a poll answer already in flight may still list the file
let unreadSig = '';
function makeUnreadTab(r) {
  const base = r.file.split('/').pop() ?? r.file;
  const tab = makeTab(r.path, r.title || base, base, false);
  tab.querySelector('.md-dot').hidden = false;
  tab.onclick = () => {
    w.urTabs.delete(r.path);
    w.unread = w.unread.filter((x) => x.path !== r.path); // the tab leaves the unread set at once, the pill with it; the next poll confirms
    servedLocal.set(r.path, r.mtime);
    syncPill();
    void openMdViewer(r.path, true, tab, r.mtime); // a real serve even for an already-open file: the refetch is what marks it seen again
  };
  w.urTabs.set(r.path, tab);
  return tab;
}
function renderUnread() {
  const paths = new Set(w.unread.map((r) => r.path));
  for (const [k, d] of w.files) d.dot.hidden = !paths.has(k); // a re-sent open file: its own tab carries the dot
  const sig = `${WS}|${JSON.stringify(w.unread)}`; // the workspace id in the key: a swap re-renders even when the two lists match
  if (sig === unreadSig) return; // unchanged: a rebuild every poll would swallow a click whose mousedown and mouseup straddle it (the tabsSig pattern)
  unreadSig = sig;
  for (const [k, t] of w.urTabs) if (!paths.has(k) || w.files.has(k)) { t.remove(); w.urTabs.delete(k); }
  for (const r of w.unread) {
    if (w.files.has(r.path) || w.urTabs.has(r.path)) continue; // an open file wears its dot on its own tab
    strip.append(makeUnreadTab(r));
  }
}
window.addEventListener('workspaces-poll', (ev) => {
  const poll = /** @type {CustomEvent} */ (ev).detail;
  const present = new Set(), ids = new Set();
  for (const ws of arr(poll?.workspaces)) {
    ids.add(ws.id);
    for (const r of arr(ws.reportFiles)) present.add(r.path);
    // the file a click served stays out until a poll names a newer mtime (the file changed and was sent again); a resend of an unchanged file inside that window lights the tab dot while this filtered tab stays hidden
    wsOf(ws.id).unread = arr(ws.reportFiles).filter((r) => (servedLocal.get(r.path) ?? 0) < r.mtime);
    if (!wsOf(ws.id).hydrated) hydrate(wsOf(ws.id), ws); // the fresh-page pull of the server registry, once per workspace
    if (ws.id !== WS) continue;
    for (const r of arr(ws.reportFiles)) {
      const d = w.files.get(r.path);
      if (!d || (d.mtime ?? 0) >= r.mtime) continue;
      d.mtime = r.mtime; // set before the fetch: a slow one must not double-fire on the next tick
      void fetchInto(r.path, d, r.mtime, true); // the stale re-send fix: the open pane re-fetches and re-renders in place, the fetch itself is the serve
    }
  }
  for (const p of [...servedLocal.keys()]) if (!present.has(p)) servedLocal.delete(p); // a poll without it confirmed the serve
  if (!ids.has(WS)) w.unread = []; // the workspace left (archived, deleted): no stale tab keeps the pill lit on the empty screen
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
  if (dlg.open && w.active != null) { const d = w.files.get(w.active); if (d) { d.scroll = panesBox.scrollTop; saveScroll(lastWs, w.active, d.scroll); } } // the leaving pane's live position; docked, the live tracking already holds it (a closed dialog's scrollTop reads 0)
  w.open = dlg.open;
  const wasOpen = dlg.open;
  w.urTabs.clear(); // the unread tabs are strip state, rebuilt for the workspace that owns them
  w = wsOf(WS);
  lastWs = WS;
  const entries = [...w.files.values()];
  strip.replaceChildren(...entries.map((d) => d.tab)); // the unread tabs swap with the open ones
  panesBox.replaceChildren(...entries.map((d) => d.pane));
  renderUnread();
  if (w.files.size && w.open) { // the target had it open with files: its dialog, pane and scroll come back
    if (!wasOpen) openDlg(dlg, { nonModal: true });
    postOp(WS, { kind: 'docs_dlg', open: true }); // the entering workspace owns the open dialog now
    apply();
    if (w.active != null) panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0;
  } else if (wasOpen) dlg.close();
  syncPill();
}

// The pill and the idle Escape reopen the docked dialog on the last active pane with its saved
// scroll, non-modal and without stealing the focus.
// The centered .dlg.wide defaults (dialog.css) for the first open, whichever path opens it: a file or
// the pill on the unread tabs alone (before any file set the geometry).
function defBox() {
  const bw = Math.round(clamp(innerWidth * .86, Math.min(900, innerWidth * .96), 1600));
  const bh = Math.round(Math.min(860, innerHeight * .92));
  box = { w: bw, h: bh, x: (innerWidth - bw) >> 1, y: Math.max((innerHeight - bh) >> 1, barBottom()) };
}
// The stored geometry, restored at the first open so the clamp sees the live viewport (a stored box
// from a bigger screen must not park the dialog off-screen); junk or nothing stored keeps the defaults.
function ensureBox() {
  if (box) return;
  const s = loadJson(BOX_KEY);
  if ([s.x, s.y, s.w, s.h].every((v) => Number.isFinite(v))) {
    const bw = clamp(s.w, Math.min(900, innerWidth - 16), Math.min(1600, innerWidth - 16)); // the .dlg.wide clamp of dialog.css, the resize grip's own bounds
    const bh = clamp(s.h, 200, innerHeight - barBottom()); // the band reserve: the restore never seats a taller window than the space below the band
    box = { w: bw, h: bh, x: clamp(s.x, 0, innerWidth - bw), y: clamp(s.y, barBottom(), innerHeight - bh) };
  } else defBox();
}

function reopen() {
  openDlg(dlg, { nonModal: true });
  w.open = true;
  postOp(WS, { kind: 'docs_dlg', open: true });
  if (!box) ensureBox(); // unread files alone can show the pill before any open file set the geometry
  apply();
  if (w.files.size) {
    // always an open tab: the only one, else the last one the user was on (the choice survives
    // every minimize and restore; a defensive reselect also heals any stale active pointer)
    if (!w.files.has(w.active)) w.active = [...w.files.keys()][0];
    select(w.active, false);
    panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0;
  }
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
  // &v= the mtime this render answers to: a re-sent changed image must not come back from the
  // browser's same-URL image cache (no-cache alone does not beat it), an unchanged one keeps its URL.
  img.src = `/api/local-file?path=${encodeURIComponent(abs)}&v=${d.mtime}`;
  img.alt = abs.split('/').pop() ?? abs;
  img.loading = 'lazy';
  img.onerror = () => {
    if (!img.isConnected) return; // a refetch replaced this img: its late error must not clobber the new one
    servedLocal.delete(abs); // the serve failed: no report_seen, the next poll must list the file again
    const line = document.createElement('p');
    line.className = 'md-miss';
    line.textContent = 'file not available';
    d.pane.replaceChildren(line);
  };
  d.pane.replaceChildren(img);
};

// One entry of the strip's registry, built without touching the DOM seats: openMdViewer appends the
// tab and pane for the live workspace, hydrate appends them for the live one only (a swapped-out
// workspace keeps its nodes detached until the switch back). The click handlers read the live `w` at
// event time, so an entry hydrated for another workspace works once that workspace is open.
function makeEntry(x, abs, reuse) {
  const old = x.urTabs.get(abs); // a queued report opened by its chat link: its unread tab folds into this open tab
  if (old && old !== reuse) { old.remove(); x.urTabs.delete(abs); }
  const base = abs.split('/').pop() ?? abs;
  const tab = reuse ?? makeTab(abs, base, base, true); // the reused unread tab keeps its label and gains the cross
  if (reuse) {
    const x2 = h('span', 'md-x');
    x2.title = `Close ${base}`;
    x2.append(crossSvg());
    tab.append(x2);
  }
  const pane = h('div', 'md-pane');
  pane.setAttribute('role', 'tabpanel');
  pane.hidden = true;
  const d = { tab, dot: tab.querySelector('.md-dot'), pane, seq: 0, scroll: 0, recover: null }; // recover: the server's saved scroll of a hydrating entry, until its content renders
  d.dot.hidden = true; // the open serve reads the file: the dot clears with the queue entry
  x.files.set(abs, d);
  tab.onclick = (ev) => {
    if (ev.target.closest('.md-x')) return removeDoc(abs);
    select(abs, true);
    const r = w.unread.find((y) => y.path === abs); // a re-sent open file: the click on its dotted tab is the serve
    if (r) {
      w.unread = w.unread.filter((y) => y.path !== abs);
      servedLocal.set(abs, r.mtime);
      renderUnread();
      syncPill();
      void fetchInto(abs, d, r.mtime);
    }
  };
  return d;
}

// The fresh-page pull of the server registry (summary().docs): the entries are built straight, no
// posts (this state came from the server), each fetch's mtime is the queue entry's when the file was
// re-sent while the page was away, so the poll's own stale-resend path keeps working for it. A client
// that already holds entries (a doc opened inside the first poll's flight) skips the pull: its own
// posts are the newer truth. `recover` holds the server's saved scroll until the content renders
// (the live tracker must not read the empty pane's 0 over it first).
function hydrate(x, ws) {
  x.hydrated = true;
  const docs = ws.docs;
  if (!docs || x.files.size) return;
  const live = x === w;
  for (const doc of arr(docs.open)) {
    if (typeof doc?.path !== 'string' || x.files.has(doc.path)) continue;
    const d = makeEntry(x, doc.path);
    d.recover = Math.round(doc.scroll) || 0;
    const q = arr(ws.reportFiles).find((r) => r.path === doc.path);
    if (live) { strip.append(d.tab); panesBox.append(d.pane); }
    void fetchInto(doc.path, d, q?.mtime, false);
  }
  if (!x.files.size) return;
  x.active = docs.active && x.files.has(docs.active) ? docs.active : [...x.files.keys()][0];
  x.open = !!docs.dlg;
  if (live) {
    if (x.open) { if (!box) ensureBox(); if (!dlg.open) openDlg(dlg, { nonModal: true }); apply(); }
    select(x.active, false);
  }
}

// One fetch-and-render into a pane. mtime: the file mtime this render answers to (the queue entry of
// a serve), else the wall clock (a plain open reads the current file, so a later send of the same
// unchanged file never re-fetches it). quiet (the poll's own re-render of an open file) never trades
// a rendered pane for the miss line: a failed re-fetch keeps the old text and the mtime still moves
// on, so no failing file loops a fetch every poll. A hydrating entry (recover set) takes its saved
// scroll back here: the content exists only now, and only the active pane can hold the position.
async function fetchInto(abs, d, mtime, quiet) {
  d.mtime = mtime ?? Date.now();
  const done = () => {
    if (d.recover == null) return;
    const t = d.recover;
    d.recover = undefined;
    d.scroll = t;
    if (w.active === abs && dlg.open) panesBox.scrollTop = t;
  };
  if (isImage(abs)) { imgPane(abs, d); return void done(); }
  const my = ++d.seq;
  const r = await fetch(`/api/local-file?path=${encodeURIComponent(abs)}`).catch(() => null);
  if (my !== d.seq) return;
  if (!r?.ok) {
    if (quiet) return;
    servedLocal.delete(abs); // the serve failed: no report_seen, the next poll must list the file again
    const line = document.createElement('p');
    line.className = 'md-miss';
    line.textContent = 'file not available'; // the server answers 404 for denied paths too: no existence leaks
    return void d.pane.replaceChildren(line);
  }
  const text = await r.text();
  if (my !== d.seq) return;
  d.pane.replaceChildren(...renderMd(text, abs.slice(0, abs.lastIndexOf('/')))); // relative image refs resolve against the md file's own directory
  done();
}

async function openMdViewer(abs, refetch, reuse, mtime) {
  let d = w.files.get(abs);
  const fresh = !d;
  if (fresh) {
    d = makeEntry(w, abs, reuse);
    if (!reuse) strip.append(d.tab);
    panesBox.append(d.pane);
    postOp(WS, { kind: 'docs_open', path: abs }); // the server registry learns the open doc
  }
  if (!box) ensureBox(); // first open: the stored geometry, clamped into the viewport, or the centered defaults
  const reopenIt = !dlg.open;
  if (reopenIt) { openDlg(dlg, { nonModal: true }); w.open = true; postOp(WS, { kind: 'docs_dlg', open: true }); } // no dim, no focus steal: read the file, reply in chat
  apply();
  if (reopenIt && w.active != null) panesBox.scrollTop = w.files.get(w.active)?.scroll ?? 0; // a docked dialog reopens on the saved scroll even when the same file was clicked: the select below overwrites it only for a different file
  select(abs, false);
  syncPill();
  if (!fresh && !refetch) return; // an open file just comes back: no refetch, its pane and scroll survived (an unread click passes refetch: the serve must run again)
  void fetchInto(abs, d, mtime);
}

Object.assign(ui, { openMdViewer }); // markdown.js: a plain click on a served .md link
