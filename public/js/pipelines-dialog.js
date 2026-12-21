import { postJson, wsPost } from './api.js';
import { chip, mdRow, openDlg, switchRow } from './dlgkit.js';
import { panelMap, WS, wsNames } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { busy, poolPendingOf, poolStepper } from './panels/pipeline.js';
import { pnBtn, tickDur, tickDurAll, watchedRun } from './panels/jobrows.js';

// The Pipelines dialog: a master-detail like Runners. The list holds the running pipelines and the
// spec catalog (Start per spec, the "Disabled everywhere" switch in a spec's detail); the detail
// shows one pipeline in full: the step tabs that filter the item list, the escalated items with
// their answers, the one scrollable item list with its Running and Queued sections, and the
// finished group. Every action applies at once.
const ended = (d) => d.status === 'done' || d.status === 'stopped';
const OVERVIEW_EVERY_MS = 2000; // the catalog is refetched at most this often while the dialog is open
const ARM_MS = 3000, ARM_GUARD_MS = 300; // "Add next from queue" asks twice while paused: the first click arms it, a second click within ARM_GUARD_MS of arming is a double click and is ignored
const QUEUE_HEAD = 6; // the queue rows already visible before "Show all" unfolds the rest (Q41 A)

let sel = null; // the selected pid, or the selected spec name while selIsSpec
let selIsSpec = false;
const plTab = new Map(); // pid -> the step name a tab filters the list to; no entry = All
const queueOpen = new Set(); // pids whose queue section is unfolded to every row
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

// The who-decides line of an escalated item (C13): the arbiter case means read-only, no buttons.
const whoText = (d, i) => {
  const to = i.escTo ?? d.escalateTo;
  return to === 'user' ? 'Waiting for you' : to === 'both' ? 'Waiting for you or Jarvis (first answer wins)' : 'Waiting for Jarvis (arbiter)';
};

// The five answers of an escalated item, one shared box for the dialog and the escalation dialog:
// five equal columns, a hint under each button. Move to a step and Mark done replace the row in
// place (same height, no jump); Move restores the five answers on Cancel or Escape.
function answerBox(d, i, redraw, after) {
  if ((i.escTo ?? d.escalateTo) === 'arbiter') return null; // the arbiter answers this one (an escalate.rules match may route items differently): the UI holds no buttons
  const answer = (body) => control(d, 'resolve', { item: i.id, ...body }, `answer item ${i.id} of pipeline ${d.pid}`, redraw, after);
  const about = `item ${i.id} of pipeline ${d.pid}`;
  const mk = (label, hint, fn, aria) => {
    const b = h('button', 'btn', label);
    b.type = 'button';
    b.setAttribute('aria-label', aria ?? `${label} ${about}`);
    b.dataset.fk = `ans:${i.id}:${label}`;
    b.disabled = busy.has(d.pid);
    b.onclick = fn;
    return h('div', 'ans-col', b, h('span', 'ans-h', hint));
  };
  const box = h('div', 'ans');
  const back = (el) => { // back to the five answers, the focus on the control that opened the box
    const fresh = answerBox(d, i, redraw, after);
    el.replaceWith(fresh);
    fresh.querySelector(`[data-fk="${CSS.escape(`ans:${i.id}:Move to a step`)}"]`)?.focus();
  };
  box.append(
    mk('Retry', 'run the failed step again', () => answer({ action: 'retry' })),
    mk('Skip', 'pass the item on to the next step', () => answer({ action: 'skip' })),
    mk('Move to a step', 'pick any step to continue from', () => {
      const sel_ = h('select');
      sel_.setAttribute('aria-label', 'Move to step');
      for (const s of d.flow ?? []) sel_.append(Object.assign(document.createElement('option'), { value: s.name, textContent: s.name }));
      const go = h('button', 'btn pri', 'Move');
      go.type = 'button'; go.setAttribute('aria-label', `Move ${about} to a step`); go.disabled = busy.has(d.pid);
      go.onclick = () => answer({ action: 'step', step: sel_.value });
      const cancel = h('button', 'btn', 'Cancel');
      cancel.type = 'button'; cancel.setAttribute('aria-label', `Cancel moving ${about} to a step`);
      const mv = h('div', 'ans-move', h('span', 'ans-l', 'Move to step'), sel_, go, cancel);
      cancel.onclick = () => back(mv);
      mv.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); back(mv); } }); // Escape leaves the box, not the dialog
      box.replaceWith(mv);
      sel_.focus();
    }),
    mk('Mark done', 'close the item as finished', () => {
      const inp = document.createElement('input');
      inp.placeholder = 'Why this item is done without a step agent';
      inp.setAttribute('aria-label', `Why ${about} is done`);
      const go = h('button', 'btn pri', 'Done');
      go.type = 'button'; go.setAttribute('aria-label', `Resolve ${about} as done`); go.disabled = busy.has(d.pid);
      go.onclick = () => (inp.value.trim() ? answer({ action: 'done', note: inp.value.trim() }) : inp.focus());
      box.replaceWith(h('div', 'ans-move', inp, go));
      inp.focus();
    }),
    mk('Rerun', 'start over from the first step', () => answer({ action: 'rerun' })),
  );
  return box;
}

