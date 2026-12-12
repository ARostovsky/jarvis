import { $, loadJson, saveJson } from '../util/dom.js';
import { WS } from '../tabs.js';
import { fmtTs } from '../log.js';
import { renderJobSources } from '../jobsources.js';
import { replaying } from '../events.js';
import { schedulePanels } from './body.js';

// ---- panels: live blocks pinned at the top of the arbiter chat. A kind is one PANEL_KINDS entry; the server seam knows nothing of kinds. ----
// Kind: { rank, summary(data, status) -> string, render(el, data, status, act, ctx), buttons?, collapsed?, stale? }. act(action, args) posts /panels/action. All text goes through textContent.
export const panelMap = new Map(), panelStatus = new Map(); // panelId -> { panel, status, el, ... } / latest panel_status
export const rowSeen = new Map(), hotRows = new Set(); // job row key -> { state, t, fresh, turned } (last state change); `key@changeTime` of rows that failed live under a manual order
export let pdrag = null; // job row being dragged: re-rendering mid-drag would drop it
export let jobSrcList = [], jobSrcAt = 0; // approved, changed and pending job sources from /job-sources, and when they were fetched
let jobSrcTimer = 0;
export const jobSrcSoon = () => { jobSrcTimer ||= setTimeout(() => { jobSrcTimer = 0; loadJobSources(); }, Math.max(0, 2000 - (Date.now() - jobSrcAt))); }; // a row the server cannot poll means a job source changed or lost approval: no event says so, look now
export async function loadJobSources() {
  jobSrcAt = Date.now();
  try {
    const r = await fetch('/job-sources'); if (!r.ok) return;
    const j = await r.json(); jobSrcList = (Array.isArray(j) ? j : j.jobSources ?? []).filter((p) => p?.name);
  } catch { return; }
  if ($('job-sources').open) renderJobSources();
  schedulePanels();
}
export const panelUiKey = () => `jarvis.panels.${WS}`; // { [panelId]: { collapsed?, hidden?, order? } }, a browser preference like folded agents
export function setPanelUi(id, patch) {
  const all = loadJson(panelUiKey()), v = { ...all[id], ...patch };
  for (const k in v) if (v[k] === undefined || (k === 'hidden' && !v[k])) delete v[k];
  all[id] = v;
  saveJson(panelUiKey(), all);
}
export const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e; };
export const hm = (iso) => { const t = typeof iso === 'number' ? iso : Date.parse(iso); return Number.isFinite(t) ? fmtTs(t) : ''; };
export const fmtDur = (ms) => { if (ms >= 0 && ms < 60000) return `0m ${String(Math.floor(ms / 1000)).padStart(2, '0')}s`; const m = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
export const tickDur = (s) => { const a = Date.parse(s.dataset.s), b = s.dataset.f ? Date.parse(s.dataset.f) : Date.now(); if (Number.isFinite(a) && Number.isFinite(b)) s.textContent = fmtDur(b - a); };
let durTick = 0; // seconds show under a minute: those tick every second, the rest every 30 s
setInterval(() => { durTick++; document.querySelectorAll('#panels .dur').forEach((s) => { if (!s.dataset.f && (durTick % 30 === 0 || s.textContent.startsWith('0m'))) tickDur(s); }); }, 1000);
export const pnBtn = (label, fn, aria = label) => { const b = h('button', 'pn-btn', label); b.type = 'button'; b.setAttribute('aria-label', aria); b.dataset.fk = `b:${aria}`; b.onclick = fn; return b; };

export const JOB_END = new Set(['done', 'failed', 'stopped']), JOB_STATES = new Set(['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown']);
export const jobRows = (data) => (Array.isArray(data?.rows) ? data.rows : []).map((r) => (r && r.source === undefined && r.provider !== undefined ? { ...r, source: r.provider } : r)).filter((r) => !r?.parent); // `provider` is the field of older logs; a run watched for a pipeline item shows in that pipeline's panel
export const watchedRun = (source, ref) => { const j = [...panelMap.values()].find((p) => p.panel.kind === 'jobs'); return (Array.isArray(j?.panel.data?.rows) ? j.panel.data.rows : []).find((r) => r?.parent && r.source === source && r.id === ref); };
export const jobKey = (r) => `${r.source}:${r.id}`;
export const jobSrcLabel = (n) => jobSrcList.find((p) => p.name === n)?.label || n; // manifests have no label field today: the id
// Job sources that cannot be trusted right now: a failed poll, or files changed since approval. Rows of those are dimmed and sort as "needs attention".
export function jobStale(data, status) {
  const det = Array.isArray(status?.detail) ? status.detail : [], bad = new Map(det.filter((d) => d?.ok === false).map((d) => [d.source, d]));
  const used = new Set(jobRows(data).map((r) => r.source));
  const changed = new Set(jobSrcList.filter((p) => p.status === 'changed' && used.has(p.name)).map((p) => p.name));
  const marked = new Map(jobRows(data).filter((r) => r.stale && !bad.has(r.source) && !changed.has(r.source)).map((r) => [r.source, r.stale])); // the server marks rows it cannot poll (disabled, not approved)
  return { bad, changed, marked, all: status?.ok === false && !bad.size };
}
const jobSev = (r, st) => (r.state === 'failed' ? 0 : r.pending ? 2 : st.all || r.stale || st.bad.has(r.source) || st.changed.has(r.source) || r.error || r.state === 'waiting' || r.state === 'unknown' ? 1 : r.state === 'running' || r.state === 'queued' ? 2 : 3);
export function jobChangeTime(r) {
  const k = jobKey(r);
  let s = rowSeen.get(k);
  if (!s || s.state !== r.state) rowSeen.set(k, s = { turned: !!s, state: r.state, t: Date.parse(r.changedAt) || (replaying ? Date.parse(r.finishedAt) || Date.parse(r.startedAt) || 0 : Date.now()), fresh: !replaying });
  return Date.parse(r.changedAt) || s.t;
}
// Severity sort, newest change first, stable between polls (the time is kept per state, a tick of the clock moves nothing). A manual order wins; rows not in it go on top.
export function jobOrder(rows, st, order) {
  const sev = [...rows].sort((a, b) => jobSev(a, st) - jobSev(b, st) || jobChangeTime(b) - jobChangeTime(a) || (jobKey(a) < jobKey(b) ? -1 : 1));
  if (!order?.length) return sev;
  const idx = new Map(order.map((k, i) => [k, i]));
  return [...sev.filter((r) => !idx.has(jobKey(r))), ...rows.filter((r) => idx.has(jobKey(r))).sort((a, b) => idx.get(jobKey(a)) - idx.get(jobKey(b)))];
}
// The progress of a job: a bar of at most 20 segments and the count, or the count alone without a total. Also used by pipeline items for the run they wait on.
export function progCell(pr) {
  if (!pr || !Number.isFinite(pr.done)) return null;
  if (!(Number.isFinite(pr.total) && pr.total > 0)) return h('span', 'prog', h('span', 'cnt', String(pr.done)));
  const n = pr.total <= 20 ? pr.total : 20, on = pr.total <= 20 ? pr.done : Math.round((pr.done / pr.total) * 20);
  const bar = h('span', 'bar', ...Array.from({ length: n }, (_, i) => h('i', i < on ? 'on' : '')));
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuenow', pr.done); bar.setAttribute('aria-valuemax', pr.total); bar.setAttribute('aria-label', 'Progress');
  return h('span', 'prog', bar, h('span', 'cnt', `${pr.done}/${pr.total}`));
}
export function jobRow(r, o) {
  const state = JOB_STATES.has(r.state) ? r.state : 'unknown', end = JOB_END.has(state), t = jobChangeTime(r);
  const li = h('li', `jr st-${state}${o.stale ? ' stale' : ''}${o.hot ? ' hot' : ''}${rowSeen.get(o.key)?.fresh && Date.now() - t < 1500 ? ' chg' : ''}`);
  li.dataset.key = o.key; li.draggable = true;
  li.title = [state, Date.parse(r.startedAt) ? `started ${fmtTs(Date.parse(r.startedAt))}` : ''].filter(Boolean).join(' · ');
  const sid = r.id; // the id shows once: under the label, or as the label when there is none; CSS cuts it with an ellipsis at the end of a narrow column
  let idEl;
  if (/^https?:\/\//i.test(r.link ?? '')) { idEl = h('a', '', sid); Object.assign(idEl, { href: r.link, target: '_blank', rel: 'noopener noreferrer' }); idEl.dataset.fk = `a:${o.key}`; }
  else idEl = h('span', 'id', sid);
  idEl.title = r.id;
  const label = r.label || '';
  const l1 = h('div', 'l1', h('span', 'lab', label || idEl), o.multi && h('span', 'job-source', r.source));
  if (Date.parse(r.startedAt) && (!end || Date.parse(r.finishedAt))) {
    const d = h('span', 'dur'); d.dataset.s = r.startedAt; if (end) d.dataset.f = r.finishedAt; tickDur(d); l1.append(d);
  }
  if (end && !r.source.startsWith('@')) { const x = h('button', 'x xg', '×'); x.type = 'button'; x.setAttribute('aria-label', `Remove ${r.label || r.id}`); x.dataset.fk = `x:${o.key}`; x.onclick = () => o.act('unwatch', { ids: [r.id], source: r.source }); l1.append(x); }
  const l2 = h('div', 'l2');
  if (label) l2.append(idEl);
  if (r.step) l2.append(h('span', 'step', r.step));
  if (r.detail) l2.append(h('span', 'det', r.detail));
  l2.append(progCell(r.progress) ?? '');
  if (Number.isFinite(r.costUsd)) {
    const at = typeof r.asOf === 'string' ? r.asOf : r.asOf?.costUsd ?? r.asOf?.cost;
    l2.append(h('span', 'cost', `$${r.costUsd.toFixed(2)}`, hm(at) && h('span', 'asof', ` (as of ${hm(at)})`)));
  }
  if (r.error) l2.append(h('span', 'err', r.error));
  if (r.stale) l2.append(h('span', 'det sw', r.stale));
  li.append(h('span', 'dgrip', '⋮⋮'), l1, l2);
  li.querySelector('.dgrip').setAttribute('aria-hidden', 'true');
  return li;
}
export const setPdrag = (v) => (pdrag = v);
