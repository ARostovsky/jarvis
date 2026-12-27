import { busyClick, post, postJson } from './api.js';
import { chip, emptyState, guardDlg, mdRow, openDlg, rowOf, secsField, sec, sortSublists, switchRow, tabsRow, valOf, warnBar } from './dlgkit.js';
import { codeView } from './codeview.js';
import { agents, ARBITER, runnerSrcAt, runnerSrcList, setRunnerSrcAt, setRunnerSrcList, wsRunnerSources } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { fmtAge, fmtFull, fmtMoment, fmtStamp } from './util/time.js';

// ---- runner sources: approval card, Runners dialog (master-detail, global and workspace scope) ----
export const pendingProps = () => [...document.querySelectorAll('#asks [data-runner-source], #asks [data-metric-collector], #asks [data-memory-promote], #askDlg [data-memory-promote]')].map((c) => c.dataset.runnerSource ?? c.dataset.metricCollector ?? c.dataset.memoryPromote);
// Fetch a runner source's files into a <pre>; resolves true once shown. Approving stays off until then.
async function loadRunnerSourceFiles(name, hash, view) {
  try {
    const r = await fetch(`/api/runner-sources/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    if (!r.ok) { view.textContent = `files failed: ${(await r.text()) || r.status}`; view.hidden = false; return false; }
    const j = await r.json(), list = Array.isArray(j) ? j : Array.isArray(j.files) ? j.files : Object.entries(j).map(([path, text]) => ({ path, text }));
    view.textContent = list.map((x) => `── ${x.path ?? x.name}${x.truncated ? ' (cut)' : ''}\n${x.binary ? '(binary file, not shown)' : x.text ?? x.content ?? ''}`).join('\n\n');
    view.hidden = false; return list.length > 0;
  } catch { view.textContent = 'files failed'; view.hidden = false; return false; }
}
export function showProposal(e) {
  document.querySelector(`[data-runner-source="${CSS.escape(e.name)}"]`)?.remove();
  const m = e.manifest ?? {}, poll = m.pollS ?? m.poll_s ?? m.pollSeconds, card = h('div', 'ask runner-source');
  card.dataset.runnerSource = e.name; card.dataset.hash = e.hash ?? '';
  const files = (Array.isArray(e.files) ? e.files : []).map((f) => (typeof f === 'string' ? { path: f } : f));
  const view = h('pre'); view.textContent = 'Loading files…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/api/runner-sources/approve' : '/api/runner-sources/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  // one decision per card: the clicked button runs the busyClick pending (the spinner in its frozen
  // seat, the shared pattern of api.js), its pair locks for the flight; a second click cannot race
  const click = (b, ok) => () => {
    if (card.dataset.decided) return;
    busyClick(b, async () => {
      card.dataset.decided = '1';
      const other = b === approve ? reject : approve, was = other.disabled;
      other.disabled = true; other.setAttribute('aria-busy', 'true');
      if (!(await decide(ok))) { delete card.dataset.decided; other.disabled = was; other.removeAttribute('aria-busy'); }
    });
  };
  approve.onclick = click(approve, true); reject.onclick = click(reject, false);
  approve.disabled = true; // the files must be on screen before Approve works
  loadRunnerSourceFiles(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `New runner: ${m.label || e.name}`), h('small', '', [m.kind ?? 'jobs', m.description].filter(Boolean).join(' · ')), e.note && h('small', '', e.note),
    ...(e.warnings ?? []).map((w) => h('div', 'warn', String(w))),
    h('div', 'warn', `Runs${poll ? ` every ${poll} s` : ' on a timer'} with your rights, outside any sandbox.`),
    m.cwd && h('div', 'warn', `Runs in ${m.cwd}`),
    m.cancel && h('div', 'warn', `Can cancel jobs (only when you or Jarvis ask): ${[].concat(m.cancel.command ?? m.command ?? [], m.cancel.args ?? []).join(' ')}`),
    m.needs && h('small', '', `Needs: ${[].concat(m.needs).join(', ')}`),
    h('pre', '', JSON.stringify(m, null, 2)),
    e.hash && h('small', 'hash', `Folder hash ${String(e.hash).slice(0, 12)}`),
    h('small', '', files.length ? `Files: ${files.map((f) => f.path ?? f.name).join(', ')}` : 'Files'), view,
    e.report && h('pre', '', typeof e.report === 'string' ? e.report : JSON.stringify(e.report, null, 2)),
    reason, approve, reject].filter(Boolean));
  $('asks').append(card);
  if ($('runners').open) renderRunnerSources();
}

// ---- dialog state (survives re-renders) ----
const runnerEdits = new Map(); // runner name -> { enabled?, globalEnabled?, pollS?, queueTickS?, keepLogs? }: the unsaved fields, a row with any edit counts once
const runnerSrcSeen = new Map(); // hash -> true once its files were shown; Approve stays off until then
const detailCache = new Map(); // `${name}:${hash}` -> GET /api/runner-sources/details answer
const filesCache = new Map(); // `${name}:${hash}` -> GET /api/runner-sources/files answer
let runnerProps = []; // proposals of GET /api/runner-sources, minus the cards the dialog does not need
let runnerSrcDir = ''; // paths.sourcesDir of the server, for the empty state
let runnerSrcFor = null; // workspace summary while the dialog shows its scope, else null (global)
let runnerPanel = null; // /panels?ws= of runnerSrcFor: { rows, status } for the running counts and the failed checks
let runnerSel = null; // selected runner name
let runnerTab = 'settings'; // detail tab: settings | jobs | logs
let runnerHost = null; // the host of the open view: #runnerBody of the standalone dialog, or the Runners tab of Workspace setup
let runnerInSetup = false; // the view is hosted by the Workspace setup dialog
let runnerDirty = null; // the Workspace setup footer redraw while the view is embedded there
let runnerSig = ''; // what the open view was built from: a poll rebuilds only when it changed
const runnerInvalid = new Map(); // `${name}:${field}` -> the plain-word message of a number field that fails its check; SAVE stays off until it is empty
let runnerLimits = { minPollS: 15, maxPollS: 3600 }; // the server's poll bounds (limits of runners.json), quoted by the Poll every check until the list answer arrives
// One check answer of a shared number field (dlgkit): the map keeps the rule text of every invalid
// field, the footer redraw turns SAVE off and back on.
function runnerFieldCheck(key, err) {
  if (err) runnerInvalid.set(key, err); else runnerInvalid.delete(key);
  refreshFoot();
}

const approvedNames = () => runnerSrcList.filter((p) => p.status === 'approved').map((p) => p.name);
// The saved "Enabled in this workspace" value: the workspace list, unset or empty = all approved.
const savedEnabled = (name) => { const l = wsRunnerSources.get(runnerSrcFor?.id ?? ''); return !l || l.includes(name); };
const editOf = (name) => runnerEdits.get(name) ?? {};
const rowsOf = (name) => (runnerPanel?.rows ?? []).filter((r) => r.source === name && !r.check);
const runningCount = (name) => rowsOf(name).filter((r) => r.state === 'running' || r.state === 'queued').length;
const failedCheck = (name) => (runnerPanel?.status?.detail ?? []).find((d) => d?.source === name && d.ok === false);

// Records one unsaved field; `undefined` drops the key, and a runner with no key left is clean again.
function setEdit(name, k, v) {
  const e = { ...runnerEdits.get(name) };
  if (v === undefined) delete e[k]; else e[k] = v;
  if (Object.keys(e).length) runnerEdits.set(name, e); else runnerEdits.delete(name);
  refreshFoot();
  markRowChanged(name);
}
// The changed fill and the Undo link of a row, without a rebuild (the rebuild would take the focus of an open input).
function markRowChanged(name) {
  const row = runnerHost?.querySelector(`.md-row[data-name="${CSS.escape(name)}"]`);
  if (!row) return;
  const changed = runnerEdits.has(name);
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
  const undo = (ev) => { ev.stopPropagation(); runnerEdits.delete(name); for (const k of [...runnerInvalid.keys()]) if (k.startsWith(`${name}:`)) runnerInvalid.delete(k); buildRunners(); refreshFoot(); };
  u.onclick = undo;
  u.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); undo(ev); } };
  return u;
};
const viewOpen = () => $('runners').open || (runnerInSetup && $('wsSetup').open);
function refreshFoot() { if (runnerHost && $('runners').open) guardDlg($('runners'), runnerModel()); runnerDirty?.(); }

// ---- the dirty model of the footer guard ----
function runnerModel() {
  return {
    count: () => runnerEdits.size,
    valid: () => runnerInvalid.size === 0, // a number field that fails its check keeps SAVE off (dlgkit)
    discard: () => { runnerEdits.clear(); runnerInvalid.clear(); buildRunners(); },
    next: () => {
      const names = [...runnerEdits.keys()];
      if (!names.length || !runnerHost) return;
      const order = [...runnerHost.querySelectorAll('.md-row')].map((r) => r.dataset.name).filter((n) => names.includes(n));
      if (!order.length) return;
      runnerSel = order[(order.indexOf(runnerSel) + 1) % order.length];
      buildRunners();
      runnerHost.querySelector(`.md-row[data-name="${CSS.escape(runnerSel)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    save: () => saveRunners(),
  };
}
// SAVE: the Enabled values of the workspace (one PATCH of the list, [] keeps meaning "all approved") and one settings
// PATCH per runner with changed fields. Rows move between the sublists only after this succeeds.
async function saveRunners() {
  const w = runnerSrcFor;
  if (w && [...runnerEdits.values()].some((e) => 'enabled' in e)) {
    const base = approvedNames();
    const on = base.filter((n) => editOf(n).enabled ?? savedEnabled(n));
    if (!on.length) { toast('Pick at least one runner'); return false; }
    const all = on.length === base.length;
    if (!(await post('/api/runner-sources/enabled', { ws: w.id, runnerSources: all ? [] : on }, 'PATCH'))) return false;
    if (all) wsRunnerSources.delete(w.id); else wsRunnerSources.set(w.id, on); // the server stores exactly this
  }
  for (const [name, e] of [...runnerEdits.entries()]) {
    const p = runnerSrcList.find((x) => x.name === name);
    if (!p) continue;
    if (e.label !== undefined && !(await post('/api/runner-sources/config', { name, label: e.label === '' ? null : e.label }, 'PATCH'))) return false;
    const body = {};
    if (e.pollS !== undefined) { const n = e.pollS === '' ? null : Number(e.pollS); body.pollS = n !== null && n === p.pollS ? null : n; }
    if (e.queueTickS !== undefined) body.queueTickS = e.queueTickS === '' ? null : Number(e.queueTickS);
    if (e.keepLogs !== undefined) body.keepLogs = e.keepLogs;
    if (e.globalEnabled !== undefined) body.globalEnabled = e.globalEnabled;
    if (Object.keys(body).length && !(await post('/api/runner-sources/settings', { name, ...body }, 'PATCH'))) return false;
  }
  runnerEdits.clear();
  runnerInvalid.clear();
  await loadRunnerSources();
  buildRunners();
  return true;
}

// ---- the list ----
// C9: in workspace scope the lower sublist holds disabled here, disabled everywhere, failed and not approved rows.
// C10: in global scope it holds exactly the rows whose globalEnabled is false.
function listRow(p, w) {
  let dis = '', failText = '';
  if (w) {
    if (p.status !== 'approved') failText = 'Approve it first, then it can be enabled';
    else if (p.globalEnabled === false) dis = 'Disabled everywhere'; // it wins over the workspace setting (C10)
    else if (!savedEnabled(p.name)) dis = 'Disabled here';
    else if (failedCheck(p.name)) failText = `Last run failed: ${failedCheck(p.name).error ?? 'unreachable'}`;
  } else if (p.globalEnabled === false) dis = 'Disabled everywhere';
  const chips = [chip(p.status)];
  if (w) { const n = runningCount(p.name); if (n) chips.push(chip('n', `${n} running`)); }
  const row = mdRow({
    key: p.name, name: srcLabel(p), chips, sub: p.description ?? '', subTitle: p.description ?? '',
    dis, failText, changed: runnerEdits.has(p.name), onUndo: () => { runnerEdits.delete(p.name); buildRunners(); refreshFoot(); },
    selected: runnerSel === p.name, onSelect: () => { if (logView && logView.name !== p.name) closeLogView(); runnerSel = p.name; buildRunners(); },
  });
  row.querySelector('.md-name').title = p.name; // the label replaces the id on the row, the id sits in the tooltip
  if (dis || failText) row.dataset.down = '1';
  return row;
}
// A proposal (a card above the chat) that is not installed yet: its own row, approved in the detail pane.
function propRow(e) {
  const row = mdRow({
    key: e.name, name: propLabel(e), chips: [chip('not-approved')], sub: e.manifest?.description ?? '', subTitle: e.manifest?.description ?? '',
    failText: 'Approve it first, then it can be enabled',
    selected: runnerSel === e.name, onSelect: () => { closeLogView(); runnerSel = e.name; buildRunners(); },
  });
  row.querySelector('.md-name').title = e.name;
  if (runnerSrcFor) row.dataset.down = '1'; // a proposal is never approved, so it does not run here (C9)
  return row;
}

// ---- the detail pane ----
// The display label of a source: the manifest label, else the id. The id stays the key everywhere.
const srcLabel = (p) => p?.label || (p?.name ?? '');
const propLabel = (e) => e?.manifest?.label || (e?.name ?? '');
const selKey = () => {
  const p = runnerSrcList.find((x) => x.name === runnerSel), e = p ? undefined : runnerProps.find((x) => x.name === runnerSel);
  return `${runnerSel}:${p?.hash ?? e?.hash ?? ''}`;
};
function detailPane(w) {
  const d = h('div', 'md-detail');
  const p = runnerSrcList.find((x) => x.name === runnerSel);
  const e = p ? undefined : runnerProps.find((x) => x.name === runnerSel);
  if (e) { d.append(...proposalDetail(e)); return d; }
  if (!p) return d;
  const notApproved = p.status === 'not-approved' || p.status === 'changed';
  const name = h('span', 'rd-name', srcLabel(p));
  name.title = p.name; // the id sits in the tooltip when the label replaces it
  const head = h('h4', 'rd-title', name, chip(p.status), chip('n', p.mode ?? 'oneshot'));
  if (notApproved) {
    const ap = h('button', 'btn pri', 'Approve');
    ap.type = 'button';
    ap.disabled = !runnerSrcSeen.get(p.hash);
    ap.title = 'Approve is enabled once the files are shown';
    ap.onclick = () => busyClick(ap, () => approveRunner(p.name, p.hash));
    head.append(ap);
  }
  d.append(head);
  if (p.description) d.append(h('p', 'rd-desc', p.description));
  if (w) {
    const on = editOf(p.name).enabled ?? savedEnabled(p.name);
    const hint = notApproved ? 'Approve it first'
      : p.globalEnabled === false ? 'Disabled everywhere. Turn it off in Runners (Settings menu) to use this setting.'
        : on ? `Runs in ${w.name} only. Other workspaces keep their own setting.`
          : `Off: does not run in ${w.name}. Other workspaces keep their own setting.`;
    d.append(switchRow({
      on, disabled: notApproved || p.globalEnabled === false, label: 'Enabled in this workspace',
      hintOn: `Runs in ${w.name} only. Other workspaces keep their own setting.`,
      hintOff: `Off: does not run in ${w.name}. Other workspaces keep their own setting.`,
      hintDisabled: hint,
      onChange: (next) => setEdit(p.name, 'enabled', next === savedEnabled(p.name) ? undefined : next),
    }));
  } else {
    const ge = editOf(p.name).globalEnabled ?? p.globalEnabled ?? true;
    d.append(switchRow({
      on: !ge, label: 'Disabled everywhere',
      hintOn: 'On: does not run in any workspace, whatever each workspace says. Their own toggles are kept and have no effect until this is turned off.',
      hintOff: 'Off: each workspace decides with its own Enabled setting.',
      onChange: (next) => setEdit(p.name, 'globalEnabled', !next === p.globalEnabled ? undefined : !next),
    }));
  }
  if (p.status === 'not-approved') d.append(warnBar('This runner stays off until you approve it. Read both files, then approve.'));
  else if (p.status === 'changed') d.append(warnBar('This runner changed since you approved it. Read both files, then approve again.'));
  if (notApproved) loadFiles(p.name, p.hash); // the files load with the row: Approve is enabled once they are shown, whatever tab is open
  const nRun = w ? runningCount(p.name) : 0;
  d.append(tabsRow([
    { id: 'settings', label: 'Settings' },
    ...(w ? [{ id: 'jobs', label: 'Jobs', ...(nRun ? { count: nRun } : {}) }] : []),
    { id: 'logs', label: 'Logs' },
    { id: 'files', label: 'Files' },
  ], runnerTab, (id) => { runnerTab = id; if (id !== 'logs') closeLogView(); buildRunners(); }));
  d.append(tabBody(p, w, notApproved));
  return d;
}
function tabBody(p, w, notApproved) {
  if (runnerTab === 'settings') return settingsTab(p, w);
  if (runnerTab === 'jobs' && w) return jobsTab(p, w);
  if (runnerTab === 'files') return filesTab(p, notApproved);
  return logsTab(p, w);
}
// The Files tab: the code viewer alone, filling every remaining pixel of the pane height.
function filesTab(p, notApproved) {
  const t = h('div', 'rd-tab file-host');
  const files = filesCache.get(selKey());
  if (files) t.append(codeView(files, { warn: notApproved ? 'Read both files before you approve' : '' }));
  else { t.append(h('div', 'code code-empty', 'Loading files…')); loadFiles(p.name, p.hash); }
  return t;
}

// ---- the Jobs tab (workspace scope): the only place with Cancel job (C2); the rows of the Jobs panel are read only ----
const END = new Set(['done', 'failed', 'stopped']);
const at = (r, k) => { const t = r[k] ? Date.parse(r[k]) : null; return Number.isFinite(t) ? t : null; }; // a malformed stamp reads as no stamp, never as NaN
// The sub-line of a job row: a queued run never started, so it claims no stamp, only its place in
// the queue (a word keeps the row's height, the rows of one list stay uniform); a waiting run says
// why it waits (its detail, the generic word without one); a live one its start, a finished one its
// end and span. The progress and the spend of the run ride the same line whenever the row carries
// them, so an eval run reads its counts at a glance.
function jrSub(r) {
  const s = at(r, 'startedAt') ?? at(r, 'changedAt'), f = at(r, 'finishedAt') ?? at(r, 'changedAt');
  const parts = r.state === 'waiting' ? [r.detail || 'waiting for review']
    : r.state === 'queued' ? ['in the queue']
      : END.has(r.state) ? [f != null ? `finished ${fmtMoment(f)}, ran ${fmtAge(f - (s ?? f))}` : 'finished']
        : [s != null ? `started ${fmtMoment(s)}` : ''];
  if (r.progress && Number.isFinite(r.progress.done) && Number.isFinite(r.progress.total)) parts.push(`${r.progress.done}/${r.progress.total}`);
  if (Number.isFinite(r.costUsd)) parts.push(`$${r.costUsd.toFixed(2)}`);
  return parts.filter(Boolean).join(' · ');
}
// CANCEL JOB with its inline confirmation (never a modal): the row's buttons are replaced by the question.
function cancelJobInline(rowEl, o) {
  const btns = rowEl.querySelector('.jr-btns');
  if (!btns) return;
  const keep = h('button', 'btn sm', 'Keep'), stop = h('button', 'btn sm warn', 'Cancel job');
  keep.type = stop.type = 'button';
  keep.onclick = () => buildRunners();
  stop.onclick = async () => {
    const r = await postJson('/api/runners/cancel', { ws: o.ws, source: o.source, runnerId: o.runnerId }).catch(() => null);
    if (r?.ok) note(`Cancel sent for ${o.id}`);
    else if (r) toast(`cancel failed: ${(await r.text()) || r.status}`);
    buildRunners();
  };
  btns.replaceChildren(h('span', 'jr-ask', `Stop ${o.id} at the source?`), keep, stop);
  stop.focus();
}
function jrRow(p, w, r, { cancel = false } = {}) {
  const row = h('div', 'jr-tab');
  row.dataset.job = r.id;
  row.dataset.runnerId = r.runnerId ?? '';
  // one line per run: the error rides the id line, clipped with an ellipsis, the full text in the title
  const line = h('div', 'jr-line', h('span', 'jr-id', r.id), chip(r.state));
  if (END.has(r.state) && r.error) line.append(Object.assign(h('span', 'jr-err', r.error), { title: r.error }));
  row.append(h('div', 'jr-main', line, h('div', 'jr-sub', jrSub(r))));
  const btns = h('div', 'jr-btns');
  if (cancel && p.canCancel && !END.has(r.state)) {
    const c = h('button', 'btn sm', 'Cancel job');
    c.type = 'button';
    c.onclick = () => cancelJobInline(row, { ws: w.id, source: p.name, runnerId: r.runnerId, id: r.id });
    btns.append(c);
  }
  const openLog = h('button', 'btn sm quiet', 'Open log');
  openLog.type = 'button';
  openLog.onclick = () => openLogOf(p, w, r.id);
  btns.append(openLog);
  row.append(btns);
  return row;
}
function jobsTab(p, w) {
  const rows = rowsOf(p.name);
  if (!rows.length) return h('div', 'rd-tab', h('p', 'rd-empty', `No jobs from ${p.name} in this workspace yet.`));
  const live = rows.filter((r) => !END.has(r.state));
  const done = rows.filter((r) => END.has(r.state))
    .sort((a, b) => (at(b, 'finishedAt') ?? at(b, 'changedAt') ?? 0) - (at(a, 'finishedAt') ?? at(a, 'changedAt') ?? 0))
    .slice(0, 4);
  const t = h('div', 'rd-tab');
  if (live.length) {
    // The heading counts the running and queued runs, the same set the row chip and the Jobs tab
    // badge count, so the three counters of one source never disagree; a waiting row still lists
    // under the heading with the word that says it waits.
    const n = live.filter((r) => r.state === 'running' || r.state === 'queued').length;
    t.append(h('h5', 'rd-h5', 'Running now', h('small', '', `${n} ${n === 1 ? 'job' : 'jobs'}`)));
    t.append(...live.map((r) => jrRow(p, w, r, { cancel: true })));
  }
  if (done.length) {
    t.append(h('h5', 'rd-h5', 'Recent finished', h('small', '', 'last 4')));
    t.append(...done.map((r) => jrRow(p, w, r)));
  }
  return t;
}

// ---- the Logs tab (both scopes): the run history; a click opens the log inside this tab (C7) ----
let runsCache = null; // { key, at, keepLogs, runs } of GET /api/runner-sources/runs
let logView = null;   // the open log view: { name, wsId, run, text, size, live, follow, listScroll, preScroll, search }
let logTimer = 0;
let logBackScroll = 0; // the scroll of the run list, restored when the log view goes back
async function fetchRuns(name, wsId) {
  const key = `${name}\0${wsId ?? ''}`;
  if (runsCache?.key === key && Date.now() - runsCache.at < 2000) return runsCache;
  const keep = { key, at: Date.now(), keepLogs: 50, runs: [] };
  try {
    const q = `name=${encodeURIComponent(name)}${wsId ? `&ws=${encodeURIComponent(wsId)}` : ''}`;
    const r = await fetch(`/api/runner-sources/runs?${q}`);
    if (r.ok) { const j = await r.json(); keep.keepLogs = j.keepLogs ?? 50; keep.runs = Array.isArray(j.runs) ? j.runs : []; }
  } catch { /* offline: the empty list */ }
  return (runsCache = keep);
}
function runsRowEl(p, w, e) {
  const b = h('button', 'runs-row');
  b.type = 'button';
  b.dataset.run = e.runId;
  b.append(
    h('span', 'runs-id', e.job),
    chip(e.endedAt === undefined ? 'running' : (e.state ?? 'done')),
    h('span', 'runs-when', e.endedAt === undefined
      ? `started ${fmtMoment(e.startedAt)}, ran ${fmtAge(Date.now() - e.startedAt)}`
      : `finished ${fmtMoment(e.endedAt)}, ran ${fmtAge(e.endedAt - e.startedAt)}`),
    h('span', 'runs-chev', '›'),
  );
  b.title = `${e.job}, run ${e.runId}`;
  b.onclick = () => showLogView(p, w, e);
  return b;
}
let logBackFocus = ''; // the run whose row gets the focus when the run list comes back
// Fills the run list: the rows, the retention note, the saved scroll and the focus of a Back to runs return.
function fillRunsList(p, w, list, box, c) {
  if (!c.runs.length) { box.textContent = 'No runs logged yet.'; return; }
  list.append(...c.runs.map((e) => runsRowEl(p, w, e)));
  box.textContent = `Keeping the last ${c.keepLogs} runs of ${p.name}. Change it in Settings.`;
  list.scrollTop = logBackScroll;
  if (logBackFocus) { const run = logBackFocus; logBackFocus = ''; setTimeout(() => runnerHost?.querySelector(`.runs-row[data-run="${CSS.escape(run)}"]`)?.focus(), 0); } // the list is in the document by then
}
function logsTab(p, w) {
  const t = h('div', 'rd-tab');
  if (/^[0-9a-f]{16}$/.test(p.name)) return h('div', 'rd-tab', h('p', 'rd-empty', 'Logs are off for this runner name.'));
  t.append(h('h5', 'rd-h5', 'Run history', h('small', '', 'click a run to read its log')));
  if (logView && logView.name === p.name) return logViewDom(); // the log replaces the run list (C7)
  const list = h('div', 'runs-list');
  list.append(h('div', 'runs-head', h('span', '', 'Run'), h('span', '', 'State'), h('span', '', 'When')));
  t.append(list);
  const box = h('div', 'runs-note', 'Loading…');
  t.append(box);
  const wsId = w?.id ?? null;
  const fresh = runsCache?.key === `${p.name}\0${wsId}` && Date.now() - runsCache.at < 2000 ? runsCache : null;
  if (fresh) fillRunsList(p, w, list, box, fresh);
  else fetchRuns(p.name, wsId).then((c) => { if (runnerTab === 'logs' && runnerSel === p.name && !logView) fillRunsList(p, w, list, box, c); });
  return t;
}
// OPEN LOG (Jobs tab): the newest run of that job, inside the Logs tab.
async function openLogOf(p, w, id) {
  const c = await fetchRuns(p.name, w?.id ?? null);
  runnerTab = 'logs';
  const run = c.runs.find((e) => e.job === id);
  if (run) showLogView(p, w, run);
  else { closeLogView(); buildRunners(); }
}
function stopLogFollow() { if (logTimer) { clearInterval(logTimer); logTimer = 0; } }
function closeLogView() { stopLogFollow(); logView = null; }
async function showLogView(p, w, run) {
  stopLogFollow();
  runnerTab = 'logs';
  logView = { name: p.name, wsId: w?.id ?? null, run, text: '', size: 0, live: !run.endedAt, follow: !run.endedAt, listScroll: runnerHost?.querySelector('.runs-list')?.scrollTop ?? 0, preScroll: null, search: '' };
  buildRunners();
  try {
    const q = `name=${encodeURIComponent(p.name)}&run=${encodeURIComponent(run.runId)}`;
    const r = await fetch(`/api/runner-sources/runs/log?${q}`);
    const j = r.ok ? await r.json() : null;
    if (!j || logView?.run.runId !== run.runId) return;
    Object.assign(logView, { text: j.text ?? '', size: j.size ?? 0, live: !!j.live, follow: !!j.live || logView.follow }); // fresh open: follow rides the log's own live flag, not the run row's
  } catch { return; }
  fillLogDom();
  startLogFollow();
}
// The follow tail: every 2 s the new bytes of a live run, appended and scrolled to the bottom.
function startLogFollow() {
  stopLogFollow();
  if (!logView?.live || !logView.follow) return;
  logTimer = setInterval(async () => {
    const v = logView;
    if (!v || !viewOpen() || runnerTab !== 'logs') return closeLogView();
    try {
      const q = `name=${encodeURIComponent(v.name)}&run=${encodeURIComponent(v.run.runId)}&from=${v.size}`;
      const r = await fetch(`/api/runner-sources/runs/log?${q}`);
      if (!r.ok) return;
      const j = await r.json();
      if (logView !== v) return;
      if (j.size > v.size) { v.text += j.text ?? ''; v.size = j.size; }
      if (!j.live) { v.live = false; stopLogFollow(); }
      fillLogDom();
    } catch { /* the next tick tries again */ }
  }, 2000);
}
function logSub(v) {
  const e = v.run;
  if (e.endedAt === undefined) return `running since ${fmtMoment(e.startedAt)}`;
  const ran = fmtAge(e.endedAt - e.startedAt);
  return e.state === 'failed' ? `ran ${ran}, failed ${fmtMoment(e.endedAt)}` : `ran ${ran}, finished ${fmtMoment(e.endedAt)}`;
}
// One log line: the time in its own column, the classes e (failed, error, exit code) and w (warn).
function logLineEl(line, q) {
  const m = /^(\d\d:\d\d:\d\d) (.*)$/.exec(line);
  const el = h('div', `log-line${/failed|error|exit code/i.test(line) ? ' e' : /warn/i.test(line) ? ' w' : ''}`,
    h('span', 'log-t', m ? m[1] : ''), h('span', 'log-x'));
  const text = m ? m[2] : line;
  const span = el.querySelector('.log-x');
  if (q) {
    const low = text.toLowerCase(), needle = q.toLowerCase();
    let i = 0;
    for (let f = low.indexOf(needle); f >= 0; f = low.indexOf(needle, i)) {
      span.append(text.slice(i, f));
      span.append(h('mark', '', text.slice(f, f + q.length)));
      i = f + q.length;
    }
    span.append(text.slice(i));
  } else span.textContent = text;
  return el;
}
function logMatches(text, q) {
  if (!q) return 0;
  const low = text.toLowerCase();
  let n = 0;
  for (let f = low.indexOf(q); f >= 0; f = low.indexOf(q, f + q.length)) n++;
  return n;
}
// The follow tail rides the scroll: scrolling up hands the log back to the reader (follow off),
// reaching the bottom again (within FOLLOW_EPS px) turns follow back on. Only a live log follows.
const FOLLOW_EPS = 30;
function syncFollowFromScroll(pre) {
  const v = logView;
  if (!v?.live) return;
  const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight <= FOLLOW_EPS;
  if (atBottom === v.follow) return;
  v.follow = atBottom;
  if (v.follow) startLogFollow();
  else stopLogFollow();
  fillLogDom();
}
// Fills (or refills) the body of the open log view from its state. The first error line is in view when the run failed;
// a live log with follow on sits at the bottom; anything else keeps the saved scroll position.
function fillLogDom() {
  const v = logView;
  const host = runnerHost?.querySelector('.log-view');
  if (!v || !host) return;
  const pre = host.querySelector('.log-pre');
  const lines = v.text.replace(/\n$/, '').split('\n').filter((l) => l !== '');
  pre.replaceChildren(...lines.map((l) => logLineEl(l, v.search)));
  const kb = Math.max(1, Math.round(v.size / 1024));
  host.querySelector('.log-status').textContent = `${v.live ? 'live, ' : ''}${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, ${kb} KB`;
  const matches = host.querySelector('.log-matches');
  matches.textContent = v.search ? `${logMatches(v.text, v.search)} ${logMatches(v.text, v.search) === 1 ? 'match' : 'matches'}` : '';
  host.querySelector('.log-sub').textContent = logSub(v);
  const followBtn = host.querySelector('.log-follow');
  if (followBtn) followBtn.setAttribute('aria-pressed', String(!!v.follow));
  if (v.follow && v.live) pre.scrollTop = pre.scrollHeight;
  else if (v.preScroll != null) pre.scrollTop = v.preScroll;
  else if (v.run.state === 'failed') pre.querySelector('.log-line.e')?.scrollIntoView({ block: 'center' });
}
function logViewDom() {
  const v = logView;
  const head = h('div', 'log-head');
  const back = h('button', 'log-back', 'Back to runs');
  back.type = 'button';
  back.onclick = () => {
    logBackScroll = v.listScroll;
    logBackFocus = v.run.runId;
    closeLogView();
    buildRunners();
  };
  head.append(back, h('span', 'log-title', `Log of ${v.run.job}`), h('span', 'log-sub', logSub(v)));
  const tools = h('div', 'log-tools');
  const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Search', value: v.search, className: 'log-search' });
  search.setAttribute('aria-label', 'Search');
  search.oninput = () => { v.search = search.value.trim(); fillLogDom(); };
  tools.append(search, h('span', 'log-matches'));
  if (v.live) {
    const follow = h('button', 'btn sm quiet log-follow', 'Follow tail');
    follow.type = 'button';
    follow.setAttribute('aria-pressed', String(!!v.follow));
    follow.onclick = () => { v.follow = !v.follow; if (v.follow) startLogFollow(); else stopLogFollow(); fillLogDom(); };
    tools.append(follow);
  }
  const copy = h('button', 'btn sm quiet', 'Copy');
  copy.type = 'button';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(v.text); note('Copied'); } catch { toast('copy failed'); }
  };
  const dl = h('a', 'btn sm quiet', 'Download');
  dl.href = `/api/runner-sources/runs/log?name=${encodeURIComponent(v.name)}&run=${encodeURIComponent(v.run.runId)}&download=1`;
  dl.download = `${v.name}-${v.run.runId}.log`;
  tools.append(copy, dl);
  const pre = h('pre', 'log-pre');
  pre.setAttribute('role', 'log');
  pre.onscroll = () => { v.preScroll = pre.scrollTop; syncFollowFromScroll(pre); };
  const view = h('div', 'log-view', head, tools, pre, h('div', 'log-status', ''));
  view.dataset.run = v.run.runId;
  fillLogDomSoon();
  return h('div', 'rd-tab log-host', view);
}
// A rebuild replaces the elements, so the fill runs when the element is in the document.
function fillLogDomSoon() { setTimeout(fillLogDom, 0); }
// The Settings tab on the Connections pattern (the connstyle restyle): one section for the editable
// fields, one for the read-only Facts, every row the same grid with the 140px label column.
function settingsTab(p, w) {
  const t = h('div', 'rd-tab');
  const shownLbl = p.label ?? '';
  const lblIn = Object.assign(document.createElement('input'), { type: 'text', value: editOf(p.name).label ?? shownLbl, placeholder: p.name, className: 'inp-text' });
  lblIn.setAttribute('aria-label', 'Label');
  lblIn.oninput = () => { const v = lblIn.value.trim(); setEdit(p.name, 'label', v === shownLbl ? undefined : v); };
  const lblRow = rowOf('Label', lblIn);
  lblRow.dataset.field = 'label';
  const rows = [lblRow];
  const shown = String(p.pollSOverride ?? p.pollS ?? '');
  const pollRow = secsField({ // the server's own bounds (the Poll every override must pass pollSProblem); empty or the manifest value resets the override
    label: 'Poll every', lo: runnerLimits.minPollS, hi: runnerLimits.maxPollS, emptyOk: true, minAttr: runnerLimits.minPollS, presets: [15, 30, 60, 120],
    value: editOf(p.name).pollS ?? shown,
    onChange: (v) => { const s = v.trim(); setEdit(p.name, 'pollS', s === shown ? undefined : s); },
    onCheck: (err) => runnerFieldCheck(`${p.name}:pollS`, err),
  });
  pollRow.dataset.field = 'pollS';
  rows.push(pollRow);
  if (!w) {
    const was = p.queueTickOverride != null ? String(p.queueTickOverride) : '';
    const qtRow = secsField({ // the manifest schema's own bounds (0.1 to 3600), the rule the server enforces
      label: 'Queue tick', lo: 0.1, hi: 3600, emptyOk: true, minAttr: 0, presets: [15, 30, 45],
      value: editOf(p.name).queueTickS ?? (was || undefined) ?? '',
      placeholder: p.queueTickS ?? '',
      onChange: (v) => { const s = v.trim(); setEdit(p.name, 'queueTickS', s === was ? undefined : s); },
      onCheck: (err) => runnerFieldCheck(`${p.name}:queueTickS`, err),
    });
    qtRow.dataset.field = 'queueTickS';
    rows.push(qtRow);
  }
  const keep = editOf(p.name).keepLogs ?? p.keepLogs ?? 50;
  const sel = document.createElement('select');
  sel.className = 'inp-num'; // the short box, like the seconds fields
  for (const n of [10, 50, 200]) sel.append(Object.assign(document.createElement('option'), { value: String(n), textContent: `${n} runs`, selected: n === keep }));
  sel.setAttribute('aria-label', 'Keep logs');
  sel.onchange = () => setEdit(p.name, 'keepLogs', Number(sel.value) === (p.keepLogs ?? 50) ? undefined : Number(sel.value));
  const keepRow = rowOf('Keep logs', sel);
  keepRow.dataset.field = 'keepLogs';
  rows.push(keepRow);
  // the caption is scope-aware (the Queue tick phrase only where that row exists) and carries the old
  // Keep logs hints as one terse phrase (the row's select itself names the run counts)
  const cap = w ? 'Label replaces the id; poll asks. Log cap 256 KB/run.' : 'Label replaces the id; poll asks, tick pauses. Log cap 256 KB/run.';
  t.append(sec('Runner settings', cap, false, ...rows));
  const key = selKey();
  const det = detailCache.get(key);
  if (det) {
    let manifest;
    try { manifest = JSON.parse(det.manifestText ?? 'null'); } catch { manifest = null; }
    const at = p.approvedAt ? Date.parse(p.approvedAt) : null;
    // Facts render as standard rows now, the same grid and value style as the About rows of the collectors
    t.append(sec('Facts', "from the runner's manifest", false,
      valOf('Mode', p.mode ?? 'oneshot'),
      valOf('Timeout', manifest?.timeoutS != null ? `${manifest.timeoutS} s` : '-'),
      valOf('Restart', p.mode !== 'daemon' ? '-' : ({ kill_on_stop: 'on failure', survive: 'survives a restart' }[p.restartPolicy ?? 'kill_on_stop'] ?? p.restartPolicy)),
      valOf('Can cancel', p.canCancel ? 'yes' : 'no'),
      valOf('Approved', at != null ? fmtStamp(at) : 'never', at != null ? fmtFull(at) : undefined),
      ...(p.outdated ? [valOf('Manifest', `v${p.manifestVersion}, outdated`)] : []),
      valOf('Folder', det.folder ?? ''),
    ));
    if (det.screenshot) t.append(shotLink(p.name, det.currentHash));
  } else {
    t.append(h('p', 'rd-empty', 'Loading…'));
    loadDetails(p.name);
  }
  return t;
}
// A proposal: the files, Approve (off until the files are shown) and a quiet Reject with the reason input.
function proposalDetail(e) {
  const name = h('span', 'rd-name', propLabel(e));
  name.title = e.name;
  const head = h('h4', 'rd-title', name, chip('not-approved'));
  const ap = h('button', 'btn pri', 'Approve');
  ap.type = 'button';
  ap.disabled = true;
  ap.title = 'Approve is enabled once the files are shown';
  ap.onclick = () => busyClick(ap, () => approveRunner(e.name, e.hash));
  head.append(ap);
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)', className: 'rd-reason' });
  const rj = h('button', 'btn quiet', 'Reject');
  rj.type = 'button';
  rj.onclick = () => busyClick(rj, async () => { if (await post('/api/runner-sources/reject', { name: e.name, hash: e.hash, reason: reason.value.trim() || undefined })) { runnerProps = runnerProps.filter((x) => x.name !== e.name); buildRunners(); } });
  const box = h('div', 'rd-tab', head, e.manifest?.description && h('p', 'rd-desc', e.manifest.description), warnBar('This runner stays off until you approve it. Read both files, then approve.'));
  const files = filesCache.get(`${e.name}:${e.hash}`);
  if (files) box.append(codeView(files, { warn: 'Read both files before you approve' }));
  else { box.append(h('div', 'code code-empty', 'Loading files…')); loadFiles(e.name, e.hash); }
  box.append(h('div', 'rd-acts', reason, rj));
  return [box];
}
// One Approve click: the note says it worked, a 409 (the files changed since) reloads the files.
async function approveRunner(name, hash) {
  const r = await postJson('/api/runner-sources/approve', { name, hash }).catch((e) => e);
  if (r instanceof Error) return toast(`approve failed: ${r.message}`);
  if (r.ok) {
    note(`Approved ${name}`);
    filesCache.delete(`${name}:${hash}`);
    detailCache.delete(`${name}:${hash}`);
    await loadRunnerSources();
    ui.refreshTabs?.();
    buildRunners();
    return;
  }
  if (r.status === 409) {
    toast('The files changed. Read them again.');
    filesCache.delete(`${name}:${hash}`);
    detailCache.delete(`${name}:${hash}`);
    await loadRunnerSources();
    buildRunners();
    return;
  }
  toast(`approve failed: ${(await r.text()) || r.status}`);
}
function shotLink(name, v) {
  const a = h('a', 'rd-shot'), img = h('img');
  a.href = `/api/runner-sources/screenshot?name=${encodeURIComponent(name)}&v=${v ?? ''}`;
  a.target = '_blank';
  a.rel = 'noopener';
  img.alt = `${name} screenshot`;
  img.src = a.href;
  a.append(img);
  return a;
}
const detailsInFlight = new Set(); // a details fetch on its way: the cache only ever holds real answers, so the rebuild sig flips when one arrives and a failed fetch can retry
function loadDetails(name) {
  const key = selKey();
  if (detailCache.has(key) || detailsInFlight.has(key)) return;
  detailsInFlight.add(key);
  fetch(`/api/runner-sources/details?name=${encodeURIComponent(name)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d) detailCache.set(key, d); })
    .catch(() => {})
    .finally(() => { detailsInFlight.delete(key); renderRunnerSources(); });
}
async function loadFiles(name, hash) {
  const key = `${name}:${hash}`;
  if (filesCache.has(key)) return;
  try {
    const r = await fetch(`/api/runner-sources/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    const list = r.ok ? await r.json() : [];
    filesCache.set(key, Array.isArray(list) ? list : []);
    if (list.length) runnerSrcSeen.set(hash, true);
  } catch { filesCache.set(key, []); }
  renderRunnerSources();
}

