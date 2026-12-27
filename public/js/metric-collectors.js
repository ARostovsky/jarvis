import { busyClick, post, postJson } from './api.js';
import { chip, guardDlg, mdRow, openDlg, rowOf, secsField, sec, switchRow, tabsRow, valOf, warnBar } from './dlgkit.js';
import { codeView } from './codeview.js';
import { fmtNum, spark } from './panels/metrics-model.js';
import { WS, wsMetricCollectors, wsNames } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { fmtAgo, fmtFull, fmtMoment, fmtStamp } from './util/time.js';

// ---- metric collectors: the settings dialog (master-detail, global and workspace scope), mirrored on runners.js ----
let collList = [], collProps = [], collAt = 0;
let collDir = ''; // paths.sourcesDir of the server, for the empty state
let collFor = null; // workspace summary while the dialog shows its scope, else null (global)
let collSel = null; // selected collector name
let collTab = 'overview'; // detail tab: overview | manifests | show | code
let collHost = null; // the host of the open view: #collectorBody of the standalone dialog, or the Metric collectors tab of Workspace setup
let collInSetup = false; // the view is hosted by the Workspace setup dialog
let collDirty = null; // the Workspace setup footer redraw while the view is embedded there
let collSig = ''; // what the open view was built from: a poll rebuilds only when it changed
let drawnCollSel = null, drawnCollTab = null; // what the view showed at the last build: the pane scrolls carry over only while it still shows the same thing
const SCROLL_SEL = ['.md-list', '.md-detail', '.sm-list', '.code-pre']; // the view's own scrollers: a poll rebuild must not wipe them
let collLimits = { minPollS: 15, maxPollS: 3600, minTimeoutS: 5, maxTimeoutS: 300 }; // the server's collector limits, quoted by the field checks
const collEdits = new Map(); // collector name -> { enabled?, globalEnabled? (true | false | 'per-workspace'), showMode?: {metricId: mode}, config?: {description?, pollS?, timeoutS?, env?: {key: value}} }: the unsaved fields, a row with any edit counts once
let collCfgErr = null; // { name, msg } of the last failed config save, shown inline in the config block
const collInvalid = new Map(); // `${name}:${field}` -> the plain-word message of a field that fails its check; SAVE stays off until it is empty
const collDescEditing = new Set(); // collector names whose description textarea is open (the read-mostly Edit action)
const collSeen = new Map(); // hash -> Set of the file paths shown in the viewer; Approve stays off until every file was
let collWrap = true; // the Wrap toggle of the code viewer, default on (Q4); it survives the rebuilds of one dialog
const collCodeSel = new Map(); // hash -> the open file tab of the viewer, so a rebuild keeps the file the user opened
let apUpdate = null; // the live sync of the open review bar's Approve state, rerun when a file becomes seen
const collReason = new Map(); // proposal name -> the typed reject reason; it survives re-renders
const filesCache = new Map(); // `${name}:${hash}` -> GET /api/metric-collectors/files answer
const metricsCache = new Map(); // collector name -> { at, rows } of GET /api/metric-collectors/metrics
const metricsInFlight = new Set(); // a metrics fetch on its way, so two renders never start two
const histCache = new Map(); // `${ws}:${name}:${metric}` -> { at, pts } of GET /api/metric-collectors/hist
const histInFlight = new Set(); // a hist fetch on its way, so two renders never start two
let collLiveList = new Map(); // collector name -> the live block of the strip's workspace (the global-scope list carries none)
let collLiveAt = 0; // the last strip list fetch (the global scope only)
let collLiveBusy = false;

export const metricCollectorList = () => collList;
export const metricCollectorsAt = () => collAt;

// The saved "Enabled in this workspace" value: the workspace list, unset or empty = all approved.
const savedCollEnabled = (name) => { const l = wsMetricCollectors.get(collFor?.id ?? ''); return !l || l.includes(name); };
const editOf = (name) => collEdits.get(name) ?? {};
// Records unsaved manifest config fields of one collector. A value of `undefined` drops the key (the field is back
// at the manifest), an object value merges key by key (one input's `env` edit must not drop the other keys'), an
// empty config drops the collector's edit, so the row counts clean again.
function setCfgEdit(name, patch) {
  const cur = { ...(editOf(name).config ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== null && typeof v === 'object') {
      const merged = { ...(typeof cur[k] === 'object' && cur[k] !== null ? cur[k] : {}), ...v };
      for (const [kk, vv] of Object.entries(merged)) if (vv === undefined) delete merged[kk];
      if (Object.keys(merged).length) cur[k] = merged; else delete cur[k];
    } else if (v === undefined) delete cur[k];
    else cur[k] = v;
  }
  setEdit(name, 'config', Object.keys(cur).length ? cur : undefined);
}

// Records one unsaved field; `undefined` drops the key, and a collector with no key left is clean again.
function setEdit(name, k, v) {
  const e = { ...collEdits.get(name) };
  if (v === undefined) delete e[k]; else e[k] = v;
  if (Object.keys(e).length) collEdits.set(name, e); else collEdits.delete(name);
  refreshFoot();
  markRowChanged(name);
  markFieldDots(name);
}
// The amber tint of every edited field row (Q10): the rows carry data-field, so the chg class
// follows the edit map without a rebuild (a rebuild would take the focus of an open input).
function markFieldDots(name) {
  if (!collHost || collSel !== name) return; // the field rows exist only for the selected collector
  const e = editOf(name);
  collHost.querySelectorAll('.md-detail [data-field]').forEach((el) => {
    const f = el.dataset.field;
    const dirty = f.startsWith('env:')
      ? e.config?.env?.[f.slice(4)] !== undefined
      : f.startsWith('show:')
        ? e.showMode?.[f.slice(5)] !== undefined
        : f === 'enabled' || f === 'globalEnabled'
          ? e[f] !== undefined
          : e.config?.[f] !== undefined;
    el.classList.toggle('chg', dirty);
  });
}
// The changed fill and the Undo link of a row, without a rebuild (the rebuild would take the focus of an open input).
function markRowChanged(name) {
  const row = collHost?.querySelector(`.md-row[data-name="${CSS.escape(name)}"]`);
  if (!row) return;
  const changed = collEdits.has(name);
  row.classList.toggle('chg', changed);
  const side = row.querySelector(':scope > .md-side, :scope > .md-undo');
  if (changed && side?.classList.contains('md-side')) side.replaceWith(undoLink(name));
  if (!changed && side?.classList.contains('md-undo')) side.replaceWith(h('span', 'md-side'));
}
// One Undo reverts the whole collector at once (fix-regardless 12): the title must say so.
const UNDO_TITLE = 'Reverts every edit of this collector together: Enabled, Runs, the manifest fields and Show mode';
const undoLink = (name) => {
  const u = h('span', 'md-undo', 'Undo');
  u.setAttribute('role', 'button');
  u.tabIndex = 0;
  u.title = UNDO_TITLE;
  const undo = (ev) => { ev.stopPropagation(); collEdits.delete(name); for (const k of [...collInvalid.keys()]) if (k.startsWith(`${name}:`)) collInvalid.delete(k); buildCollectors(); refreshFoot(); };
  u.onclick = undo;
  u.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); undo(ev); } };
  return u;
};
const viewOpen = () => $('collectors').open || (collInSetup && $('wsSetup').open);
function refreshFoot() { if (collHost && $('collectors').open) guardDlg($('collectors'), collModel()); collDirty?.(); }

