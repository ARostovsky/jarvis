import { postJson } from './api.js';
import { panelMap, WS } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { autoHandback, busy, poolStepper } from './panels/pipeline.js';
import { JOB_STATES, checkRow, pnBtn, progCell, watchedRun } from './panels/jobrows.js';

// The Pipelines dialog (variant B): opened by a click on a pipeline panel head. The left rail lists the workspace's
// pipelines and the spec catalog with Start; the right side shows one pipeline in full: the passive step overview,
// the escalated items with their answers, the items in progress, the queue with its "add next" control and the
// finished group. The panel keeps a summary role; the dialog holds the whole pipeline.
const PIPELINE_SOURCE = '@pipelines'; // the parent key of a row for an item: @pipelines:<pid>/<item>
const ended = (d) => d.status === 'done' || d.status === 'stopped';
const OVERVIEW_EVERY_MS = 2000; // the catalog is refetched at most this often while the dialog is open
const ARM_MS = 3000, ARM_GUARD_MS = 300; // "Add next from queue" asks twice while paused: the first click arms it, a second click within ARM_GUARD_MS of arming is a double click and is ignored

let sel = null; // the pid whose full view is shown
let overview = { specs: [], pipelines: [] }; // GET /api/pipelines: the catalog and the running pipelines
let overviewAt = 0, overviewBusy = false;
const armedNext = new Set(), armedNextAt = new Map(); // pids whose add-next button waits for its confirming click (paused only) and when it was armed
const finOpen = new Set(); // pids whose finished group is expanded
const starting = new Set(); // spec names with a Start request in flight

const dataOf = (pid) => panelMap.get(`pipeline:${pid}`)?.panel.data;

async function fetchOverview() {
  if (overviewBusy || Date.now() - overviewAt < OVERVIEW_EVERY_MS) return;
  overviewBusy = true;
  try {
    const r = await fetch(`/api/pipelines?ws=${encodeURIComponent(WS)}`);
    if (r.ok) overview = await r.json();
  } catch { /* a failed fetch keeps the last catalog; the next tick tries again */ }
  overviewBusy = false;
  overviewAt = Date.now();
}

// One control request to /api/pipelines/<pid>/<action>: the buttons lock while it runs (the busy set is shared with the panel), errors show as a toast, the server's answer line as a note.
async function control(d, action, args, what, redraw, ok) {
  busy.add(d.pid); redraw();
  const r = await postJson(`/api/pipelines/${d.pid}/${action}`, { ws: WS, ...args }).catch((e) => e);
  busy.delete(d.pid); redraw();
  if (r instanceof Error || !r.ok) { const text = r instanceof Error ? r.message : r.ok === undefined ? '' : await r.text(); return void toast(`Could not ${what}: ${!(r instanceof Error) && r.status ? `${r.status} ` : ''}${text}`); }
  const raw = await r.text().catch(() => '');
  // Every action answers JSON: a plain string (pause, next, the resolve lines) shown as written, an object only from resume: {status: 'running'} says nothing (the redraw shows it), a pause note says why it paused again.
  let text = raw;
  try { const o = JSON.parse(raw); text = typeof o === 'string' ? o : o.note ? `paused again: ${o.note}` : ''; } catch { /* not JSON: keep the raw text */ }
  if (text && !text.includes('\n')) note(text); // one plain line is a status note; more would be warnings the toast should hold
  else if (text) toast(text);
  ok?.();
}

// The answers of an escalated item, one row of buttons: retry, skip, a move to any step, resolve done with a note, rerun.
function answerBox(d, i, redraw, after) {
  if ((i.escTo ?? d.escalateTo) === 'arbiter') return null; // the arbiter answers this one (an escalate.rules match may route items differently): the UI holds no buttons
  const answer = (body) => control(d, 'resolve', { item: i.id, ...body }, `answer item ${i.id} of pipeline ${d.pid}`, redraw, after);
  const mk = (label, fn, aria) => { const b = pnBtn(label, fn, aria ?? `${label} item ${i.id} of pipeline ${d.pid}`); b.disabled = busy.has(d.pid); return b; };
  const box = h('div', 'rowbtns',
    mk('Retry', () => answer({ action: 'retry' })),
    mk('Skip', () => answer({ action: 'skip' })));
  // Move to a step: the step picker appears in place of the button
  const move = mk('Move to a step', () => {
    const sel_ = h('select');
    sel_.setAttribute('aria-label', `The step to move item ${i.id} of pipeline ${d.pid} to`);
    for (const s of d.flow ?? []) sel_.append(Object.assign(document.createElement('option'), { value: s.name, textContent: s.name }));
    const go = pnBtn('Move', () => answer({ action: 'step', step: sel_.value }), `Move item ${i.id} of pipeline ${d.pid} to a step`);
    go.disabled = busy.has(d.pid);
    box.replaceChildren(sel_, go);
    sel_.focus();
  });
  // Resolve done needs a note: the field appears in place of the button
  const done = mk('Resolve done', () => {
    const inp = document.createElement('input');
    inp.placeholder = 'Why this item is done without a step agent';
    inp.setAttribute('aria-label', `Why item ${i.id} of pipeline ${d.pid} is done`);
    const go = pnBtn('Done', () => inp.value.trim() ? answer({ action: 'done', note: inp.value.trim() }) : inp.focus(), `Resolve item ${i.id} of pipeline ${d.pid} as done`);
    go.disabled = busy.has(d.pid);
    box.replaceChildren(inp, go);
    inp.focus();
  });
  box.append(move, done, mk('Rerun', () => answer({ action: 'rerun' })));
  return box;
}

