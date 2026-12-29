import { colHead, colsFor } from './columns.js';
import { JOB_STATES, pnBtn, progCell, tickDur, tickDurAll } from './jobrows.js';
import { wsPost } from '../api.js';
import { agents, panelMap, WS } from '../state.js';
import { ui } from '../ui.js';
import { h } from '../util/dom.js';
import { toast } from '../util/toast.js';

const ended = (d) => d.status === 'done' || d.status === 'stopped';
const POOL_DEBOUNCE_MS = 800; // the stepper sends one request this long after the last click
const pending = new Map(); // pid -> { value, timer, sent }: a pool value the user chose that the panel data does not show yet
export const busy = new Set(); // pipelines with a control request in flight: their controls stay disabled until it answers (the state comes only from the next panel update)
// The pool value the user chose and the panel data does not show yet, null when none: the Pipelines dialog reads it for its "Pool: auto|manual" line.
export const poolPendingOf = (pid) => pending.get(pid)?.value ?? null;

// The pool stepper, shared by the panel head and the Pipelines dialog. Clicks change the shown number at once and send nothing; the last value goes out after POOL_DEBOUNCE_MS. Each click starts from the shown number, never from d.pool, which may be stale. A manual value on an autoscaled pipeline turns the block amber (Auto hands it back). `label` false drops the "Pool size" text (the dialog writes its own pool line). `draft` is the dialog's staged batch: with it every click and commit lands in the batch and nothing sends until the batch's own Confirm.
export function poolStepper(d, lock, redraw, { label = true, draft = null } = {}) {
  if (draft) { // staged mode: the batch owns the value, the pending path never runs
    const shown = draft.value ?? d.pool;
    const stage = (v) => { draft.set(Math.min(d.poolMax, Math.max(1, v))); };
    const step = (glyph, aria, delta, bound, why) => {
      const b = h('button', 'pn-step-b', h('span', 'pn-step-g', glyph)); b.type = 'button'; b.setAttribute('aria-label', aria); b.dataset.fk = `b:${aria}`;
      const atBound = shown === bound; b.disabled = lock || atBound; if (atBound) b.title = why;
      b.onclick = () => { stage(shown + delta); };
      return b;
    };
    const n = h('input', `pn-step-n${draft.value != null ? ' pend' : ''}`);
    n.type = 'text'; n.inputMode = 'numeric'; n.value = String(shown);
    n.setAttribute('aria-label', 'Pool size'); n.dataset.fk = 'b:pool-size'; n.disabled = lock;
    n.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); n.blur(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); n.value = String(shown); n.blur(); }
    });
    n.addEventListener('blur', () => {
      const v = /^\d+$/.test(n.value.trim()) ? Number(n.value.trim()) : NaN;
      if (v !== shown && Number.isInteger(v) && v >= 1 && v <= d.poolMax) stage(v);
      else n.value = String(shown);
    });
    const manual = !!d.autoscale && (d.autoscale === 'suspended' || draft.value != null);
    const box = h('span', `pn-step${manual ? ' manual' : ''}`, ...(label ? [h('span', 'pn-step-l', 'Pool size')] : []), step('\u2212', 'Pool: decrease', -1, 1, 'At the minimum (1)'), n, step('+', 'Pool: increase', 1, d.poolMax, `At the maximum (${d.poolMax})`));
    box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Pool size');
    if (d.inFlight > d.pool) box.title = `${d.inFlight} running now, draining to ${d.pool}`;
    else if (d.autoscale) box.title = manual ? 'A manual value suspended autoscale: Auto hands the pool back' : 'Autoscale owns the pool';
    return box;
  }
  const pend = pending.get(d.pid);
  if (pend?.sent && d.pool === pend.value) { pending.delete(d.pid); } // the panel update arrived: the server value is the shown one again
  const shown = pending.get(d.pid)?.value ?? d.pool;
  const send = async (pid) => {
    const p = pending.get(pid), cur = panelMap.get(`pipeline:${pid}`)?.panel.data.pool;
    if (!p) return;
    if (p.value === cur) { pending.delete(pid); return redraw(); } // back to the server value: nothing to send
    p.sent = true;
    const r = await wsPost(`/api/pipelines/${pid}/pool`, { ws: WS, value: p.value }).catch((e) => ({ ok: false, status: 0, text: e.message }));
    if (!r.ok) { pending.delete(pid); redraw(); toast(`Could not set the pool: ${r.status ? `${r.status} ` : ''}${r.text}`); }
    else setTimeout(() => { if (pending.get(pid)?.sent) { pending.delete(pid); redraw(); } }, 3000); // the update did not come: show what the panel has
  };
  const step = (label, aria, delta, bound, why) => {
    // the glyph rides its own span so the dialog's CSS can optically center the ink in the cell
    const b = h('button', 'pn-step-b', h('span', 'pn-step-g', label)); b.type = 'button'; b.setAttribute('aria-label', aria); b.dataset.fk = `b:${aria}`;
    const atBound = shown === bound; b.disabled = lock || atBound; if (atBound) b.title = why;
    b.onclick = () => {
      const p = pending.get(d.pid) ?? {}, value = Math.min(d.poolMax, Math.max(1, (p.value ?? d.pool) + delta));
      clearTimeout(p.timer);
      pending.set(d.pid, { value, timer: setTimeout(() => send(d.pid), POOL_DEBOUNCE_MS) });
      redraw();
    };
    return b;
  };
  const manual = !!d.autoscale && (d.autoscale === 'suspended' || pending.has(d.pid));
  // The AUTO tag of the panel head: cyan while autoscale owns the pool, gone once a manual value suspends it (the dialog writes its own pool line, so label false drops it too)
  const autoTag = label && d.autoscale === 'active' && !pending.has(d.pid) ? Object.assign(h('span', 'pn-auto', 'AUTO'), { title: 'Autoscale owns the pool' }) : null;
  // The number cell is an editable field: Enter or blur commits a whole number inside [1, poolMax] through the same pending+debounce path a +/- click takes; digits only (Number.parseInt would read "60abc" as 60); Escape, an empty, junk or out-of-range value restores the number the row showed before the edit (the server value once its request landed).
  const n = h('input', `pn-step-n${pending.has(d.pid) ? ' pend' : ''}`);
  n.type = 'text';
  n.inputMode = 'numeric';
  n.value = String(shown);
  n.setAttribute('aria-label', 'Pool size');
  n.dataset.fk = 'b:pool-size';
  n.disabled = lock;
  n.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); n.blur(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); n.value = String(shown); n.blur(); }
  });
  n.addEventListener('blur', () => {
    const v = /^\d+$/.test(n.value.trim()) ? Number(n.value.trim()) : NaN; // digits only: junk restores the shown number, it never commits as a prefix
    if (v !== shown && Number.isInteger(v) && v >= 1 && v <= d.poolMax) {
      const p = pending.get(d.pid) ?? {};
      clearTimeout(p.timer);
      pending.set(d.pid, { value: v, timer: setTimeout(() => send(d.pid), POOL_DEBOUNCE_MS) });
      redraw();
    } else n.value = String(shown);
  });
  const box = h('span', `pn-step${manual ? ' manual' : ''}`, ...(label ? [h('span', 'pn-step-l', 'Pool size'), ...(autoTag ? [autoTag] : [])] : []), step('\u2212', 'Pool: decrease', -1, 1, 'At the minimum (1)'), n, step('+', 'Pool: increase', 1, d.poolMax, `At the maximum (${d.poolMax})`));
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Pool size');
  if (d.inFlight > d.pool) box.title = `${d.inFlight} running now, draining to ${d.pool}`;
  else if (d.autoscale) box.title = manual ? 'A manual value suspended autoscale: Auto hands the pool back' : 'Autoscale owns the pool';
  return box;
}