// One escalated item of the Needs you section: id, title, the reason, the who-decides line and the answers.
function escItem(d, i, redraw) {
  const box = h('div', 'esc-item',
    h('div', 'esc-t', h('span', 'esc-id', i.id), h('span', 'esc-title', i.title ?? '')),
    h('div', 'esc-why', i.reason ?? 'no reason given'),
    h('div', 'esc-who', whoText(d, i)));
  const answers = answerBox(d, i, redraw);
  if (answers) box.append(answers);
  return box;
}

// The passive step flow is gone: the steps are real tabs now (the Q42 B decision), in the app tab
// style of public/css/tabs.css. The item list is the dialog's own vertical table list (the Q40 A
// decision): the panel's grid and its check columns are not reused here, the panels stay as they are.

// The step a row really sits at: wait and watch rows carry the raw step in stepName, their display
// step says what they wait on instead.
const stepOf = (i) => i.stepName ?? i.step;
// A long id keeps its head and tail, the cut sits in the middle; the title holds the whole id.
const midTrunc = (t, n = 26) => (t.length > n ? `${t.slice(0, n - 10)}\u2026${t.slice(-9)}` : t);

// One row of the dialog's table list (Q40 A): a flat 2px status bar on the left edge, the mono cyan
// id, the step, the title, the elapsed time right-aligned. No glow, no card chrome; a queued row
// (an item waiting for a pool slot or in line at a serial step) shows dashes where nothing runs yet.
// A failed watched run names its error in the Title cell, one line with the row: the cell's
// ellipsis clips it, the full text is in the title.
function tableRow(item, { state = '', step = '', time = null, title = '-', err = '' } = {}) {
  const row = h('div', `pl-trow${state ? ` ${state}` : ''}`);
  row.dataset.item = item.id;
  let idEl;
  if (item.link) { idEl = Object.assign(h('a', 'pl-tid', midTrunc(item.id)), { href: item.link, target: '_blank', rel: 'noopener noreferrer' }); }
  else idEl = h('span', 'pl-tid', midTrunc(item.id));
  idEl.title = item.id;
  const t = h('span', 'pl-ttitle', title);
  if (err) { t.append(' \u00b7 ', Object.assign(h('span', 'pl-terr', err), { title: err })); t.title = `${title} \u00b7 ${err}`; }
  row.append(idEl, h('span', 'pl-tstep', step), t);
  if (time) { const t2 = h('span', 'pl-ttime dur'); t2.dataset.s = time; tickDur(t2); row.append(t2); }
  else row.append(h('span', 'pl-ttime', '-'));
  return row;
}

// The row of one item of the pipeline: the step column carries the waiting words, a retry appends
// its attempt, the time column counts from the watched run's start.
function itemRow(i) {
  const run = i.state === 'running' && !i.cut && i.run ? watchedRun(i.run.source, i.run.ref) : null;
  const st = i.queued ? 'q' : i.state === 'running' ? 'run' : i.state === 'escalated' ? 'esc' : 'done';
  const step = `${i.step}${i.attempt > 1 ? ` (retry ${i.attempt}/${i.max})` : ''}`;
  return tableRow(i, { state: st, step, time: run && Date.parse(run.startedAt) ? run.startedAt : null, title: i.title ?? '-', err: run?.state === 'failed' && run.error ? run.error : '' });
}

// The sticky column header of the list (Q40 A): the committed columns Item / Step / Title / Time.
const THEAD = () => h('div', 'pl-thead', h('span', '', 'Item'), h('span', '', 'Step'), h('span', '', 'Title'), h('span', '', 'Time'));