// One item row of the dialog: state, step, attempts, the run it waits on, its checks and its reason. Passive except the answers of an escalated item.
function itemRow(d, i, redraw) {
  const run = !i.cut && i.state === 'running' && i.run ? watchedRun(i.run.source, i.run.ref) : null;
  const js = i.cut ? 'unknown' : i.state === 'escalated' ? 'waiting' : i.state === 'done' || i.state === 'skipped' ? 'done' : i.state === 'stopped' ? 'stopped' : run && JOB_STATES.has(run.state) ? run.state : i.queued ? 'queued' : 'running';
  const li = h('li', `jr pi st-${js}`); li.dataset.item = i.id; li.dataset.state = i.state;
  let tk;
  if (i.ticket) {
    tk = i.link ? Object.assign(h('a', 'ptk', i.ticket), { href: i.link, target: '_blank', rel: 'noopener noreferrer' }) : h('span', 'ptk', i.ticket);
    tk.title = i.ticket;
  } else tk = Object.assign(h('span', 'ptk ptl', i.title), { title: i.title });
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const status = i.cut ? 'Interrupted by a restart' : i.state === 'escalated' ? 'needs you' : i.state === 'done' || i.state === 'skipped' ? cap(i.state) : i.state === 'stopped' ? `Stopped at ${i.step}` : run?.state === 'failed' ? 'Run failed' : i.run ? i.run.source : i.step;
  const st = h('span', 'pst', status), l1 = h('div', 'l1', tk, i.ticket ? Object.assign(h('span', 'pt', i.title), { title: i.title }) : h('span', 'pt')), l2 = h('div', 'l2', st);
  if (i.attempt > 1) l2.append(Object.assign(h('span', 'prt', `attempt ${i.attempt} of ${i.max}`), { title: `Attempt ${i.attempt} of ${i.max}` }));
  if (run) {
    l2.append(progCell(run.progress) ?? '');
    const ref = /^https?:\/\//i.test(run.link ?? '') ? Object.assign(h('a', '', i.run.ref), { href: run.link, target: '_blank', rel: 'noopener noreferrer' }) : h('span', '', i.run.ref);
    ref.title = `${i.run.source}: run ${i.run.ref}`;
    l2.append(h('span', 'pwho', ref));
    if (run.state === 'failed' && run.error) l2.append(h('span', 'err', run.error));
  }
  for (const c of i.checks ?? []) { // the checks active at this step: their latest row in the jobs panel, as text
    const r = checkRow(`${PIPELINE_SOURCE}:${d.pid}/${i.id}`, c.name);
    l2.append(h('span', 'pck', `${c.name}: ${r && !r.stale ? r.state : 'no result yet'}`));
  }
  li.append(l1, l2);
  if (i.reason) li.append(h('div', 'pneed', i.reason));
  const answers = i.state === 'escalated' ? answerBox(d, i, redraw) : null;
  if (answers) li.append(answers);
  return li;
}

// The passive step overview: the spec's steps in flow order with how many items sit at each. Nothing here is clickable.
function flowView(d) {
  if (!d.flow?.length) return null;
  const firstBusy = d.flow.findIndex((s) => s.at > 0);
  return h('div', 'pl-flow', ...d.flow.flatMap((s, n) => {
    const cls = s.at > 0 ? 'run' : firstBusy >= 0 && n < firstBusy ? 'done' : '';
    return [...(n ? [h('span', 'pl-farrow')] : []), Object.assign(h('div', `pl-fstep${cls ? ` ${cls}` : ''}`, h('span', 's', s.name), h('span', 'm', s.at > 0 ? `${s.at} in this step` : cls === 'done' ? 'past' : 'waiting')), { title: `Step ${s.name}` })];
  }));
}

