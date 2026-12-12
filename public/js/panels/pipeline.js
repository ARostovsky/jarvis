import { colHead, COLS } from './columns.js';
import { JOB_STATES, progCell, tickDur, watchedRun } from './jobrows.js';
import { agents, panelMap } from '../state.js';
import { ui } from '../ui.js';
import { h } from '../util/dom.js';

// One panel per pipeline, beside Jobs. Item lines come from the server (src/pipeline/pipeline.ts panelViews); the run an item waits on is the row the jobs panel holds for it.
export const pipeline = {
  rank: 15,
  summary(d) {
    const ended = d.status === 'done' || d.status === 'stopped';
    return [ended ? (d.status === 'done' ? 'done' : 'stopped') : d.status === 'paused' && 'paused', d.inFlight > 0 && `${d.inFlight} in progress`, d.escalated > 0 && `${d.escalated} needs you`,
      d.done > 0 && `${d.done} done`, d.skipped > 0 && `${d.skipped} skipped`, d.queued > 0 && `${d.queued} queued`, d.total > 0 && `${d.total} total`, d.goal !== 'all' && d.goal !== d.total && `goal ${d.goal}`, d.status === 'paused' && d.note && d.note.split('; resume the pipeline')[0]].filter(Boolean).join(' · ');
  },
  collapsed: (d) => d.status === 'done' || d.status === 'stopped' || [...panelMap.values()].filter((p) => p.panel.kind === 'pipeline').length > 1, // several pipelines: all folded until opened
  render(el, d, status, act, ctx) {
    const short = (t, n = 12) => (t.length > n ? `${t.slice(0, n - 1)}…` : t), cell = (cls, ...c) => h('span', cls, ...c);
    // One row in the cells of a job row: ticket (the only link besides the run id), status, retry, steps, agent or run, dim title, time (last). The status bar takes the colour of the matching job state.
    const item = (i) => {
      const run = !i.cut && i.state === 'running' && i.run ? watchedRun(i.run.source, i.run.ref) : null;
      const js = i.cut ? 'unknown' : i.state === 'escalated' ? 'waiting' : i.state === 'done' || i.state === 'skipped' ? 'done' : i.state === 'stopped' ? 'stopped' : run && JOB_STATES.has(run.state) ? run.state : i.queued ? 'queued' : 'running'; // queued: in line at a serial step, amber (the header's `queued` counts list items not added yet)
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
    colHead(el, ctx, COLS.pipeline);
  },
};
