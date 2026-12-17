import { post, postJson } from './api.js';
import { runnerSrcAt, runnerSrcList, setRunnerSrcAt, setRunnerSrcList } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { toast } from './util/toast.js';

// ---- runner sources: approval card, runner sources dialog, per-workspace choice ----
export const pendingProps = () => [...document.querySelectorAll('#asks [data-runner-source]')].map((c) => c.dataset.runnerSource);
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
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; }; // one decision per card: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  approve.disabled = true; // the files must be on screen before Approve works
  loadRunnerSourceFiles(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `New runner source: ${e.name}`), h('small', '', [m.kind ?? 'jobs', m.description].filter(Boolean).join(' · ')), e.note && h('small', '', e.note),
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
const runnerSrcSel = new Map(), runnerSrcSeen = new Map(); // unsaved checkbox choices and runner source hashes whose files were shown; they survive re-renders
let runnerSrcFor = null; // workspace summary while choosing its runner sources, else null (manage list)
let runnerRows = []; // rows of GET /api/runners?ws=<id> while the dialog is open from a workspace tab
const tickEdit = new Map(); // unsaved tick fields (key q:<type> or r:<runnerId>); they survive re-renders
// One number field + Save; empty + Save resets the override (null). Errors go to the toast through post().
function tickField(key, label, over, eff, save) {
  const inp = Object.assign(document.createElement('input'), { type: 'number', step: 'any', min: '0', value: tickEdit.get(key) ?? over ?? '', placeholder: eff ?? '' });
  inp.setAttribute('aria-label', label); inp.dataset.tick = key; inp.oninput = () => tickEdit.set(key, inp.value);
  const b = h('button', '', 'Save'); b.type = 'button'; b.dataset.tickSave = key;
  b.onclick = async () => { const v = inp.value.trim(); if (await save(v === '' ? null : Number(v))) { tickEdit.delete(key); await loadRunnerSources(); } };
  return h('label', 'tick', `${label} `, inp, b);
}
async function cancelRunner(w, source, runnerId) {
  const r = await postJson('/api/runners/cancel', { ws: w.id, source, runnerId }).catch((e) => e);
  if (r instanceof Error) return toast(`cancel failed: ${r.message}`);
  if (!r.ok) toast(`cancel failed: ${(await r.text()) || r.status}`);
  else { const j = await r.json().catch(() => ({})); if (j.ok === false) toast(`cancel failed: ${j.error ?? 'refused'}`); }
  await loadRunnerSources();
}
async function loadRunners() {
  const w = runnerSrcFor;
  if (!w || !$('runners').open) { runnerRows = []; return; }
  try { const r = await fetch(`/api/runners?ws=${encodeURIComponent(w.id)}`); runnerRows = r.ok ? await r.json() : []; } catch { return; }
}
export function renderRunnerSources() {
  const w = runnerSrcFor, list = runnerSrcList.filter((p) => p.name);
  $('runnerTitle').textContent = w ? `Runners FOR ${w.name.toUpperCase()}` : 'Runners';
  $('runnerSave').hidden = !w;
  const boxes = [], pend = pendingProps().filter((n) => !list.some((p) => p.name === n && p.status === 'approved'));
  $('runnerList').replaceChildren(...(pend.length ? [h('p', 'warn', `${pend.length} waiting for approval: ${pend.join(', ')} (see the cards above the chat)`)] : []), ...(list.length ? list.map((p) => {
    const row = h('div'), info = h('span', 'pi', p.name, h('small', '', [p.status, p.outdated && `manifest v${p.manifestVersion}, outdated`, p.description, p.error].filter(Boolean).join(' · ')));
    if (p.screenshot) { const t = h('img', 'pthumb'); t.alt = `${p.name} screenshot`; t.loading = 'lazy'; t.src = `/api/runner-sources/screenshot?name=${encodeURIComponent(p.name)}&v=${p.hash ?? ''}`; t.onerror = () => t.remove(); row.append(t); }
    if (w) {
      const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: runnerSrcSel.get(p.name) ?? (!w.runnerSources?.length || w.runnerSources.includes(p.name)), disabled: p.status !== 'approved' });
      c.dataset.name = p.name; c.onchange = () => runnerSrcSel.set(p.name, c.checked); boxes.push(c);
      row.append(h('label', '', c, info));
    } else {
      row.append(info);
      if (p.status === 'not-approved' || p.status === 'changed') {
        const b = h('button', '', p.status === 'changed' ? 'APPROVE AGAIN' : 'APPROVE'); b.type = 'button';
        const view = h('pre'); view.hidden = !runnerSrcSeen.has(p.hash);
        const show = h('button', '', 'FILES'); show.type = 'button';
        const load = async () => { const ok = await loadRunnerSourceFiles(p.name, p.hash, view); b.disabled = !ok; if (ok) runnerSrcSeen.set(p.hash, true); };
        show.onclick = load; b.disabled = true; b.title = 'Approve is enabled once the files are shown'; load(); // the files load by themselves: a disabled button with no visible reason looked like a dead click
        b.onclick = async () => { if (await post('/api/runner-sources/approve', { name: p.name, hash: p.hash })) { await loadRunnerSources(); ui.refreshTabs(); } };
        row.append(...(p.canCancel ? [h('div', 'warn', 'Can cancel jobs (only when you or Jarvis ask)')] : []), show, b, view);
      }
    }
    if (p.status === 'approved') row.append(tickField(`q:${p.name}`, 'Queue tick (s)', p.queueTickOverride, p.queueTickS, (v) => post('/api/runner-sources/settings', { name: p.name, queueTickS: v }, 'PATCH')));
    const det = h('button', 'pdet', 'DETAILS'); det.type = 'button'; det.title = 'Show the manifest and approval state (read-only)'; det.dataset.name = p.name; det.onclick = () => showRunnerSourceDetails(p.name);
    row.append(det);
    return row;
  }) : [h('p', '', 'No runner sources yet.')]));
  if (w && runnerRows.length) {
    const typeOf = (n) => list.find((p) => p.name === n);
    $('runnerList').append(h('div', 'runner-lines', ...runnerRows.map((r) => {
      const line = h('div', 'runner-line', h('span', '', `${r.id} `), h('small', '', r.state));
      line.dataset.runnerId = r.runnerId; line.dataset.source = r.source;
      line.append(tickField(`r:${r.runnerId}`, 'Tick (s)', r.pollSOverride, r.pollS, (v) => post('/api/runners', { ws: w.id, runnerId: r.runnerId, pollS: v }, 'PATCH')));
      if (typeOf(r.source)?.canCancel) { const c = h('button', 'deny', 'Cancel'); c.type = 'button'; c.dataset.cancel = r.runnerId; c.onclick = () => cancelRunner(w, r.source, r.runnerId); line.append(c); }
      return line;
    })));
  }
  $('runnerSave').onclick = async (ev) => {
    ev.preventDefault();
    const on = boxes.filter((c) => c.checked && !c.disabled).map((c) => c.dataset.name);
    if (!on.length) return toast('Pick at least one runner source');
    if (await post('/api/runner-sources/enabled', { ws: w.id, runnerSources: on.length === boxes.filter((c) => !c.disabled).length ? [] : on }, 'PATCH')) { $('runners').close(); ui.refreshTabs(); }
  };
}