// ---- the empty state (no runners and no proposals) ----
function emptyBox() {
  const box = emptyState({
    title: 'No runners yet',
    lines: [
      'A runner is a small script that Jarvis polls. Its rows appear in the Jobs panel: CI runs, deploys, pull requests.',
      'Ask Jarvis in the chat:',
      '"Create a runner that lists my open pull requests"',
      'Jarvis writes the runner into this folder:',
    ],
    ...(runnerSrcDir && { path: runnerSrcDir }),
    askText: 'Ask Jarvis to create one',
    onAsk: askJarvis,
  });
  box.insertBefore(h('p', 'es-line', 'Open it here, read the code, click Approve.'), box.querySelector('.es-acts'));
  const guide = h('button', 'btn quiet', 'Runner guide (docs)');
  guide.type = 'button';
  guide.onclick = () => note('See docs/RUNNERS.md in the Jarvis folder');
  box.querySelector('.es-acts')?.append(guide);
  return box;
}
function askJarvis() {
  ui.closeDlg?.(runnerInSetup ? $('wsSetup') : $('runners')); // the view may be the Runners tab of Workspace setup: the guard decides, a clean dialog closes, a dirty one asks
  if (agents.has(ARBITER)) ui.select?.(ARBITER);
  const di = $('dinput');
  di.value = 'Create a runner that lists my open pull requests and shows them in the Jobs panel.';
  di.oninput?.();
  di.focus();
}

