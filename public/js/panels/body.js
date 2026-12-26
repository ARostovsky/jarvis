import { post } from '../api.js';
import { cdClean, colResize, colsFor, colsApply, colsDef, colsEmpty, colsHidden, colsLoad, colsSaved, colsTouched, cpop, cpopClose, cpopSync } from './columns.js';
import { panelHidden, panelUiKey, pdrag, setPanelUi } from './jobrows.js';
import { PANEL_KINDS } from './kinds.js';
import { pipelinesTick } from '../pipelines-dialog.js';
import { ARBITER, runnerSrcList, panelMap, panelStatus, replaying, selected } from '../state.js';
import { $, h, loadJson } from '../util/dom.js';
import { fmtTs } from '../util/time.js';
import { ui } from '../ui.js';

const UNKNOWN_KIND = { rank: 90, summary: () => [], render: (el) => el.append(h('div', 'pn-note', 'This Jarvis version cannot show this panel')) };
const kindOf = (p) => PANEL_KINDS[p.panel.kind] ?? UNKNOWN_KIND;
const statusSig = (s) => s && [s.ok, s.error, s.at && fmtTs(s.at), s.detail?.map?.((d) => [d.source, d.ok, d.error, d.errorKind, d.at && fmtTs(d.at)])];

// The section head summary as count chips: kind.summary() returns [{n, word, sev, act?}] (sev: crit, warn, ok, n), at most three chips ordered crit, warn, ok, n; the rest folds into one "+N" chip. The full text goes into the title. A kind with sumKeepOrder keeps the order its summary() returns (the pipeline: "N needs you" first, whatever the severity) and may show more chips (sumMax). A kind with sumFit has no count cap: every chip renders, and fitSum folds the tail by the measured row width once the section is placed. A part with `act` renders its chip as a button-like span (the chips sit inside the fold toggle, so a nested button is out) that runs the action instead of the fold. A kind with sumNarrow also gets one "N issues" chip that replaces the count chips below a 520px container (C5).
const SEV = { crit: 0, warn: 1, ok: 2, n: 3 };
function sumChips(parts, kind) {
  if (!parts?.length) return null;
  const ordered = kind?.sumKeepOrder ? parts : [...parts].sort((a, b) => SEV[a.sev] - SEV[b.sev]), text = (p) => (p.n ? `${p.n} ${p.word}` : p.word);
  const box = h('span', 'pn-sum');
  box.title = ordered.map(text).join(', ');
  const asBtn = (el, act) => {
    el.setAttribute('role', 'button'); el.tabIndex = 0;
    el.onclick = (ev) => { ev.stopPropagation(); act(); };
    el.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); act(); } };
  };
  // The chip text sits in its own span, so a tight head can shrink the chip and ellipsize the text
  // instead of cutting it mid-glyph at the toggle's edge (the full text stays in the title).
  const ct = (t) => h('span', '', t);
  const chips = ordered.map((p) => { const c = h('span', `chip ${p.sev}`, ct(text(p))); if (p.act) asBtn(c, p.act); if (p.title) c.title = p.title; return c; });
  let row;
  if (kind?.sumFit) {
    row = chips; // every chip renders; fitSum folds the tail into "+N" once the row is placed and its width measurable
    box._chips = chips;
  } else {
    const max = kind?.sumMax ?? 3;
    row = chips.length > max ? [...chips.slice(0, max), h('span', 'chip more', ct(`+${chips.length - max}`))] : chips;
  }
  box.append(h('span', 'pn-sum-w', ...row));
  if (kind?.sumNarrow) {
    const bad = ordered.filter((p) => p.sev === 'crit' || p.sev === 'warn'), withAct = bad.find((p) => p.act);
    if (bad.length) {
      const n = bad.reduce((a, p) => a + (p.n || 0), 0), one = h('span', `chip pn-sum-1 ${ordered.some((p) => p.sev === 'crit') ? 'crit' : 'warn'}`, ct(`${n} ${n === 1 ? 'issue' : 'issues'}`));
      one.title = box.title;
      if (withAct?.act) asBtn(one, withAct.act);
      box.append(one);
    }
  }
  return box;
}
// The width-driven fold of a sumFit kind (the pipeline): every summary chip shows while the head row has room; the tail folds into one "+N" chip whose title holds the folded text. Runs after the section is placed and on every resize, because chip widths only exist in the laid-out tree. Cutting at the row edge is enough: the worst case is one "+N" chip, and the row clips (overflow: hidden) what still does not fit.
function fitSum(p) {
  const box = p.head?.querySelector('.pn-sum');
  if (!box?._chips || !box.isConnected) return;
  const tog = box.parentElement, cs = getComputedStyle(tog);
  const avail = tog.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (box.previousElementSibling?.getBoundingClientRect().width ?? 0) - 8; // the room right of the title in the fold toggle
  const w = box.querySelector('.pn-sum-w'), chips = box._chips;
  const put = (n) => w.replaceChildren(...chips.slice(0, n), ...(n < chips.length ? [Object.assign(h('span', 'chip more', `+${chips.length - n}`), { title: chips.slice(n).map((c) => c.textContent).join(', ') })] : []));
  let n = chips.length;
  put(n);
  while (w.getBoundingClientRect().width > avail && n > 0) { n--; put(n); }
}
// ---- zones: every expanded section is a zone with its own scroll area, and zone heights snap to whole rows ----

