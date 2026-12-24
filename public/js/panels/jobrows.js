import { runnerSrcList, panelMap, replaying, rowSeen, WS } from '../state.js';
import { metricsUi, setPanelOn } from './metrics-ui.js';
import { METRICS_PANEL } from './metrics-model.js';
import { chip, chipLabel } from '../dlgkit.js';
import { h, loadJson, saveJson } from '../util/dom.js';
import { fmtFull, fmtRunning, fmtTs } from '../util/time.js';

// ---- panels: live blocks pinned at the top of the arbiter chat. A kind is one PANEL_KINDS entry; the server seam knows nothing of kinds. ----
// Kind: { rank, summary(data, status) -> string, render(el, data, status, act, ctx), buttons?, collapsed?, stale? }. act(action, args) posts /panels/action. All text goes through textContent.
export let pdrag = null; // job row being dragged: re-rendering mid-drag would drop it
export const panelUiKey = (ws = WS) => `jarvis.panels.${ws}`; // { [panelId]: { collapsed?, hidden?, order? } }, a browser preference like folded agents
export function setPanelUi(id, patch) {
  const all = loadJson(panelUiKey()), v = { ...all[id], ...patch };
  for (const k in v) if (v[k] === undefined || (k === 'hidden' && !v[k])) delete v[k];
  all[id] = v;
  saveJson(panelUiKey(), all);
}
// The Metrics panel switch lives in the per-workspace server config (metrics-ui.json, loaded by metrics-ui.js); every other panel keeps its browser-local hidden flag here.
export const panelHidden = (id, all) => (id === METRICS_PANEL ? !metricsUi().panel : !!all[id]?.hidden);
export function setPanelHidden(id, hidden) {
  if (id !== METRICS_PANEL) return setPanelUi(id, { hidden });
  setPanelOn(!hidden);
}
export const hm = (iso) => { const t = typeof iso === 'number' ? iso : Date.parse(iso); return Number.isFinite(t) ? fmtTs(t) : ''; };
// The run time of a job: "running 44m" while it runs, "finished 20:12, ran 3 min" once it ended.
// `max` is the longest running span of the same list: it picks the one tier every row of that list shows.
export const tickDur = (s, max) => { const a = Date.parse(s.dataset.s), b = s.dataset.f ? Date.parse(s.dataset.f) : Date.now(); if (Number.isFinite(a) && Number.isFinite(b)) s.textContent = s.dataset.f ? `finished ${fmtTs(b)}` : fmtRunning(b - a, max); };
// Every .dur span of one list at one tier: the longest still-running span of the list decides the unit for all of its rows.
export const tickDurAll = (scope) => { let mx = 0; scope.querySelectorAll('.dur:not([data-f])').forEach((s) => { const a = Date.parse(s.dataset.s); if (Number.isFinite(a)) mx = Math.max(mx, Date.now() - a); }); scope.querySelectorAll('.dur').forEach((s) => tickDur(s, mx)); };
let durTick = 0; // seconds show under a minute: those tick every second, the rest every 30 s
setInterval(() => { durTick++; document.querySelectorAll('#panels .pn-list').forEach((l) => { const ds = [...l.querySelectorAll('.dur')]; if (ds.some((s) => !s.dataset.f && (durTick % 30 === 0 || s.textContent.endsWith('s')))) tickDurAll(l); }); }, 1000);
export const pnBtn = (label, fn, aria = label) => { const b = h('button', 'pn-btn', label); b.type = 'button'; b.setAttribute('aria-label', aria); if (aria !== label) b.title = aria; b.dataset.fk = `b:${aria}`; b.onclick = fn; return b; };

