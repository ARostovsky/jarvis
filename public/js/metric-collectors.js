import { post } from './api.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { toast } from './util/toast.js';

// ---- metric collectors: the settings dialog, mirrored on runners.js (no cards: proposals are decided here) ----
let collList = [], collProps = [], collAt = 0;
let collFor = null; // workspace summary while choosing its metric collectors, else null (manage list)
const collSel = new Map(), collSeen = new Set(), collReason = new Map(); // unsaved checkbox choices, collector hashes whose files were shown and typed reject reasons; they survive re-renders

export const metricCollectorList = () => collList;
export const metricCollectorsAt = () => collAt;

// Fetch a collector's files into a <pre>; resolves true once shown. Approving stays off until then.
async function loadCollectorFiles(name, hash, view) {
  try {
    const r = await fetch(`/api/metric-collectors/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    if (!r.ok) { view.textContent = `files failed: ${(await r.text()) || r.status}`; view.hidden = false; return false; }
    const j = await r.json(), list = Array.isArray(j) ? j : Array.isArray(j.files) ? j.files : Object.entries(j).map(([path, text]) => ({ path, text }));
    view.textContent = list.map((x) => `── ${x.path ?? x.name}${x.truncated ? ' (cut)' : ''}\n${x.binary ? '(binary file, not shown)' : x.text ?? x.content ?? ''}`).join('\n\n');
    view.hidden = false; return list.length > 0;
  } catch { view.textContent = 'files failed'; view.hidden = false; return false; }
}

// A proposal waiting for a decision: files, Approve (enabled once the files are shown), Reject with an optional reason.
function proposalRow(p) {
  const m = p.manifest ?? {}, row = h('div', 'proposal');
  row.dataset.name = p.name; row.dataset.hash = p.hash ?? '';
  const view = h('pre'); view.hidden = true;
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  reason.value = collReason.get(p.name) ?? ''; // a typed reason survives the periodic re-render
  reason.oninput = () => collReason.set(p.name, reason.value);
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  const decide = (ok) => post(ok ? '/api/metric-collectors/approve' : '/api/metric-collectors/reject', { name: p.name, hash: p.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; else { collReason.delete(p.name); await loadMetricCollectors(); } }; // one decision per row: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  const load = async () => { const ok = await loadCollectorFiles(p.name, p.hash, view); approve.disabled = !ok; };
  load(); // the files load by themselves: a disabled button with no visible reason looks like a dead click
  row.append(...[
    h('span', 'pi', p.name, h('small', '', [m.description, p.note].filter(Boolean).join(' · '))),
    ...(p.warnings ?? []).map((w) => h('div', 'warn', String(w))),
    h('div', 'warn', 'Polls with your rights, outside any sandbox.'),
    view, reason, approve, reject].filter(Boolean));
  return row;
}

function collectorRow(p, w, boxes) {
  const row = h('div'), info = h('span', 'pi', p.name, h('small', '', [p.status, p.outdated && `manifest v${p.manifestVersion}, outdated`, p.description, p.error].filter(Boolean).join(' · ')));
  const t = h('img', 'pthumb'); t.alt = `${p.name} screenshot`; t.loading = 'lazy'; t.src = `/api/metric-collectors/screenshot?name=${encodeURIComponent(p.name)}&v=${p.hash ?? ''}`; t.onerror = () => t.remove(); row.append(t); // no screenshot flag in the list: a 404 removes the thumb
  if (w) {
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: collSel.get(p.name) ?? (!w.metricCollectors?.length || w.metricCollectors.includes(p.name)), disabled: p.status !== 'approved' });
    c.dataset.name = p.name; c.onchange = () => collSel.set(p.name, c.checked); boxes.push(c);
    row.append(h('label', '', c, info));
  } else {
    row.append(info);
    if (p.status === 'not-approved' || p.status === 'changed') {
      const b = h('button', '', p.status === 'changed' ? 'APPROVE AGAIN' : 'APPROVE'); b.type = 'button';
      const view = h('pre'); view.hidden = !collSeen.has(p.hash);
      const show = h('button', '', 'FILES'); show.type = 'button';
      const load = async () => { const ok = await loadCollectorFiles(p.name, p.hash, view); b.disabled = !ok; if (ok) collSeen.add(p.hash); };
      show.onclick = load; b.disabled = true; b.title = 'Approve is enabled once the files are shown'; load();
      b.onclick = async () => { if (await post('/api/metric-collectors/approve', { name: p.name, hash: p.hash })) await loadMetricCollectors(); };
      row.append(show, b, view);
    }
  }
  return row;
}

let renderedSig = '';
export function renderMetricCollectors() {
  const w = collFor, list = collList.filter((p) => p.name);
  // The 2 s tab refresh re-renders an open dialog. Skip it when nothing changed: a rebuild mid-keystroke or mid-click loses the typed text (the input event fires on the detached old input) and the click under it.
  const sig = JSON.stringify([w?.id ?? '', w?.metricCollectors ?? [], collProps.map((p) => `${p.name}:${p.hash}`), list.map((p) => `${p.name}:${p.status}:${p.hash}`)]);
  if ($('collectors').open && sig === renderedSig) return;
  renderedSig = sig;
  const boxes = [];
  $('collectorTitle').textContent = w ? `Metric collectors FOR ${w.name.toUpperCase()}` : 'Metric collectors';
  $('collectorSave').hidden = !w;
  const rows = [...collProps.map((p) => proposalRow(p)), ...list.map((p) => collectorRow(p, w, boxes))];
  if (!rows.length) rows.push(h('p', '', 'No metric collectors yet.'));
  $('collectorList').replaceChildren(...rows);
  if (!w) return;
  $('collectorSave').onclick = async (ev) => {
    ev.preventDefault();
    const on = boxes.filter((c) => c.checked && !c.disabled).map((c) => c.dataset.name);
    if (!on.length) return toast('Pick at least one metric collector');
    if (await post('/api/metric-collectors/enabled', { ws: w.id, metricCollectors: on.length === boxes.filter((c) => !c.disabled).length ? [] : on }, 'PATCH')) { $('collectors').close(); ui.refreshTabs(); }
  };
}

export function openMetricCollectors(w = null) { if (!$('collectors').open) collSel.clear(); collFor = w; renderMetricCollectors(); if (!$('collectors').open) $('collectors').showModal(); loadMetricCollectors(); }

// ---- the collector list: fetched from /api/metric-collectors ----
export async function loadMetricCollectors() {
  collAt = Date.now();
  try {
    const r = await fetch('/api/metric-collectors'); if (!r.ok) return;
    const j = await r.json();
    collList = (Array.isArray(j) ? j : j.metricCollectors ?? []).filter((p) => p?.name);
    collProps = (Array.isArray(j.proposals) ? j.proposals : []).filter((p) => p?.name);
  } catch { return; }
  if ($('collectors').open) renderMetricCollectors();
}
