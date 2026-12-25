import { busyClick, post } from './api.js';
import { openDlg } from './dlgkit.js';
import { renderMd, resolveRel } from './markdown.js';
import { replaying, WS } from './state.js';
import { $, h } from './util/dom.js';

// ---- the ask dialog: every pending permission prompt, AskUserQuestion and global memory promote in one
// non-modal window: a 46 px bookmark rail on the left edge, exactly one pane visible at a time, and a dock
// pill at the bottom-left corner (the old #asks corner) counting what waits. The runner-source and
// metric-collector approval cards keep the old #asks flow; the pill counts only ask tabs and promotes.
// Closing the dialog (X, Escape) collapses it back to the pill, nothing is lost. The page state (the seen
// tabs, the active one, open or docked) is per workspace: a switch swaps it, a reconnect keeps it. ----

const dlg = $('askDlg'), rail = $('askRail'), panesBox = $('askPanes'), pill = $('askPill'), pillN = $('askPillN');

const items = new Map(); // key -> { tab, pane, kind, req } in arrival order; kind: 'perm' | 'q' | 'promote'
let opened = new Set(); // keys whose tab was the active one while the dialog was open; the current workspace's own set
const qRecs = new Map(); // reqId -> { reads: [() => ({ q, answer, note })], answers: [button], skips: [button] }: one ANSWER posts every question of that reqId
const busy = new Set(); // reqIds whose answer POST is in flight: one answer per reqId
let active = null;
// The page state is per workspace (wsId -> { opened, active, open }): a switch swaps to the target
// workspace's own, a reconnect on the same workspace keeps everything (seen questions stay seen),
// and only the items themselves come from the stream. restoreKey/restoreOpen carry the target's
// active tab and dialog state through the snapshot replay that refills its items.
const pageByWs = new Map();
const pageOf = (id) => { let p = pageByWs.get(id); if (!p) { p = { opened: new Set(), active: null, open: false }; pageByWs.set(id, p); } return p; };
let lastWs = WS, restoreKey = null, restoreOpen = false;

// One answer per reqId: the clicked button runs the busyClick pending (the spinner in its frozen seat,
// the shared pattern of api.js), every other answer control of that reqId locks until the POST
// resolves. The answered event removes the panes on success, so only a failed POST unlocks (a retry
// stays possible). Option rows stay free: picking may continue until an ANSWER goes.
function sendAnswer(reqId, body, clicked, buttons, onFail) {
  if (busy.has(reqId)) return; // a sibling's flight holds the reqId: no second POST
  busyClick(clicked, async () => {
    busy.add(reqId);
    for (const b of buttons) if (b !== clicked) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
    const ok = await post('/api/answer', body);
    busy.delete(reqId);
    for (const b of buttons) if (b !== clicked) { b.disabled = false; b.removeAttribute('aria-busy'); }
    if (!ok) onFail?.(); // the pane's own rule (an ANSWER stays off until every question has an answer)
  });
}
let liveArrived = false; // the page session's first live ask-type event opened the dialog; a replayed item never does

const firstUnopened = () => { for (const k of items.keys()) if (!opened.has(k)) return k; return null; };
const renumber = () => { let i = 1; for (const it of items.values()) it.tab.textContent = String(i++); };

// One pane becomes the visible one; a tab counts as opened only while the dialog is open, so items that
// only ever docked keep the pill's amber dot.
function select(key, focus) {
  active = key;
  for (const [k, it] of items) {
    const on = k === key;
    it.tab.classList.toggle('on', on);
    it.tab.setAttribute('aria-selected', String(on));
    it.pane.hidden = !on;
  }
  if (dlg.open) { opened.add(key); syncPill(); }
  if (focus) items.get(key)?.tab.focus();
}

function syncPill() {
  const n = items.size, un = [...items.keys()].filter((k) => !opened.has(k)).length;
  pill.hidden = n === 0;
  pillN.textContent = String(n);
  pill.classList.toggle('unopened', un > 0);
  pill.classList.toggle('promote', [...items.values()].some((it) => it.kind === 'promote'));
  pill.setAttribute('aria-label', `Questions, ${n} waiting`);
  $('asks').classList.toggle('askpill', n > 0); // the approval cards stack above the pill's slot
  $('askSub').textContent = n ? `${n} waiting` : '';
}

// stream.js empties #asks on every connect and reconnect (a workspace switch, a link that came back); the
// invisible sentinel goes with it, and the snapshot replay that follows rebuilds the pending items of the
// new workspace. Its removal is the one trigger, and the workspace id tells the two cases apart: a switch
// swaps the page state to the target workspace's own (its items re-arrive via the replay), a reconnect on
// the same workspace keeps everything. The sentinel sits in #asks from the start, so the trigger fires on
// every connect.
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
  liveArrived = false; // a new epoch began (a workspace switch, a reconnect): its first live ask opens again
  if (WS === lastWs) return; // a reconnect on the same workspace: the items and the page state stay
  const leaving = pageOf(lastWs);
  leaving.opened = opened;
  leaving.active = active;
  leaving.open = dlg.open;
  const p = pageOf(WS);
  opened = p.opened;
  active = p.active;
  restoreKey = p.active;
  restoreOpen = p.open;
  lastWs = WS;
  items.clear();
  qRecs.clear();
  busy.clear();
  rail.replaceChildren();
  panesBox.replaceChildren();
  if (dlg.open) dlg.close(); // its own replay reopens it (restoreOpen) when the target workspace left it open
  syncPill();
}

