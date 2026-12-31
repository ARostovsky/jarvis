import { post, wsPost } from './api.js';
import { ui } from './ui.js';
import { runnerSrcList } from './state.js';
import { guardTabs, openDlg, tabsRow } from './dlgkit.js';
import { metricCollectorList, collectorsView, renderMetricCollectors, selectCollector, syncCollectorsView } from './metric-collectors.js';
import { cronsView, syncCronsView } from './crons-setup.js';
import { runnersView, syncRunnersView } from './runners.js';
import { squadOf } from './squads.js';
import { applyMetricsUi, flushMetricsUi } from './panels/metrics-ui.js';
import { dragItem } from './panels/metrics-drag.js';
import { applyOrder, isOn, mkey, metricIds, shownSources, visibleOf, withOn, withOrder, withReset, withoutOrder } from './panels/metrics-model.js';
import { $, arr, h } from './util/dom.js';
import { toast } from './util/toast.js';
import { fmtMoment } from './util/time.js';

// Workspace setup: one dialog, six tabs (Squad, Runners, Metric collectors, Panel metrics, Crons, Settings), each with
// its own footer: one Close while the tab is clean, Cancel and Save & Close once it holds changes (C8: the save writes the active tab, then the dialog closes). The Settings tab (Workspace before the rename, first before the reorder) holds
// the workspace's own facts (the Notes folder row, changed through the house CHANGE box of the set-notes flow,
// which replaced the old native prompt of wsops.js); the Runners
// and Metric collectors tabs reuse the master-detail views of their dialogs; the Crons tab edits the workspace's
// own cron store through the /api/crons routes (crons-setup.js); the Squad tab (Members before the
// rename) holds the per-workspace overrides of the squad, the cost ceiling and the
// members' disabled flags; the
// Panel metrics tab replaces the old filter popover (which metrics show, the order of the cards
// and their tiles, graphs by default); the Cost ceiling tab is gone, the ceiling lives on the squad. The
// dialog stays bound to the workspace that opened it: syncWsSetup() re-reads its summary on every refreshTabs (M4).
const TABS = [
  { id: 'members', label: 'Squad', when: () => true },
  { id: 'runners', label: 'Runners', when: () => runnerSrcList.length > 0 },
  { id: 'collectors', label: 'Metric collectors', when: () => metricCollectorList().length > 0 },
  { id: 'metrics', label: 'Panel metrics', when: () => true }, // Q11: the tab configures the panel, not the collectors
  { id: 'crons', label: 'Crons', when: () => true }, // always visible: every workspace owns a crons.json, empty or not
  { id: 'workspace', label: 'Settings', when: () => true },
];
let setupId = null; // the workspace the dialog is bound to (its id, not a snapshot: M4)
let active = 'metrics';
let tabRow = null; // the .dtabs row of the current open
let ctrl = null; // the guardTabs controller of the current open
let tabs = []; // [{ id, label, model }] in tab order, the models wrapped to redraw the footer and the dots

const count = (t) => t.model.count?.() ?? 0;
function drawDots() {
  for (const t of tabs) {
    const b = tabRow?.querySelector(`.dtab[data-tab="${CSS.escape(t.id)}"]`);
    if (!b) continue;
    b.querySelector('.wsdot')?.remove();
    if (count(t)) b.append(Object.assign(h('span', 'wsdot'), { ariaLabel: 'has unsaved changes' }));
  }
}
const redraw = () => { ctrl?.redraw(); drawDots(); };
// A model of a tab: the view's model, wrapped so every change redraws the footer counter and the tab dots.
const wrap = (m) => ({
  count: () => m.count?.() ?? 0,
  valid: () => m.valid?.() ?? true, // the collectors tab blocks Save on an invalid field, like the standalone dialog
  discard: () => { m.discard?.(); redraw(); },
  next: () => m.next?.(),
  save: async () => { const ok = await m.save(); redraw(); return ok; },
  saveLine: () => m.saveLine?.() ?? '', // the collectors tab carries the manifest save line too
  saveNote: () => m.saveNote?.(), // the Squad tab's override notice; undefined keeps the footer's own word
  envNote: () => m.envNote?.() ?? '',
});

