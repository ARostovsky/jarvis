import { post } from './api.js';
import { jobSrcAt, jobSrcList, setJobSrcAt, setJobSrcList } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { toast } from './util/toast.js';

// ---- job sources: approval card, job sources dialog, per-workspace choice ----
export const pendingProps = () => [...document.querySelectorAll('#asks [data-job-source]')].map((c) => c.dataset.jobSource);
// Fetch a job source's files into a <pre>; resolves true once shown. Approving stays off until then.
async function loadJobSourceFiles(name, hash, view) {
  try {
    const r = await fetch(`/job-sources/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    if (!r.ok) { view.textContent = `files failed: ${(await r.text()) || r.status}`; view.hidden = false; return false; }
    const j = await r.json(), list = Array.isArray(j) ? j : Array.isArray(j.files) ? j.files : Object.entries(j).map(([path, text]) => ({ path, text }));
    view.textContent = list.map((x) => `── ${x.path ?? x.name}${x.truncated ? ' (cut)' : ''}\n${x.binary ? '(binary file, not shown)' : x.text ?? x.content ?? ''}`).join('\n\n');
    view.hidden = false; return list.length > 0;
  } catch { view.textContent = 'files failed'; view.hidden = false; return false; }
}
export function showProposal(e) {
  document.querySelector(`[data-job-source="${CSS.escape(e.name)}"]`)?.remove();
  const m = e.manifest ?? {}, poll = m.pollS ?? m.poll_s ?? m.pollSeconds, card = h('div', 'ask job-source');
  card.dataset.jobSource = e.name; card.dataset.hash = e.hash ?? '';
  const files = (Array.isArray(e.files) ? e.files : []).map((f) => (typeof f === 'string' ? { path: f } : f));
  const view = h('pre'); view.textContent = 'Loading files…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/job-sources/approve' : '/job-sources/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; }; // one decision per card: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  approve.disabled = true; // the files must be on screen before Approve works
  loadJobSourceFiles(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `New job source: ${e.name}`), h('small', '', [m.kind ?? 'jobs', m.description].filter(Boolean).join(' · ')), e.note && h('small', '', e.note),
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
  if ($('job-sources').open) renderJobSources();
}
const jobSrcSel = new Map(), jobSrcSeen = new Map(); // unsaved checkbox choices and job source hashes whose files were shown; they survive re-renders
let jobSrcFor = null; // workspace summary while choosing its job sources, else null (manage list)
export function renderJobSources() {
  const w = jobSrcFor, list = jobSrcList.filter((p) => p.name);
  $('jobSourceTitle').textContent = w ? `JOB SOURCES FOR ${w.name.toUpperCase()}` : 'JOB SOURCES';
  $('jobSourceSave').hidden = !w;
  const boxes = [], pend = pendingProps().filter((n) => !list.some((p) => p.name === n && p.status === 'approved'));
  $('jobSourceList').replaceChildren(...(pend.length ? [h('p', 'warn', `${pend.length} waiting for approval: ${pend.join(', ')} (see the cards above the chat)`)] : []), ...(list.length ? list.map((p) => {
    const row = h('div'), info = h('span', 'pi', p.name, h('small', '', [p.status, p.outdated && `manifest v${p.manifestVersion}, outdated`, p.description, p.error].filter(Boolean).join(' · ')));
    if (p.screenshot) { const t = h('img', 'pthumb'); t.alt = `${p.name} screenshot`; t.loading = 'lazy'; t.src = `/job-sources/screenshot?name=${encodeURIComponent(p.name)}&v=${p.hash ?? ''}`; t.onerror = () => t.remove(); row.append(t); }
    if (w) {
      const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: jobSrcSel.get(p.name) ?? (!w.jobSources?.length || w.jobSources.includes(p.name)), disabled: p.status !== 'approved' });
      c.dataset.name = p.name; c.onchange = () => jobSrcSel.set(p.name, c.checked); boxes.push(c);
      row.append(h('label', '', c, info));
    } else {
      row.append(info);
      if (p.status === 'not-approved' || p.status === 'changed') {
        const b = h('button', '', p.status === 'changed' ? 'APPROVE AGAIN' : 'APPROVE'); b.type = 'button';
        const view = h('pre'); view.hidden = !jobSrcSeen.has(p.hash);
        const show = h('button', '', 'FILES'); show.type = 'button';
        const load = async () => { const ok = await loadJobSourceFiles(p.name, p.hash, view); b.disabled = !ok; if (ok) jobSrcSeen.set(p.hash, true); };
        show.onclick = load; b.disabled = true; b.title = 'Approve is enabled once the files are shown'; load(); // the files load by themselves: a disabled button with no visible reason looked like a dead click
        b.onclick = async () => { if (await post('/job-sources/approve', { name: p.name, hash: p.hash })) { await loadJobSources(); ui.refreshTabs(); } };
        row.append(...(p.canCancel ? [h('div', 'warn', 'Can cancel jobs (only when you or Jarvis ask)')] : []), show, b, view);
      }
    }
    const det = h('button', 'pdet', 'DETAILS'); det.type = 'button'; det.title = 'Show the manifest and approval state (read-only)'; det.dataset.name = p.name; det.onclick = () => showJobSourceDetails(p.name);
    row.append(det);
    return row;
  }) : [h('p', '', 'No job sources yet.')]));
  $('jobSourceSave').onclick = async (ev) => {
    ev.preventDefault();
    const on = boxes.filter((c) => c.checked && !c.disabled).map((c) => c.dataset.name);
    if (!on.length) return toast('Pick at least one job source');
    if (await post('/workspaces/job-sources', { ws: w.id, jobSources: on.length === boxes.filter((c) => !c.disabled).length ? [] : on })) { $('job-sources').close(); ui.refreshTabs(); }
  };
}

function shotLink(name, v) {
  const a = h('a'), img = h('img'); a.href = `/job-sources/screenshot?name=${encodeURIComponent(name)}&v=${v ?? ''}`; a.target = '_blank'; a.rel = 'noopener';
  img.alt = `${name} screenshot`; img.src = a.href; a.append(img); return a;
}
// Read-only details of one source: manifest (env values masked by the server), files, approval state and hashes.
async function showJobSourceDetails(name) {
  $('pdTitle').textContent = `JOB SOURCE ${name}`; $('pdBody').replaceChildren(h('p', '', 'Loading…'));
  if (!$('jobSourceDetails').open) $('jobSourceDetails').showModal();
  try {
    const r = await fetch(`/job-sources/details?name=${encodeURIComponent(name)}`);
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
export function openJobSources(w = null) { if (!$('job-sources').open) jobSrcSel.clear(); jobSrcFor = w; renderJobSources(); if (!$('job-sources').open) $('job-sources').showModal(); loadJobSources(); }

// ---- the job source list: fetched from /job-sources, shared through state.js ----
let jobSrcTimer = 0;
export const jobSrcSoon = () => { if (!jobSrcTimer) jobSrcTimer = setTimeout(() => { jobSrcTimer = 0; loadJobSources(); }, Math.max(0, 2000 - (Date.now() - jobSrcAt))); }; // a row the server cannot poll means a job source changed or lost approval: no event says so, look now
export async function loadJobSources() {
  setJobSrcAt(Date.now());
  try {
    const r = await fetch('/job-sources'); if (!r.ok) return;
    const j = await r.json(); setJobSrcList((Array.isArray(j) ? j : j.jobSources ?? []).filter((p) => p?.name));
  } catch { return; }
  if ($('job-sources').open) renderJobSources();
  ui.schedulePanels();
}