// ---- build ----
function sigOf() {
  const w = runnerSrcFor, key = selKey();
  return JSON.stringify([
    w?.id ?? null, w?.name ?? '',
    runnerSrcList.map((p) => [p.name, p.status, p.hash, p.globalEnabled, p.label]),
    runnerProps.map((e) => [e.name, e.hash]),
    w ? wsRunnerSources.get(w.id) ?? null : null,
    w ? (runnerPanel?.rows ?? []).map((r) => [r.source, r.id, r.state, r.error]) : null,
    w ? (runnerPanel?.status?.detail ?? []).map((d) => [d?.source, d?.ok, d?.error]) : null,
    runnerSel, runnerTab, detailCache.has(key), filesCache.has(key),
    runsCache?.key ?? null, runsCache?.runs.length ?? 0,
    logView ? [logView.name, logView.run.runId] : null,
  ]);
}
function buildRunners() {
  if (!runnerHost) return;
  const w = runnerSrcFor;
  $('runnerTitle').textContent = 'Runners';
  $('runnerSub').textContent = w ? `Workspace ${w.name}` : 'All workspaces';
  const list = runnerSrcList.filter((p) => p.name);
  const props = runnerProps.filter((e) => e?.name && !list.some((p) => p.name === e.name && p.status === 'approved'));
  if (!list.length && !props.length) { runnerHost.replaceChildren(emptyBox()); runnerSig = sigOf(); return; }
  const names = [...list.map((p) => p.name), ...props.map((e) => e.name)];
  if (!names.includes(runnerSel)) runnerSel = names[0] ?? null; // before the rows: the auto-opened first runner must render selected like a click
  const rows = [...list.map((p) => listRow(p, w)), ...props.map((e) => propRow(e))];
  const md = h('div', 'md',
    h('div', 'md-list', h('div', 'md-cap', 'Runner'), ...sortSublists(rows, (r) => r.dataset.down === '1', w ? 'Not running here' : 'Disabled everywhere')),
    detailPane(w));
  runnerHost.replaceChildren(md);
  runnerSig = sigOf();
}
// Rebuild only when the data changed, and never while an input of the dialog holds the focus (its edits live in the
// model; the next poll after the focus leaves rebuilds the view).
export function renderRunnerSources() {
  if (!viewOpen() || !runnerHost) return;
  const sig = sigOf();
  if (sig === runnerSig) return;
  const ae = document.activeElement;
  if (ae && runnerHost.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return;
  buildRunners();
}
// Builds the master-detail view into `host`; `ws` null = global scope, else the workspace summary. Exported for the
// Runners tab of Workspace setup, which reuses this view with its own footer (per-tab saving).
export function runnersView(host, { ws = null, onDirty = null, inSetup = null } = {}) {
  runnerSrcFor = ws;
  runnerHost = host;
  // the host is not in the dialog yet when Workspace setup builds its tabs, so the caller says it (host.closest would be null here)
  runnerInSetup = inSetup ?? !!host.closest('#wsSetup');
  runnerDirty = onDirty ?? null;
  if (ws) setTimeout(() => loadRunners().then(() => renderRunnerSources()), 0); // after openDlg (viewOpen): the Jobs tab reads the panel rows, and in Workspace setup no event fetches them while the jobs are quiet
  buildRunners();
  return { model: runnerModel(), build: buildRunners };
}
// Workspace setup re-reads its workspace on every refreshTabs: the bound summary stays fresh (a rename shows), without a rebuild that would take the focus of an open input (M4).
export function syncRunnersView(w) {
  if (!runnerHost || !runnerInSetup || runnerSrcFor?.id !== w.id) return;
  runnerSrcFor = w;
  renderRunnerSources();
}
export function openRunnerSources(w = null) {
  if (!$('runners').open || (runnerSrcFor?.id ?? null) !== (w?.id ?? null)) { runnerEdits.clear(); runnerInvalid.clear(); runnerSel = null; runnerTab = 'settings'; closeLogView(); } // a scope switch drops the edits, so it drops their failed checks too
  openDlg($('runners'));
  runnersView($('runnerBody'), { ws: w });
  guardDlg($('runners'), runnerModel());
  loadRunners().then(() => renderRunnerSources());
  loadRunnerSources();
}
// Closing the dialog ends the log view and its follow polling. The workspace setup dialog embeds the
// same runners view, so its close ends the log view too: a stale logView would outlive the dialog
// and resurface with its old follow state the next time the Logs tab opens.
$('runners').addEventListener('close', () => { closeLogView(); runsCache = null; });
$('wsSetup').addEventListener('close', () => { closeLogView(); });
// The jobs panel of the dialog scope changed: fetch it again while the dialog is open (the Jobs tab shows live rows),
// at most once per 2 s like runnerSrcSoon: a jobs event per poll would fetch /panels once per tick otherwise.
let runnerPanelTimer = 0, runnerPanelAt = 0;
export const runnerPanelSoon = () => {
  if (!viewOpen() || !runnerSrcFor || runnerPanelTimer) return;
  runnerPanelTimer = setTimeout(() => { runnerPanelTimer = 0; runnerPanelAt = Date.now(); loadRunners().then(() => renderRunnerSources()); }, Math.max(0, 2000 - (Date.now() - runnerPanelAt)));
};

// ---- the workspace data of the dialog: the jobs panel of the scope (running counts, failed checks) ----
async function loadRunners() {
  const w = runnerSrcFor;
  if (!w || !viewOpen()) { runnerPanel = null; return; }
  try {
    const r = await fetch(`/api/panels?ws=${encodeURIComponent(w.id)}`);
    if (!r.ok) { runnerPanel = null; return; }
    const panels = await r.json();
    const jobs = panels.find((p) => p.panelId === 'jobs');
    runnerPanel = { rows: (Array.isArray(jobs?.data?.rows) ? jobs.data.rows : []).filter((r0) => !r0?.check), status: jobs?.status };
  } catch { return; }
}

// ---- the runner source list: fetched from /api/runner-sources, shared through state.js ----
let runnerSrcTimer = 0;
export const runnerSrcSoon = () => { if (!runnerSrcTimer) runnerSrcTimer = setTimeout(() => { runnerSrcTimer = 0; loadRunnerSources(); }, Math.max(0, 2000 - (Date.now() - runnerSrcAt))); }; // a row the server cannot poll means a runner source changed or lost approval: no event says so, look now
export async function loadRunnerSources() {
  setRunnerSrcAt(Date.now());
  try {
    await loadRunners();
    const r = await fetch('/api/runner-sources'); if (!r.ok) return;
    const j = await r.json();
    runnerProps = (Array.isArray(j) ? [] : j.proposals ?? []).filter((e) => e?.name);
    if (typeof j?.sourcesDir === 'string') runnerSrcDir = j.sourcesDir;
    if (j?.limits && typeof j.limits === 'object') runnerLimits = { ...runnerLimits, ...j.limits }; // the Poll every check quotes the server's own bounds
    setRunnerSrcList((Array.isArray(j) ? j : j.runnerSources ?? []).filter((p) => p?.name));
  } catch { return; }
  if (viewOpen()) renderRunnerSources();
  ui.schedulePanels();
}
