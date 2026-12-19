import { post, postJson } from './api.js';
import { chip, emptyState, factsGrid, guardDlg, mdRow, openDlg, sortSublists, switchRow, tabsRow } from './dlgkit.js';
import { codeView } from './codeview.js';
import { agents, ARBITER, wsMetricCollectors } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { fmtFull, fmtMoment } from './util/time.js';

// ---- metric collectors: the settings dialog (master-detail, global and workspace scope), mirrored on runners.js ----
let collList = [], collProps = [], collAt = 0;
let collDir = ''; // paths.sourcesDir of the server, for the empty state
let collFor = null; // workspace summary while the dialog shows its scope, else null (global)
let collSel = null; // selected collector name
let collTab = 'settings'; // detail tab: settings | show
let collHost = null; // the host of the open view: #collectorBody of the standalone dialog, or the Metric collectors tab of Workspace setup
let collInSetup = false; // the view is hosted by the Workspace setup dialog
let collDirty = null; // the Workspace setup footer redraw while the view is embedded there
let collSig = ''; // what the open view was built from: a poll rebuilds only when it changed
const collEdits = new Map(); // collector name -> { enabled?, globalEnabled?, showMode?: {metricId: mode}, config?: {description?, pollS?, timeoutS?, env?: {key: value}} }: the unsaved fields, a row with any edit counts once
let collCfgErr = null; // { name, msg } of the last failed config save, shown inline in the config block
const collSeen = new Map(); // hash -> true once its files were shown; Approve stays off until then
const collReason = new Map(); // proposal name -> the typed reject reason; it survives re-renders
const filesCache = new Map(); // `${name}:${hash}` -> GET /api/metric-collectors/files answer
const metricsCache = new Map(); // collector name -> { at, rows } of GET /api/metric-collectors/metrics
const metricsInFlight = new Set(); // a metrics fetch on its way, so two renders never start two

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
const undoLink = (name) => {
  const u = h('span', 'md-undo', 'Undo');
  u.setAttribute('role', 'button');
  u.tabIndex = 0;
  u.title = 'Revert this row';
  const undo = (ev) => { ev.stopPropagation(); collEdits.delete(name); buildCollectors(); refreshFoot(); };
  u.onclick = undo;
  u.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); undo(ev); } };
  return u;
};
const viewOpen = () => $('collectors').open || (collInSetup && $('wsSetup').open);
function refreshFoot() { if (collHost && $('collectors').open) guardDlg($('collectors'), collModel()); collDirty?.(); }