// The snap rows of a zone: bottom offsets of the kind's rows in content coordinates from the body top. Tiles of one grid row share a bottom, so they collapse into one offset.
function rowCands(kind, body) {
  const sel = typeof kind.rowSel === 'function' ? kind.rowSel(body) : kind.rowSel;
  if (!sel) return [];
  const bt = body.getBoundingClientRect().top, st = body.scrollTop;
  return [...new Set([...body.querySelectorAll(sel)].map((r) => { const b = r.getBoundingClientRect(); return b.height > 0 ? Math.round(b.bottom - bt + st) : 0; }))].filter((y) => y > 0).sort((a, b) => a - b);
}
// Whole rows only: the greatest row bottom at or below px, never less than the first row. Above the last row the height is free: the extra room sits below the content, no row is cut.
function snapPx(cands, px) {
  if (!cands.length || px >= cands[cands.length - 1]) return Math.round(px);
  const below = cands.filter((y) => y <= px);
  return below.length ? below[below.length - 1] : cands[0];
}
const snapH = (kind, body, px) => snapPx(rowCands(kind, body), px);
// The height of a zone body: a stored height (snapped) wins, else the content up to the kind's row maximum (snapped when it caps).
function zoneH(p, ui, cands) {
  const kind = kindOf(p);
  if (ui.h) return `${snapPx(cands, ui.h)}px`;
  const cap = typeof kind.zoneRows === 'function' ? kind.zoneRows(p.body, cands) : kind.zoneRows && cands.length > kind.zoneRows ? cands[kind.zoneRows - 1] : null;
  return cap == null ? '' : `${cap}px`;
}
// One ledger for the drag cap and the release fit, so both price a zone the same way. Its chrome is its
// head, its divider and the rule above every zone but the first, measured off the live boxes; its want is
// what its next render paints (a stored height snapped, else its row cap, else the natural content),
// never a live flexbox squeeze or the leftover of an earlier fit: a re-render prices a zone at exactly
// this want again, so the drag caps at the room this ledger accepts and a height the grip granted can
// never be reclaimed by the release fit.
const zoneChrome = (p) => p.head.getBoundingClientRect().height + p.grip.getBoundingClientRect().height + (parseFloat(getComputedStyle(p.el).borderTopWidth) || 0);
const zoneWant = (p) => {
  const z = zoneH(p, loadJson(panelUiKey())[p.panel.panelId] ?? {}, rowCands(kindOf(p), p.body));
  return z ? parseFloat(z) : p.body.scrollHeight;
};
// What the cap holds besides one zone: every other zone's chrome and want, a folded zone its chrome only.
const othersCost = (stack, skip) => [...stack.children].reduce((a, el) => {
  if (el === skip) return a;
  const p = panelMap.get(el.dataset.panel);
  if (!p) return a;
  return a + zoneChrome(p) + (el.classList.contains('collapsed') ? 0 : zoneWant(p));
}, 0);
// The stack cap leaves the log its room; what does not fit shrinks the zones with room above their floor.
const stackCap = (stack) => { // the CSS max-height of #panels: calc(100% - 330px), minus the stack's own rules: the zone children live in the content room, and a 1px overshoot ends as a flexbox shave of the zone bodies
  const cs = getComputedStyle(stack);
  return Math.max(150, stack.parentElement.clientHeight - 330 - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0));
};
function fitZones() {
  const stack = $('panels');
  if (!stack || stack.hidden || stack.querySelector('.dragging')) return;
  const cap = stackCap(stack), zones = [];
  let total = 0;
  for (const el of stack.children) {
    const p = panelMap.get(el.dataset.panel);
    if (!p) continue;
    fitSum(p);
    const chrome = zoneChrome(p);
    if (el.classList.contains('collapsed')) { total += chrome; continue; }
    const want = zoneWant(p);
    total += chrome + want;
    zones.push({ p, want });
  }
  let deficit = total - cap;
  // Two floors: the first never shrinks a zone below two rows; the second, only while the stack still does
  // not fit (tall fixed-height tiles can price the metrics zone's two rows past the cap), drops the floor
  // to one row rather than leaving the overshoot to flexbox, which shaves every zone mid-row. Within a
  // floor the shrink spreads in equal shares across the zones with room above it: no single zone (the
  // bottom-most, the old order) silently eats the whole deficit.
  for (let pass = 1; pass <= 2 && deficit > 0; pass++) {
    let moved = true;
    while (deficit > 0 && moved) {
      moved = false;
      const open = [];
      for (const z of zones) {
        const cands = rowCands(kindOf(z.p), z.p.body);
        const min = (pass === 1 ? cands[1] ?? cands[0] : cands[0]) ?? 24;
        if (z.want > min + 0.5) open.push({ z, cands, min });
      }
      if (!open.length) break;
      const share = deficit / open.length; // this round's fair bit per zone with room
      for (const o of open) {
        if (deficit <= 0) break;
        const h = Math.max(o.min, snapPx(o.cands, o.z.want - Math.min(o.z.want - o.min, share)));
        if (h < o.z.want - 0.5) { o.z.p.body.style.height = `${h}px`; deficit -= o.z.want - h; o.z.want = h; moved = true; }
      }
    }
  }
}
// The stored height of a squeezed zone follows what the stack really paints, so a saved size never claims
// room the fit took back: the grip's tooltip and the next open stay honest. Called only where the squeeze
// is staying - a drag release (the room assignment the user just made) and a container that actually
// shrank - never from a data refresh or a replay, whose transient squeeze the next refit undoes from the
// stored height.
function reconcileZones() {
  const stack = $('panels'), all = loadJson(panelUiKey());
  if (!stack || stack.hidden) return;
  for (const el of stack.children) {
    const p = panelMap.get(el.dataset.panel);
    if (!p || el.classList.contains('collapsed')) continue;
    const painted = Math.round(p.body.getBoundingClientRect().height);
    if (all[p.panel.panelId]?.h && painted < all[p.panel.panelId].h) setPanelUi(p.panel.panelId, { h: painted });
  }
}
let lastCap = 0; // the cap of the previous refit: a smaller one means the container itself shrank
// The window or the panel resized and rows rewrapped: every zone height is computed again.
function refitZones() {
  const stack = $('panels');
  if (!stack || stack.hidden || stack.querySelector('.dragging')) return;
  const all = loadJson(panelUiKey());
  for (const el of stack.children) {
    const p = panelMap.get(el.dataset.panel);
    if (!p || el.classList.contains('collapsed')) continue;
    p.body.style.height = zoneH(p, all[p.panel.panelId] ?? {}, rowCands(kindOf(p), p.body));
  }
  fitZones();
  const cap = stackCap(stack);
  if (cap < lastCap - 0.5) reconcileZones(); // the window or the panel shrank: the squeeze is staying, the stored heights follow it
  lastCap = cap;
}
new ResizeObserver(refitZones).observe($('panels'));
// Drag the divider under a zone to set its height in whole rows; a tooltip counts the rows; double-click returns to the auto height. Kept per panel with the other panel prefs. The drag is capped at the dock room (the stack cap minus the other zones, priced by the same ledger the release fit uses): a zone never takes the log's reserve and never squeezes a neighbour out of sight, so the stored height always fits and no later redraw or data refresh snaps it back. The chat's scroll position is held for the whole drag: the box resizes under it, the view does not move.
function gripBody(p) {
  const id = () => p.panel.panelId;
  p.grip.addEventListener('pointerdown', (ev) => {
    if (ev.button) return;
    ev.preventDefault();
    document.querySelectorAll('.pn-tip').forEach((e) => e.remove()); // a tip from an earlier drag must not linger over this one
    const kind = kindOf(p), h0 = p.body.getBoundingClientRect().height, y0 = ev.clientY, st = $('panels');
    const log = $('log'), top0 = log.scrollTop;
    let ht = h0;
    p.grip.setPointerCapture(ev.pointerId);
    p.grip.classList.add('dragging'); p.el.classList.add('dragging');
    const tip = h('div', 'pn-tip'); document.body.append(tip);
    const move = (e) => {
      ht = snapH(kind, p.body, h0 + e.clientY - y0);
      const room = stackCap(st) - zoneChrome(p) - othersCost(st, p.el) - 1; // the cap minus the other zones in the fit's own ledger: the room granted here is the room the release fit accepts, never more
      if (ht > room) {
        const cands = rowCands(kind, p.body), min = cands.length > 1 ? cands[1] : cands[0] ?? 24;
        ht = Math.max(snapPx(cands, room), min, h0); // the drag stops at the dock edge on a whole row, never below the two-row floor, and never below the height it started at: a growth drag cannot lose rows to the cap
      }
      p.body.style.height = `${ht}px`;
      log.scrollTop = top0; // the chat box resizes with the dock: its view stays where it was
      const n = rowCands(kind, p.body).filter((y) => y <= ht + 1).length; // the rows this zone really shows at the height it really has
      tip.textContent = n === 1 ? '1 row' : `${n} rows`;
      tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 70)}px`;
      tip.style.top = `${e.clientY - 30}px`;
    };
    p.grip.addEventListener('pointermove', move);
    const end = () => {
      p.grip.removeEventListener('pointermove', move); p.grip.removeEventListener('pointerup', end); p.grip.removeEventListener('lostpointercapture', end);
      p.grip.classList.remove('dragging'); p.el.classList.remove('dragging'); tip.remove();
      setPanelUi(id(), { h: Math.round(ht) }); // the granted height (whole rows): while the stack sat over cap mid-drag the paint was a flexbox squeeze of it, and a stored squeeze the next render snaps a row lower
      p.sig = ''; renderPanels();
      reconcileZones(); // the room assignment just changed: a zone the fit still squeezed follows its painted height, the saved size never lies
      log.scrollTop = top0; // the rerender refits the stack: the chat view still does not move
    };
    p.grip.addEventListener('pointerup', end); p.grip.addEventListener('lostpointercapture', end);
  });
  p.grip.addEventListener('dblclick', () => { setPanelUi(id(), { h: undefined }); p.sig = ''; p.body.style.height = ''; renderPanels(); });
}
function updateBlock(p, ui) {
  const { panelId, title, data } = p.panel, kind = kindOf(p), status = panelStatus.get(panelId);
  const collapsed = ui.collapsed ?? kind.collapsed?.(data, status) ?? false, cols = colsFor(p.panel.kind, data), cid = kind.colsId?.(data, ui, panelId) ?? panelId; // cid: the key of the column state (one per workspace for Jobs)
  const sig = JSON.stringify([p.panel, statusSig(status), ui, cid, colsLoad(cid), colsSaved(cid), [...colsHidden(cols, cid)], collapsed, replaying, runnerSrcList.map((x) => [x.name, x.status]), kind.deps?.(data, panelId)]);
  if (sig === p.sig) return;
  p.sig = sig;
  if (!p.el) {
    p.el = h('section', 'pn'); p.el.dataset.panel = panelId; p.el.dataset.kind = p.panel.kind;
    p.head = h('div', 'pn-h'); p.body = h('div', 'pn-body'); p.body.id = `pnb-${panelId}`;
    p.body.setAttribute('role', 'region');
    p.grip = h('div', 'pn-grip'); p.grip.setAttribute('role', 'separator'); p.grip.setAttribute('aria-orientation', 'horizontal'); p.grip.title = 'Drag to resize, double-click to reset';
    const wrap = h('div', 'pn-wrap', p.body);
    p.el.append(p.head, wrap, p.grip);
    gripBody(p);
    p.body.addEventListener('scroll', () => { p.body.classList.toggle('scrolled', p.body.scrollTop > 0); p.body.parentNode.place?.(); }, { passive: true }); // a soft shadow under the sticky column header, and the handle markers follow the header row
  }
  const ck = cols.map((c) => c.key).join(' '); // the resize handles follow the columns (they change with the pipeline spec)
  if (p.colKeys !== `${ck}|${cid}` && !p.body.parentElement.querySelector('.pn-cr.dragging')) {
    const wrap = p.body.parentElement; wrap.stop?.(); wrap.querySelectorAll('.pn-cr').forEach((e) => e.remove());
    if (cols.length) wrap.append(...colResize(wrap, p.body, cid, cols));
    p.colKeys = `${ck}|${cid}`;
  }
  if (!p.el.classList.contains('dragging') && !p.body.parentElement.querySelector('.pn-cr.dragging')) { // a re-render mid-drag must not overwrite the unsaved size
    colsApply(p.body, cols, colsLoad(cid), cid);
  }
  const af = p.el.contains(document.activeElement) ? document.activeElement : null; // an in-progress edit of a panel input (the pool stepper): its draft value must survive the rebuild
  const fk = af?.dataset?.fk ?? null, draft = af instanceof HTMLInputElement ? af.value : null, top = p.body.scrollTop;
  p.el.classList.toggle('collapsed', collapsed);
  if (p.panel.kind === 'pipeline') p.el.dataset.status = data.status; // CSS hook: the paused look
  p.el.classList.toggle('stale', !!kind.stale?.(data, status));
  p.body.setAttribute('aria-label', title);
  const act = (action, args) => post('/api/panels/action', { panelId, action, ...args });
  const ctx = { panelId, colsId: cid, ui, collapsed, setUi: (patch) => setPanelUi(panelId, patch), rerender: () => rerenderOf(panelId) };
  const parts = kind.summary(data, status) ?? [], sumText = parts.map((x) => (x.n ? `${x.n} ${x.word}` : x.word)).join(', ');
  const meta = kind.meta?.(data, status), tog = h('button', 'pn-tog', h('i', 'chev'), h('span', 'pn-title', title), sumChips(parts, kind), !collapsed && meta && h('span', 'pn-meta', meta));
  tog.type = 'button'; tog.dataset.fk = 'tog'; tog.title = kind.tip?.(data, sumText) ?? sumText;
  const fold = () => { setPanelUi(panelId, { collapsed: !collapsed }); ctx.rerender(); };
  tog.setAttribute('aria-expanded', String(!collapsed)); tog.setAttribute('aria-controls', p.body.id);
  tog.onclick = fold;
  p.head.replaceChildren(tog, ...(kind.buttons?.(data, status, act, ctx) ?? []));
  cdClean(p.body.parentElement, cid); // a drop line a column drag left behind never survives a redraw
  if (!kind.keepRows) p.body.replaceChildren(); // a keepRows kind keeps its own list across renders and clears the rest itself (Jobs: a poll redraw must not drop a hovered row)
  kind.render(p.body, data, status, act, ctx);
  p.measure = ctx.measure ?? p.body; // a kind may render a detached list to measure against (Jobs under a runner filter)
  p.grip.setAttribute('aria-label', `Resize ${title}`);
  if (!p.el.classList.contains('dragging') && !p.body.parentElement.querySelector('.pn-cr.dragging')) { // a re-render mid-drag must not overwrite the unsaved size
    p.body.style.height = zoneH(p, ui, rowCands(kind, p.body));
  }
  if (cols.length) { // a column nobody fills starts hidden; an explicit choice in the picker (even all checked) keeps the saved list
    const cs = cols, def = colsTouched(cid) ? [] : cs.filter((c) => !c.pin && !c.essential && c.cell && colsEmpty(p.measure, c)).map((c) => c.key);
    if (def.join() !== [...(colsDef.get(cid) ?? [])].join()) { colsDef.set(cid, new Set(def)); ctx.rerender(); } // shortcut: one redraw; the cells stay in the DOM when hidden, so the second pass finds the same set
  }
  p._top = top; // the scroll comes back from renderPanels, after kind.after has given the fresh content its final height: a restore here would clamp against the still-short content (the More buttons of cut text tiles land only once the tree is attached) and drop the view. Captured whatever holds the focus: a focused head button (the gear) must not leave the restore skipped, the wholesale rebuild would clamp the scroll to the top the first time anything reads layout while the body is empty
  if (fk) { const t = [...p.el.querySelectorAll('[data-fk]')].find((e) => e.dataset.fk === fk); if (t) { if (draft !== null && t instanceof HTMLInputElement && t.value !== draft) t.value = draft; t.focus(); } } // the focus and a mid-edit draft survive the head rebuild
  if (cpop.id === cid) cpopSync(p); else if (cpop.panel === panelId) cpopClose(false); // another runner source tab: the popover shows the old one
  pipelinesTick(); // an open Pipelines dialog follows the panel data
  p.after = true; // kind.after runs from renderPanels, once the section is placed: on the first render the tree is detached here and cannot be measured
  p.body.parentNode.place?.();
}
// Shown only with the arbiter selected and at least one panel not hidden by hand.
// A panel event replaces a record mid-flight (a button's ctx may hold the old one), so a rerender looks the
// CURRENT record up by id: clearing a detached record's sig changes nothing and the matching sig of the live
// one makes updateBlock skip, leaving a stale button on screen (a Check now that never came back).
function rerenderOf(panelId) { const q = panelMap.get(panelId); if (q) q.sig = ''; renderPanels(); }
export function renderPanels() {
  const box = $('panels'), all = loadJson(panelUiKey());
  const vis = selected === ARBITER ? [...panelMap.values()].filter((p) => !panelHidden(p.panel.panelId, all)) : [];
  vis.sort((a, b) => kindOf(a).rank - kindOf(b).rank || (a.panel.panelId < b.panel.panelId ? -1 : 1));
  box.hidden = !vis.length;
  if (pdrag) return;
  for (const p of vis) updateBlock(p, all[p.panel.panelId] ?? {});
  [...box.children].filter((c) => !vis.some((p) => p.el === c)).forEach((c) => c.remove());
  vis.forEach((p, i) => { if (box.children[i] !== p.el) box.insertBefore(p.el, box.children[i] ?? null); });
  fitZones(); // after placement: a section created this pass has its real height, or it would count as 0
  for (const p of vis) if (p.after) { p.after = false; kindOf(p).after?.(p); fitSum(p); if (p._top != null) { p.body.scrollTop = p._top; p._top = null; } } // the tree is attached: measurements see real sizes, and the saved scroll returns against the final content height
}
let panelTimer = 0; // replay delivers many events at once: render after the burst
export const schedulePanels = () => { if (!panelTimer) panelTimer = setTimeout(() => { panelTimer = 0; renderPanels(); }, 0); };
Object.assign(ui, { schedulePanels });