// The Auto button of a suspended autoscale: clicks post {auto: true}, autoscale owns the pool again and the button goes. Only a spec with a pool_autoscale section ever shows it.
export function autoHandback(d, lock, redraw) {
  if (d.autoscale !== 'suspended') return null;
  const b = pnBtn('Auto', async () => {
    busy.add(d.pid); redraw();
    const r = await wsPost(`/api/pipelines/${d.pid}/pool`, { ws: WS, auto: true }).catch((e) => ({ ok: false, status: 0, text: e.message }));
    busy.delete(d.pid); redraw();
    if (!r.ok) toast(`Could not hand the pool back to autoscale: ${r.status ? `${r.status} ` : ''}${r.text}`);
  }, `Hand the pool of pipeline ${d.pid} back to autoscale`);
  b.classList.add('pri'); b.disabled = lock;
  return b;
}

// One panel per pipeline, beside Jobs. Item lines come from the server (src/pipeline/pipeline.ts panelViews); the run an item waits on is the row the jobs panel holds for it.
export const pipeline = {
  rank: 15,
  rowSel: 'li.jr',
  zoneRows: 6, // the auto height of the zone: 6 rows, else the content
  sumKeepOrder: true, // the summary order is the one summary() returns: "N needs you" first, "paused" after the counts
  sumFit: true, // every summary chip renders while the head row has room; the tail folds into "+N" by measured width (fitSum), never by count
  summary(d) {
    const parts = [];
    if (ended(d)) parts.push({ n: 0, word: d.status, sev: 'n' });
    if (d.escalated > 0) parts.push({ n: d.escalated, word: 'needs you', sev: 'warn' });
    if (d.inFlight > 0) parts.push({ n: d.inFlight, word: 'running', sev: 'ok' });
    if (d.queued > 0) parts.push({ n: d.queued, word: 'queued', sev: 'n' });
    if (d.done > 0) parts.push({ n: d.done, word: 'done', sev: 'n' });
    if (d.status === 'paused') parts.push({ n: 0, word: 'paused', sev: 'warn' });
    if (d.skipped > 0) parts.push({ n: d.skipped, word: 'skipped', sev: 'n' });
    if (d.total > 0) parts.push({ n: d.total, word: 'total', sev: 'n' });
    if (d.goal !== 'all' && d.goal !== d.total) parts.push({ n: 0, word: `goal ${d.goal}`, sev: 'n' });
    if (!parts.length) parts.push({ n: 0, word: d.status, sev: d.status === 'running' ? 'ok' : 'n' });
    return parts;
  },
  tip: (d, sum) => (d.status === 'paused' && d.note ? `${sum}\n${d.note}` : sum), // the whole reason, also for a folded panel
  collapsed: (d) => d.status === 'done' || d.status === 'stopped' || [...panelMap.values()].filter((p) => p.panel.kind === 'pipeline').length > 1, // several pipelines: all folded until opened
  // Pause or Resume, and the pool stepper (expanded only). Each request goes to /api/pipelines/<pid>/<action>; errors show as a toast.
  buttons(d, status, act, ctx) {
    // A run that started with an older spec format version gets a chip, also once ended; none for a current one.
    const sv = d.specVersion, chip = sv ? [Object.assign(h('span', 'pn-ver', `spec v${sv.started}`), { title: `started with spec version ${sv.started}; current is ${sv.current}; see docs/FORMAT-CHANGES.md` })] : [];
    if (ended(d)) return chip;
    const lock = busy.has(d.pid), paused = d.status === 'paused';
    // The panel entry may be replaced by an update while the request runs: draw the current one, not the one this render belongs to.
    const redraw = () => { const p = panelMap.get(ctx.panelId); if (p) p.sig = ''; ui.schedulePanels(); };
    const run = async (action, args, what) => {
      const fk = document.activeElement?.dataset?.fk; // a disabled button cannot keep the focus: give it back when the request is answered
      busy.add(d.pid); redraw();
      const r = await wsPost(`/api/pipelines/${d.pid}/${action}`, { ws: WS, ...args }).catch((e) => ({ ok: false, status: 0, text: e.message }));
      busy.delete(d.pid); redraw();
      if (fk) setTimeout(() => [...document.querySelectorAll(`#panels [data-panel="${ctx.panelId}"] [data-fk]`)].find((e) => e.dataset.fk === fk)?.focus(), 0);
      if (!r.ok) toast(`Could not ${what}: ${r.status ? `${r.status} ` : ''}${r.text}`);
    };
    const verb = paused ? 'Resume' : 'Pause', main = pnBtn(verb, () => run(verb.toLowerCase(), {}, verb.toLowerCase()), `${verb} pipeline ${d.pid}`);
    main.dataset.fk = 'b:toggle'; main.disabled = lock; main.classList.toggle('pri', paused);
    const dlg = pnBtn('Pipelines', () => ui.openPipelines(d.pid), 'Open the Pipelines dialog'); // the header folds like every panel, so the dialog gets its own button
    if (ctx.collapsed) return [...chip, main, dlg];
    const auto = autoHandback(d, lock, redraw);
    return [...chip, main, poolStepper(d, lock, redraw), ...(auto ? [auto] : []), dlg];
  },
  render(el, d, status, act, ctx) {
    if (d.status === 'paused' && d.note) el.append(Object.assign(h('div', 'pn-note', d.note), { title: d.note })); // the full pause reason, who or what paused it
    const item = (i) => itemCells(d, i, { onDecide: () => ui.escalateItem(d.pid, i.id) });
    if (!d.items.length) { el.append(h('div', 'pn-empty', d.status === 'done' || d.status === 'stopped' ? 'No items.' : 'No items yet. Pipeline is idle.')); return; } // the queue and the finished items live in the Pipelines dialog, not here
    const ul = h('ul', 'pn-list pi-list'); ul.setAttribute('aria-label', `Pipeline ${d.pid}`);
    ul.append(...d.items.map(item)); // the server sends the escalated ones first
    tickDurAll(ul); // one tier for every running row of the list
    el.append(ul);
    colHead(el, ctx, colsFor('pipeline', d));
  },
};