// ---- the dirty model of the footer guard ----
// The labels of every edited field, one per field: the footer's change count and the dirty bar name
// them (Q10), so "2 unsaved changes" are two fields, not two collectors.
function collNames() {
  const out = [];
  for (const [name, e] of collEdits) {
    if (e.enabled !== undefined) out.push('Enabled in this workspace');
    if (e.globalEnabled !== undefined) out.push('Runs');
    const rows = metricsCache.get(name)?.rows ?? [];
    for (const id of Object.keys(e.showMode ?? {})) out.push(`${rows.find((m) => m.id === id)?.label || id} (show mode)`);
    const c = e.config ?? {};
    if (c.label !== undefined) out.push('Label');
    if (c.description !== undefined) out.push('Description');
    if (c.pollS !== undefined) out.push('Poll every');
    if (c.timeoutS !== undefined) out.push('Timeout');
    for (const k of Object.keys(c.env ?? {})) out.push(k);
  }
  return out;
}
// The env keys with an unsaved value: the amber note next to Save says what the script will read (Q8-A).
const collEnvKeys = () => [...collEdits.values()].flatMap((e) => Object.keys(e.config?.env ?? {}));
function collModel() {
  return {
    count: () => collNames().length,
    valid: () => collInvalid.size === 0, // a field that fails its check keeps SAVE off (dlgkit)
    names: () => collNames(),
    envNote: () => {
      const keys = collEnvKeys();
      if (!keys.length) return '';
      const many = keys.length > 1;
      return `${keys.join(', ')} ${many ? 'are' : 'is'} changing: the script will read the ${many ? 'new values' : 'new value'}. The collector stays approved.`;
    },
    saveLine: () => ([...collEdits.values()].some((e) => e.config !== undefined)
      ? 'Saving rewrites manifest.json and keeps the collector approved. Code files are not touched.'
      : ''),
    empty: () => !collList.length && !collProps.length,
    discard: () => { collEdits.clear(); collCfgErr = null; collInvalid.clear(); buildCollectors(); },
    next: () => {
      const names = [...collEdits.keys()];
      if (!names.length || !collHost) return;
      const order = [...collHost.querySelectorAll('.md-row')].map((r) => r.dataset.name).filter((n) => names.includes(n));
      if (!order.length) return;
      collSel = order[(order.indexOf(collSel) + 1) % order.length];
      buildCollectors();
      collHost.querySelector(`.md-row[data-name="${CSS.escape(collSel)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    save: () => saveCollectors(),
  };
}
// SAVE: the Enabled values of the workspace (one PATCH of the list, [] keeps meaning "all approved") and one settings
// PATCH per collector with changed fields. Rows move between the sublists only after this succeeds.
async function saveCollectors() {
  const w = collFor;
  if (w && [...collEdits.values()].some((e) => 'enabled' in e)) {
    const base = collList.filter((p) => p.status === 'approved').map((p) => p.name);
    const on = base.filter((n) => editOf(n).enabled ?? savedCollEnabled(n));
    if (!on.length) { toast('Pick at least one metric collector'); return false; }
    const all = on.length === base.length;
    if (!(await post('/api/metric-collectors/enabled', { ws: w.id, metricCollectors: all ? [] : on }, 'PATCH'))) return false;
    if (all) wsMetricCollectors.delete(w.id); else wsMetricCollectors.set(w.id, on); // the server stores exactly this
  }
  for (const [name, e] of [...collEdits.entries()]) {
    if (!collList.some((x) => x.name === name)) continue;
    const body = {};
    if (e.showMode !== undefined) body.showMode = e.showMode;
    if (e.globalEnabled !== undefined) body.globalEnabled = e.globalEnabled;
    if (Object.keys(body).length && !(await post('/api/metric-collectors/settings', { name, ...body }, 'PATCH'))) return false;
    if (e.config !== undefined) {
      const r = await postJson('/api/metric-collectors/config', { name, ...e.config }, 'PATCH').catch((x) => x);
      if (r instanceof Error) { toast(`collector config failed: ${r.message}`); return false; }
      if (!r.ok) { // the server message (validation) shows inline, like the other dialogs
        collCfgErr = { name, msg: (await r.text()) || `failed (${r.status})` };
        buildCollectors();
        refreshFoot();
        return false;
      }
      collCfgErr = null;
    }
  }
  collEdits.clear();
  collInvalid.clear();
  metricsCache.clear();
  await loadMetricCollectors();
  buildCollectors();
  return true;
}

// ---- the list ----
// C9: in workspace scope the lower sublists hold disabled here, disabled everywhere and not approved rows.
// C10: in global scope the lower sublist holds exactly the rows whose globalEnabled is false.
// C13: in global scope the not approved rows (collectors and proposals) sit in their own group: they never
// run anywhere, so counting them under Running would lie about them.
// Q6: chips only for exceptions (an approved healthy row carries none); an enabled but failing collector
// sits in its own Failing group, never in Not running here (fix-regardless 5).
function collListRow(p, w) {
  let dis = '', failText = '', subTitle = '';
  const full = p.fail ? `Last poll failed: ${p.fail.error ?? ''}` : '';
  let failing = false;
  if (w) {
    if (p.status !== 'approved') failText = 'Approve it first, then it can be enabled';
    else if (p.globalEnabled === false) dis = 'Disabled everywhere'; // it wins over the workspace setting (C10)
    else if (!savedCollEnabled(p.name)) dis = 'Disabled here';
    else if (p.fail) { failText = full.split('\n')[0]; subTitle = full; failing = true; }
  } else if (p.globalEnabled === false) dis = 'Disabled everywhere';
  const chips = [];
  if (p.status !== 'approved') chips.push(chip(p.status));
  if (p.fail) chips.push(chip('failed'));
  const row = mdRow({
    key: p.name, name: p.label ?? p.name, chips, sub: p.description ?? '',
    subTitle: p.label ? `${p.name}\n${p.description ?? ''}` : (subTitle || (p.description ?? '')), // the label replaces the name: the raw name stays in the tooltip
    dis, failText, changed: collEdits.has(p.name), undoTitle: UNDO_TITLE,
    onUndo: () => { collEdits.delete(p.name); buildCollectors(); refreshFoot(); },
    selected: collSel === p.name, onSelect: () => { collSel = p.name; buildCollectors(); },
  });
  row.dataset.disp = p.label ?? p.name; // Q29: the groups sort by the display name, not the folder name
  if (dis || failText) row.dataset.down = '1';
  if (p.status !== 'approved') row.dataset.na = '1'; // C13: the global scope groups them apart from Running
  if (failing) row.dataset.fail = '1';
  return row;
}
// A proposal's row key carries its hash: an update of an installed collector sits next to the installed
// row instead of colliding with it (the name alone is the installed row's key).
const propKey = (e) => `${e.name}:${e.hash ?? ''}`;
// A proposal (a card above the chat): its own row, approved in the detail pane. An update of an already
// approved collector shows too, next to the installed row.
function collPropRow(e) {
  const row = mdRow({
    key: propKey(e), name: e.manifest?.label ?? e.name, chips: [chip('not-approved')], sub: e.manifest?.description ?? '',
    subTitle: e.manifest?.label ? `${e.name}\n${e.manifest.description ?? ''}` : (e.manifest?.description ?? ''),
    failText: 'Approve it first, then it can be enabled',
    selected: collSel === propKey(e), onSelect: () => { collSel = propKey(e); buildCollectors(); },
  });
  row.dataset.disp = e.manifest?.label ?? e.name; // Q29: the groups sort by the display name, not the folder name
  if (collFor) row.dataset.down = '1'; // a proposal is never approved, so it does not run here (C9)
  else row.dataset.na = '1'; // C13: in the global scope it groups apart from Running, like every not approved row
  return row;
}

// ---- the detail pane ----
// The fixed pane head: the collector name, its state chips and the live strip. It never scrolls:
// it is sticky over the pane's own scroll.
const collHead = (disp, raw, live, ...chips) => {
  const nm = h('span', 'coll-name', disp);
  if (raw && raw !== disp) nm.title = raw; // a label replaces the name: the raw name stays in the tooltip
  return h('div', 'coll-head', nm, ...chips, live);
};
// ---- the dependents guard: the pipelines whose pool_autoscale ticks on this collector ----
// The card head: a cyan counter chip next to the name (its tooltip and the line under the head list the
// pipeline names). Both exist only while at least one pipeline names the collector.
const depChip = (d) => {
  const c = h('span', 'chip dep', `${d.count} pipeline${d.count === 1 ? '' : 's'}`);
  c.title = d.names.join(', ');
  return c;
};
const depLine = (d) => h('div', 'coll-deps', `pipelines: ${d.names.join(', ')}`);
// The amber block above the Approve/Reject buttons of the review pane, the proposal pane and the ask card.
// No "running": the join counts catalog specs, which may never have started.
const depWarn = (d) => warnBar(`Changing this collector affects ${d.count} pipeline${d.count === 1 ? '' : 's'}: ${d.names.join(', ')}`);
// ---- the live strip of the fixed head: verdict chip, last poll age, headline value, sparkline ----
// The four looks: healthy (green), stale (amber, "stale"), failed (red, the error in the tooltip),
// never polled (grey). The strip reads the live block of its workspace: the dialog's own in the
// workspace scope, else the first workspace that runs the collector; the global-scope list carries
// no live blocks, so the strip fetches that workspace's list itself.
const VERDICT = { ok: ['ok', 'healthy'], stale: ['warn', 'stale'], failed: ['crit', 'failed'] };
const wsRuns = (id, name) => { const l = wsMetricCollectors.get(id); return !l || l.includes(name); };
const stripWs = (p) => collFor?.id ?? (p.globalEnabled === false ? null : [...wsNames.keys()].find((id) => wsRuns(id, p.name)) ?? null);
// The headline value and the sparkline's metric: the metric the collector marked headline, else the first shown
// numeric one. The mark only wins while its value is a number and the row is shown: a text or hidden headline
// metric falls back to the plain rule, and a custom panel order never decides it.
const shownMetric = (m) => m.showMode === 'always' || (m.showMode !== 'off' && m.default !== false && m.collectorDefault !== 'off');
const numericShown = (m) => typeof m.value === 'number' && shownMetric(m);
const headline = (p) => { const rows = metricsCache.get(p.name)?.rows ?? []; return rows.find((m) => m.headline && numericShown(m)) ?? rows.find(numericShown) ?? null; };
const stripNever = () => h('div', 'coll-live', h('span', 'coll-verdict chip n', 'never polled'));
// ---- the Sync now of the head (Q32 B): one forced poll out of schedule ----
const collPolling = new Set(); // collector names whose forced poll is in flight; the strip shows its polling slot
// The quiet 24px glyph button at the end of the strip: a framed ↻, static when idle, spinning while the
// forced poll runs (busyClick swaps in the same glyph); the word lives in the label and title only.
function syncBtn(p) {
  const b = h('button', 'coll-sync', '↻');
  b.type = 'button';
  b.setAttribute('aria-label', 'Sync now');
  b.title = 'Sync now: poll this collector at once, out of schedule';
  b.onclick = () => busyClick(b, () => syncNow(p.name));
  if (collPolling.has(p.name)) { // a rebuild mid-poll renders the pending state itself
    b.disabled = true;
    b.classList.add('busy');
    b.replaceChildren(h('span', 'spinning', '↻'));
  }
  return b;
}
// One click: the strip shows the polling slot at once, the POST waits for the poll (a collector that is
// already busy is awaited, never polled twice), then the list, the metrics and the history read fresh.
async function syncNow(name) {
  if (collPolling.has(name)) return;
  collPolling.add(name);
  buildCollectors();
  try { await post('/api/metric-collectors/poll', { name }); } finally { collPolling.delete(name); }
  metricsCache.delete(name); // the values may have changed: read them fresh, with the new last poll
  for (const k of [...histCache.keys()]) if (k.split(':')[1] === name) histCache.delete(k);
  collLiveAt = 0; // the global-scope strip refetches its live list too
  await loadMetricCollectors();
  fetchMetrics(name).then(() => renderMetricCollectors());
  buildCollectors();
}
function collStrip(p) {
  const box = h('div', 'coll-live');
  const wsId = stripWs(p);
  if (!collFor && wsId && Date.now() - collLiveAt > 14_000) fetchStripLive(wsId);
  const live = collFor ? p.live : collLiveList.get(p.name);
  if (!live || !wsId) { box.append(h('span', 'coll-verdict chip n', 'never polled')); return box; }
  const [cls, label] = VERDICT[live.state] ?? ['n', 'never polled'];
  const v = h('span', `coll-verdict chip ${cls}`, label);
  if (live.err) v.title = live.err;
  box.append(v);
  if (collPolling.has(p.name)) box.append(h('span', 'coll-lastpoll', 'polling...')); // the mid-poll slot (Q32)
  else if (typeof live.at === 'number') {
    const lp = h('span', 'coll-lastpoll', fmtAgo(live.at));
    lp.dataset.at = String(live.at);
    lp.title = fmtFull(live.at);
    box.append(lp);
  }
  if (!metricsCache.has(p.name)) fetchMetrics(p.name).then(() => renderMetricCollectors());
  const m = headline(p);
  if (m) {
    box.append(h('span', 'coll-value', `${fmtNum(m.value)}${m.unit ? ` ${m.unit}` : ''}`));
    const key = `${wsId}:${p.name}:${m.id}`;
    const c = histCache.get(key);
    if (!c || Date.now() - c.at > 14_000) fetchHist(wsId, p.name, m.id);
    if (c?.pts.length > 1) box.append(sparkEl(c.pts));
  }
  if (p.status === 'approved') box.append(syncBtn(p)); // a proposal or a changed folder has nothing to sync
  return box;
}
// The live blocks of the strip's workspace, for the global scope (the global list carries none).
async function fetchStripLive(ws) {
  if (collLiveBusy) return;
  collLiveBusy = true;
  try {
    const r = await fetch(`/api/metric-collectors?ws=${encodeURIComponent(ws)}`);
    if (r.ok) {
      const j = await r.json();
      collLiveList = new Map((Array.isArray(j?.metricCollectors) ? j.metricCollectors : []).filter((x) => x?.name).map((x) => [x.name, x.live ?? null]));
    }
  } catch { /* offline: the strip keeps what it had */ }
  collLiveBusy = false;
  collLiveAt = Date.now();
  renderMetricCollectors();
}
async function fetchHist(ws, name, id) {
  const key = `${ws}:${name}:${id}`;
  if (histInFlight.has(key)) return;
  histInFlight.add(key);
  let pts = [];
  try {
    const r = await fetch(`/api/metric-collectors/hist?ws=${encodeURIComponent(ws)}&name=${encodeURIComponent(name)}&id=${encodeURIComponent(id)}`);
    if (r.ok) pts = await r.json();
    if (!Array.isArray(pts)) pts = [];
  } catch { /* offline: no sparkline */ }
  histInFlight.delete(key);
  // A single-sample collector retries every 5 s: an unchanged answer keeps the old arrival time, so the
  // retry never changes the build signature and the pane is not rebuilt around the user's scroll.
  const prev = histCache.get(key);
  const same = prev && JSON.stringify(prev.pts) === JSON.stringify(pts);
  histCache.set(key, { at: same ? prev.at : Date.now(), pts });
  if (!same) renderMetricCollectors();
  // a fresh collector has one point: two make the sparkline, so retry on its own (no rebuild waits for it)
  if (pts.length < 2) setTimeout(() => { if (viewOpen()) fetchHist(ws, name, id); }, 5_000);
}
// The small sparkline of the strip: the panel's line-and-area shape without its tooltip.
const SVGNS = 'http://www.w3.org/2000/svg';
const sv = (t, a = {}) => { const e = document.createElementNS(SVGNS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); return e; };
let sparkGid = 0;
function sparkEl(pts) {
  const d = spark(pts);
  if (!d) return null;
  const id = `collspark${sparkGid++}`, g = sv('linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 });
  g.append(sv('stop', { offset: 0, 'stop-color': 'currentColor', 'stop-opacity': 0.32 }), sv('stop', { offset: 1, 'stop-color': 'currentColor', 'stop-opacity': 0 }));
  const defs = sv('defs');
  defs.append(g);
  const svg = sv('svg', { viewBox: '0 0 100 26', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  svg.append(defs, sv('path', { d: d.area, fill: `url(#${id})` }), sv('path', { d: d.line, class: 'ln' }));
  return h('span', 'coll-spark', svg);
}
// The strip refreshes while the view is open: the list every 15 s (the tabs poll stays at 30 s), the ages on their own.
setInterval(() => {
  if (!viewOpen()) return;
  document.querySelectorAll('.coll-live .coll-lastpoll[data-at]').forEach((e) => { e.textContent = fmtAgo(Number(e.dataset.at)); });
  if (Date.now() - collAt >= 14_000) loadMetricCollectors();
  const sel = collList.find((p) => p.name === collSel);
  if (sel) {
    // the strip never freezes while the view sits idle: the selected collector's metrics refetch when stale
    // (the 15 s check inside fetchMetrics), and the global-scope live list refetches on its own cadence.
    if (!collFor) { const wsId = stripWs(sel); if (wsId && Date.now() - collLiveAt > 14_000) fetchStripLive(wsId); }
    fetchMetrics(collSel).then(() => renderMetricCollectors());
  }
}, 15_000);
// One titled section of the Settings tab: the shared Connections pattern (the connstyle restyle),
// the muted caption says where the section's fields live.
const ZNOTE = { scope: 'machine settings, not in manifest.json', run: 'Saved into manifest.json; poll runs, timeout kills.', about: 'saved into manifest.json', build: 'Send posts the prompt to the arbiter chat. The agent writes the files; the collector lands not-approved, and Approve waits until you open them.' };
const zone = (id, title, ...kids) => sec(title, ZNOTE[id], false, ...kids);
// The opened-files rule (Q4, kept): Approve unlocks once every file was on screen. The reason sits
// next to the button ("Both files opened (1 of 2)"), and turns into the plain goal once it unlocks.
const seenOf = (hash) => {
  let s = collSeen.get(hash);
  if (!s) { s = new Set(); collSeen.set(hash, s); }
  return s;
};
const apGoal = (n) => (n === 1 ? 'File opened' : n === 2 ? 'Both files opened' : 'All files opened');
const approveBtn = (name, hash) => {
  const ap = h('button', 'btn pri', 'Approve');
  ap.type = 'button';
  const why = h('span', 'rd-apwhy');
  const sync = () => {
    const files = filesCache.get(`${name}:${hash}`);
    const seen = files ? files.filter((f) => seenOf(hash).has(f.path)).length : 0;
    const ready = Array.isArray(files) && files.length > 0;
    const done = ready && seen >= files.length;
    ap.disabled = !done;
    why.textContent = done ? apGoal(files.length) : ready ? `${apGoal(files.length)} (${seen} of ${files.length})` : 'Loading files…';
    why.classList.toggle('block', !done);
  };
  ap.onclick = () => busyClick(ap, () => approveCollector(name, hash));
  sync();
  apUpdate = sync;
  return h('span', 'rd-ap', ap, why);
};
function collDetail(w) {
  const d = h('div', 'md-detail');
  if (draftOpen && collSel === DRAFT) return builderPane(); // the pinned draft row shows the prompt builder
  const p = collList.find((x) => x.name === collSel);
  const e = p ? collProps.find((x) => x.name === collSel && x.hash !== p.hash) : collProps.find((x) => propKey(x) === collSel);
  if (e) {
    d.append(collHead(e.manifest?.label ?? e.name, e.name, stripNever(), ...(e.dependents ? [depChip(e.dependents)] : []), chip('not-approved')), ...(e.dependents ? [depLine(e.dependents)] : []), ...proposalDetail(e));
    return d;
  }
  if (!p) return d;
  d.append(collHead(p.label ?? p.name, p.name, collStrip(p), ...(p.dependents ? [depChip(p.dependents)] : []), chip(p.status), ...(p.fail ? [chip('failed')] : [])));
  if (p.dependents) d.append(depLine(p.dependents)); // the muted line under the head: the pipeline names at rest
  if (p.status === 'not-approved' || p.status === 'changed') { d.append(...reviewDetail(p)); return d; } // the code-first review flip: no tab row (Q1)
  d.append(tabsRow([
    { id: 'overview', label: 'Settings' }, { id: 'manifests', label: 'Manifests' },
    { id: 'show', label: 'Show Mode' }, { id: 'code', label: 'Code' },
  ], collTab, (id) => { collTab = id; buildCollectors(); }));
  d.append(collTabBody(p, w));
  return d;
}
function collTabBody(p, w) {
  if (collTab === 'show') return h('div', 'coll-body', showModeTab(p));
  if (collTab === 'manifests') return manifestsTab(p);
  if (collTab === 'code') return codeTab(p);
  return h('div', 'coll-body', overviewTab(p, w));
}
// The Settings tab (named "Overview" before the Q53-Q56 alignment): the three sections of Q7, each
// mirroring where its fields live, on the Connections section pattern.
function overviewTab(p, w) {
  // the scope rows are kids of the section's body column, like every other zone: appended to the
  // section element itself they landed as a squeezed second flex column next to the 200 px header
  // (a stray indent) and kept their own rule on top of the section's (a doubled strip)
  const scopeKids = [];
  if (p.fail) {
    const at = typeof p.fail.at === 'number' ? p.fail.at : null;
    const box = h('div', 'fail-box', h('div', 'fail-at', at != null ? `Failed ${fmtMoment(at)}` : 'Failed'), h('div', 'fail-err', p.fail.error ?? ''));
    if (at != null) box.title = fmtFull(at);
    scopeKids.push(box);
  }
  if (w) {
    // the per-workspace switch, held while Runs is Everywhere or Nowhere (Q3): the stored value stays visible
    const rv = runsValOf(p);
    const on = editOf(p.name).enabled ?? savedCollEnabled(p.name);
    const held = rv !== 'per-workspace';
    const hint = held
      ? rv === false ? 'Runs Nowhere: no workspace runs it, whatever this switch says. Change Runs in Metric collectors (Settings menu) to use this setting.'
        : 'Runs Everywhere: every workspace runs it, whatever this switch says. Change Runs in Metric collectors (Settings menu) to use this setting.'
      : on ? `Runs in ${w.name} only. Other workspaces keep their own setting.`
        : `Off: does not run in ${w.name}. Other workspaces keep their own setting.`;
    const sw = switchRow({
      on, disabled: held, label: 'Enabled in this workspace',
      hintOn: `Runs in ${w.name} only. Other workspaces keep their own setting.`,
      hintOff: `Off: does not run in ${w.name}. Other workspaces keep their own setting.`,
      hintDisabled: hint,
      onChange: (next) => setEdit(p.name, 'enabled', next === savedCollEnabled(p.name) ? undefined : next),
    });
    sw.dataset.field = 'enabled';
    scopeKids.push(sw);
  } else scopeKids.push(runsControl(p));
  const scope = zone('scope', 'Status and scope', ...scopeKids);
  if (!metricsCache.has(p.name)) fetchMetrics(p.name).then(() => renderMetricCollectors());
  return h('div', 'rd-tab', scope, zone('run', 'Run settings', labelBlock(p), ...configRows(p)), aboutZone(p));
}

// ---- Runs: the tri-state segmented control of the global scope (Q3), stored as globalEnabled ----
// The settings PATCH value of the Runs choice: true = Everywhere, false = Nowhere, 'per-workspace' = no override.
const runsStored = (p) => (p.runs === 'everywhere' ? true : p.runs === 'nowhere' ? false : 'per-workspace');
const runsValOf = (p) => editOf(p.name).globalEnabled ?? runsStored(p);
const RUNS = [['everywhere', 'Everywhere'], ['perws', 'Per workspace'], ['nowhere', 'Nowhere']];
const RUNS_HINT = {
  everywhere: 'Everywhere: runs in every workspace, whatever their own Enabled setting says. The workspace settings are kept and take effect again when Runs changes.',
  perws: 'Per workspace: each workspace decides with its own Enabled setting.',
  nowhere: 'Nowhere: no workspace runs it. The workspace settings are kept and take effect again when Runs changes.',
};
function runsControl(p) {
  const cur = runsValOf(p) === true ? 'everywhere' : runsValOf(p) === false ? 'nowhere' : 'perws';
  const g = h('div', 'seg runs-seg');
  g.setAttribute('role', 'radiogroup');
  g.setAttribute('aria-label', 'Runs');
  for (const [val, label] of RUNS) {
    const b = h('button', `seg-b runs-b${cur === val ? ' on' : ''}`, label);
    b.type = 'button';
    b.dataset.val = val;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cur === val));
    b.onclick = () => {
      if (cur === val) return;
      const v = val === 'everywhere' ? true : val === 'nowhere' ? false : 'per-workspace';
      setEdit(p.name, 'globalEnabled', v === runsStored(p) ? undefined : v); // back at the stored choice: clean again
      buildCollectors();
    };
    g.append(b);
  }
  const row = h('div', 'runs-ctl', h('span', 'runs-l', 'Runs:'), g, h('div', 'runs-hint', RUNS_HINT[cur]));
  row.dataset.field = 'globalEnabled';
  return row;
}

// ---- the manifest config rows of the Run settings section: the real manifest.json fields as plain
// form rows, saved by the dialog's SAVE ----
// Editable: pollS, timeoutS and the value of each env.set key the manifest already has (no new keys);
// the description lives in the About section as read-mostly text with an Edit action.
// One seconds field per row with its preset chips (the shared secsField of dlgkit); an invalid field
// shows its plain-word rule in the row's second line and keeps SAVE off through collInvalid.
function numField(p, field, label, shown) {
  const [lo, hi] = field === 'pollS' ? [collLimits.minPollS, collLimits.maxPollS] : [collLimits.minTimeoutS, collLimits.maxTimeoutS];
  const key = `${p.name}:${field}`;
  const box = secsField({
    label, lo, hi, minAttr: lo, // the field cannot step below the validated floor
    presets: field === 'pollS' ? [15, 30, 60, 120] : [30, 60, 120, 300],
    value: editOf(p.name).config?.[field] ?? shown,
    onChange: (v) => setCfgEdit(p.name, { [field]: v === String(shown) ? undefined : Number(v) }),
    onCheck: (err) => {
      if (err) collInvalid.set(key, err); else collInvalid.delete(key);
      refreshFoot(); // an invalid field keeps SAVE off, a fixed one brings it back
    },
  });
  box.dataset.field = field;
  return box;
}
function configRows(p) {
  const rows = [];
  if (collCfgErr?.name === p.name) rows.push(h('div', 'cfg-err', collCfgErr.msg));
  rows.push(
    numField(p, 'pollS', 'Poll every', p.pollS ?? 60),
    numField(p, 'timeoutS', 'Timeout', p.timeoutS ?? 20));
  for (const [key, val] of Object.entries(p.envSet ?? {})) {
    // The shared secret/token field of the Connections API key row: password type, no reveal or copy
    // buttons, and the dim "stored, leave empty to keep" placeholder IS the hint while a value is
    // stored and the field is empty (an empty field keeps the stored value).
    const stored = val != null && String(val) !== '';
    const inp = Object.assign(document.createElement('input'), { type: 'password', value: editOf(p.name).config?.env?.[key] ?? '', className: 'inp-text secret' }); // the pending edit redraws after the poll rebuild, not an empty box
    inp.autocomplete = 'new-password';
    inp.setAttribute('aria-label', `env ${key}`);
    inp.placeholder = stored ? 'stored, leave empty to keep' : '';
    inp.oninput = () => { setCfgEdit(p.name, { env: { [key]: inp.value === '' || inp.value === val ? undefined : inp.value } }); };
    const row = rowOf(key, inp);
    row.dataset.field = `env:${key}`;
    rows.push(row);
  }
  return rows;
}

// ---- the About section: the description, the command, the needs and the approval rows ----
// The description as wrapped read-mostly text with an Edit action; the Edit opens an auto-sized
// textarea (it grows with its text), Done returns to the text. The value shown is the saved one or the
// unsaved edit, so a changed description reads even before the save. The row keeps the same padding and
// one equal height as the Command and other About rows (the connstyle restyle).
function descBlock(p) {
  const cur = editOf(p.name).config?.description ?? p.description ?? '';
  if (collDescEditing.has(p.name)) {
    const ta = Object.assign(document.createElement('textarea'), { rows: 1, value: cur });
    ta.setAttribute('aria-label', 'Description');
    const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
    ta.oninput = () => { setCfgEdit(p.name, { description: ta.value === (p.description ?? '') ? undefined : ta.value }); fit(); };
    const done = h('button', 'btn sm', 'Done');
    done.type = 'button';
    done.onclick = () => { collDescEditing.delete(p.name); buildCollectors(); };
    const row = rowOf('Description', h('div', 'coll-desc-edit', ta, done));
    row.dataset.field = 'description';
    requestAnimationFrame(fit); // once it is in the layout
    return row;
  }
  const txt = h('p', `coll-desc${cur ? '' : ' empty'}`, cur || 'No description yet.');
  txt.title = 'Shown on the card and to the arbiter';
  const ed = h('button', 'btn sm quiet', 'Edit');
  ed.type = 'button';
  ed.onclick = () => { collDescEditing.add(p.name); buildCollectors(); };
  const row = rowOf('Description', txt, ed);
  row.dataset.field = 'description';
  return row;
}
// The display label, a manifest field of the Run settings section: an optional user-facing name; empty
// or absent, the UI shows the name itself. Saved through the same config PATCH as the other manifest
// fields, so the approval is re-pinned and stays.
function labelBlock(p) {
  const inp = Object.assign(document.createElement('input'), { type: 'text', value: editOf(p.name).config?.label ?? p.label ?? '', maxLength: 80, className: 'inp-text' });
  inp.setAttribute('aria-label', 'Label');
  inp.oninput = () => setCfgEdit(p.name, { label: inp.value === (p.label ?? '') ? undefined : inp.value });
  const row = rowOf('Label', inp);
  row.dataset.field = 'label';
  return row;
}
function aboutZone(p) {
  const rows = [descBlock(p)];
  const cmd = [...(p.command ?? []), ...(p.args ?? [])].join(' ') || '-';
  const kvRow = rowOf('Command', h('code', 'coll-kv-v', cmd));
  if (cmd !== '-') kvRow.title = cmd;
  rows.push(kvRow);
  const kids = [...rows];
  // Q31 B: one plain connstyle row per need; the label sits on the first, every following one continues
  // under an empty label column, the same trick the two-column forms use for multi-line values.
  p.needs?.forEach((n, i) => kids.push(rowOf(i ? '' : 'Needs', h('span', 'coll-kv-v', n))));
  // the approval audit as standard rows: the manifest hash in its own Commit row, the exact stamp in
  // the Approved row, no relative "N days ago" wording
  const at = p.approvedAt ? Date.parse(p.approvedAt) : null;
  const hash = p.approvedHash ?? p.hash;
  kids.push(valOf('Commit', hash ? hash.slice(0, 8) : '-', hash ? `${hash} (${p.status})` : undefined));
  kids.push(valOf('Approved', at != null ? fmtStamp(at) : 'never approved', at != null ? fmtFull(at) : undefined));
  return zone('about', 'About', ...kids);
}

// ---- the Code and Manifests tabs and the review code: one fill-height host, the code is the only scroller ----
const selKey = (p) => `${p.name}:${p.hash ?? ''}`;
// The server serves manifest.json as stored (often one line); the Manifests view shows the formatted JSON.
const fmtJson = (f) => {
  if (f.binary || typeof f.text !== 'string') return f;
  try { return { ...f, text: JSON.stringify(JSON.parse(f.text), null, 2) }; } catch { return f; }
};
function filesHost(p, { warn = '', pick = null, omit = null, empty = 'No files.', dim = false, fmt = false } = {}) {
  const body = h('div', 'coll-body code-host');
  const files = filesCache.get(selKey(p));
  if (!files) { body.append(h('div', 'code code-empty', 'Loading files…')); loadFiles(p.name, p.hash); return body; }
  const base = f => f.path?.split('/').pop();
  const list = pick ? files.filter((f) => base(f) === pick) : omit ? files.filter((f) => base(f) !== omit) : files;
  // the viewer chrome of Q4: the Wrap toggle (default on), the green viewed dots of the opened files,
  // and the open tab kept across the rebuilds; a file turning seen refreshes the Approve state in place.
  body.append(list.length ? codeView(fmt ? list.map(fmtJson) : list, {
    warn, dim, wrap: collWrap, onWrap: (v) => { collWrap = v; },
    seen: seenOf(p.hash), onSeen: () => apUpdate?.(),
    sel: collCodeSel.get(p.hash) ?? null, onSel: (path) => collCodeSel.set(p.hash, path),
  }) : h('div', 'code code-empty', empty));
  return body;
}
// The Code tab: the viewer with the file switcher inside the Code view (Q1).
const codeTab = (p) => filesHost(p, { omit: 'manifest.json', empty: 'No code files.' }); // the manifest has its own tab
// The Manifests tab: the read-only formatted manifest.json, its keys dimmed, in the viewer chrome of Code (Q1).
const manifestsTab = (p) => filesHost(p, { pick: 'manifest.json', empty: 'No manifest.json.', dim: true, fmt: true });
// The compact facts line of the review pane (Q1): poll, timeout and the command on one muted line.
const factsLine = (c) => {
  const cmd = [...(Array.isArray(c.command) ? c.command : []), ...(Array.isArray(c.args) ? c.args : [])].join(' ');
  const items = [`Poll every ${c.pollS ?? 60} s`, `Timeout ${c.timeoutS ?? 20} s`, ...(cmd ? [cmd] : [])];
  const el = h('div', 'coll-facts', items.join(' · '));
  if (cmd) el.title = cmd;
  return el;
};
// The code-first review of a not-approved or externally changed collector (Q1): description, the facts line,
// the full-height code and the action bar with Approve under it. No tab row.
function reviewDetail(p) {
  return [
    ...(p.description ? [h('p', 'rd-desc', p.description)] : []),
    factsLine(p),
    filesHost(p, { warn: 'Read both files before you approve' }),
    ...(p.dependents ? [depWarn(p.dependents)] : []),
    h('div', 'rd-acts', approveBtn(p.name, p.hash)),
  ];
}

// ---- the Show mode tab (Q2, the override model): one row per metric, the name with its live value, a
// one-line expandable explanation and one effective-state control: the eye button plus its label. Only
// user-overridden rows carry the amber mark; Reset all returns every override to the manifest default. ----
let smQuery = ''; // the search text of the open list, kept across the rebuilds while the dialog is open
const smExpanded = new Set(); // `${collector}/${metric}`: the explanations opened to their full text
const smCollapsed = new Set(); // `${collector}/${group}`: the group headers folded
// The override a row sits on right now, its unsaved edit included: 'always' | 'off', null while it follows the default.
const smOvrOf = (p, m) => {
  const mode = editOf(p.name).showMode?.[m.id] ?? m.showMode ?? 'default';
  return mode === 'always' || mode === 'off' ? mode : null;
};
// The label always states the effective state (Q2), so the old Default ambiguity is settled by the label itself.
const smLabel = (p, m) => {
  const ovr = smOvrOf(p, m);
  return ovr === 'always' ? 'Shown' : ovr === 'off' ? 'Hidden' : m.collectorDefault === 'off' ? 'Default: hidden' : 'Default: shown';
};
// One eye click: a quiet row gets the override opposite to its default, an overridden row returns to the
// default. The edit rides the dialog's SAVE like every other field; back at the stored value is clean again.
function smToggle(p, m) {
  const cur = smOvrOf(p, m);
  const next = cur === null ? (m.collectorDefault === 'off' ? 'always' : 'off') : 'default';
  const e = { ...(editOf(p.name).showMode ?? {}) };
  if (next === (m.showMode ?? 'default')) delete e[m.id]; else e[m.id] = next;
  setEdit(p.name, 'showMode', Object.keys(e).length ? e : undefined);
  buildCollectors();
}
// Reset all: every override, saved or unsaved, returns to the manifest default. Rows whose override was only
// unsaved are clean again; a saved override gets a pending 'default' edit that SAVE clears on the server.
function smResetAll(p, rows) {
  const e = { ...(editOf(p.name).showMode ?? {}) };
  for (const m of rows) {
    if (smOvrOf(p, m) === null) { delete e[m.id]; continue; }
    if ((m.showMode ?? 'default') === 'default') delete e[m.id]; else e[m.id] = 'default';
  }
  setEdit(p.name, 'showMode', Object.keys(e).length ? e : undefined);
  buildCollectors();
}
// The search filters the rows by metric name; a match also unfolds a folded group. Group headers hide while
// none of their rows matches, and the list notes when nothing matches at all.
function smFilter(list) {
  const q = smQuery.trim().toLowerCase();
  let vis = 0;
  const hitGrp = new Set();
  for (const r of list.querySelectorAll('.sm-row')) {
    const hit = !q || (r.dataset.q ?? '').includes(q);
    r.hidden = !(hit && (q !== '' || r.dataset.collapsed !== '1'));
    if (hit) { vis++; if (r.dataset.grp) hitGrp.add(r.dataset.grp); }
  }
  for (const g of list.querySelectorAll('.sm-grp')) g.hidden = q !== '' && !hitGrp.has(g.dataset.grp ?? '');
  list.querySelector('.sm-none').hidden = vis > 0;
}
// The eye of one row: open while the metric is effectively shown, crossed while hidden (it inherits the color).
function eyeSvg(shown) {
  const svg = sv('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  svg.append(sv('path', { d: 'M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4S1.5 8 1.5 8z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' }));
  svg.append(sv('circle', { cx: 8, cy: 8, r: 2, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' }));
  if (!shown) svg.append(sv('path', { d: 'M3 13 13 3', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' }));
  return svg;
}
function showModeTab(p) {
  const t = h('div', 'sm-tab');
  const c = metricsCache.get(p.name);
  if (!c) { t.append(h('p', 'rd-empty', 'Loading…')); fetchMetrics(p.name).then(() => renderMetricCollectors()); return t; }
  const rows = c.rows;
  if (!rows.length) { t.append(h('p', 'rd-empty', 'This collector has not reported metrics yet.')); return t; }
  // the head of the list, fixed over the list's own scroll: the collector name and the search (Q2)
  const search = Object.assign(document.createElement('input'), { type: 'search', value: smQuery });
  search.className = 'sm-search';
  search.setAttribute('aria-label', 'Search metrics');
  search.placeholder = 'Search metrics';
  const list = h('div', 'sm-list');
  search.oninput = () => { smQuery = search.value; smFilter(list); };
  const hasGroups = rows.some((m) => m.group);
  const counts = new Map();
  for (const m of rows) counts.set(m.group ?? '', (counts.get(m.group ?? '') ?? 0) + 1);
  let prev = '\u0000'; // never a group name: the first row of a group always emits its header
  for (const m of rows) {
    const g = m.group ?? '';
    if (hasGroups && g && g !== prev) list.append(smGrp(p, g, counts.get(g) ?? 0));
    prev = g;
    list.append(smRow(p, m));
  }
  const none = h('p', 'sm-none', 'No metrics match.');
  none.hidden = true;
  list.append(none);
  t.append(h('div', 'sm-head', h('span', 'sm-cname', p.label ?? p.name), search));
  // the summary line of the overrides, with the one-step way back to the manifest defaults
  const n = rows.filter((m) => smOvrOf(p, m) !== null).length;
  if (n) {
    const rst = h('button', 'btn sm quiet sm-reset', 'Reset all');
    rst.type = 'button';
    rst.onclick = () => smResetAll(p, rows);
    t.append(h('div', 'sm-bar', h('span', 'sm-sum', `${n} override${n === 1 ? '' : 's'}`), rst));
  }
  t.append(list);
  smFilter(list);
  return t;
}
// One group header of the list: it folds and unfolds its rows (Q2).
function smGrp(p, g, n) {
  const folded = smCollapsed.has(`${p.name}/${g}`);
  const b = h('button', 'sm-grp', h('span', 'sm-grp-a', ''), h('span', 'sm-grp-t', g), h('span', 'sm-grp-n', `(${n})`));
  b.type = 'button';
  b.dataset.grp = g;
  b.setAttribute('aria-expanded', String(!folded));
  b.onclick = () => {
    const k = `${p.name}/${g}`;
    if (smCollapsed.has(k)) smCollapsed.delete(k); else smCollapsed.add(k);
    buildCollectors();
  };
  return b;
}
function smRow(p, m) {
  const name = m.label || m.id;
  const ovr = smOvrOf(p, m);
  const eff = ovr === 'always' || (ovr === null && m.collectorDefault !== 'off');
  const row = h('div', `sm-row${ovr ? ' ovr' : ''}`);
  row.dataset.metric = m.id; // the dirty dot of an edited row follows it without a rebuild
  row.dataset.field = `show:${m.id}`;
  row.dataset.grp = m.group ?? '';
  row.dataset.q = `${name} ${m.id}`.toLowerCase(); // what the search matches: the label and the id
  if (m.group) row.dataset.collapsed = smCollapsed.has(`${p.name}/${m.group}`) ? '1' : '';
  const nm = h('div', 'sm-name', name);
  if (typeof m.value === 'number') nm.append(h('span', 'sm-val', `${fmtNum(m.value)}${m.unit ? ` ${m.unit}` : ''}`));
  const txt = h('div', 'sm-txt', nm);
  if (m.description) {
    const open = smExpanded.has(`${p.name}/${m.id}`);
    const d = h('div', `sm-desc${open ? ' open' : ''}`, m.description);
    d.title = open ? 'Fold the explanation' : 'Show the full explanation';
    d.onclick = () => {
      const k = `${p.name}/${m.id}`;
      const open = !smExpanded.has(k);
      if (open) smExpanded.add(k); else smExpanded.delete(k);
      d.classList.toggle('open', open);
      d.title = open ? 'Fold the explanation' : 'Show the full explanation';
    };
    txt.append(d);
  }
  const eye = h('button', 'sm-eye');
  eye.type = 'button';
  eye.setAttribute('aria-pressed', String(ovr !== null));
  eye.setAttribute('aria-label', `Show mode of ${name}`);
  eye.title = ovr === null ? (eff ? 'Hide: override the default' : 'Show: override the default') : 'Back to the manifest default';
  eye.append(eyeSvg(eff));
  eye.onclick = () => smToggle(p, m);
  row.append(txt, h('div', 'sm-ctl', eye, h('span', 'sm-state', smLabel(p, m))));
  return row;
}
// The metrics of one collector: id, label, the collector's own default and the stored show mode. Cached briefly, so the
// facts row and the Show mode tab share one fetch; cleared after a save, when the server state changed.
async function fetchMetrics(name) {
  const c = metricsCache.get(name);
  if (c && Date.now() - c.at < 15_000) return c; // as fresh as the strip's own 15 s cadence
  if (metricsInFlight.has(name)) return c ?? { at: 0, rows: [] }; // one fetch per collector: two renders must not start two
  metricsInFlight.add(name);
  let rows = [];
  try {
    const r = await fetch(`/api/metric-collectors/metrics?name=${encodeURIComponent(name)}`);
    if (r.ok) rows = await r.json();
    if (!Array.isArray(rows)) rows = [];
  } catch { /* offline: the empty list */ }
  metricsInFlight.delete(name);
  return (metricsCache.set(name, { at: Date.now(), rows }), metricsCache.get(name));
}

// ---- a proposal: the code-first review layout of Q1, with the reason input, Reject and Approve under the code ----
function proposalDetail(e) {
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)', className: 'rd-reason' });
  reason.value = collReason.get(e.name) ?? '';
  reason.oninput = () => collReason.set(e.name, reason.value);
  const rj = h('button', 'btn quiet', 'Reject');
  rj.type = 'button';
  rj.onclick = () => busyClick(rj, async () => { if (await post('/api/metric-collectors/reject', { name: e.name, hash: e.hash, reason: reason.value.trim() || undefined })) { collProps = collProps.filter((x) => propKey(x) !== propKey(e)); collEdits.delete(e.name); collReason.delete(e.name); buildCollectors(); } });
  return [
    ...(e.manifest?.description ? [h('p', 'rd-desc', e.manifest.description)] : []),
    factsLine(e.manifest ?? {}),
    filesHost(e, { warn: 'Read both files before you approve' }),
    ...(e.dependents ? [depWarn(e.dependents)] : []),
    h('div', 'rd-acts', reason, rj, approveBtn(e.name, e.hash)),
  ];
}
// ---- the approval card of a fresh proposal, above the chat, mirrored on showProposal of runners.js ----
// The files load first: Approve stays off until they are on screen.
async function collCardFiles(name, hash, view) {
  try {
    const r = await fetch(`/api/metric-collectors/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    if (!r.ok) { view.textContent = `files failed: ${(await r.text()) || r.status}`; view.hidden = false; return false; }
    const list = await r.json(), arr = Array.isArray(list) ? list : [];
    view.textContent = arr.map((x) => `── ${x.path ?? x.name}${x.truncated ? ' (cut)' : ''}\n${x.binary ? '(binary file, not shown)' : x.text ?? x.content ?? ''}`).join('\n\n');
    view.hidden = false; return arr.length > 0;
  } catch { view.textContent = 'files failed'; view.hidden = false; return false; }
}
export function showCollProposal(e) {
  document.querySelector(`[data-metric-collector="${CSS.escape(e.name)}"]`)?.remove();
  const m = e.manifest ?? {}, card = h('div', 'ask runner-source');
  card.dataset.metricCollector = e.name; card.dataset.hash = e.hash ?? '';
  const files = (Array.isArray(e.files) ? e.files : []).map((f) => (typeof f === 'string' ? { path: f } : f));
  const view = h('pre'); view.textContent = 'Loading files…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/api/metric-collectors/approve' : '/api/metric-collectors/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; }; // one decision per card: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  approve.disabled = true; // the files must be on screen before Approve works
  collCardFiles(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `New metric collector: ${m.label || e.name}`), m.description && h('small', '', m.description), e.note && h('small', '', e.note),
    ...(e.warnings ?? []).map((w) => h('div', 'warn', String(w))),
    h('div', 'warn', `Runs${m.pollS ? ` every ${m.pollS} s` : ' on a timer'} with your rights, outside any sandbox.`),
    m.command && h('div', 'warn', `Runs ${[].concat(m.command ?? [], m.args ?? []).join(' ')}`),
    h('pre', '', JSON.stringify(m, null, 2)),
    e.hash && h('small', 'hash', `Folder hash ${String(e.hash).slice(0, 12)}`),
    h('small', '', files.length ? `Files: ${files.map((f) => f.path ?? f.name).join(', ')}` : 'Files'), view,
    e.report && h('pre', '', typeof e.report === 'string' ? e.report : JSON.stringify(e.report, null, 2)),
    e.dependents && depWarn(e.dependents),
    reason, approve, reject].filter(Boolean));
  $('asks').append(card);
}

// One Approve click: the note says it worked, the panel counts refresh at once, a 409 (the files changed since) reloads the files.
async function approveCollector(name, hash) {
  const r = await postJson('/api/metric-collectors/approve', { name, hash }).catch((e) => e);
  if (r instanceof Error) return toast(`approve failed: ${r.message}`);
  if (r.ok) {
    note(`Approved ${name}`);
    filesCache.delete(`${name}:${hash}`);
    metricsCache.delete(name);
    await loadMetricCollectors();
    ui.schedulePanels?.();
    buildCollectors();
    return;
  }
  if (r.status === 409) {
    toast('The files changed. Read them again.');
    filesCache.delete(`${name}:${hash}`);
    await loadMetricCollectors();
    buildCollectors();
    return;
  }
  toast(`approve failed: ${(await r.text()) || r.status}`);
}
async function loadFiles(name, hash) {
  const key = `${name}:${hash}`;
  if (filesCache.has(key)) return;
  try {
    const r = await fetch(`/api/metric-collectors/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    const list = r.ok ? await r.json() : [];
    filesCache.set(key, Array.isArray(list) ? list : []);
  } catch { filesCache.set(key, []); }
  renderMetricCollectors();
}

// ---- the empty state (no collectors and no proposals), Q5 ----
// Three numbered steps, the prompt as a copyable chip, the sources folder as the footnote. The footer
// stays Close-only (guardDlg's model.empty), so there is no Save on an empty dialog.
// The one prompt string the empty-state chip and the "New collector" foot button copy (Q51).
const NEW_COLLECTOR_PROMPT = 'Create a metric collector for the top 5 processes by memory via ps, with a verdict (ok, hold, bad) and a reason metric, a small always-on set, explicit warn and bad thresholds, null for missing tools, read-only, one scrape per poll';
function collEmptyBox() {
  const copy = (text, label) => {
    const b = h('button', 'btn sm quiet', 'Copy');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.onclick = async () => { try { await navigator.clipboard.writeText(text); note('Copied'); } catch { toast('copy failed'); } };
    return b;
  };
  // One alignment for the whole block: a centered title over left steps read as broken, so all of it sits left.
  const box = h('div', 'empty-state coll-empty',
    h('div', 'es-title', 'No metric collectors yet'),
    h('p', 'es-line', 'A collector is a small script that Jarvis runs on a timer. Its values appear in the Metrics panel.'),
    h('ol', 'es-steps',
      h('li', '', h('div', 'es-step', 'Ask Jarvis in the chat'), h('div', 'es-chip', `"${NEW_COLLECTOR_PROMPT}"`, copy(NEW_COLLECTOR_PROMPT, 'Copy the prompt'))),
      h('li', '', h('div', 'es-step', 'Jarvis writes the collector files')),
      h('li', '', h('div', 'es-step', 'Review the code here and approve')),
    ),
  );
  if (collDir) box.append(h('p', 'es-line', 'Collectors live in:'), h('p', 'es-path', h('span', 'es-path-t', collDir), copy(collDir, 'Copy the folder path')));
  return box;
}

// Q6: the group headers are always present, each with its count; an enabled but failing collector has
// its own Failing group between the two. The global list carries no failure data, so it has no Failing
// group; its not approved rows group apart from Running (C13), the lower sublist stays exactly the
// globalEnabled-false rows (C10).
// Q29 A: every group sorts alphabetically by the display name (the label, the folder name as the
// fallback), the same name the row shows; an explicit selection and the group order are untouched.
function collGroups(rows, w) {
  const by = (a, b) => String(a.dataset.disp ?? a.dataset.name ?? '').localeCompare(String(b.dataset.disp ?? b.dataset.name ?? ''));
  const failing = rows.filter((r) => r.dataset.fail === '1').sort(by);
  const down = rows.filter((r) => r.dataset.down === '1' && r.dataset.fail !== '1').sort(by);
  const na = rows.filter((r) => r.dataset.na === '1' && r.dataset.down !== '1').sort(by);
  const up = rows.filter((r) => r.dataset.down !== '1' && r.dataset.na !== '1').sort(by);
  const cap = (t, n, g) => { const c = h('div', 'md-cap', t, h('span', 'chip n', String(n))); c.dataset.group = g; return c; };
  return w
    ? [cap('Running here', up.length, 'running'), ...up, cap('Failing', failing.length, 'failing'), ...failing, cap('Not running here', down.length, 'down'), ...down]
    : [cap('Running', up.length, 'running'), ...up, cap('Not approved', na.length, 'na'), ...na, cap('Disabled everywhere', down.length, 'down'), ...down];
}
// Q6: a name that does not fit the row truncates in the middle, so the start and the end stay visible
// (long shared prefixes stop colliding); the title keeps the full name.
function fitNames() {
  for (const el of collHost.querySelectorAll('.md-list .md-name')) {
    const full = el.title;
    el.textContent = full;
    if (el.scrollWidth <= el.clientWidth) continue;
    for (let keep = full.length - 1; keep > 4; keep--) {
      const head = Math.ceil(keep * 0.6);
      el.textContent = `${full.slice(0, head)}…${full.slice(full.length - (keep - head))}`;
      if (el.scrollWidth <= el.clientWidth) break;
    }
  }
}

// ---- the "New collector" foot and the prompt builder (Q51, then Q30 C) ----
// The pinned draft row and its selection key: '__draft__' is never a collector or proposal key.
const DRAFT = '__draft__';
// The five starter types: a click loads the type's target and details into the builder fields.
const DRAFT_TYPES = [
  ['proc', 'Process stats', 'top 5 processes by memory via ps', 'a verdict (ok, hold, bad), explicit warn and bad thresholds, a reason metric'],
  ['disk', 'Disk', 'root and data disk usage percent', 'a verdict (ok, hold, bad), explicit warn and bad thresholds, a reason metric'],
  ['gpu', 'GPU', 'GPU utilization and VRAM via nvidia-smi, null when there is no GPU', 'a verdict (ok, hold, bad), explicit warn and bad thresholds, a reason metric'],
  ['api', 'API endpoint', 'queue depth and in-flight requests of the HTTP endpoint it polls', 'a verdict (ok, hold, bad), explicit warn and bad thresholds, a reason metric, never print the auth token'],
  ['log', 'Log tail', 'errors per minute in the tail of the given log file', 'a verdict (ok, hold, bad), explicit warn and bad thresholds, a reason metric'],
];
let draftOpen = false; // the pinned draft row and the builder pane exist while the dialog session lasts
let draftType = 'proc', draftTarget = DRAFT_TYPES[0][2], draftDetails = DRAFT_TYPES[0][3], draftPollS = 60;
// The composed prompt: the clause tail of the old hard-coded NEW_COLLECTOR_PROMPT (the empty state still
// copies it whole), with the builder fields in its front slots. The preview shows exactly what Send delivers.
const draftPrompt = () => `Create a metric collector for ${draftTarget.trim() || '(the target)'}, with ${draftDetails.trim() || '(the details)'}, a small always-on set, null for missing tools, read-only, one scrape per poll, poll every ${draftPollS} s`;
function draftRowEl() {
  return mdRow({
    key: DRAFT, name: 'New collector', chips: [chip('draft')], sub: 'Compose the request here; the agent writes the files',
    selected: collSel === DRAFT, onSelect: () => { collSel = DRAFT; buildCollectors(); },
  });
}
// The builder pane (Q30 C): the five type chips, the Target / Details / Poll every fields, the read-only
// prompt preview and the Copy / Send to chat actions (Copy left, the primary Send rightmost, like every
// button pair in the repo). The fields compose the preview live; Send posts it
// to the arbiter chat, Copy keeps the old clipboard path as the fallback.
function builderPane() {
  const chips = h('div', 'bld-chips');
  for (const [id, label, target, details] of DRAFT_TYPES) {
    const b = h('button', `pchip bld-type${draftType === id ? ' on' : ''}`, label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(draftType === id));
    b.onclick = () => { draftType = id; draftTarget = target; draftDetails = details; buildCollectors(); };
    chips.append(b);
  }
  const tIn = Object.assign(document.createElement('input'), { type: 'text', value: draftTarget, maxLength: 200, className: 'inp-text' });
  tIn.setAttribute('aria-label', 'Target');
  const dIn = Object.assign(document.createElement('textarea'), { rows: 2, className: 'inp-text' });
  dIn.value = draftDetails;
  dIn.setAttribute('aria-label', 'Details');
  const prev = h('pre', 'bld-prev');
  const send = h('button', 'btn pri', 'Send to chat');
  send.type = 'button';
  const copy = h('button', 'btn quiet', 'Copy');
  copy.type = 'button';
  let pollBad = false;
  const sync = () => { // in place: a rebuild would take the focus of the open field
    draftTarget = tIn.value;
    draftDetails = dIn.value;
    prev.textContent = draftPrompt();
    send.disabled = pollBad || !tIn.value.trim() || !dIn.value.trim();
  };
  tIn.oninput = sync;
  dIn.oninput = sync;
  const poll = secsField({
    label: 'Poll every', lo: collLimits.minPollS, hi: collLimits.maxPollS, minAttr: collLimits.minPollS,
    presets: [15, 30, 60, 120], value: String(draftPollS),
    onChange: (v) => { const n = Number(v); if (Number.isFinite(n)) draftPollS = n; sync(); },
    onCheck: (err) => { pollBad = !!err; sync(); },
  });
  copy.onclick = async () => { try { await navigator.clipboard.writeText(draftPrompt()); note('Copied'); } catch { toast('copy failed'); } };
  send.onclick = () => busyClick(send, async () => {
    // the workspace scope sends to its own arbiter, the global scope to the workspace the page is on
    if (await post('/api/say', { ws: collFor?.id ?? WS, text: draftPrompt() })) note('Sent to the chat');
  });
  sync();
  const d = h('div', 'md-detail');
  d.append(
    collHead('New collector', null, h('span', 'coll-live', h('span', 'coll-lastpoll', 'prompt builder')), chip('draft')),
    zone('build', 'The request', rowOf('Type', chips), rowOf('Target', tIn), rowOf('Details', dIn), poll, prev, h('div', 'rd-acts bld-acts', copy, send)));
  return d;
}
// One quiet text button always in reach, even with collectors present: one click opens the builder.
function collFoot() {
  const foot = h('div', 'coll-foot');
  const b = h('button', 'coll-new', 'New collector');
  b.type = 'button';
  b.title = 'Opens the prompt builder in the detail pane';
  b.onclick = () => { draftOpen = true; collSel = DRAFT; buildCollectors(); };
  foot.append(b);
  return foot;
}

// ---- build ----
function sigOf() {
  const w = collFor;
  const sel = collList.find((p) => p.name === collSel);
  const selProp = collProps.find((x) => (sel ? x.name === collSel && x.hash !== sel.hash : propKey(x) === collSel)); // what the pane may show instead of the installed entry: a pending update
  const shown = selProp ?? sel;
  const selHash = shown?.hash ?? '';
  const live = w ? sel?.live : collLiveList.get(collSel ?? '');
  const hm = sel ? headline(sel) : null;
  const strip = [live?.state ?? null, live?.at ?? null, live?.err ?? null, hm?.id ?? null, hm?.value ?? null,
    hm ? histCache.get(`${stripWs(sel) ?? ''}:${sel.name}:${hm.id}`)?.at ?? 0 : 0];
  return JSON.stringify([
    w?.id ?? null, w?.name ?? '',
    collList.map((p) => [p.name, p.status, p.hash, p.globalEnabled, p.fail?.at ?? null, p.fail?.error ?? null, p.dependents?.names.join(',') ?? null]),
    collProps.map((e) => [e.name, e.hash, e.dependents?.names.join(',') ?? null]),
    w ? wsMetricCollectors.get(w.id) ?? null : null,
    collSel, collTab,
    filesCache.has(`${shown?.name ?? collSel}:${selHash}`),
    metricsCache.get(collSel ?? '')?.at ?? 0, // the arrival (and the 30 s refresh) of a metrics fetch rebuilds the view, not just the first one
    strip, // the strip's inputs: a new live block, headline or history rebuilds the head
  ]);
}
let collEmptyFoot = null; // the empty state the footer was last rendered for, so the footer flips only on a change
function buildCollectors() {
  if (!collHost) return;
  const w = collFor;
  $('collectorTitle').textContent = 'Metric collectors';
  $('collectorSub').textContent = w ? `Workspace ${w.name}` : 'All workspaces';
  const list = collList.filter((p) => p.name);
  const props = collProps.filter((e) => e?.name); // a same-name update of an approved collector shows next to its installed row
  const empty = !list.length && !props.length;
  if (empty !== collEmptyFoot && $('collectors').open) { collEmptyFoot = empty; refreshFoot(); } // Close-only while empty, Cancel/Save once there is something
  if (empty) { collHost.replaceChildren(collEmptyBox()); drawnCollSel = null; drawnCollTab = null; collSig = sigOf(); return; }
  const rows = [...list.map((p) => collListRow(p, w)), ...props.map((e) => collPropRow(e))];
  const grouped = collGroups(rows, w);
  if (draftOpen) grouped.unshift(draftRowEl()); // the pinned draft sits above every group (Q30 C)
  // The auto-pick on open follows the sidebar group order (running rows win over not-approved and
  // disabled ones), never the folder order of the server list: the alphabetically-first collector may
  // be a disabled one (the user report). An explicit selection still wins: only a lost name falls back.
  if (collSel !== DRAFT && !rows.some((r) => r.dataset.name === collSel)) collSel = grouped.find((r) => r.dataset.name && r.dataset.name !== DRAFT)?.dataset.name ?? null;
  const md = h('div', 'md',
    h('div', 'md-side', h('div', 'md-list', ...grouped), collFoot()),
    collDetail(w));
  // A poll rebuild replaces the whole tree; the panes keep their scroll while the view still shows the same
  // collector and tab (wssetup.js carries its pane scrolls the same way).
  const keep = collSel === drawnCollSel && collTab === drawnCollTab ? SCROLL_SEL.map((s) => collHost.querySelector(s)?.scrollTop ?? 0) : null;
  collHost.replaceChildren(md);
  fitNames();
  if (keep) SCROLL_SEL.forEach((s, i) => { const e = collHost.querySelector(s); if (e) e.scrollTop = keep[i]; });
  drawnCollSel = collSel; drawnCollTab = collTab;
  markFieldDots(collSel ?? ''); // the rebuild dropped the dots of the open edits: put them back
  collSig = sigOf();
}
// Rebuild only when the data changed, and never while an input of the dialog holds the focus (its edits live in the
// model; the next poll after the focus leaves rebuilds the view).
export function renderMetricCollectors() {
  if (!viewOpen() || !collHost) return;
  const sig = sigOf();
  if (sig === collSig) return;
  const ae = document.activeElement;
  if (ae && collHost.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return;
  buildCollectors();
}
// Builds the master-detail view into `host`; `ws` null = global scope, else the workspace summary. Exported for the
// Metric collectors tab of Workspace setup, which reuses this view with its own footer (per-tab saving).
// Workspace setup preselects a collector (the "N failed" chip of the Metrics panel header, phase 9).
export const selectCollector = (name) => { if (name && collList.some((x) => x.name === name)) collSel = name; };
export function collectorsView(host, { ws = null, onDirty = null, inSetup = null } = {}) {
  collFor = ws;
  collHost = host;
  // the host is not in the dialog yet when Workspace setup builds its tabs, so the caller says it (host.closest would be null here)
  collInSetup = inSetup ?? !!host.closest('#wsSetup');
  collDirty = onDirty ?? null;
  if (ws) setTimeout(() => loadMetricCollectors(), 0); // after openDlg (viewOpen): only the ws-scoped list carries the failures
  buildCollectors();
  return { model: collModel(), build: buildCollectors };
}
// Workspace setup re-reads its workspace on every refreshTabs: the bound summary stays fresh (a rename shows), without a rebuild that would take the focus of an open input (M4).
export function syncCollectorsView(w) {
  if (!collHost || !collInSetup || collFor?.id !== w.id) return;
  collFor = w;
  renderMetricCollectors();
}
export function openMetricCollectors(w = null, select) {
  if (!$('collectors').open || (collFor?.id ?? null) !== (w?.id ?? null)) { collEdits.clear(); collCfgErr = null; collInvalid.clear(); collSel = select ?? null; collTab = 'overview'; }
  else if (select) collSel = select;
  openDlg($('collectors'));
  collectorsView($('collectorBody'), { ws: w });
  guardDlg($('collectors'), collModel());
  loadMetricCollectors().then(() => renderMetricCollectors());
}
// Closing the dialog drops the caches and the draft: the next open sees the server state as it is.
$('collectors').addEventListener('close', () => { metricsCache.clear(); histCache.clear(); collLiveList = new Map(); collLiveAt = 0; collEmptyFoot = null; draftOpen = false; draftType = 'proc'; draftTarget = DRAFT_TYPES[0][2]; draftDetails = DRAFT_TYPES[0][3]; draftPollS = 60; smQuery = ''; smExpanded.clear(); smCollapsed.clear(); collCodeSel.clear(); collWrap = true; apUpdate = null; });
// The foot button renders in the Workspace setup host too: its close drops the draft the same way.
$('wsSetup').addEventListener('close', () => { draftOpen = false; draftType = 'proc'; draftTarget = DRAFT_TYPES[0][2]; draftDetails = DRAFT_TYPES[0][3]; draftPollS = 60; });

// ---- the collector list: fetched from /api/metric-collectors, with the workspace's failures while its dialog is open ----
let collSoonTimer = 0;
// Debounced reload for the websocket events: a replay fires one metric_collector_proposed per historical
// proposal, so one fetch serves them all (the runner sources debounce the same way).
export const metricCollectorsSoon = () => { if (!collSoonTimer) collSoonTimer = setTimeout(() => { collSoonTimer = 0; loadMetricCollectors(); }, Math.max(0, 2000 - (Date.now() - collAt))); };
export async function loadMetricCollectors() {
  collAt = Date.now();
  const openWs = viewOpen() && collFor ? collFor.id : null;
  try {
    const r = await fetch(`/api/metric-collectors${openWs ? `?ws=${encodeURIComponent(openWs)}` : ''}`); if (!r.ok) return;
    const j = await r.json();
    collList = (Array.isArray(j) ? j : j.metricCollectors ?? []).filter((p) => p?.name);
    collProps = (Array.isArray(j.proposals) ? j.proposals : []).filter((p) => p?.name);
    if (typeof j?.sourcesDir === 'string') collDir = j.sourcesDir;
    if (j?.limits && typeof j.limits === 'object') collLimits = { ...collLimits, ...j.limits }; // the field checks quote the server's own bounds
  } catch { return; }
  if (viewOpen()) renderMetricCollectors();
}