export function openWsSetup(w, tab = 'members', select) { // the Squad tab is the default landing tab, the first of the row
  const dlg = $('wsSetup');
  if (dlg.open && setupId === w.id) { // already open for this workspace: just switch, and a named collector still preselects
    if (tab === 'collectors' && select) { selectCollector(select); renderMetricCollectors(); }
    return setActive(tab);
  }
  setupId = w.id;
  $('wsSetupSub').textContent = `Workspace ${w.name}`;
  const avail = TABS.filter((t) => t.when());
  const hosts = {};
  tabs = avail.map((t) => {
    const host = h('div', `ws-host${t.id === (avail.some((x) => x.id === tab) ? tab : avail[0].id) ? '' : ' off'}`);
    hosts[t.id] = host;
    let model;
    if (t.id === 'workspace') model = workspaceTab(host, { ws: w });
    else if (t.id === 'runners') model = runnersView(host, { ws: w, onDirty: redraw, inSetup: true }).model;
    else if (t.id === 'collectors') { if (select) selectCollector(select); model = collectorsView(host, { ws: w, onDirty: redraw, inSetup: true }).model; }
    else if (t.id === 'crons') model = cronsView(host, { ws: w, onDirty: redraw });
    else if (t.id === 'members') model = membersTab(host, { ws: w, onDirty: redraw });
    else model = metricsTab(host, { ws: w, onDirty: redraw });
    return { id: t.id, label: t.label, model: wrap(model), host };
  });
  active = avail.some((x) => x.id === tab) ? tab : avail[0].id;
  tabRow = tabsRow(tabs.map((t) => ({ id: t.id, label: t.label })), active, (id) => setActive(id));
  $('wsSetupBody').replaceChildren(h('div', 'ws-tabs', tabRow), ...tabs.map((t) => t.host));
  ctrl = guardTabs(dlg, tabs);
  ctrl.setActive(tabs.findIndex((t) => t.id === active)); // the footer starts on the opening tab, not on the first
  drawDots();
  openDlg(dlg);
}
function setActive(id) {
  if (!tabs.some((t) => t.id === id)) return;
  active = id;
  for (const t of tabs) {
    t.host.classList.toggle('off', t.id !== id);
    tabRow?.querySelector(`.dtab[data-tab="${CSS.escape(t.id)}"]`)?.classList.toggle('on', t.id === id);
    tabRow?.querySelector(`.dtab[data-tab="${CSS.escape(t.id)}"]`)?.setAttribute('aria-selected', String(t.id === id));
  }
  ctrl?.setActive(tabs.findIndex((t) => t.id === id));
  drawDots();
}
// refreshTabs calls this: the dialog follows its workspace (a rename shows at once) and closes without asking
// when the workspace disappears (archived or deleted, M4).
export function syncWsSetup(list) {
  const dlg = $('wsSetup');
  if (!dlg.open) return;
  const w = list.find((x) => x.id === setupId);
  if (!w) return void dlg.close();
  $('wsSetupSub').textContent = `Workspace ${w.name}`;
  syncRunnersView(w);
  syncCollectorsView(w);
  syncCronsView(w);
  notesSync?.(w); // the Workspace tab row re-reads the summary it is bound to (M4)
}

// ---- the Workspace tab: the workspace's own facts; today the Notes folder row ----
// The tab-menu shortcut is gone, so this tab is the only place where the fact is defined, changed and shown.
let notesSync = null; // the row redraw of the open dialog's Workspace tab, fed by syncWsSetup
function workspaceTab(host, { ws }) {
  const model = { count: () => 0, save: async () => true }; // the row saves through its CHANGE box, never through the tab footer
  let cur = ws; // the latest summary, kept fresh by syncWsSetup
  const body = h('div', 'wk-body');
  const change = Object.assign(h('button', 'btn quiet', 'CHANGE'), { type: 'button' });
  const draw = (w) => {
    cur = w;
    body.replaceChildren(h('div', 'ms-row',
      h('div', 'ms-txt',
        h('div', 'ms-mtop', h('span', 'wk-label', 'Notes folder')),
        h('div', 'wk-path', w.notes ?? '')),
      change));
  };
  change.onclick = () => openNotesBox(cur);
  notesSync = draw;
  draw(ws);
  host.append(body);
  return model;
}