// The whole right side: one pipeline in full. Empty while no pipeline is selected or its panel data is gone.
function viewOf(d, redraw) {
  const paused = d.status === 'paused', lock = busy.has(d.pid);
  const sum = [d.goal !== 'all' && `goal ${d.goal}`, d.escalated > 0 && `${d.escalated} needs you`, d.inFlight > 0 && `${d.inFlight} in progress`, d.done > 0 && `${d.done} done`, d.skipped > 0 && `${d.skipped} skipped`, d.queued > 0 && `${d.queued} queued`, d.total > 0 && `${d.total} total`].filter(Boolean).join(' · ');
  const verb = paused ? 'Resume' : 'Pause';
  const head = h('div', 'pl-head',
    h('h4', '', d.pid),
    d.autoscale === 'active' && h('span', 'pl-chip auto', 'auto'),
    h('span', 'pl-sum', sum));
  if (!ended(d)) {
    const pause = pnBtn(verb, () => control(d, verb.toLowerCase(), {}, verb.toLowerCase(), redraw), `${verb} pipeline ${d.pid}`);
    pause.disabled = lock; pause.classList.toggle('pri', paused);
    head.append(pause, poolStepper(d, lock, redraw));
    const auto = autoHandback(d, lock, redraw);
    if (auto) head.append(auto);
  }
  if (d.note) head.append(h('span', 'pl-note', d.note.split(/[;:]/)[0]));
  const out = h('div', 'pl-view', head);
  // the passive step overview
  const flow = flowView(d);
  if (flow) out.append(h('div', '', h('div', 'pl-lbl', 'Steps', h('span', 'pl-soft', ' overview only, nothing here is clickable')), flow));
  // needs you: the escalated items with their question and their answers
  const esc = d.items.filter((i) => i.state === 'escalated');
  if (esc.length) out.append(h('div', 'pl-block atten', h('div', 'pl-lbl', `Needs you (${esc.length})`), h('ul', 'pn-list', ...esc.map((i) => itemRow(d, i, redraw)))));
  // in progress: what runs now
  const run = d.items.filter((i) => i.state !== 'escalated');
  if (run.length) out.append(h('div', '', h('div', 'pl-lbl', 'In progress'), h('ul', 'pn-list', ...run.map((i) => itemRow(d, i, redraw)))));
  // the queue: ids in order and the add-next control, armed while paused
  if (!ended(d)) {
    const q = h('ol', 'pl-q');
    for (const id of d.queueIds ?? []) q.append(h('li', '', h('span', 'id', id), h('span', 'ti', 'queued by hand, starts when the pool has room')));
    const box = h('div', 'pl-block', h('div', 'pl-lbl', 'Queue (ids in order)'), q);
    if (d.queueIds?.length) {
      const onArmed = () => {
        if (paused && !armedNext.has(d.pid)) { armedNext.add(d.pid); armedNextAt.set(d.pid, Date.now()); setTimeout(() => { armedNext.delete(d.pid); redraw(); }, ARM_MS); redraw(); return; } // armed in place: a redraw would drop the focus
        if (Date.now() - (armedNextAt.get(d.pid) ?? 0) < ARM_GUARD_MS) return; // a double click right after arming is one intent
        armedNext.delete(d.pid); armedNextAt.delete(d.pid);
        void control(d, 'next', {}, 'add the next item from the queue', redraw);
      };
      const next = pnBtn('Add next from queue', onArmed, `Start the head item of the queue of pipeline ${d.pid}`);
      next.disabled = lock;
      if (paused && armedNext.has(d.pid)) { next.textContent = 'Confirm?'; next.classList.add('armed'); next.setAttribute('aria-label', `Confirm: start the head item of the queue of pipeline ${d.pid}`); next.title = 'Click again to start the head queue item'; }
      else next.title = paused ? 'Starts the head queue item while paused; the first click only arms it' : 'Start the head item of the queue';
      box.append(h('div', 'pl-qact', next));
    } else box.append(h('div', 'pl-empty', 'The queue is empty.'));
    out.append(box);
  }
  // finished: what passed and what fell
  if (d.finishedCount) {
    const open = finOpen.has(d.pid);
    const headBtn = h('button', 'pl-fin', `${open ? '\u25be' : '\u25b8'} Finished ${d.finishedCount}: ${d.done} done, ${d.skipped} skipped`);
    headBtn.type = 'button';
    headBtn.setAttribute('aria-expanded', String(open));
    headBtn.onclick = () => { open ? finOpen.delete(d.pid) : finOpen.add(d.pid); redraw(); };
    const grp = h('div', 'pl-block', headBtn);
    if (open) {
      const ul = h('ul', 'pn-list', ...d.finished.map((i) => itemRow(d, i, redraw)));
      if (d.finishedCount > d.finished.length) ul.append(h('li', 'pl-empty', `${d.finishedCount - d.finished.length} older not shown`));
      grp.append(ul);
    }
    out.append(grp);
  }
  return out;
}