// The step tabs (Q42 B): one tab per flow step in the app tab style, the count in parentheses of the
// rows the tab shows (a zero hides the count), "All (N)" counting the queue in, and a cyan dot before
// the label of the current step (the first one holding items). Clicking a tab filters the list.
function stepTabs(d, counts, all, filter, redraw) {
  const bar = h('div', 'pl-tabs');
  const cur = d.flow?.find((s) => s.at > 0)?.name;
  const mk = (label, name, count, dot) => {
    const b = h('button', `pl-tab${filter === name ? ' active' : ''}`,
      ...(dot ? [h('span', 'dot run')] : []), `${label}${count > 0 ? ` (${count})` : ''}`);
    b.type = 'button';
    b.dataset.fk = `tab:${name}`;
    b.setAttribute('aria-label', `Show the items in ${label}`);
    b.onclick = () => { if (filter === name) return; name ? plTab.set(d.pid, name) : plTab.delete(d.pid); redraw(); };
    return b;
  };
  bar.append(mk('All', '', all, false));
  for (const s of d.flow ?? []) bar.append(mk(s.name, s.name, counts.get(s.name) ?? 0, s.name === cur));
  return bar;
}

// The whole right side of a running pipeline. The panel data drives it; the overview row carries the pool limits.
function viewOf(d, redraw) {
  const paused = d.status === 'paused', lock = busy.has(d.pid), end = ended(d);
  const ov = overview.pipelines.find((p) => p.pid === d.pid);
  const head = h('div', 'pl-head', h('h4', '', d.pid), chip(paused ? 'paused' : 'running'));
  if (!end) {
    const verb = paused ? 'Resume' : 'Pause';
    const pause = h('button', `btn${paused ? ' pri' : ''}`, verb);
    pause.type = 'button';
    pause.setAttribute('aria-label', `${verb} pipeline ${d.pid}`);
    pause.dataset.fk = 'b:toggle';
    pause.disabled = lock;
    pause.onclick = () => control(d, verb.toLowerCase(), {}, verb.toLowerCase(), redraw);
    head.append(pause);
  }
  const out = h('div', 'md-detail', head);
  if (d.note) out.append(Object.assign(h('div', 'pl-note', d.note), { title: d.note })); // the full pause reason, who or what paused it
  if (!end) {
    const pend = poolPendingOf(d.pid);
    const manual = !d.autoscale || d.autoscale === 'suspended' || pend != null;
    const pool = h('div', 'pl-pool',
      h('span', 'pl-pool-t', `Pool: ${manual ? 'manual' : 'auto'}`), // no count here: the stepper beside it is the one number carrier, in every mode
      poolStepper(d, lock, redraw, { label: false }));
    if (d.autoscale) { // a spec with a pool_autoscale section: the toggle is pressed while autoscale owns the pool
      const auto = h('button', 'btn quiet', 'Auto');
      auto.type = 'button';
      auto.setAttribute('aria-pressed', String(d.autoscale === 'active'));
      auto.setAttribute('aria-label', `Hand the pool of pipeline ${d.pid} back to autoscale`);
      auto.dataset.fk = 'b:auto';
      auto.disabled = lock;
      auto.onclick = async () => {
        busy.add(d.pid); redraw();
        const r = await wsPost(`/api/pipelines/${d.pid}/pool`, { ws: WS, auto: true }).catch((e) => ({ ok: false, status: 0, text: e.message }));
        busy.delete(d.pid); redraw();
        if (!r.ok) toast(`Could not hand the pool back to autoscale: ${r.status ? `${r.status} ` : ''}${r.text}`);
      };
      pool.append(auto);
    }
    if (ov) pool.append(h('span', 'pl-plim', ov.autoscale ? `Auto range ${ov.autoscale.min} to ${ov.autoscale.max}, max ${ov.poolMax}` : `Max ${ov.poolMax}`));
    out.append(pool);
  }
  // The steps as real tabs (Q42 B) and the one scrollable item list below them (Q40 A + Q41 A): the
  // tab filter narrows the list, "All" shows the Running and the Queued sections of one structure.
  const runRows = d.items.filter((i) => i.state !== 'escalated');
  const esc = d.items.filter((i) => i.state === 'escalated');
  const filter = end ? '' : plTab.get(d.pid) ?? '';
  const shown = filter ? runRows.filter((i) => stepOf(i) === filter) : runRows;
  const counts = new Map(d.flow?.map((s) => [s.name, 0]));
  for (const i of runRows) counts.set(stepOf(i), (counts.get(stepOf(i)) ?? 0) + 1);
  const all = runRows.length + (end ? 0 : d.queued);
  if (d.flow?.length) {
    out.append(h('div', '', h('div', 'pl-lbl', 'Steps'), stepTabs(d, counts, all, filter, redraw)));
    if (filter) {
      const n = shown.length;
      const clear = h('button', 'pl-clear', 'clear');
      clear.type = 'button';
      clear.onclick = () => { plTab.delete(d.pid); redraw(); };
      out.append(h('div', 'pl-filter', `Showing the ${n} item${n === 1 ? '' : 's'} in step ${filter}`, clear));
    }
  }
  if (esc.length) out.append(h('div', '', h('div', 'pl-lbl', 'Needs you', chip('needs-you', String(esc.length))), h('div', 'esc-list', ...esc.map((i) => escItem(d, i, redraw))))); // needs-you is the state that maps to the warn look: 'warn' itself is not a chip state, the map would fall back to the neutral n
  // the list owns the remaining height and scrolls on its own; the headers stick to its top
  const list = h('div', 'pl-scroll', THEAD());
  const secHead = (title, ...side) => h('div', 'pl-sec', h('span', 'pl-sec-t', title), ...side);
  if (!end && !filter) {
    const head = secHead(`Running ${shown.length}`);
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
      head.append(next);
    }
    list.append(head);
  } else if (filter) list.append(secHead(`Items in ${filter} (${shown.length})`));
  if (shown.length) list.append(...shown.map(itemRow));
  else if (!esc.length) list.append(h('div', 'pl-empty', end ? 'No items.' : 'No items in progress.'));
  if (!end && !filter) {
    // the queue as a real section of the same list (Q41 A): the head rows visible, "Show all"
    // expands the whole queue into it (every waiting id, the hand queue and the unstarted list items)
    const ids = d.queueAll ?? d.queueIds ?? [];
    const open = queueOpen.has(d.pid);
    const head = secHead(`Queued ${d.queued}`, h('span', 'pl-qhint', 'the pool starts the next one when a slot frees'));
    if (ids.length > QUEUE_HEAD) {
      const show = h('button', 'pl-showall', open ? 'Show less' : 'Show all');
      show.type = 'button';
      show.setAttribute('aria-label', open ? `Fold the queue of pipeline ${d.pid} back to its head` : `Show the whole queue of pipeline ${d.pid}`);
      show.onclick = () => { open ? queueOpen.delete(d.pid) : queueOpen.add(d.pid); redraw(); };
      head.append(show);
    }
    list.append(head);
    const rows = open ? ids : ids.slice(0, QUEUE_HEAD);
    list.append(...rows.map((id) => tableRow({ id }, { state: 'q', step: 'queued', title: '-' })));
    const more = ids.length - rows.length;
    if (more > 0) list.append(h('div', 'pl-more', `and ${more} more`));
    if (!ids.length && !d.queued) list.append(h('div', 'pl-empty', 'The queue is empty.'));
  }
  out.append(list);
  if (d.finishedCount) {
    const open = finOpen.has(d.pid);
    const headBtn = h('button', 'pl-fin', `${open ? '\u25be' : '\u25b8'} Done: ${d.finishedCount} (${d.done} done, ${d.skipped} skipped)`);
    headBtn.type = 'button';
    headBtn.setAttribute('aria-expanded', String(open));
    headBtn.onclick = () => { open ? finOpen.delete(d.pid) : finOpen.add(d.pid); redraw(); };
    const grp = h('div', '', headBtn);
    if (open) {
      const box = h('div', 'pl-finlist');
      box.append(...d.finished.map((i) => itemRow(i)));
      if (d.finishedCount > d.finished.length) box.append(h('div', 'pl-empty', `${d.finishedCount - d.finished.length} older not shown`));
      grp.append(box);
    }
    out.append(grp);
  }
  tickDurAll(out); // one tier for every running row of the dialog's list
  return out;
}