// Every pending item lands here: the tab number is its arrival order, the pane's dataset markers keep the
// runners.js gear-dot selector and the e2e specs working (data-req, data-memory-promote); the tab carries
// its key in data-tab.
/** @param {{ kind?: string, req?: string, dataset?: Record<string, string> }} [opts] */
function addPane(key, pane, opts = {}) {
  const { kind, req, dataset = {} } = opts;
  if (items.has(key)) return;
  const tab = h('button', 'ask-tab');
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.dataset.tab = key;
  pane.setAttribute('role', 'tabpanel');
  for (const [k, v] of Object.entries(dataset)) pane.dataset[k] = String(v);
  tab.onclick = () => select(key, true);
  items.set(key, { tab, pane, kind, req: req ?? null });
  rail.append(tab);
  panesBox.append(pane);
  pane.hidden = true;
  renumber();
  // the swapped-in workspace's own active tab must show even when its key is the preset active one
  if (restoreKey === key || active == null || !items.has(active)) select(key, false);
  // a later arrival may be the swapped-in workspace's own active tab: it takes the seat back
  if (restoreKey != null && items.has(restoreKey)) { if (active !== restoreKey) select(restoreKey, false); restoreKey = null; }
  // the swapped-in workspace left its dialog open: the first replayed item reopens it, without stealing the focus
  if (restoreOpen) { restoreOpen = false; if (!dlg.open) openDlg(dlg, { nonModal: true }); }
  syncPill();
  // Q12-C: only the first live ask-type event of a page session opens the dialog by itself, non-modal and
  // without stealing the focus; replayed items (page load, reconnect, workspace switch) dock quietly.
  if (!replaying && !liveArrived) {
    liveArrived = true;
    if (!dlg.open) { openDlg(dlg, { nonModal: true }); select(firstUnopened() ?? key, false); }
  }
}

function removeTab(key) {
  const it = items.get(key);
  if (!it) return;
  items.delete(key);
  it.tab.remove();
  it.pane.remove();
  renumber();
  if (active === key) {
    const next = firstUnopened() ?? items.keys().next().value ?? null;
    if (next != null) select(next, false);
    else { active = null; if (dlg.open) dlg.close(); } // the last pane is gone: back to the pill
  }
  syncPill();
}

export const askAddTab = (key, pane, opts) => addPane(key, pane, { kind: 'promote', ...opts });
export const askRemoveTab = (key) => removeTab(key);
export function removeAsk(reqId) {
  for (const [key, it] of [...items]) if (it.req === reqId) removeTab(key);
  if (![...items.values()].some((it) => it.req === reqId)) { qRecs.delete(reqId); busy.delete(reqId); }
}

// The pill opens the dialog (or focuses it) on the first unopened tab.
pill.onclick = () => {
  if (!dlg.open) openDlg(dlg, { nonModal: true });
  const key = firstUnopened() ?? active ?? items.keys().next().value ?? null;
  if (key != null) select(key, true);
};

// The head's dock-to-pill button: the same collapse as Escape and the close cross, the questions
// stay docked and the pill keeps their count.
$('askDock').onclick = () => dlg.close();

export function showAsk(e) {
  if (qRecs.has(e.reqId) || [...items.values()].some((it) => it.req === e.reqId)) return; // dedupe by reqId: the snapshot and the live event never double-render
  if (e.tool === 'AskUserQuestion' && Array.isArray(e.input?.questions)) return showQuestions(e);
  const pane = h('div', 'ask-pane');
  const title = h('div', 'ask-pt', `${e.agentId} wants ${e.tool}`);
  const pre = h('pre');
  pre.textContent = JSON.stringify(e.input, null, 2);
  const yes = h('button', 'btn pri', 'ALLOW'), no = h('button', 'btn warn', 'DENY');
  yes.type = no.type = 'button';
  yes.onclick = () => sendAnswer(e.reqId, { reqId: e.reqId, allow: true }, yes, [yes, no]);
  no.onclick = () => sendAnswer(e.reqId, { reqId: e.reqId, allow: false }, no, [yes, no]);
  pane.append(title, pre, h('div', 'btn-pair', no, yes)); // DENY left, the ALLOW confirm rightmost
  addPane(e.reqId, pane, { kind: 'perm', req: e.reqId, dataset: { req: e.reqId } });
}