// The left rail: the pipelines of the workspace and the compact catalog with Start.
function railOf(redraw) {
  const rail = h('div', 'pl-rail', h('div', 'pl-cat-head', 'Pipelines'));
  for (const p of overview.pipelines) {
    const b = h('button', `pl-cat-item${p.pid === sel ? ' sel' : ''}${p.paused ? ' paused' : ''}`, h('i', `dot ${p.paused ? 'paused' : 'ok'}`), p.pid, h('span', 'st', p.paused ? 'paused' : 'running'));
    b.type = 'button'; b.title = `Show pipeline ${p.pid}`;
    b.onclick = () => { sel = p.pid; redraw(); };
    rail.append(b);
  }
  if (!overview.pipelines.length) rail.append(h('div', 'pl-empty', 'No pipeline is running.'));
  const starts = h('div', 'pl-starts', h('div', 'pl-cat-head', 'Start a pipeline'));
  for (const s of overview.specs) {
    const row = h('button', 'pl-start-row', h('i', `dot ${s.error ? 'bad' : s.outdated ? 'old' : 'ok'}`), h('span', 'nm', s.name), s.outdated && h('span', 'v', `v${s.version}`), h('span', 'btn', 'Start'));
    row.type = 'button'; row.dataset.spec = s.name;
    const start = () => {
      if (starting.has(s.name)) return; // one Start per spec while its request runs
      starting.add(s.name); redraw();
      postJson('/api/pipelines/start', { ws: WS, spec: s.name }).then(async (r) => {
        if (!r.ok) { toast(`Could not start ${s.name}: ${r.status ? `${r.status} ` : ''}${await r.text()}`); return; }
        const text = await r.text().catch(() => ''), m = /started (\S+)/.exec(text);
        if (m) sel = m[1];
        overviewAt = 0;
        await fetchOverview();
      }).catch((e) => toast(`Could not start ${s.name}: ${e.message}`)).finally(() => { starting.delete(s.name); redraw(); });
    };
    if (s.error) { row.disabled = true; row.title = `Invalid spec: ${s.error}`; row.append(h('span', 'why', s.error)); }
    else { row.title = `${s.steps} steps · source ${s.source} · goal ${s.goal}${s.description ? ` · ${s.description}` : ''}`; row.onclick = start; }
    if (starting.has(s.name)) row.disabled = true;
    starts.append(row);
  }
  if (!overview.specs.length) starts.append(h('div', 'pl-empty', 'No specs in the catalog.'));
  if (overview.more) starts.append(h('div', 'pl-empty', `${overview.more} more not listed`));
  rail.append(starts);
  return rail;
}

// Rebuilds the open dialog. The focused control keeps the focus: the redraws are frequent.
function render() {
  const dlg = $('pipelinesDlg');
  if (!dlg.open) return;
  const body = $('pipelinesBody');
  const fk = dlg.querySelector(':focus')?.dataset?.fk;
  const redraw = render;
  const d = sel ? dataOf(sel) : null;
  body.replaceChildren(railOf(redraw), d ? viewOf(d, redraw) : h('div', 'pl-view', h('div', 'pl-empty', sel ? `Pipeline ${sel} is not running here any more.` : 'Pick a pipeline on the left, or start one below.')));
  if (fk) dlg.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
}

export function openPipelines(pid = null) {
  if (pid) sel = pid;
  const dlg = $('pipelinesDlg');
  if (!dlg.open) dlg.showModal();
  void fetchOverview().then(render);
  render();
}

// Called from renderPanels: an open dialog follows the panel data.
export function pipelinesTick() {
  if (!$('pipelinesDlg').open) { armedNext.clear(); return; }
  void fetchOverview().then(render);
  render();
}

// The escalation dialog of one item: the question text and the allowed answers, each one POST to /resolve. First answer wins: the buttons lock while a request runs.
export function escalateItem(pid, item) {
  const d = dataOf(pid);
  if (!d) return;
  const i = d.items.find((x) => x.id === item);
  if (i?.state !== 'escalated') return;
  const dlg = $('escalateDlg');
  const redraw = () => { if (dlg.open) fill(); else ui.schedulePanels(); };
  const fill = () => {
    $('escTitle').textContent = `ESCALATION: ${item}`;
    const body = $('escBody');
    const fk = dlg.querySelector(':focus')?.dataset?.fk;
    body.replaceChildren(h('p', 'esc-meta', `pipeline ${d.pid} · step ${i.step}`), h('p', 'esc-q', i.reason ?? 'no reason given'), answerBox(d, i, redraw, () => dlg.close()));
    if (fk) dlg.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
  };
  fill();
  if (!dlg.open) dlg.showModal();
}

Object.assign(ui, { openPipelines, escalateItem });