// The base name of a path, for the one-line reason of an invalid spec: the file name only, never the absolute path.
const baseName = (p) => String(p ?? '').split('/').pop();
const shortError = (s) => (s.file && s.error ? s.error.split(s.file).join(baseName(s.file)) : s.error ?? '');

// The detail of one catalog spec: its chips, its description and the "Disabled everywhere" switch,
// which applies at once (the footer hint says so).
function specDetail(s, redraw) {
  const head = h('div', 'pl-head', h('h4', '', s.name), ...(s.error ? [chip('invalid')] : s.outdated ? [chip('n', `v${s.version}`)] : []));
  const out = h('div', 'md-detail', head);
  if (s.error) out.append(Object.assign(h('div', 'pl-spec-err', shortError(s)), { title: s.error }));
  if (s.description) out.append(h('p', 'pl-desc', s.description));
  const sw = switchRow({
    on: s.globalEnabled === false,
    label: 'Disabled everywhere',
    hintOn: 'On: cannot be started in any workspace. Running pipelines keep running.',
    hintOff: 'Off: can be started in every workspace.',
    onChange: async (next) => {
      const r = await postJson('/api/pipelines/settings', { name: s.name, globalEnabled: !next }, 'PATCH').catch((e) => e);
      if (r instanceof Error || !r.ok) {
        toast(`Could not save the setting: ${r instanceof Error ? r.message : `${r.status ? `${r.status} ` : ''}${await r.text()}`}`);
        overviewAt = 0; void fetchOverview().then(render);
        return;
      }
      note('Saved');
      overviewAt = 0;
      await fetchOverview();
      render();
    },
  });
  sw.querySelector('button')?.setAttribute('data-fk', 'sw:disabled');
  out.append(sw);
  return out;
}