export const JOB_END = new Set(['done', 'failed', 'stopped']), JOB_STATES = new Set(['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown']);
export const jobRows = (data) => (Array.isArray(data?.rows) ? data.rows : []).filter((r) => !r?.parent); // a run watched for a pipeline item shows in that pipeline's panel
export const watchedRun = (source, ref) => { const j = [...panelMap.values()].find((p) => p.panel.kind === 'jobs'); return (Array.isArray(j?.panel.data?.rows) ? j.panel.data.rows : []).find((r) => r?.parent && r.source === source && r.id === ref); };
const jobsRows = () => { const j = [...panelMap.values()].find((p) => p.panel.kind === 'jobs'); return Array.isArray(j?.panel.data?.rows) ? j.panel.data.rows : []; };
export const checkRow = (parent, name) => jobsRows().find((r) => r?.parent === parent && r.check === name); // the row of a pipeline check: one per item and check
export const jobKey = (r) => `${r.source}:${r.id}`;
export const runnerSrcLabel = (n) => runnerSrcList.find((p) => p.name === n)?.label || n; // the manifest's display label when it has one, else the id
// Runner sources that cannot be trusted right now: a failed poll, or files changed since approval. Rows of those are dimmed and sort as "needs attention".
export function jobStale(data, status) {
  const det = Array.isArray(status?.detail) ? status.detail : [], bad = new Map(det.filter((d) => d?.ok === false).map((d) => [d.source, d]));
  const used = new Set(jobRows(data).map((r) => r.source));
  const changed = new Set(runnerSrcList.filter((p) => p.status === 'changed' && used.has(p.name)).map((p) => p.name));
  const marked = new Map(jobRows(data).filter((r) => r.stale && !bad.has(r.source) && !changed.has(r.source)).map((r) => [r.source, r.stale])); // the server marks rows it cannot poll (disabled, not approved)
  return { bad, changed, marked, all: status?.ok === false && !bad.size };
}
const jobRank = (r) => (r.state === 'failed' ? 0 : r.state === 'running' || r.pending ? 1 : r.state === 'waiting' ? 2 : r.state === 'queued' ? 3 : r.state === 'unknown' ? 4 : JOB_END.has(r.state) ? 5 : 4);
export function jobChangeTime(r) {
  const k = jobKey(r);
  let s = rowSeen.get(k);
  if (!s || s.state !== r.state) rowSeen.set(k, s = { turned: !!s, state: r.state, t: Date.parse(r.changedAt) || (replaying ? Date.parse(r.finishedAt) || Date.parse(r.startedAt) || 0 : Date.now()), fresh: !replaying });
  return Date.parse(r.changedAt) || s.t;
}
// Failed first, then running, waiting, queued, the ended ones last; inside each group the newest change first, stable between polls (the time is kept per state, a tick of the clock moves nothing). A manual order wins; rows not in it go on top.
export function jobOrder(rows, st, order) {
  const sev = [...rows].sort((a, b) => jobRank(a) - jobRank(b) || jobChangeTime(b) - jobChangeTime(a) || (jobKey(a) < jobKey(b) ? -1 : 1));
  if (!order?.length) return sev;
  const idx = new Map(order.map((k, i) => [k, i]));
  return [...sev.filter((r) => !idx.has(jobKey(r))), ...rows.filter((r) => idx.has(jobKey(r))).sort((a, b) => idx.get(jobKey(a)) - idx.get(jobKey(b)))];
}
// The progress of a job: a thin 56 x 4 bar only, no text in the cell; the counts live in the title and aria-label. Also used by pipeline items for the run they wait on.
export function progCell(pr, state = 'running') {
  if (!pr || !Number.isFinite(pr.done)) return null;
  const word = chipLabel(state), cell = h('span', 'prog');
  if (!(Number.isFinite(pr.total) && pr.total > 0)) { cell.title = `${word}, no total`; return cell; }
  const bar = h('span', `bar${state === 'failed' || state === 'stopped' ? ' muted' : ''}`, h('i'));
  bar.firstChild.style.width = `${Math.max(0, Math.min(100, (pr.done / pr.total) * 100))}%`;
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuenow', String(pr.done)); bar.setAttribute('aria-valuemax', String(pr.total));
  bar.setAttribute('aria-label', `${pr.done} of ${pr.total} ${word}`); bar.title = `${pr.done} of ${pr.total} ${word}`;
  cell.append(bar);
  return cell;
}
// The full start stamp of a row rides a painted tooltip (the house tip pattern of .pn-tip and
// .sp-tip: a fixed card on the body, so it escapes the panel body's scroll clip), never the native
// title: the OS tooltip is another font, opens under the cursor and covers the rows below. The card
// sits below the row's right end, clear of the pointer, mono like the row's own time cell.
let jtip = null, jtipRow = null;
const jtipHide = () => { jtip?.remove(); jtip = null; jtipRow = null; };
addEventListener('pointerover', (ev) => {
  const li = ev.target instanceof Element ? ev.target.closest('.jr[data-tip]') : null;
  if (!li) { if (jtipRow) jtipHide(); return; } // a row removed under a parked pointer: its open card goes with it
  if (jtipRow === li) return;
  jtipHide();
  jtipRow = li;
  jtip = h('div', 'jr-tip', li.dataset.tip ?? '');
  document.body.append(jtip);
  const r = li.getBoundingClientRect(), w = jtip.offsetWidth, hgt = jtip.offsetHeight;
  jtip.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
  jtip.style.top = `${r.bottom + hgt + 4 > innerHeight - 4 ? Math.max(4, r.top - hgt - 4) : r.bottom + 4}px`; // clear of the pointer, flipped above the row at the screen's bottom
});
addEventListener('pointerout', (ev) => { if (jtipRow && !(ev.relatedTarget instanceof Node && jtipRow.contains(ev.relatedTarget))) jtipHide(); });
addEventListener('pointerdown', jtipHide, true); // a press (drag, remove) drops the tip: the row may leave under the pointer
addEventListener('scroll', jtipHide, true); // a scrolled tip would sit over the wrong row; the next pointer move opens it again
export function jobRow(r, o) {
  const state = JOB_STATES.has(r.state) ? r.state : 'unknown', end = JOB_END.has(state), t = jobChangeTime(r);
  const li = h('li', `jr st-${state}${o.stale ? ' stale' : ''}${o.hot ? ' hot' : ''}${rowSeen.get(o.key)?.fresh && Date.now() - t < 1500 ? ' chg' : ''}`);
  li.dataset.key = o.key; li.draggable = true;
  if (Date.parse(r.startedAt)) li.dataset.tip = `started ${fmtFull(Date.parse(r.startedAt))}`;
  const sid = r.id; // the id shows once: under the label, or as the label when there is none; CSS cuts it with an ellipsis at the end of a narrow column
  let idEl;
  if (/^https?:\/\//i.test(r.link ?? '')) { idEl = h('a', 'id', sid); Object.assign(idEl, { href: r.link, target: '_blank', rel: 'noopener noreferrer' }); idEl.dataset.fk = `a:${o.key}`; }
  else idEl = h('span', 'id', sid);
  idEl.title = r.id;
  const label = r.label || '';
  const l1 = h('div', 'l1', Object.assign(h('span', 'lab', label || idEl), label ? { title: label } : {}));
  if (Date.parse(r.startedAt) && (!end || Date.parse(r.finishedAt))) {
    const d = h('span', 'dur'); d.dataset.s = r.startedAt; if (end) d.dataset.f = r.finishedAt; tickDur(d); l1.append(d);
  }
  // The cross slot exists in every row (ended rows carry the remove button in it), so the columns line up.
  const slot = h('span', 'x');
  if (end && !r.source.startsWith('@')) {
    const x = h('button', 'xb', '×'); x.type = 'button'; x.setAttribute('aria-label', `Remove ${r.id} from the list`); x.dataset.fk = `x:${o.key}`;
    x.onclick = () => o.act('unwatch', { ids: [r.id], source: r.source });
    slot.append(x);
  }
  l1.append(slot);
  const l2 = h('div', 'l2', Object.assign(h('span', 'runner-source', r.source), { title: r.source }));
  if (label) l2.append(idEl);
  if (r.step) l2.append(Object.assign(h('span', 'step', r.step), { title: r.step }));
  // The extras of the Detail column share its one cell: a run is one visual line, so the detail,
  // the error, the failed chip and the stale note ride the same line and long text clips with an
  // ellipsis (the full text is in each span's title). The box is the column's cell, so it hides
  // with a hidden Detail column; the empty-column auto-hide keeps the column up while any run
  // carries one, so an error never paints over the title or the time cell.
  const jx = [];
  if (r.detail) jx.push(Object.assign(h('span', 'det', r.detail), { title: r.detail }));
  if (r.error) jx.push(Object.assign(h('span', 'err', r.error), { title: r.error }));
  if (state === 'failed') jx.push(chip('failed'));
  if (state === 'unknown') jx.push(h('span', 'stword', 'unknown'));
  if (r.stale) jx.push(Object.assign(h('span', 'det sw', r.stale), { title: r.stale }));
  if (jx.length) l2.append(h('span', 'jx', ...jx));
  l2.append(progCell(r.progress, state) ?? '');
  if (Number.isFinite(r.costUsd)) {
    const at = typeof r.asOf === 'string' ? r.asOf : r.asOf?.costUsd ?? r.asOf?.cost, c = h('span', 'cost', `$${r.costUsd.toFixed(2)}`);
    if (hm(at)) c.title = `Cost as of ${hm(at)}`;
    l2.append(c);
  }
  // The free `fields` cells, one per extra column (the pipeline check-cell pattern): data-ck pairs
  // the cell with its column (the hide rule and the picker read it), the track and the label floor
  // come from colsApply's vars, a row without the key shows the dash like a check without a result.
  for (const c of o.cols ?? []) {
    const v = r.fields?.[c.field];
    const num = typeof v === 'number' || (typeof v === 'string' && /^-?[$\d]/.test(v)); // numbers and money sit on the right (W10)
    const td = h('span', `fck${num ? ' num' : ''}`, v === undefined || v === '' ? '-' : String(v)); // text only: the script's text is never markup
    td.dataset.ck = c.key; td.dataset.label = c.label;
    td.style.minWidth = `var(--ckmin-${c.key}, 0px)`;
    td.style.gridColumn = `var(--g-${c.key})`;
    td.title = v === undefined || v === '' ? `${c.label}: no value` : `${c.label}: ${v}`;
    l2.append(td);
  }
  li.append(h('span', 'dgrip', '⋮⋮'), l1, l2);
  li.querySelector('.dgrip').setAttribute('aria-hidden', 'true');
  return li;
}
export const setPdrag = (v) => (pdrag = v);