function shotLink(name, v) {
  const a = h('a'), img = h('img'); a.href = `/api/runner-sources/screenshot?name=${encodeURIComponent(name)}&v=${v ?? ''}`; a.target = '_blank'; a.rel = 'noopener';
  img.alt = `${name} screenshot`; img.src = a.href; a.append(img); return a;
}
// Read-only details of one source: manifest (env values masked by the server), files, approval state and hashes.
async function showRunnerSourceDetails(name) {
  $('pdTitle').textContent = `RUNNER SOURCE ${name}`; $('pdBody').replaceChildren(h('p', '', 'Loading…'));
  if (!$('runnerDetails').open) $('runnerDetails').showModal();
  try {
    const r = await fetch(`/api/runner-sources/details?name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error(await r.text() || r.statusText);
    const d = await r.json(), ST = { approved: ['Approved', 'good'], 'not-approved': ['Not approved', 'bad'], changed: ['Changed since approval, needs re-approval', 'bad'], invalid: ['Invalid', 'bad'] }[d.status] ?? [d.status, ''];
    // replaceChildren renders undefined/null/0 as text, so drop the empty slots (h() does this for its own children only)
    $('pdBody').replaceChildren(...[
      h('div', 'pd-state ' + ST[1], d.status === 'approved' && d.approvedAt ? `${ST[0]} · ${new Date(d.approvedAt).toLocaleString()}` : ST[0]), d.error && h('div', 'bad', d.error),
      ...(d.warnings ?? []).map((x) => h('div', 'pd-warn', `Warning: ${x}`)),
      d.screenshot ? h('div', 'pd-shot', h('small', '', 'Screenshot (click for full size)'), shotLink(name, d.currentHash)) : null,
      h('small', '', 'Folder'), h('div', 'pd-folder', d.folder),
      h('small', '', 'Manifest (env values are masked; args are shown as written)'), h('pre', 'pd-manifest', d.manifestText ?? d.manifestError ?? ''),
      h('small', '', 'Files'), h('div', 'pd-files', (d.files ?? []).length ? d.files.join(', ') : 'none'),
      d.docs.length && h('small', '', `Docs: ${d.docs.join(', ')}`)].filter(Boolean));
  } catch (e) { $('pdBody').replaceChildren(h('p', 'bad', `Cannot load: ${e.message}`)); }
}
export function openRunnerSources(w = null) { if (!$('runners').open) { runnerSrcSel.clear(); tickEdit.clear(); } runnerSrcFor = w; renderRunnerSources(); if (!$('runners').open) $('runners').showModal(); loadRunnerSources(); }

// ---- the runner source list: fetched from /api/runner-sources, shared through state.js ----
let runnerSrcTimer = 0;
export const runnerSrcSoon = () => { if (!runnerSrcTimer) runnerSrcTimer = setTimeout(() => { runnerSrcTimer = 0; loadRunnerSources(); }, Math.max(0, 2000 - (Date.now() - runnerSrcAt))); }; // a row the server cannot poll means a runner source changed or lost approval: no event says so, look now
export async function loadRunnerSources() {
  setRunnerSrcAt(Date.now());
  try {
    await loadRunners();
    const r = await fetch('/api/runner-sources'); if (!r.ok) return;
    const j = await r.json(); setRunnerSrcList((Array.isArray(j) ? j : j.runnerSources ?? []).filter((p) => p?.name));
  } catch { return; }
  if ($('runners').open) renderRunnerSources();
  ui.schedulePanels();
}