// ---- the CHANGE box (#notesBox): the set-notes flow as a house input dialog, replacing the native prompt ----
// Semantics of the old wsops.js notesWs: the value is trimmed, an empty value clears the setting, the POST
// goes to /api/workspaces/notes, a failure toasts, and one op runs at a time. The box opens modal over the
// open dialog (a nested showModal dims the page and the parent), and Escape, the cross and CANCEL discard.
let notesW = null; // the workspace whose notes the open box edits
let notesBusy = false; // one at a time, the old flow's in-flight guard
export function openNotesBox(w) {
  if (notesBusy) return;
  notesW = w;
  const inp = $('notesPath');
  inp.value = w.notes ?? '';
  openDlg($('notesBox'));
  inp.focus();
  inp.setSelectionRange(inp.value.length, inp.value.length); // the caret at the end...
  inp.scrollLeft = inp.scrollWidth; // ...and the path tail scrolled into view
}
const saveNotes = async () => {
  if (notesBusy || !notesW) return;
  const notes = $('notesPath').value.trim();
  if (notes === (notesW.notes ?? '')) return void $('notesBox').close(); // unchanged: no POST, like the old flow
  notesBusy = true;
  try {
    const r = await wsPost('/api/workspaces/notes', { ws: notesW.id, notes });
    if (!r.ok) return toast(`notes failed: ${r.text}`); // the box stays open for a retry
    $('notesBox').close();
  } finally {
    notesBusy = false;
    ui.refreshTabs();
  }
};
$('notesBoxForm').onsubmit = (ev) => { ev.preventDefault(); void saveNotes(); }; // SAVE and Enter both submit the form
$('notesCancel').onclick = () => $('notesBox').close();

// ---- the Metrics tab (C1): which metrics show, the order of the cards and their tiles, graphs by default ----
const UI_DEFAULTS = { panel: false, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true };
const deep = (o) => JSON.parse(JSON.stringify(o));
const srcOf = (data) => arr(data?.sources).filter((s) => s && typeof s.name === 'string').map((s) => ({ ...s, metrics: arr(s.metrics).filter((m) => m && typeof m.id === 'string') }));