// One catalog row of the list: the spec, its chips, its Start button. A div, not a button, so Start
// can be a real button inside. An invalid spec sorts after all valid ones; a spec disabled
// everywhere sits in the lower sublist with its Start off.
function catRow(s, redraw) {
  const dis = s.globalEnabled === false, bad = !!s.error;
  const row = h('div', `md-row${dis ? ' dis' : ''}${sel === s.name && selIsSpec ? ' sel' : ''}`);
  row.dataset.name = s.name;
  if (dis) row.dataset.down = '1';
  if (bad) row.dataset.bad = '1';
  row.append(h('span', 'md-top', h('span', 'md-name', s.name), h('span', 'md-chips', ...(bad ? [chip('invalid')] : s.outdated ? [chip('n', `v${s.version}`)] : []))));
  const sub = h('div', 'md-sub');
  sub.textContent = bad ? shortError(s) : s.description ?? '';
  sub.title = bad ? s.error : s.description ?? '';
  row.append(sub);
  const start = h('button', 'btn sm', 'Start');
  start.type = 'button';
  start.dataset.fk = `start:${s.name}`;
  start.setAttribute('aria-label', `Start pipeline ${s.name}`);
  if (bad) { start.disabled = true; start.title = 'Invalid spec'; }
  else if (dis) { start.disabled = true; start.title = 'Disabled everywhere. Turn it off to start this pipeline.'; }
  else start.onclick = (ev) => { ev.stopPropagation(); void startSpec(s); };
  if (starting.has(s.name)) start.disabled = true;
  row.append(h('span', 'md-side', start));
  row.onclick = () => { sel = s.name; selIsSpec = true; redraw(); };
  return row;
}

// Starts a spec from the list. The answer is JSON (a plain string): the started id is read from it,
// never from the raw response text, and the started pipeline is selected.
async function startSpec(s) {
  if (starting.has(s.name)) return; // one Start per spec while its request runs
  starting.add(s.name); render();
  try {
    const r = await postJson('/api/pipelines/start', { ws: WS, spec: s.name });
    if (!r.ok) { toast(`Could not start ${s.name}: ${r.status ? `${r.status} ` : ''}${await r.text()}`); return; }
    const out = await r.json().catch(() => null);
    const m = /started (\S+)/.exec(typeof out === 'string' ? out : out?.text ?? '');
    if (m) { sel = m[1]; selIsSpec = false; }
    overviewAt = 0;
    await fetchOverview();
  } catch (e) {
    toast(`Could not start ${s.name}: ${e.message}`);
  } finally {
    starting.delete(s.name);
    render();
  }
}

