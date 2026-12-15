import { colHead, colsFor } from './columns.js';
import { checkRow, JOB_STATES, pnBtn, progCell, tickDur, watchedRun } from './jobrows.js';
import { wsPost } from '../api.js';
import { agents, panelMap, WS } from '../state.js';
import { ui } from '../ui.js';
import { h } from '../util/dom.js';
import { note, toast } from '../util/toast.js';

const PIPELINE_SOURCE = '@pipelines'; // the parent key of a row for an item: @pipelines:<pid>/<item>
const ended = (d) => d.status === 'done' || d.status === 'stopped';
const POOL_DEBOUNCE_MS = 800; // the stepper sends one request this long after the last click
const pending = new Map(); // pid -> { value, timer, sent }: a pool value the user chose that the panel data does not show yet
const ARM_MS = 3000, ARM_GUARD_MS = 300; // Reload asks twice: the first click arms it for ARM_MS, a second click within ARM_GUARD_MS of arming is a double click and is ignored
const armed = new Map(); // pid -> { at, timer }: Reload waits for its confirming click
const busy = new Set(); // pipelines with a control request in flight: their controls stay disabled until it answers (the state comes only from the next panel update)

// One panel per pipeline, beside Jobs. Item lines come from the server (src/pipeline/pipeline.ts panelViews); the run an item waits on is the row the jobs panel holds for it.
export const pipeline = {
  rank: 15,
  summary(d) {
    const pool = !ended(d) && d.pool > 0 && `pool ${d.pool}${d.status === 'running' && d.inFlight > d.pool ? ' (draining)' : ''}`; // before the counts: a narrow head cuts the end of the summary
    return [ended(d) ? d.status : d.status === 'paused' && 'paused', pool, d.inFlight > 0 && `${d.inFlight} in progress`, d.escalated > 0 && `${d.escalated} needs you`,
      d.done > 0 && `${d.done} done`, d.skipped > 0 && `${d.skipped} skipped`, d.queued > 0 && `${d.queued} queued`, d.total > 0 && `${d.total} total`, d.goal !== 'all' && d.goal !== d.total && `goal ${d.goal}`, d.status === 'paused' && d.note && d.note.split(/[;:]/)[0]].filter(Boolean).join(' · '); // the reason last: a narrow head cuts it first
  },
  deps: (d) => (d.columns?.length ? [...d.items, ...d.finished].flatMap((i) => (i.checks ?? []).map((c) => { const r = checkRow(`${PIPELINE_SOURCE}:${d.pid}/${i.id}`, c.name); return r && [r.state, r.stale, r.error, r.fields, r.progress, r.costUsd, r.detail, r.step]; })) : undefined), // the cells read the check rows of the jobs panel: a change in what they show redraws this panel (not asOf or changedAt, which move every poll)
  tip: (d, sum) => (d.status === 'paused' && d.note ? `${sum}\n${d.note}` : sum), // the whole reason, also for a folded panel
  collapsed: (d) => d.status === 'done' || d.status === 'stopped' || [...panelMap.values()].filter((p) => p.panel.kind === 'pipeline').length > 1, // several pipelines: all folded until opened
  // Pause or Resume, and the pool stepper (expanded only). Each request goes through the panel action; errors show as a toast.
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
      const r = await wsPost('/panels/action', { ws: WS, panelId: ctx.panelId, action, ...args }).catch((e) => ({ ok: false, status: 0, text: e.message }));
      busy.delete(d.pid); redraw();
      if (fk) setTimeout(() => [...document.querySelectorAll(`#panels [data-panel="${ctx.panelId}"] [data-fk]`)].find((e) => e.dataset.fk === fk)?.focus(), 0);
      if (!r.ok) toast(`Could not ${what}: ${r.status ? `${r.status} ` : ''}${r.text}`);
      else if (action === 'reload' && 'json' in r && r.json) (r.json.includes('\n') ? toast : note)(r.json); // the server text: one line is plain status (brief note); extra lines are warnings (toast stays until read)
    };
    const verb = paused ? 'Resume' : 'Pause', main = pnBtn(verb, () => run(verb.toLowerCase(), {}, verb.toLowerCase()), `${verb} pipeline ${d.pid}`);
    main.dataset.fk = 'b:toggle'; main.disabled = lock; main.classList.toggle('pri', paused);
    // Reload reads the spec file again, like pipeline_start {reload}. It asks twice: the first click only arms it.
    const disarm = () => { const a = armed.get(d.pid); if (!a) return; clearTimeout(a.timer); armed.delete(d.pid); redraw(); };
    const paint = () => { reload.textContent = 'Confirm?'; reload.classList.add('armed'); reload.setAttribute('aria-label', `Confirm reload of the spec of pipeline ${d.pid}`); reload.title = 'Click again to read the spec file and apply it'; };
    const onReload = () => {
      const a = armed.get(d.pid);
      if (!a) { armed.set(d.pid, { at: Date.now(), timer: setTimeout(disarm, ARM_MS) }); paint(); return; } // in place: a redraw would drop the focus
      if (Date.now() - a.at < ARM_GUARD_MS) return;
      clearTimeout(a.timer); armed.delete(d.pid); run('reload', {}, 'reload');
    };
    const reload = pnBtn('Reload', onReload, `Reload the spec of pipeline ${d.pid}`);
    reload.dataset.fk = 'b:reload'; reload.disabled = lock; reload.classList.add('rl');
    if (armed.has(d.pid) && !lock) paint();
    else reload.title = lock ? 'Waiting for the server' : 'Read the spec file again and apply it (asks to confirm)';
    reload.onblur = () => setTimeout(() => { if (reload.isConnected) disarm(); }, 0); // a redraw blurs the old button before it detaches (still connected): only a button that is still there a tick later lost the focus for real
    reload.onmouseleave = disarm;
    reload.onkeydown = (e) => {
      if (e.key === 'Enter' && e.repeat) e.preventDefault(); // holding Enter must not confirm
      else if (e.key === 'Escape' && armed.has(d.pid)) { e.stopPropagation(); disarm(); }
    };
    if (ctx.collapsed) return [...chip, main, reload];
    // Clicks change the shown number at once and send nothing; the last value goes out after POOL_DEBOUNCE_MS. Each click starts from the shown number, never from d.pool, which may be stale.
    const pend = pending.get(d.pid);
    if (pend?.sent && d.pool === pend.value) { pending.delete(d.pid); } // the panel update arrived: the server value is the shown one again
    const shown = pending.get(d.pid)?.value ?? d.pool;
    const send = async (pid, panelId) => {
      const p = pending.get(pid), cur = panelMap.get(panelId)?.panel.data.pool;
      if (!p) return;
      if (p.value === cur) { pending.delete(pid); return redraw(); } // back to the server value: nothing to send
      p.sent = true;
      const r = await wsPost('/panels/action', { ws: WS, panelId, action: 'pool', pool: p.value }).catch((e) => ({ ok: false, status: 0, text: e.message }));
      if (!r.ok) { pending.delete(pid); redraw(); toast(`Could not set the pool: ${r.status ? `${r.status} ` : ''}${r.text}`); }
      else setTimeout(() => { if (pending.get(pid)?.sent) { pending.delete(pid); redraw(); } }, 3000); // the update did not come: show what the panel has
    };
    const step = (label, aria, delta, bound, why) => {
      const b = h('button', 'pn-step-b', label); b.type = 'button'; b.setAttribute('aria-label', aria); b.dataset.fk = `b:${aria}`;
      const atBound = shown === bound; b.disabled = lock || atBound; if (atBound) b.title = why;
      b.onclick = () => {
        const p = pending.get(d.pid) ?? {}, value = Math.min(d.poolMax, Math.max(1, (p.value ?? d.pool) + delta));
        clearTimeout(p.timer);
        pending.set(d.pid, { value, timer: setTimeout(() => send(d.pid, ctx.panelId), POOL_DEBOUNCE_MS) });
        redraw();
      };
      return b;
    };
    const n = h('output', `pn-step-n${pending.has(d.pid) ? ' pend' : ''}`, String(shown)), box = h('span', 'pn-step', h('span', 'pn-step-l', 'pool'), step('\u2212', 'Pool: decrease', -1, 1, 'At the minimum (1)'), n, step('+', 'Pool: increase', 1, d.poolMax, `At the maximum (${d.poolMax})`));
    box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Pool size');
    if (d.inFlight > d.pool) box.title = `${d.inFlight} running now, draining to ${d.pool}`;
    return [...chip, main, reload, box];
  },
  render(el, d, status, act, ctx) {
    if (d.status === 'paused' && d.note) el.append(h('div', 'pn-note', d.note));
    const cols = colsFor('pipeline', d).filter((c) => c.check), short = (t, n = 12) => (t.length > n ? `${t.slice(0, n - 1)}…` : t), cell = (cls, ...c) => h('span', cls, ...c);
    // One row in the cells of a job row: ticket (the only link besides the run id), status, retry, steps, agent or run, dim title, time (last). The status bar takes the colour of the matching job state.
    // The cell of one check column: the field of the item's check row as text. No row yet, a stale row or a missing field shows a dash, the title says why.
    const checkCell = (i, col) => {
      if (!i.checks?.some((c) => c.name === col.check)) return null; // the check is not active at this step: no cell
      const row = checkRow(`${PIPELINE_SOURCE}:${d.pid}/${i.id}`, col.check), f = col.field, pr = row?.progress;
      const v = !row || row.stale ? undefined : f.startsWith('fields.') ? row.fields?.[f.slice(7)] : f === 'progress' ? (Number.isFinite(pr?.done) ? (Number.isFinite(pr.total) ? `${pr.done}/${pr.total}` : String(pr.done)) : undefined) : f === 'costUsd' ? (Number.isFinite(row.costUsd) ? `$${row.costUsd.toFixed(2)}` : undefined) : row[f];
      const td = h('span', `pck${f === 'state' && JOB_STATES.has(v) ? ` ck-${v}` : ''}`, v === undefined || v === '' ? '—' : String(v)); // text only: the script's text is never markup
      td.dataset.ck = col.key; td.dataset.label = col.label;
      td.style.minWidth = `var(--ckmin-${col.key}, calc(${col.label.length}ch + 20px))`; // an unsized column is as wide as its label (the header cuts a label wider than the values); colsApply zeroes this once the user sizes the column
      td.style.gridColumn = `var(--g-${col.key})`; // the cell sits under its header: same track whatever the order, hidden columns and missing cells
      td.title = !row ? `${col.label}: no result yet` : row.stale ? `${col.label}: ${row.stale}` : row.error ? `${col.label}: ${row.error}` : v === undefined ? `${col.label}: no value` : `${col.label}: ${v}`;
      return td;
    };
    const item = (i) => {
      const run = !i.cut && i.state === 'running' && i.run ? watchedRun(i.run.source, i.run.ref) : null;
      const js = i.cut ? 'unknown' : i.state === 'escalated' ? 'waiting' : i.state === 'done' || i.state === 'skipped' ? 'done' : i.state === 'stopped' ? 'stopped' : run && JOB_STATES.has(run.state) ? run.state : i.queued ? 'queued' : 'running'; // queued: in line at a serial step, amber (the header's `queued` counts list items not added yet and `@add` items waiting)
      const li = h('li', `jr pi st-${js}`); li.dataset.item = i.id; li.dataset.key = `${d.pid}/${i.id}`; li.dataset.state = i.state;
      const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
      let tk;
      if (i.ticket) { tk = i.link ? Object.assign(h('a', '', short(i.ticket, 18)), { href: i.link, target: '_blank', rel: 'noopener noreferrer' }) : cell('', short(i.ticket, 18)); tk.title = i.ticket; if (i.link) tk.dataset.fk = `a:${i.id}`; tk.className = 'ptk'; }
      else tk = Object.assign(h('span', 'ptk ptl', i.title), { title: i.title });
      const status = i.cut ? 'Interrupted by a restart' : i.state === 'escalated' ? 'needs you' : i.state === 'done' || i.state === 'skipped' ? cap(i.state) : i.state === 'stopped' ? `Stopped at ${i.step}`
        : run?.state === 'failed' ? 'Run failed' : i.run ? i.run.source : i.step; // the bar shows the state: the cell names only the step or the watched source
      const st = cell('pst', status), l1 = h('div', 'l1', tk, i.ticket ? Object.assign(cell('pt', i.title), { title: i.title }) : cell('pt')), l2 = h('div', 'l2', st);
      if (i.attempt > 1) l2.append(Object.assign(cell('prt', `retry ${i.attempt}/${i.max}`), { title: `Attempt ${i.attempt} of ${i.max}` }));
      if (run) {
        st.title = `${i.run.source}: run ${i.run.ref}${run.step ? ` · ${run.step}` : ''}`;
        l2.append(progCell(run.progress) ?? '');
        if (Date.parse(run.startedAt)) { const t = h('span', 'dur'); t.dataset.s = run.startedAt; if (run.finishedAt) t.dataset.f = run.finishedAt; tickDur(t); l1.append(t); }
        const sid = i.run.ref, ln = /^https?:\/\//i.test(run.link ?? '') ? run.link : '';
        const ref = ln ? Object.assign(h('a', '', sid), { href: ln, target: '_blank', rel: 'noopener noreferrer' }) : h('span', '', sid);
        ref.title = `${i.run.source}: run ${i.run.ref}`; if (ln) ref.dataset.fk = `r:${i.id}`;
        const who = cell('pwho', ref); if (run.srcLabel && run.srcLabel !== i.title && run.srcLabel !== run.watchLabel) who.append(Object.assign(h('span', 'plab', run.srcLabel), { title: run.srcLabel })); l2.append(who);
        if (run.state === 'failed' && run.error) l2.append(cell('err', run.error));
      } else if (i.state === 'running' && !i.cut && i.agent && agents.has(i.agent)) { const b = h('button', 'pa', i.agent); b.type = 'button'; b.dataset.fk = `g:${i.id}`; b.title = `Open agent ${i.agent}`; b.onclick = () => ui.select(i.agent); l2.append(cell('pwho', b)); }
      for (const col of cols) l2.append(checkCell(i, col) ?? '');
      li.append(l1, l2);
      if (i.reason) li.append(h('div', 'pneed', i.reason));
      return li;
    };
    if (!d.items.length && !d.finishedCount) { el.append(h('div', 'pn-empty', d.status === 'done' || d.status === 'stopped' ? 'No items.' : 'No items yet. Pipeline is idle.')); return; }
    const ul = h('ul', 'pn-list pi-list'); ul.setAttribute('aria-label', `Pipeline ${d.pid}`);
    ul.append(...d.items.map(item)); // the server sends the escalated ones first
    if (ul.children.length) el.append(ul);
    if (d.finishedCount) {
      const open = !!ctx.ui.doneOpen, b = h('button', 'pd', `${open ? '▾' : '▸'} ${d.skipped > 0 ? `${d.finishedCount} finished (${d.done} done, ${d.skipped} skipped)` : `${d.finishedCount} done`}`); b.type = 'button'; b.dataset.fk = 'done'; b.setAttribute('aria-expanded', String(open));
      b.onclick = () => { ctx.setUi({ doneOpen: !open }); ctx.rerender(); };
      el.append(b);
      if (open) { const dl = h('ul', 'pn-list pi-list'); dl.append(...d.finished.map(item)); if (d.finishedCount > d.finished.length) dl.append(h('li', 'pn-empty', `${d.finishedCount - d.finished.length} older not shown`)); el.append(dl); }
    }
    colHead(el, ctx, colsFor('pipeline', d));
  },
};