function metricsTab(host, { ws, onDirty = null }) {
  let base = UI_DEFAULTS, work = UI_DEFAULTS, sources = [], sel = null, q = '';
  const body = h('div', 'mt-body');
  const changed = () => { draw(); onDirty?.(); };
  const leftRows = () => applyOrder(shownSources(sources, work.hidden), work.order.s, (x) => x.name);
  const matches = (s) => (q ? s.metrics.filter((m) => `${m.label ?? m.id} ${m.id} ${m.group ?? ''}`.toLowerCase().includes(q.toLowerCase())) : s.metrics);
  const overChanged = (s, m) => isOn(s, m, work.over) !== isOn(s, m, base.over);
  const ctx = { panelId: 'wsSetupMetrics', rerender: () => draw() };
  // A drag that leaves a row for a caption, a column head, the search bar or the gap between the panes is
  // refused there: dragenter and dragleave fire where dragover does not, and the bubble dragover runs after
  // the row's own handler (the tabs.js pattern), so a refused spot never keeps the last row's mark lit as
  // a dead stripe over the dialog.
  const unmark = () => host.querySelectorAll('.mo-before, .mo-after').forEach((x) => x.classList.remove('mo-before', 'mo-after'));
  const refused = (ev) => { if (!(ev.target instanceof Element) || !ev.target.closest('[draggable]')) unmark(); };
  host.addEventListener('dragenter', refused);
  host.addEventListener('dragleave', refused);
  host.addEventListener('dragover', (ev) => { if (!ev.defaultPrevented) unmark(); });

  // the top bar: search, graphs by default, the three reset buttons
  const search = Object.assign(document.createElement('input'), { type: 'search', className: 'mt-search', placeholder: 'Find a metric' });
  search.setAttribute('aria-label', 'Find a metric');
  const clear = h('button', 'mt-clear', '×');
  clear.type = 'button';
  clear.setAttribute('aria-label', 'Clear search');
  clear.hidden = true;
  search.oninput = () => { q = search.value.trim(); clear.hidden = !q; draw(); };
  clear.onclick = () => { q = ''; search.value = ''; clear.hidden = true; draw(); search.focus(); };
  const graphs = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!work.graphs });
  graphs.addEventListener('change', () => { work.graphs = graphs.checked; changed(); });
  const graphsRow = h('label', 'mt-graphs', graphs, h('span', '', 'Graphs on by default'), h('span', 'mt-note', '(the settings popover of the panel head still toggles it)'));
  const btn = (label, run, title) => { const b = h('button', 'btn quiet', label); b.type = 'button'; if (title) b.title = title; b.onclick = run; return b; };
  const allItems = () => sources.flatMap((s) => s.metrics.map((m) => [s, m]));
  const acts = h('div', 'mt-acts',
    btn('Show all', () => { work.over = withOn(work.over, sources, allItems(), true); changed(); }, 'Show every metric of every collector'),
    btn('Reset defaults', () => { work.over = withReset(work.over, sources, sources); changed(); }, 'Back to the metrics each collector shows by default'),
    btn('Reset order', () => { work.order = withoutOrder(work.order); changed(); }, 'Back to the order of the collectors for the cards and their metrics'));
  host.append(h('div', 'mt-top', h('div', 'mt-find', search, clear), graphsRow, acts), body);

  const model = {
    count: () => sources.reduce((n, s) => n + s.metrics.filter((m) => overChanged(s, m)).length, 0)
      + (JSON.stringify(work.order) !== JSON.stringify(base.order) ? 1 : 0)
      + (work.graphs !== base.graphs ? 1 : 0),
    discard: () => { work = deep(base); graphs.checked = !!work.graphs; q = ''; search.value = ''; clear.hidden = true; draw(); },
    next: () => { body.querySelector('.mt-mrow.chg')?.scrollIntoView({ block: 'center' }); body.querySelector('.mt-mrow.chg input, .mt-mrow.chg .mt-grip')?.focus(); },
    save: async () => {
      if (!(await post('/api/metric-collectors/ui', { ws: ws.id, ui: work }, 'PATCH'))) return false;
      base = deep(work);
      applyMetricsUi(ws.id, work); // the panel of the open workspace redraws at once
      return true;
    },
  };

  let drawnSel = null, drawnQ = null; // what the right pane showed at the last draw: its scroll carries over only while it still shows the same thing
  function draw() {
    if (!sources.length) {
      body.replaceChildren(h('div', 'mt-left', h('div', 'md-cap', 'Collectors, in panel order')), h('div', 'mt-right', h('p', 'mt-none', 'No metric collectors in this workspace. Enable them in the Metric collectors tab.')));
      drawnSel = null; drawnQ = null;
      return;
    }
    const left = h('div', 'mt-left', h('div', 'md-cap', 'Collectors, in panel order'));
    const right = h('div', 'mt-right');
    const rows = leftRows();
    if (!rows.some((s) => s.name === sel)) sel = rows[0]?.name ?? null;
    const keepL = body.querySelector('.mt-left')?.scrollTop ?? 0; // the panes are rebuilt: carry their scroll over, or a drop would snap both to the top
    const keepR = drawnSel === sel && drawnQ === q ? body.querySelector('.mt-right')?.scrollTop ?? 0 : 0;
    for (const s of rows) left.append(leftRow(s, rows));
    const s = sources.find((x) => x.name === sel);
    if (s) right.append(rightPane(s));
    body.replaceChildren(left, right);
    left.scrollTop = keepL;
    right.scrollTop = keepR;
    drawnSel = sel; drawnQ = q;
  }
  // One collector row of the left list: the drag handle, the name, the shown count (or the search count).
  function leftRow(s, rows) {
    const vis = visibleOf(s, work.over).length, n = matches(s).length;
    const sub = s.state === 'failed'
      ? `failed ${s.failAt || s.at ? fmtMoment(s.failAt ?? s.at) : ''}${s.metrics.length ? '' : ', no metrics yet'}`
      : q ? (n ? `${n} ${n === 1 ? 'match' : 'matches'}` : 'no match')
        : `${vis} of ${s.metrics.length} shown`;
    const row = h('div', `mt-crow${s.name === sel ? ' sel' : ''}`);
    row.dataset.name = s.name;
    row.onclick = () => { sel = s.name; draw(); };
    const disp = s.label ?? s.name;
    const cname = h('div', 'mt-cname', disp);
    if (disp !== s.name) cname.title = s.name; // a label replaces the name: the raw name stays in the tooltip
    row.append(dragItem({
      kind: 's', box: row, grab: row, key: s.name, scope: undefined, group: undefined, label: disp,
      shown: () => rows.map((x) => x.name), saved: () => work.order.s, full: undefined,
      save: (ids) => { work.order = withOrder(work.order, 's', '', ids); changed(); },
      ctx, keys: false, hold: false, cls: 'mt-grip', title: 'Drag to reorder', aria: `Move ${disp}`,
    }), h('div', 'mt-ctxt', cname, h('span', `mt-csub${s.state === 'failed' ? ' fail' : ''}`, sub)));
    return row;
  }
  // The right pane: with a search, the matching rows of every collector, each under its collector name; else the
  // metrics (also the hidden ones) of the selected collector, in the panel order.
  function rightPane(s) {
    const pane = h('div', 'mt-rpane');
    const ordered = (x, ms) => applyOrder(ms, metricIds(work.order, x.name), (m) => m.id);
    if (q) {
      const total = sources.reduce((n, x) => n + matches(x).length, 0);
      pane.append(h('div', 'mt-rhead', h('span', 'mt-rname', `${total} ${total === 1 ? 'metric' : 'metrics'} match "${q}"`)));
      if (!total) { pane.append(h('div', 'mt-nomatch', h('p', '', 'No metric matches'), h('p', 'mt-sub', 'Clear the search to see all groups again'))); return pane; }
      pane.append(h('div', 'mt-cols', h('span', '', 'Metric'), h('span', '', 'Shown')));
      for (const x of leftRows()) {
        const ms = matches(x);
        if (!ms.length) continue;
        pane.append(h('div', 'mt-src', x.label ?? x.name));
        const on = ordered(x, ms);
        for (const m of on) pane.append(metricRow(x, m, on));
      }
      return pane;
    }
    const on = ordered(s, s.metrics);
    pane.append(h('div', 'mt-rhead', h('span', 'mt-rname', s.label ?? s.name), h('small', '', `${s.metrics.length} ${s.metrics.length === 1 ? 'metric' : 'metrics'}`), h('span', 'mt-rorder', 'Order here is the order in the panel')));
    pane.append(h('div', 'mt-cols', h('span', '', 'Metric'), h('span', '', 'Shown')));
    for (const m of on) pane.append(metricRow(s, m, on));
    return pane;
  }
  function metricRow(s, m, onScreen) {
    const chg = overChanged(s, m);
    const row = h('div', `mt-mrow${chg ? ' chg' : ''}`);
    row.dataset.k = mkey(s, m);
    const desc = h('div', 'mt-mdesc');
    if (m.hint) { desc.append(h('span', 'mt-mhint', String(m.hint))); desc.title = String(m.hint); }
    if (!m.always && m.default === false) desc.append(h('span', 'mt-moff', 'the collector says off'));
    if (m.always) row.title = 'Always shown, set in Metric collectors';
    row.append(dragItem({
      kind: 'm', box: row, grab: row, key: m.id, scope: s.name, group: undefined, label: String(m.label ?? m.id),
      shown: () => onScreen.map((x) => x.id), saved: () => metricIds(work.order, s.name), full: undefined,
      save: (ids) => { work.order = withOrder(work.order, 'm', s.name, ids); changed(); },
      ctx, keys: false, hold: false, cls: 'mt-grip', title: 'Drag to reorder', aria: `Move ${m.label ?? m.id}`,
    }), h('div', 'mt-mtxt', h('div', 'mt-mname', String(m.label ?? m.id)), desc));
    if (!m.always) {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: isOn(s, m, work.over) });
      box.dataset.k = mkey(s, m);
      box.setAttribute('aria-label', `Show ${m.label ?? m.id}`);
      box.onchange = () => { work.over = withOn(work.over, sources, [[s, m]], box.checked); changed(); body.querySelector(`.mt-mrow[data-k="${CSS.escape(mkey(s, m))}"] input`)?.focus(); };
      row.append(h('div', 'mt-mbox', box));
    } else row.append(h('div', 'mt-mbox'));
    return row;
  }

  // built once per open: the layout and the panel data of this workspace (also of a background one)
  (async () => {
    try {
      await flushMetricsUi(); // the panel's debounced save lands before the tab reads the file
      const r = await fetch(`/api/metric-collectors/ui?ws=${encodeURIComponent(ws.id)}`);
      if (r.ok) base = { ...UI_DEFAULTS, ...(await r.json()) };
    } catch { /* the defaults */ }
    work = deep(base);
    graphs.checked = !!work.graphs;
    try {
      const r = await fetch(`/api/panels?ws=${encodeURIComponent(ws.id)}`);
      if (r.ok) sources = srcOf((await r.json()).find((p) => p.panelId === 'metrics')?.data);
    } catch { /* the empty list */ }
    draw();
  })();
  return model;
}