// ---- the dirty model of the footer guard ----
function collModel() {
  return {
    count: () => collEdits.size,
    discard: () => { collEdits.clear(); collCfgErr = null; buildCollectors(); },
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
  metricsCache.clear();
  await loadMetricCollectors();
  buildCollectors();
  return true;
}

// ---- the list ----
// C9: in workspace scope the lower sublist holds disabled here, disabled everywhere, failed and not approved rows.
// C10: in global scope it holds exactly the rows whose globalEnabled is false.
function collListRow(p, w) {
  let dis = '', failText = '', subTitle = '';
  const full = p.fail ? `Last poll failed: ${p.fail.error ?? ''}` : '';
  if (w) {
    if (p.status !== 'approved') failText = 'Approve it first, then it can be enabled';
    else if (p.globalEnabled === false) dis = 'Disabled everywhere'; // it wins over the workspace setting (C10)
    else if (!savedCollEnabled(p.name)) dis = 'Disabled here';
    else if (p.fail) { failText = full.split('\n')[0]; subTitle = full; }
  } else if (p.globalEnabled === false) dis = 'Disabled everywhere';
  const chips = [chip(p.status)];
  if (p.fail) chips.push(chip('failed'));
  const row = mdRow({
    key: p.name, name: p.name, chips, sub: p.description ?? '', subTitle: subTitle || (p.description ?? ''),
    dis, failText, changed: collEdits.has(p.name), onUndo: () => { collEdits.delete(p.name); buildCollectors(); refreshFoot(); },
    selected: collSel === p.name, onSelect: () => { collSel = p.name; buildCollectors(); },
  });
  if (dis || failText) row.dataset.down = '1';
  return row;
}
// A proposal (a card above the chat) that is not installed yet: its own row, approved in the detail pane.
function collPropRow(e) {
  const row = mdRow({
    key: e.name, name: e.name, chips: [chip('not-approved')], sub: e.manifest?.description ?? '', subTitle: e.manifest?.description ?? '',
    failText: 'Approve it first, then it can be enabled',
    selected: collSel === e.name, onSelect: () => { collSel = e.name; buildCollectors(); },
  });
  if (collFor) row.dataset.down = '1'; // a proposal is never approved, so it does not run here (C9)
  return row;
}

// ---- the detail pane ----
function collDetail(w) {
  const d = h('div', 'md-detail');
  const p = collList.find((x) => x.name === collSel);
  const e = p ? undefined : collProps.find((x) => x.name === collSel);
  if (e) { d.append(...proposalDetail(e)); return d; }
  if (!p) return d;
  const notApproved = p.status === 'not-approved' || p.status === 'changed';
  const head = h('h4', 'rd-title', h('span', 'rd-name', p.name), chip(p.status), ...(p.fail ? [chip('failed')] : []));
  if (notApproved) {
    const ap = h('button', 'btn pri', 'Approve');
    ap.type = 'button';
    ap.disabled = !collSeen.get(p.hash);
    ap.title = 'Approve is enabled once the files are shown';
    ap.onclick = () => approveCollector(p.name, p.hash);
    head.append(ap);
  }
  d.append(head);
  if (w) {
    const on = editOf(p.name).enabled ?? savedCollEnabled(p.name);
    const hint = notApproved ? 'Approve it first'
      : p.globalEnabled === false ? 'Disabled everywhere. Turn it off in Metric collectors (gear menu) to use this setting.'
        : on ? `Runs in ${w.name} only. Other workspaces keep their own setting.`
          : `Off: does not run in ${w.name}. Other workspaces keep their own setting.`;
    d.append(switchRow({
      on, disabled: notApproved || p.globalEnabled === false, label: 'Enabled in this workspace',
      hintOn: `Runs in ${w.name} only. Other workspaces keep their own setting.`,
      hintOff: `Off: does not run in ${w.name}. Other workspaces keep their own setting.`,
      hintDisabled: hint,
      onChange: (next) => setEdit(p.name, 'enabled', next === savedCollEnabled(p.name) ? undefined : next),
    }));
  } else {
    const ge = editOf(p.name).globalEnabled ?? p.globalEnabled ?? true;
    d.append(switchRow({
      on: !ge, label: 'Disabled everywhere',
      hintOn: 'On: does not run in any workspace, whatever each workspace says. Their own toggles are kept and have no effect until this is turned off.',
      hintOff: 'Off: each workspace decides with its own Enabled setting.',
      onChange: (next) => setEdit(p.name, 'globalEnabled', !next === (p.globalEnabled ?? true) ? undefined : !next),
    }));
  }
  if (p.fail) {
    const at = typeof p.fail.at === 'number' ? p.fail.at : null;
    const box = h('div', 'fail-box', h('div', 'fail-at', at != null ? `Failed ${fmtMoment(at)}` : 'Failed'), h('div', 'fail-err', p.fail.error ?? ''));
    if (at != null) box.title = fmtFull(at);
    d.append(box);
  }
  d.append(h('h5', 'rd-h5', 'Collector', h('small', '', 'same in every workspace')));
  d.append(configBlock(p));
  if (!metricsCache.has(p.name)) fetchMetrics(p.name).then(() => renderMetricCollectors());
  d.append(tabsRow([{ id: 'settings', label: 'Settings' }, { id: 'show', label: 'Show mode' }], collTab, (id) => { collTab = id; buildCollectors(); }));
  d.append(collTabBody(p, notApproved));
  return d;
}
function collTabBody(p, notApproved) {
  return collTab === 'show' ? showModeTab(p) : settingsTab(p, notApproved);
}

// ---- the manifest config block: the real manifest.json fields as plain form fields, saved by the dialog's SAVE ----
// Editable: description, pollS, timeoutS and the value of each env.set key the manifest already has (no new keys).
// Read-only: the command line, needs, the approval hash and state. The box rows are the Runners dialog's look.
const sbox = (label, hint, ...ctl) => h('div', 'sbox', h('div', 'sb-txt', h('div', 'sb-l', label), h('div', 'sb-hint', hint)), h('div', 'sb-ctl', ...ctl));
function configBlock(p) {
  const box = h('div', 'cfg');
  if (collCfgErr?.name === p.name) box.append(h('div', 'cfg-err', collCfgErr.msg));
  const e = editOf(p.name).config ?? {};
  const desc = Object.assign(document.createElement('textarea'), { rows: 2 });
  desc.setAttribute('aria-label', 'Description');
  desc.value = e.description ?? p.description ?? '';
  desc.oninput = () => setCfgEdit(p.name, { description: desc.value === (p.description ?? '') ? undefined : desc.value });
  box.append(sbox('Description', 'one line, shown on the card and to the arbiter', desc));
  const num = (field, label, hint, shown) => {
    const inp = Object.assign(document.createElement('input'), { type: 'number', min: '0', step: 'any', value: String(e[field] ?? shown) });
    inp.setAttribute('aria-label', label);
    inp.oninput = () => setCfgEdit(p.name, { [field]: inp.value === String(shown) ? undefined : Number(inp.value) });
    box.append(sbox(label, hint, inp, h('span', 'sb-unit', 's')));
  };
  num('pollS', 'Poll every', 'how often the collector runs', p.pollS ?? 60);
  num('timeoutS', 'Timeout', 'a run is killed after this', p.timeoutS ?? 20);
  for (const [key, val] of Object.entries(p.envSet ?? {})) {
    const inp = Object.assign(document.createElement('input'), { type: 'text', value: e.env?.[key] ?? val });
    inp.setAttribute('aria-label', `env ${key}`);
    inp.oninput = () => setCfgEdit(p.name, { env: { [key]: inp.value === val ? undefined : inp.value } });
    box.append(sbox(key, 'env.set value of the manifest', inp));
  }
  const at = p.approvedAt ? Date.parse(p.approvedAt) : null;
  const rows = metricsCache.get(p.name)?.rows;
  const hash = p.approvedHash ?? p.hash;
  box.append(factsGrid([
    { label: 'Metrics', value: rows ? String(rows.length) : '-' },
    { label: 'Approved', value: at != null ? fmtMoment(at) : 'never', ...(at != null && { title: fmtFull(at) }) },
    { label: 'Approval hash', value: hash ? hash.slice(0, 16) : '-', ...(hash && { title: `${hash} (${p.status})` }) },
    { label: 'Command', value: [...(p.command ?? []), ...(p.args ?? [])].join(' ') || '-', wide: true },
    ...(p.needs?.length ? [{ label: 'Needs', value: p.needs.join(', '), wide: true }] : []),
  ]));
  return box;
}

// ---- the Settings tab: the code viewer, with the warning while the approval is open ----
const selKey = (p) => `${p.name}:${p.hash ?? ''}`;
function settingsTab(p, notApproved) {
  const t = h('div', 'rd-tab');
  const files = filesCache.get(selKey(p));
  if (files) t.append(codeView(files, { warn: notApproved ? 'Read both files before you approve' : '' }));
  else { t.append(h('div', 'code code-empty', 'Loading files…')); loadFiles(p.name, p.hash); }
  return t;
}

// ---- the Show mode tab (C12): one three-segment switch per metric, no visibility checkbox (C1) ----
const SEGS = [['always', 'Always shown'], ['default', 'Default'], ['off', 'Off by default']];
function showModeTab(p) {
  const t = h('div', 'rd-tab');
  const c = metricsCache.get(p.name);
  if (!c) { t.append(h('p', 'rd-empty', 'Loading…')); fetchMetrics(p.name).then(() => renderMetricCollectors()); return t; }
  if (!c.rows.length) return h('div', 'rd-tab', h('p', 'rd-empty', 'This collector has not reported metrics yet.'));
  for (const m of c.rows) t.append(smRow(p, m));
  return t;
}
function smRow(p, m) {
  const name = m.label || m.id;
  const row = h('div', 'sm-row', h('div', 'sm-txt', h('div', 'sm-name', name), ...(m.description ? [h('div', 'sm-desc', m.description)] : [])));
  const g = h('div', 'seg');
  g.setAttribute('role', 'radiogroup');
  g.setAttribute('aria-label', `Show mode of ${name}`);
  const stored = m.showMode ?? 'default';
  const cur = () => editOf(p.name).showMode?.[m.id] ?? stored;
  for (const [mode, label] of SEGS) {
    const b = h('button', `seg-b${cur() === mode ? ' on' : ''}`, label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cur() === mode));
    if (mode === 'default') b.title = `Follows the collector: ${m.collectorDefault === 'always' ? 'always' : m.collectorDefault === 'off' ? 'off' : 'on'}`;
    b.onclick = () => {
      if (cur() === mode) return;
      const e = { ...(editOf(p.name).showMode ?? {}) };
      if (mode === stored) delete e[m.id]; else e[m.id] = mode; // back at the stored value: the row is clean again
      setEdit(p.name, 'showMode', Object.keys(e).length ? e : undefined);
      g.querySelectorAll('.seg-b').forEach((x, i) => { const on = SEGS[i][0] === cur(); x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    };
    g.append(b);
  }
  row.append(g);
  return row;
}
// The metrics of one collector: id, label, the collector's own default and the stored show mode. Cached briefly, so the
// facts row and the Show mode tab share one fetch; cleared after a save, when the server state changed.
async function fetchMetrics(name) {
  const c = metricsCache.get(name);
  if (c && Date.now() - c.at < 30_000) return c;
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

// ---- a proposal: the files, Approve (off until the files are shown) and a quiet Reject with the reason input ----
function proposalDetail(e) {
  const head = h('h4', 'rd-title', h('span', 'rd-name', e.name), chip('not-approved'));
  const ap = h('button', 'btn pri', 'Approve');
  ap.type = 'button';
  ap.disabled = !collSeen.get(e.hash);
  ap.title = 'Approve is enabled once the files are shown';
  ap.onclick = () => approveCollector(e.name, e.hash);
  head.append(ap);
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)', className: 'rd-reason' });
  reason.value = collReason.get(e.name) ?? '';
  reason.oninput = () => collReason.set(e.name, reason.value);
  const rj = h('button', 'btn quiet', 'Reject');
  rj.type = 'button';
  rj.onclick = async () => { if (await post('/api/metric-collectors/reject', { name: e.name, hash: e.hash, reason: reason.value.trim() || undefined })) { collProps = collProps.filter((x) => x.name !== e.name); collEdits.delete(e.name); collReason.delete(e.name); buildCollectors(); } };
  const box = h('div', 'rd-tab', head, ...(e.manifest?.description ? [h('p', 'rd-desc', e.manifest.description)] : []));
  const files = filesCache.get(`${e.name}:${e.hash}`);
  if (files) box.append(codeView(files, { warn: 'Read both files before you approve' }));
  else { box.append(h('div', 'code code-empty', 'Loading files…')); loadFiles(e.name, e.hash); }
  box.append(h('div', 'rd-acts', reason, rj));
  return [box];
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
    if (Array.isArray(list) && list.length) collSeen.set(hash, true);
  } catch { filesCache.set(key, []); }
  renderMetricCollectors();
}

// ---- the empty state (no collectors and no proposals) ----
function collEmptyBox() {
  const box = emptyState({
    title: 'No metric collectors yet',
    lines: [
      'A collector is a small script that Jarvis runs on a timer. Its values appear in the Metrics panel.',
      'Ask Jarvis in the chat:',
      '"Create a metric collector for the disk usage of this machine"',
      'Jarvis writes the collector into this folder:',
    ],
    ...(collDir && { path: collDir }),
    askText: 'Ask Jarvis to create one',
    onAsk: askJarvis,
  });
  box.insertBefore(h('p', 'es-line', 'Open it here, read the code, click Approve.'), box.querySelector('.es-acts'));
  const guide = h('button', 'btn quiet', 'Collector guide (docs)');
  guide.type = 'button';
  guide.onclick = () => note('See docs/METRIC-COLLECTORS.md in the Jarvis folder');
  box.querySelector('.es-acts')?.append(guide);
  return box;
}
function askJarvis() {
  ui.closeDlg?.(collInSetup ? $('wsSetup') : $('collectors')); // the view may be the Metric collectors tab of Workspace setup: the guard decides, a clean dialog closes, a dirty one asks
  if (agents.has(ARBITER)) ui.select?.(ARBITER);
  const di = $('dinput');
  di.value = 'Create a metric collector for the disk usage of this machine and show it in the Metrics panel.';
  di.oninput?.();
  di.focus();
}

// ---- build ----
function sigOf() {
  const w = collFor;
  const selHash = collList.find((p) => p.name === collSel)?.hash ?? collProps.find((x) => x.name === collSel)?.hash ?? '';
  return JSON.stringify([
    w?.id ?? null, w?.name ?? '',
    collList.map((p) => [p.name, p.status, p.hash, p.globalEnabled, p.fail?.at ?? null, p.fail?.error ?? null]),
    collProps.map((e) => [e.name, e.hash]),
    w ? wsMetricCollectors.get(w.id) ?? null : null,
    collSel, collTab,
    filesCache.has(`${collSel}:${selHash}`),
    metricsCache.get(collSel ?? '')?.at ?? 0, // the arrival (and the 30 s refresh) of a metrics fetch rebuilds the view, not just the first one
  ]);
}
function buildCollectors() {
  if (!collHost) return;
  const w = collFor;
  $('collectorTitle').textContent = 'Metric collectors';
  $('collectorSub').textContent = w ? `Workspace ${w.name}` : 'All workspaces';
  const list = collList.filter((p) => p.name);
  const props = collProps.filter((e) => e?.name && !list.some((p) => p.name === e.name && p.status === 'approved'));
  if (!list.length && !props.length) { collHost.replaceChildren(collEmptyBox()); collSig = sigOf(); return; }
  const rows = [...list.map((p) => collListRow(p, w)), ...props.map((e) => collPropRow(e))];
  if (!rows.some((r) => r.dataset.name === collSel)) collSel = rows[0]?.dataset.name ?? null;
  const md = h('div', 'md',
    h('div', 'md-list', h('div', 'md-cap', 'Collector'), ...sortSublists(rows, (r) => r.dataset.down === '1', w ? 'Not running here' : 'Disabled everywhere')),
    collDetail(w));
  collHost.replaceChildren(md);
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
  if (!$('collectors').open || (collFor?.id ?? null) !== (w?.id ?? null)) { collEdits.clear(); collCfgErr = null; collSel = select ?? null; collTab = 'settings'; }
  else if (select) collSel = select;
  openDlg($('collectors'));
  collectorsView($('collectorBody'), { ws: w });
  guardDlg($('collectors'), collModel());
  loadMetricCollectors().then(() => renderMetricCollectors());
}
// Closing the dialog drops the metrics cache: the next open sees the server state as it is.
$('collectors').addEventListener('close', () => { metricsCache.clear(); });

// ---- the collector list: fetched from /api/metric-collectors, with the workspace's failures while its dialog is open ----
export async function loadMetricCollectors() {
  collAt = Date.now();
  const openWs = viewOpen() && collFor ? collFor.id : null;
  try {
    const r = await fetch(`/api/metric-collectors${openWs ? `?ws=${encodeURIComponent(openWs)}` : ''}`); if (!r.ok) return;
    const j = await r.json();
    collList = (Array.isArray(j) ? j : j.metricCollectors ?? []).filter((p) => p?.name);
    collProps = (Array.isArray(j.proposals) ? j.proposals : []).filter((p) => p?.name);
    if (typeof j?.sourcesDir === 'string') collDir = j.sourcesDir;
  } catch { return; }
  if (viewOpen()) renderMetricCollectors();
}