// An option image: http(s) goes in as src, an absolute local path goes through /api/local-file, a relative
// one resolves first (markdown.js owns the batching); the css caps the height.
function optionImage(o) {
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.alt = String(o.label ?? '');
  const src = String(o.image ?? '');
  if (/^https?:\/\//i.test(src)) img.src = src;
  else if (src.startsWith('/')) img.src = `/api/local-file?path=${encodeURIComponent(src)}`;
  else resolveRel(src, (abs) => { img.src = `/api/local-file?path=${encodeURIComponent(abs)}`; });
  return img;
}

// AskUserQuestion: one tab per question, but one ANSWER posts every question of that reqId at once, so the
// send buttons of its panes share one disabled state (answers must cover every question).
function showQuestions(e) {
  const rec = { reads: [], answers: [], skips: [] };
  qRecs.set(e.reqId, rec);
  const check = () => {
    if (busy.has(e.reqId)) return; // the lock holds while an answer is in flight: a pick must not re-enable the submit
    const ok = rec.reads.every((r) => r().answer);
    for (const b of rec.answers) b.disabled = !ok;
  };
  const pair = (pane) => {
    const send = h('button', 'btn pri', 'ANSWER'), skip = h('button', 'btn', 'SKIP');
    send.type = skip.type = 'button';
    send.disabled = true;
    rec.answers.push(send);
    rec.skips.push(skip);
    // every submit control of the reqId locks together: an ANSWER and a SKIP race for one POST
    const all = () => [...rec.answers, ...rec.skips];
    send.onclick = () => {
      const rs = rec.reads.map((r) => r());
      sendAnswer(e.reqId, { reqId: e.reqId, allow: true, answers: Object.fromEntries(rs.map((r) => [r.q, r.answer])), annotations: Object.fromEntries(rs.filter((r) => Object.keys(r.note).length).map((r) => [r.q, r.note])) }, send, all(), check);
    };
    skip.onclick = () => sendAnswer(e.reqId, { reqId: e.reqId, allow: false }, skip, all(), check);
    pane.append(h('div', 'btn-pair', skip, send)); // SKIP left, the ANSWER confirm rightmost
  };
  e.input.questions.forEach((q, qi) => {
    const pane = h('div', 'ask-pane');
    pane.append(h('small', 'ask-who', `${e.agentId} asks`));
    const box = h('div', 'q');
    box.append(h('span', 'chip', q.header || ''), document.createTextNode(q.question));
    const opts = h('div', 'opts');
    const picked = new Set();
    const unpick = (keep) => { for (const x of opts.querySelectorAll('button.on')) if (x !== keep) { x.classList.remove('on'); const pv = x.querySelector('.ask-prev'); if (pv) pv.hidden = true; } };
    for (const o of q.options || []) {
      const b = h('button', 'btn ask-opt', o.label);
      b.type = 'button';
      if (o.description) b.append(h('small', '', o.description));
      if (o.image) b.append(optionImage(o));
      const prev = o.preview ? h('div', 'ask-prev', ...renderMd(o.preview)) : null; // the preview is markdown, revealed with the pick
      if (prev) { prev.hidden = true; prev.onclick = (ev) => ev.stopPropagation(); b.append(prev); } // a Copy or a link inside the preview never toggles the pick
      b.onclick = () => {
        if (!q.multiSelect) { unpick(b); picked.clear(); }
        const on = b.classList.toggle('on');
        if (prev) prev.hidden = !on;
        on ? picked.add(o.label) : picked.delete(o.label);
        if (on && !q.multiSelect) other.value = '';
        check();
      };
      opts.append(b);
    }
    const other = Object.assign(document.createElement('input'), { placeholder: 'Other…' });
    other.oninput = () => { if (!q.multiSelect && other.value) { picked.clear(); unpick(); } check(); };
    const notes = Object.assign(document.createElement('input'), { placeholder: 'Notes for the agent (optional)…' });
    box.append(opts, other, notes);
    pane.append(box);
    pair(pane);
    rec.reads.push(() => {
      const preview = (q.options || []).filter((o) => picked.has(o.label) && o.preview).map((o) => o.preview).join('\n\n');
      const note = Object.fromEntries([['preview', preview], ['notes', notes.value.trim()]].filter(([, v]) => v));
      return { q: q.question, answer: [...picked, other.value.trim()].filter(Boolean).join(', '), note };
    });
    addPane(`${e.reqId}#${qi}`, pane, { kind: 'q', req: e.reqId, dataset: { req: e.reqId } });
  });
  if (!e.input.questions.length) { // a malformed empty ask still answers as one reqId, like the card flow did
    const pane = h('div', 'ask-pane');
    pane.append(h('small', 'ask-who', `${e.agentId} asks`));
    pair(pane);
    addPane(e.reqId, pane, { kind: 'q', req: e.reqId, dataset: { req: e.reqId } });
  }
  check();
}

// The e2e specs read the dialog through this (registered in testhooks.js): the counts, the active tab and
// the unopened state that the pill's amber dot stands for.
export const askInfo = () => ({ count: items.size, open: dlg.open, active, unopened: [...items.keys()].filter((k) => !opened.has(k)).length, arrived: liveArrived, replaying });