// ---- the Squad tab (Members before the rename; Q5 B): the per-workspace overrides of the squad: the cost ceiling and the members' disabled flags ----
// The "Cost ceiling" head carries the squad's own number; the "Override, USD" row under it holds the
// workspace's own ceiling, set until removed (empty removes it). Below them, one row per role and logist
// of the workspace's squad with a Follow / On / Off segmented control: Follow keeps the squad's own
// Disabled switch, On and Off force the member for this workspace alone (the server resolves the same
// chains live at every refusal point, so a save needs no restart). A row resolved off greys like the
// squad dialog's; both save through one PATCH /api/workspaces/members.
function membersTab(host, { ws, onDirty = null }) {
  let base = { ...(ws.memberOverrides ?? {}) };
  let work = { ...base };
  let baseOver = ws.ceilingOverrideUsd ?? null; // null = no override, the squad's number applies
  let workOver = baseOver;
  const body = h('div', 'ms-body');
  host.append(h('div', 'ms-top', h('p', 'ms-note',
    'Follow keeps the squad\'s own Disabled switch. On and Off force the member for this workspace only, whatever the squad says.')), body);
  const changed = () => { draw(); onDirty?.(); };
  const overChanged = () => workOver !== baseOver;
  const keys = () => [...new Set([...Object.keys(base), ...Object.keys(work)])];
  let savedNote; // the word of the last successful save, read by the footer after the save lands
  const model = {
    count: () => keys().filter((k) => work[k] !== base[k]).length + (overChanged() ? 1 : 0),
    valid: () => workOver == null || (Number.isFinite(workOver) && workOver > 0),
    discard: () => { work = { ...base }; workOver = baseOver; draw(); },
    next: () => { body.querySelector('.ms-row.chg')?.scrollIntoView({ block: 'center' }); body.querySelector('.ms-row.chg .seg-b, .ms-row.chg input')?.focus(); },
    save: async () => {
      if (!(await post('/api/workspaces/members', { ws: ws.id, members: work, ceilingUsd: workOver ?? '' }, 'PATCH'))) return false;
      savedNote = overChanged() ? (workOver != null ? `Cost ceiling override set: $${workOver}` : 'Cost ceiling override removed') : undefined;
      base = { ...work };
      baseOver = workOver;
      return true;
    },
    saveNote: () => savedNote, // the success notice of the override arms; the footer falls back to its own word
  };
  // The state the server applies (memberEnabled): the override wins over the squad's flag.
  const resolvedOff = (m) => work[m.id] === 'on' ? false : work[m.id] === 'off' ? true : !!m.disabled;
  const seg = (m) => {
    const g = h('div', 'seg ms-seg');
    g.setAttribute('role', 'radiogroup');
    g.setAttribute('aria-label', `${m.id} in this workspace`);
    for (const [val, label] of [['follow', 'Follow'], ['on', 'On'], ['off', 'Off']]) {
      const cur = val === 'follow' ? work[m.id] === undefined : work[m.id] === val;
      const b = h('button', `seg-b${cur ? ' on' : ''}`, label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(cur));
      b.onclick = () => {
        if (val === 'follow') delete work[m.id]; else work[m.id] = val;
        changed();
      };
      g.append(b);
    }
    return g;
  };
  const row = (m) => {
    const chg = work[m.id] !== base[m.id];
    const r = h('div', `ms-row${resolvedOff(m) ? ' off' : ''}${chg ? ' chg' : ''}`);
    r.append(h('div', 'ms-txt',
      h('div', 'ms-mtop', h('span', 'ms-id', m.id), ...(m.label ? [h('span', 'ms-lab', m.label)] : [])),
      // the descriptions end in a period; the disabled suffix reads better without "code., disabled"
      h('div', 'ms-sub', m.disabled ? `${String(m.description ?? '').trim().replace(/\.+$/, '')}, disabled in the squad` : (m.description ?? ''))), seg(m));
    return r;
  };
  // The "Override, USD" row: the number input of the workspace's own ceiling. Typing does not redraw the
  // body (a redraw would rebuild the input mid-typing); it only marks the row and reports the dirty state.
  const overRow = () => {
    const r = h('div', `ms-row${workOver !== baseOver ? ' chg' : ''}`);
    const inp = Object.assign(document.createElement('input'), { type: 'number', min: '0', step: 'any', className: 'se-w130', value: workOver != null ? String(workOver) : '' });
    inp.setAttribute('aria-label', 'Override, USD');
    inp.oninput = () => {
      const v = inp.value.trim();
      workOver = v === '' ? null : Number(v);
      r.classList.toggle('chg', overChanged());
      onDirty?.();
    };
    r.append(h('div', 'ms-txt',
      h('div', 'ms-mtop', h('span', 'ms-id', 'Override, USD')),
      h('div', 'ms-sub', 'Replaces the squad\'s ceiling until removed. Empty removes the override.')),
      h('div', 'se-f', inp));
    return r;
  };
  function draw() {
    const squad = squadOf(ws.id);
    const kids = [];
    if (!squad) kids.push(h('p', 'ms-none', 'This workspace has no squad.'));
    else {
      kids.push(h('div', 'ms-head', 'Cost ceiling', h('small', 'ms-count', `squad says ${squad.costCeilingUsd ? `$${squad.costCeilingUsd}` : 'off'}`)));
      kids.push(overRow());
      for (const [kind, label, list] of [['roles', 'Roles', arr(squad.roles)], ['logists', 'Logists', arr(squad.logists)]]) {
        if (!list.length && kind === 'logists') continue; // roles are never empty; no dead head without logists
        kids.push(h('div', 'ms-head', label, h('small', 'ms-count', `${list.length} ${list.length === 1 ? kind.slice(0, -1) : kind}`)));
        for (const m of list) kids.push(row(m));
      }
    }
    body.replaceChildren(...kids);
  }
  draw();
  return model;
}