// One row of the pipeline table: ticket, step, retry, steps, agent or run, title (with the reason of an escalated item on its second line), time, and the DECIDE button of an escalation in the actions track. Shared by the panel and the Pipelines dialog (the same grid). `o.onDecide` overrides what DECIDE runs.
export function itemCells(d, i, o = {}) {
  const cols = colsFor('pipeline', d).filter((c) => c.check), cell = (cls, ...c) => h('span', cls, ...c);
  const checkCell = (col) => {
    const c = i.checks?.find((x) => x.name === col.check);
    if (!c) return null; // the check is not active at this step: no cell
    const row = c.row, f = col.field, pr = row?.progress; // the live row rides the payload: the pipeline polls its checks itself
    const v = !row || row.stale ? undefined : f.startsWith('fields.') ? row.fields?.[f.slice(7)] : f === 'progress' ? (Number.isFinite(pr?.done) ? (Number.isFinite(pr.total) ? `${pr.done}/${pr.total}` : String(pr.done)) : undefined) : f === 'costUsd' ? (Number.isFinite(row.costUsd) ? `$${row.costUsd.toFixed(2)}` : undefined) : row[f];
    const num = f !== 'state' && v !== undefined && v !== '' && /^-?[$\d]/.test(String(v)); // numbers and money sit on the right (W10)
    const td = h('span', `pck${num ? ' num' : ''}${f === 'state' && JOB_STATES.has(v) ? ` ck-${v}` : ''}`, v === undefined || v === '' ? '-' : String(v)); // text only: the script's text is never markup
    td.dataset.ck = col.key; td.dataset.label = col.label;
    td.style.minWidth = `var(--ckmin-${col.key}, 0px)`; // colsApply zeroes this too once the user sizes the column
    td.style.gridColumn = `var(--g-${col.key})`; // the cell sits under its header: same track whatever the order, hidden columns and missing cells
    td.title = !row ? `${col.label}: no result yet` : row.stale ? `${col.label}: ${row.stale}` : row.error ? `${col.label}: ${row.error}` : v === undefined ? `${col.label}: no value` : `${col.label}: ${v}`;
    return td;
  };
  const run = !i.cut && i.state === 'running' && i.run ? i.run.row ?? null : null; // the live run rides the payload: the pipeline polls its watched ids itself
  const js = i.cut ? 'unknown' : i.state === 'escalated' ? 'waiting' : i.state === 'done' || i.state === 'skipped' ? 'done' : i.state === 'stopped' ? 'stopped' : run && JOB_STATES.has(run.state) ? run.state : i.queued ? 'queued' : 'running'; // queued: in line at a serial step, gray (amber is the needs-you color alone; the header's `queued` counts list items not added yet and `@add` items waiting)
  const li = h('li', `jr pi st-${js}`); li.dataset.item = i.id; li.dataset.key = `${d.pid}/${i.id}`; li.dataset.state = i.state;
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  let tk = null;
  if (i.ticket) { tk = i.link ? Object.assign(h('a', '', i.ticket), { href: i.link, target: '_blank', rel: 'noopener noreferrer' }) : cell('', i.ticket); tk.title = i.ticket; if (i.link) tk.dataset.fk = `a:${i.id}`; tk.className = 'ptk'; } // the full ticket reaches the DOM: the cell's clip chain (pipeline.css) cuts it visually when the column is narrow, the full text in the title
  else tk = cell('ptk'); // no ticket: the title lives in the Title column, never truncated in the ticket one
  const status = i.cut ? 'Interrupted by a restart' : i.state === 'escalated' ? i.step : i.state === 'done' || i.state === 'skipped' ? cap(i.state) : i.state === 'stopped' ? `Stopped at ${i.step}`
    : run?.state === 'failed' ? 'Run failed' : i.run ? i.run.source : i.step; // the bar shows the state: an escalated row names its step, never the words "needs you" (P5)
  const st = cell('pst', status), pt = Object.assign(cell(i.ticket ? 'pt' : 'pt ptl', i.title), { title: i.title }), l1 = h('div', 'l1', tk, pt), l2 = h('div', 'l2', st); // the title renders raw, verbatim: the full text also always the hover
  st.style.minWidth = 'var(--ckmin-status, 0px)'; // the content-sized Step column keeps its header label readable, like a check column
  if (i.reason) { pt.append(' · ', Object.assign(h('span', 'pwhy', i.reason), { title: i.reason })); pt.title = `${i.title ?? ''} · ${i.reason}`; } // the reason of an escalated item rides the Title cell's one line after the title, like a failed run's error: the cell's ellipsis clips, the full text in the title
  const chips = [];
  if (i.attempt > 1) chips.push(Object.assign(h('span', '', `retry ${i.attempt}/${i.max}`), { title: `Attempt ${i.attempt} of ${i.max}` }));
  if (i.healed) chips.push(Object.assign(h('span', '', `healed ${i.healed}`), { title: `Auto-healed ${i.healed} time${i.healed === 1 ? '' : 's'}: an escalate.rules step rule reran the item instead of escalating it` }));
  if (chips.length) l2.append(cell('prt', chips[0], ...(chips.length > 1 ? [' ', chips[1]] : []))); // one retry cell: both chips share its grid column
  if (run) {
    st.title = `${i.run.source}: run ${i.run.ref}${run.step ? ` · ${run.step}` : ''}`;
    l2.append(progCell(run.progress, JOB_STATES.has(run.state) ? run.state : js) ?? '');
    if (Date.parse(run.startedAt)) { const t = h('span', 'dur'); t.dataset.s = run.startedAt; if (run.finishedAt) t.dataset.f = run.finishedAt; tickDur(t); l1.append(t); }
    const sid = i.run.ref, ln = /^https?:\/\//i.test(run.link ?? '') ? run.link : '';
    const ref = ln ? Object.assign(h('a', '', sid), { href: ln, target: '_blank', rel: 'noopener noreferrer' }) : h('span', '', sid);
    ref.title = `${i.run.source}: run ${i.run.ref}`; if (ln) ref.dataset.fk = `r:${i.id}`;
    const who = cell('pwho', ref); if (run.srcLabel && run.srcLabel !== i.title && run.srcLabel !== run.watchLabel) who.append(Object.assign(h('span', 'plab', run.srcLabel), { title: run.srcLabel })); l2.append(who);
    // the failed run's error rides the item's one line in the Title cell: the cell's ellipsis clips it, the full text in the title
    if (run.state === 'failed' && run.error) { pt.append(' \u00b7 ', Object.assign(h('span', 'err', run.error), { title: run.error })); pt.title = `${i.title ?? ''} \u00b7 ${run.error}`; }
  } else if (i.state === 'running' && !i.cut && i.agent && agents.has(i.agent)) { const b = h('button', 'pa', i.agent); b.type = 'button'; b.dataset.fk = `g:${i.id}`; b.title = `Open agent ${i.agent}`; b.onclick = () => ui.select(i.agent); l2.append(cell('pwho', b)); }
  if (!run && i.state === 'running' && !i.cut && i.startedAt && Date.parse(i.startedAt)) { const t = h('span', 'dur'); t.dataset.s = i.startedAt; if (i.queued) t.dataset.w = 'in line'; tickDur(t); l1.append(t); } // an agent or script step: every running row carries a live duration, counting from the step's start the way a watched run counts from its own; a row in line at a serial step counts from when it entered the line and reads "in line Xm"
  for (const col of cols) l2.append(checkCell(col) ?? '');
  li.append(l1, l2);
  if (i.state === 'escalated' && (i.escTo ?? d.escalateTo) !== 'arbiter') { // this escalation is routed to the user too (an escalate.rules match may differ per item): the answer dialog is one click away
    const b = pnBtn('Decide', () => (o.onDecide ?? (() => ui.escalateItem(d.pid, i.id)))(), `Decide on ${i.id} of ${d.pid}`);
    b.classList.add('pdecide');
    li.append(b);
  }
  return li;
}