// The left column: the running pipelines, then the catalog. Rows that run first, invalid specs after
// the valid ones, the "Disabled everywhere" sublist last (C10).
function railOf(redraw) {
  const list = h('div', 'md-list', h('div', 'md-cap', 'Pipelines'));
  const runRows = overview.pipelines.map((p) => mdRow({
    key: p.pid, name: p.pid,
    chips: [chip(p.paused ? 'paused' : 'running'), ...(p.escalated.length ? [chip('needs-you', `${p.escalated.length} need you`)] : [])],
    selected: sel === p.pid && !selIsSpec,
    onSelect: () => { sel = p.pid; selIsSpec = false; redraw(); },
  }));
  if (runRows.length) list.append(...runRows);
  else list.append(h('div', 'pl-empty', 'No pipeline is running.'));
  list.append(h('div', 'md-cap', 'Start a pipeline'));
  const rows = overview.specs.map((s) => catRow(s, redraw));
  const by = (a, b) => String(a.dataset.name ?? '').localeCompare(String(b.dataset.name ?? ''));
  const ok = rows.filter((r) => !r.dataset.down && !r.dataset.bad).sort(by);
  const bad = rows.filter((r) => !r.dataset.down && r.dataset.bad).sort(by); // an invalid spec sorts after all valid ones
  const off = rows.filter((r) => r.dataset.down).sort(by);
  if (ok.length) list.append(...ok);
  if (bad.length) list.append(...bad);
  if (off.length) list.append(h('div', 'md-cap', 'Disabled everywhere', h('span', 'chip n', String(off.length))), ...off);
  if (!rows.length) list.append(h('div', 'pl-empty', 'No specs in the catalog.'));
  if (overview.more) list.append(h('div', 'pl-empty', `${overview.more} more not listed`));
  return list;
}

const emptyDetail = (text) => h('div', 'md-detail', h('div', 'pl-empty', text));

// While the dialog is open it also polls on its own: the panel events can go quiet (a pipeline that
// ends, a workspace without runners) and a stale catalog would never refresh otherwise.
let pollTimer = null;
function ensurePoll() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { if ($('pipelinesDlg').open) { overviewAt = 0; void fetchOverview().then(render); } }, OVERVIEW_EVERY_MS);
}

// The rebuild keeps where the reader was: the poll and every panel tick redraw the dialog, and the
// whole body is replaced, so the scroll of the list, the rail and the folded pane is carried by
// hand or the view jumps to the top on every tick. The item list anchors to its first row at or
// below the box top, so a tick that starts or finishes items above keeps the view on the same row;
// a new selection (another pipeline, another spec, a fresh open) starts at the top instead.
let scrollSig = null;
const carryScroll = (dlg) => {
  const grab = (name) => { const el = dlg.querySelector(name); return el ? { top: el.scrollTop, left: el.scrollLeft } : null; };
  const el = dlg.querySelector('.pl-scroll');
  let list = null;
  if (el) {
    const boxTop = el.getBoundingClientRect().top;
    let anchor = null, off = 0;
    for (const r of el.querySelectorAll('.pl-trow')) {
      const top = r.getBoundingClientRect().top - boxTop;
      if (top >= -1) { anchor = r.dataset.item; off = top; break; }
    }
    list = { top: el.scrollTop, left: el.scrollLeft, anchor, off };
  }
  return { list, rail: grab('.md-list'), pane: grab('.md-detail') };
};
const applyCarry = (dlg, carry) => {
  const el = dlg.querySelector('.pl-scroll');
  if (el && carry.list) {
    const row = carry.list.anchor ? el.querySelector(`.pl-trow[data-item="${CSS.escape(carry.list.anchor)}"]`) : null;
    if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - carry.list.off;
    else el.scrollTop = carry.list.top;
    el.scrollLeft = carry.list.left;
  }
  for (const [name, s] of [['.md-list', carry.rail], ['.md-detail', carry.pane]]) {
    const to = dlg.querySelector(name);
    if (to && s) { to.scrollTop = s.top; to.scrollLeft = s.left; }
  }
};

// Rebuilds the open dialog. The focused control keeps the focus: the redraws are frequent. An input
// or select of the dialog that holds the focus is left alone: a redraw would drop its edit.
function render() {
  const dlg = $('pipelinesDlg');
  if (!dlg.open) return;
  const ae = document.activeElement;
  if (ae && dlg.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return;
  const fk = dlg.querySelector(':focus')?.dataset?.fk;
  const redraw = render;
  const sig = `${sel}\u0000${selIsSpec}`;
  const carry = scrollSig === sig ? carryScroll(dlg) : null;
  scrollSig = sig;
  let detail;
  if (selIsSpec) {
    const s = overview.specs.find((x) => x.name === sel);
    detail = s ? specDetail(s, redraw) : emptyDetail('Pick a pipeline or a spec on the left.');
  } else {
    const d = sel ? dataOf(sel) : null;
    if (d) detail = viewOf(d, redraw);
    else if (sel && overview.pipelines.some((p) => p.pid === sel)) detail = emptyDetail(`Loading ${sel}...`); // started from the list: the panel data is on its way
    else if (sel) detail = emptyDetail(`${sel} has ended. Start it again from the list.`);
    else detail = emptyDetail('Pick a pipeline or a spec on the left.');
  }
  $('pipelinesBody').replaceChildren(h('div', 'md', railOf(redraw), detail));
  if (carry) applyCarry(dlg, carry);
  if (fk) dlg.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
}

// The auto-selection of an open (Q41 A): the pipeline with items in flight, else the first running
// one, else the first startable spec, so the detail pane never opens blank. The panel entry keeps
// its own pid: a pipeline opened from its panel stays on it.
function autoPick() {
  const pids = overview.pipelines.map((p) => p.pid);
  if (pids.length) {
    sel = pids.find((pid) => (dataOf(pid)?.items ?? []).length > 0) ?? pids[0];
    selIsSpec = false;
    return;
  }
  const s = overview.specs.find((x) => !x.error && x.globalEnabled !== false) ?? overview.specs[0];
  sel = s?.name ?? null;
  selIsSpec = !!s;
}

export function openPipelines(pid = null) {
  scrollSig = null; // a fresh open starts at the top, the last session's carry must not resume
  if (pid) { sel = pid; selIsSpec = false; }
  else autoPick(); // the stale overview picks at once, the fresh one re-picks when it lands
  const dlg = $('pipelinesDlg');
  const name = wsNames.get(WS);
  $('plSub').textContent = name ? `Workspace ${name}` : '';
  openDlg(dlg);
  ensurePoll();
  overviewAt = 0; // the auto-pick decides on the live catalog, never on the throttled cache
  void fetchOverview().then(() => { if (!pid && !(sel && overview.pipelines.some((p) => p.pid === sel))) autoPick(); render(); });
  render();
}

// Called from renderPanels: an open dialog follows the panel data.
export function pipelinesTick() {
  if (!$('pipelinesDlg').open) { armedNext.clear(); return; }
  void fetchOverview().then(render);
  render();
}

// The escalation dialog of one item, opened by the panel's Decide button: the reason, the
// who-decides line and the same answers. After it closes the focus goes back to that row's Decide,
// or to the section header when the row is gone (P6).
export function escalateItem(pid, item) {
  const d = dataOf(pid);
  if (!d) return;
  const i = d.items.find((x) => x.id === item);
  if (i?.state !== 'escalated') return;
  const dlg = $('escalateDlg');
  const redraw = () => { if (dlg.open) fill(); else ui.schedulePanels(); };
  const fill = () => {
    $('escTitle').textContent = `${item} needs you`;
    $('escSub').textContent = `pipeline ${d.pid}, step ${i.step}`;
    const fk = dlg.querySelector(':focus')?.dataset?.fk;
    $('escBody').replaceChildren(h('p', 'esc-why', i.reason ?? 'no reason given'), h('p', 'esc-who', whoText(d, i)), answerBox(d, i, redraw, () => dlg.close()) ?? '');
    if (fk) dlg.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
  };
  fill();
  openDlg(dlg);
  dlg.addEventListener('close', () => {
    // The focus goes back to that row's Decide while it is still escalated, or to the section
    // header when the answer removed the row (P6). The panel update lands a moment later, so the
    // check repeats briefly: a focus on a row the re-render is about to drop would be lost.
    const panel = `#panels section.pn[data-panel="pipeline:${CSS.escape(pid)}"]`;
    let n = 0;
    const step = () => {
      const dec = document.querySelector(`${panel} li.pi[data-item="${CSS.escape(item)}"] .pdecide`);
      if (dec) {
        if (document.activeElement !== dec) dec.focus();
        if (++n < 15) return void setTimeout(step, 100); // the row is still shown: the update is on its way
      }
      document.querySelector(`${panel} .pn-tog`)?.focus(); // the row is gone: the section header
    };
    step();
  }, { once: true });
}

$('escClose').onclick = () => $('escalateDlg').close();

Object.assign(ui, { openPipelines, escalateItem });
