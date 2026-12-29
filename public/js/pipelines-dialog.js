import { postJson, wsPost } from './api.js';
import { chip, mdRow, openDlg, sec, switchRow } from './dlgkit.js';
import { panelMap, WS, wsNames } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { busy, poolPendingOf, poolStepper } from './panels/pipeline.js';
import { pnBtn, tickDur, tickDurAll } from './panels/jobrows.js';
import { fmtNum } from './panels/metrics-model.js';

// The Pipelines dialog: a master-detail like Runners. The list holds the running pipelines and the
// spec catalog (plain rows: the state action lives in the head band of the detail, not on the
// cards); the detail of a running pipeline shows three top-level tabs - RUNS (the step tabs that
// filter the item list, the escalated items with their answers, the one scrollable item list as the
// accordion of its Running, Queued, Skipped and Done sections), MANAGE (the pool line, the
// autoscale section, the metric targets picker and the overrides footer) and SPEC (the flow steps
// and the pool_autoscale config, read-only). The head band holds the title, the state chip and the
// flush-right state action: START on a selected spec, Pause/Resume on a running or paused pipeline,
// nothing on an ended one. Every action applies at once, except the MANAGE tab: its edits stage
// into a batch that Confirm applies in one go. A spec's own detail keeps its single form,
// no tabs.
const ended = (d) => d.status === 'done' || d.status === 'stopped';
const OVERVIEW_EVERY_MS = 2000; // the catalog is refetched at most this often while the dialog is open
const ARM_MS = 3000, ARM_GUARD_MS = 300; // "Add next from queue" asks twice while paused: the first click arms it, a second click within ARM_GUARD_MS of arming is a double click and is ignored
const QUEUE_HEAD = 6; // the queue rows already visible before "Show all" unfolds the rest (Q41 A)

let sel = null; // the selected pid, or the selected spec name while selIsSpec
let selIsSpec = false;
const plTab = new Map(); // pid -> the step name a tab filters the list to; no entry = All
const plView = new Map(); // pid -> the top-level tab ('manage' or 'spec'); no entry = runs
const queueOpen = new Set(); // pids whose queue section is unfolded to every row
let overview = { specs: [], pipelines: [] }; // GET /api/pipelines: the catalog and the running pipelines
let overviewAt = 0, overviewBusy = false;
const armedNext = new Set(), armedNextAt = new Map(); // pids whose add-next button waits for its confirming click (paused only) and when it was armed
const starting = new Set(); // spec names with a Start request in flight

// The accordion of the item list: four sections (Running, Queued, Skipped, Done), each folded or
// open on its own. A fresh open shows Running and folds the other three; a fold is a session choice
// per pid, like the step filter. The default lives in DEFAULT_FOLDED so a pid without an entry (a
// pipeline first opened) and one whose every section was touched share one code path.
const DEFAULT_FOLDED = new Set(['q', 'skip', 'done']);
const foldedSec = new Map(); // pid -> Set of the section keys that are folded
const isFolded = (pid, sec) => (foldedSec.get(pid) ?? DEFAULT_FOLDED).has(sec);
const toggleSec = (pid, sec) => {
  const now = new Set(foldedSec.get(pid) ?? DEFAULT_FOLDED);
  now.has(sec) ? now.delete(sec) : now.add(sec);
  foldedSec.set(pid, now);
};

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

// ---- the MANAGE tab (Task 3.3) ----
// One write to the workspace override layer: the manage route merges the patch into the entry of
// this spec and answers the stored one. The tab is one batch: every control stages its edit into
// the per-pid draft below, nothing leaves the page until Confirm applies the whole batch (the
// staged pool rides its own pool route inside the same batch), Revert drops the draft back to the
// effective values. The spec file is never written.
async function manageWrite(d, patch, what) {
  busy.add(d.pid); render();
  const r = await postJson(`/api/pipelines/${d.pid}/manage`, { ws: WS, ...patch }).catch((e) => e);
  busy.delete(d.pid);
  if (r instanceof Error || !r.ok) {
    const text = r instanceof Error ? r.message : r.ok === undefined ? '' : await r.text();
    toast(`Could not ${what}: ${!(r instanceof Error) && r.status ? `${r.status} ` : ''}${text}`);
  }
  overviewAt = 0;
  await fetchOverview();
  render();
}

// The staged edits of the MANAGE tab, pid -> { every?, min?, max?, onGrow?, onShrink?, metrics?, pool? }.
// A key lives here only while it differs from the effective value; an empty draft is deleted.
const mgDraft = new Map();
const draftOf = (pid) => mgDraft.get(pid) ?? {};
// The effective autoscale values of one pipeline, key by key replaced by the staged ones.
const mgShown = (d, ov) => {
  const defs = ov.defaults, ovr = ov.overrides, dr = draftOf(d.pid);
  const base = Object.fromEntries(MG_FIELDS(d.poolMax).map((f) => [f.key, ovr?.[f.key] ?? defs[f.key]]));
  const shown = { ...base };
  for (const f of MG_FIELDS(d.poolMax)) if (dr[f.key] !== undefined) shown[f.key] = dr[f.key];
  return { base, shown, effMetrics: ovr?.metrics ?? defs.metrics };
};
// Stage one numeric field (or the pool): the key leaves the draft as soon as it equals the effective value again.
const mgStage = (d, ov, key, v) => {
  const base = { pool: d.pool }; // a plain spec without pool_autoscale stages only the pool
  for (const f of MG_FIELDS(d.poolMax)) base[f.key] = ov?.overrides?.[f.key] ?? ov?.defaults?.[f.key];
  const dr = { ...draftOf(d.pid) };
  if (v === base[key]) delete dr[key]; else dr[key] = v;
  Object.keys(dr).length ? mgDraft.set(d.pid, dr) : mgDraft.delete(d.pid);
  render();
};
// Stage the whole metrics list: it counts as one staged field while it differs from the effective one.
const mgStageMetrics = (d, ov, list) => {
  const eff = ov.overrides?.metrics ?? ov.defaults.metrics;
  const same = list.length === eff.length && list.every((t, i) => t.name === eff[i].name && t.actionRow === eff[i].actionRow);
  const dr = { ...draftOf(d.pid) };
  same ? delete dr.metrics : (dr.metrics = list);
  Object.keys(dr).length ? mgDraft.set(d.pid, dr) : mgDraft.delete(d.pid);
  render();
};
// Confirm: the whole batch goes out as one manage patch plus one pool call when a pool value is staged.
async function manageConfirm(d) {
  const dr = { ...draftOf(d.pid) };
  if (!Object.keys(dr).length) return;
  busy.add(d.pid); render();
  let failed = false;
  if (dr.pool !== undefined) {
    const r = await wsPost(`/api/pipelines/${d.pid}/pool`, { ws: WS, value: dr.pool }).catch((e) => ({ ok: false, status: 0, text: e.message }));
    if (!r.ok) failed = true, toast(`Could not set the pool: ${r.status ? `${r.status} ` : ''}${r.text}`);
    else delete dr.pool;
  }
  const patch = {};
  for (const k of ['every', 'min', 'max', 'onGrow', 'onShrink']) if (dr[k] !== undefined) patch[k] = dr[k];
  if (dr.metrics) patch.metrics = dr.metrics.map((t) => ({ name: t.name, actionRow: t.actionRow }));
  if (Object.keys(patch).length) {
    const r = await postJson(`/api/pipelines/${d.pid}/manage`, { ws: WS, ...patch }).catch((e) => e);
    if (r instanceof Error || !r.ok) {
      failed = true;
      const text = r instanceof Error ? r.message : r.ok === undefined ? '' : await r.text();
      toast(`Could not apply the staged values: ${!(r instanceof Error) && r.status ? `${r.status} ` : ''}${text}`);
    } else for (const k of Object.keys(patch)) delete dr[k];
  }
  busy.delete(d.pid);
  // a failed half stays staged: the user sees the toast and can Confirm again
  Object.keys(dr).length ? mgDraft.set(d.pid, dr) : mgDraft.delete(d.pid);
  overviewAt = 0;
  await fetchOverview();
  render();
  if (!failed && !Object.keys(dr).length) note('Saved');
}

// The five autoscale fields of the section: label, dim hint while at the spec value, and the bound
// the server enforces (the same numbers). every is the tick interval in seconds and carries the
// preset chips of the Poll-every formation; the other four carry the compact stepper instead of a
// bare input, one formation for the whole section. on shrink sits last, under on grow. Hold is
// implicitly 0 and never a field: the section caption says so. The step rows' hints say what a tick
// does at the shown step, never a pending move of the pool.
const MG_FIELDS = (max) => [
  { key: 'every', label: 'every', hint: 'seconds between scale ticks', unit: 's', lo: 60, hi: 86400, presets: [60, 120, 300, 900] },
  { key: 'min', label: 'min', hint: 'pool floor', lo: 1, hi: max, stepped: true },
  { key: 'max', label: 'max', hint: 'pool ceiling', lo: 1, hi: max, stepped: true },
  { key: 'onGrow', label: 'on grow', hint: 'rise per grow tick', lo: 0, stepped: true },
  { key: 'onShrink', label: 'on shrink', hint: 'drop per shrink tick', lo: 0, stepped: true },
];

// One field's value check, the same refusal the server takes: a whole number inside its bound
// (min and max also inside the other one's effective value), the reason names the bound.
const mgWhy = (f, v, effs) => {
  if (!Number.isInteger(v) || v < f.lo || v > (f.hi ?? Infinity)) return f.hi === undefined ? `${f.label} must be a whole number of ${f.lo} or more` : `${f.label} must be a whole number from ${f.lo} to ${f.hi}`;
  if (f.key === 'min' && v > effs.max) return `min must not be above the max (${effs.max})`;
  if (f.key === 'max' && v < effs.min) return `max must not be below the min (${effs.min})`;
  return '';
};
// Digits only: Number.parseInt would read "60abc" as 60, so junk is refused whole (NaN) and the
// shown value returns.
const mgNum = (v) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);

// One bare number box (every): the Poll-every formation of the Metric collectors
// Settings - the 84 px numwrap box, the muted unit "s" inside at its left when the field is
// seconds, the value right-aligned mono, the preset chips right of the box (every only). Commits
// on Enter or blur into the draft, a bad value is refused with the bound named and nothing is
// staged, Escape restores the shown value. Returns the box, the chips and the rule line.
function mgField(d, ov, f, sh, shown, lock) {
  const inp = h('input', 'pl-mg-inp');
  inp.type = 'text';
  inp.inputMode = 'numeric';
  inp.value = String(sh);
  inp.setAttribute('aria-label', `Autoscale ${f.label}`);
  inp.dataset.fk = `mg:${f.key}`;
  inp.disabled = lock;
  const rule = h('div', 'pl-mg-rule');
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); inp.value = String(sh); rule.textContent = ''; }
  });
  inp.addEventListener('blur', () => {
    const v = mgNum(inp.value), why = mgWhy(f, v, shown);
    rule.textContent = why;
    if (!Number.isInteger(v)) { inp.value = String(sh); return; } // junk: the shown value returns
    if (why) return; // refused: the bound is named, nothing is staged
    if (v !== sh) mgStage(d, ov, f.key, v);
  });
  const wrap = h('div', 'numwrap', inp, ...(f.unit ? [h('span', 'unit', f.unit)] : []));
  const chips = h('span', 'pchips');
  for (const p of f.presets ?? []) {
    const b = h('button', `pchip${sh === p ? ' on' : ''}`, String(p));
    b.type = 'button';
    b.setAttribute('aria-label', `Set the tick of pipeline ${d.pid} to ${p} seconds`);
    b.dataset.fk = `mg:${f.key}:chip:${p}`;
    b.disabled = lock;
    b.onclick = () => mgStage(d, ov, f.key, p);
    chips.append(b);
  }
  return [wrap, chips, rule];
}

// One compact stepper (min, max, onGrow, onShrink): the same cells as the pool stepper, +/- stages
// the step into the draft and stops at the field's own bound (the lo/hi pair and, for min and max,
// the other one's shown value: mgWhy names it), the number cell stages like a bare field. The
// glyph rides its own span so the CSS can optically center it in the cell (the ink center, not
// the em box).
function mgStepper(d, ov, f, sh, shown, lock) {
  const n = h('input', 'pn-step-n');
  n.type = 'text';
  n.inputMode = 'numeric';
  n.value = String(sh);
  n.setAttribute('aria-label', `Autoscale ${f.label}`);
  n.dataset.fk = `mg:${f.key}`;
  n.disabled = lock;
  const rule = h('div', 'pl-mg-rule');
  const cell = (txt, aria, delta) => {
    const b = h('button', 'pn-step-b', h('span', 'pn-step-g', txt));
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    b.dataset.fk = `mg:${f.key}:${delta}`;
    const why = mgWhy(f, sh + delta, shown); // a step past the bound (or past the other bound field) only disables the cell
    b.disabled = lock || !!why;
    if (why) b.title = why;
    b.onclick = () => mgStage(d, ov, f.key, sh + delta);
    return b;
  };
  n.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); n.blur(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); n.value = String(sh); rule.textContent = ''; }
  });
  n.addEventListener('blur', () => {
    const v = mgNum(n.value), why = mgWhy(f, v, shown);
    rule.textContent = why;
    if (!Number.isInteger(v)) { n.value = String(sh); return; } // junk: the shown value returns
    if (why) return;
    if (v !== sh) mgStage(d, ov, f.key, v);
  });
  return [h('span', 'pn-step', cell('\u2212', `Autoscale ${f.label}: decrease`, -1), n, cell('+', `Autoscale ${f.label}: increase`, 1)), null, rule];
}

// The autoscale section (the Q19 A formation): one dlgkit se-sec of the Metric collectors Settings
// pattern - the title and its one-line caption in the left column, the field rows right, the
// caption carries the hold rule (0 holds the pool: no hold row anywhere). A row whose shown value
// differs from its effective one keeps the house amber tint, and its dim hint names both sides so
// the true state reads: a staged edit says what is staged and what stays in force until Confirm
// (the input cell already carries the staged value), a stored override names the spec value.
function manageBlock(d, ov, lock) {
  const defs = ov.defaults;
  const { base, shown } = mgShown(d, ov);
  const rows = MG_FIELDS(d.poolMax).map((f) => {
    const sh = shown[f.key], eff = base[f.key], spec = defs[f.key];
    const [ctl, chips, rule] = f.stepped ? mgStepper(d, ov, f, sh, shown, lock) : mgField(d, ov, f, sh, shown, lock);
    const hint = sh !== eff ? `${sh} staged, ${eff} until Confirm` : eff !== spec ? `spec value ${spec}` : f.hint;
    const row = h('div', `pl-mg-row se-row${sh !== eff || eff !== spec ? ' chg' : ''}`,
      h('span', 'pl-mg-l se-l', f.label),
      h('div', 'se-f', ctl, chips, h('span', 'pl-mg-h', hint)),
      rule);
    row.dataset.field = f.key;
    return row;
  });
  return sec('Pool autoscale', "Workspace overrides of the spec's pool_autoscale values; a shrink steps the pool down, 0 holds it.", false, ...rows);
}

// The overrides footer: how many fields differ from the spec, and while a batch is staged the
// Confirm that applies it and the Revert that drops it; with no batch it is the Revert to spec
// that clears the whole stored entry (every badge goes in one action).
function manageFoot(d, ov, lock) {
  const defs = ov?.defaults, ovr = ov?.overrides, dr = draftOf(d.pid);
  const keys = ['every', 'min', 'max', 'onGrow', 'onShrink', 'metrics', 'pool'];
  const staged = keys.filter((k) => dr[k] !== undefined).length;
  const n = !defs ? 0 : MG_FIELDS(d.poolMax).filter((f) => (ovr?.[f.key] ?? defs[f.key]) !== defs[f.key]).length
    + (JSON.stringify(ovr?.metrics ?? defs.metrics) !== JSON.stringify(defs.metrics) ? 1 : 0);
  const foot = h('div', 'pl-mg-foot', h('span', 'pl-mg-count', staged ? `${staged} ${staged === 1 ? 'field' : 'fields'} staged` : `${n} ${n === 1 ? 'field' : 'fields'} overridden`));
  if (staged) {
    const ok = h('button', 'btn pri', 'Confirm');
    ok.type = 'button';
    ok.setAttribute('aria-label', `Apply the staged values of pipeline ${d.pid}`);
    ok.dataset.fk = 'b:confirm';
    ok.disabled = lock;
    ok.onclick = () => void manageConfirm(d);
    const rev = h('button', 'btn quiet', 'Revert');
    rev.type = 'button';
    rev.setAttribute('aria-label', `Discard the staged values of pipeline ${d.pid}`);
    rev.dataset.fk = 'b:discard';
    rev.disabled = lock;
    rev.onclick = () => { mgDraft.delete(d.pid); render(); };
    foot.append(ok, rev);
  } else if (ovr) {
    const rev = h('button', 'btn quiet', 'Revert to spec');
    rev.type = 'button';
    rev.setAttribute('aria-label', `Revert pipeline ${d.pid} to the spec values`);
    rev.dataset.fk = 'b:revert';
    rev.disabled = lock;
    rev.onclick = () => void manageWrite(d, { revert: true }, `revert pipeline ${d.pid} to the spec`);
    foot.append(rev);
  }
  return foot;
}

// ---- the metric targets picker (Task 3.4) ----
// The installed collectors of this workspace with their live rows, read from the same list payload
// the collectors dialog reads (live.rows + verdict ride it, live is null for a collector this
// workspace does not show), so the target chips and the picker need no per-collector fetch.
// Throttled like the overview; a landing fetch redraws the open dialog.
const collectors = { list: [], at: 0, busy: false };
async function fetchCollectors() {
  if (collectors.busy || Date.now() - collectors.at < OVERVIEW_EVERY_MS) return;
  collectors.busy = true;
  try {
    const r = await fetch(`/api/metric-collectors?ws=${encodeURIComponent(WS)}`);
    if (r.ok) collectors.list = (await r.json()).metricCollectors ?? [];
  } catch { /* a failed fetch keeps the last list; the next tick tries again */ }
  collectors.busy = false;
  collectors.at = Date.now();
  render();
}

const tgtAdd = new Set(); // pids whose "+ Add target" picker is unfolded
const tgtOpen = new Set(); // `${pid}\0${collector}`: the collectors expanded inside the picker of one pipeline
const liveOf = (name) => collectors.list.find((c) => c.name === name)?.live ?? null;
// The same id-or-label match the autoscale tick takes: a row is the target's row when either names it.
const rowOf = (live, actionRow) => live?.rows?.find((r) => r.id === actionRow || r.label === actionRow) ?? null;
// Everything of the payload the picker and the chips show, as one change signature.
const collectorsDigest = () => JSON.stringify(collectors.list.map((c) => [c.name, c.live?.state, c.live?.rows?.map((r) => [r.id, r.label, r.value, r.state]) ?? null]));

// The live chip of one candidate row of the picker: grow, hold and shrink as their state words, a
// number or a text value as it is, the stale note on top when the collector is not ok.
function rowChip(live, row) {
  const v = row.value;
  const cls = v === 'grow' ? 'ok' : v === 'hold' ? 'warn' : v === 'shrink' ? 'crit' : row.state === 'bad' ? 'crit' : row.state === 'warn' ? 'warn' : 'ok';
  const c = h('span', `chip ${cls}`, v == null ? 'no data' : typeof v === 'number' ? fmtNum(v) : String(v));
  if (v == null) c.title = 'No value in the last poll';
  if (live.state !== 'ok') c.title = `${c.title ? `${c.title}; ` : ''}the collector is ${live.state}: the last good value`;
  return c;
}

// The live chip of one target row: the value the autoscale tick reads of it. A collector this
// workspace does not show and a row the collector does not print are both loud - the tick holds or
// pauses on exactly these two cases - never a silent blank.
function tgtChip(name, actionRow) {
  const live = liveOf(name);
  if (!live) { const c = h('span', 'chip n', 'not shown'); c.title = 'this collector is not shown in this workspace'; return c; }
  const row = rowOf(live, actionRow);
  if (!row) { const c = h('span', 'chip crit', 'row missing'); c.title = `the collector prints no row ${JSON.stringify(actionRow)}: the autoscale tick pauses the pipeline`; return c; }
  return rowChip(live, row);
}

// The metric targets section (Q10 A): the shown targets as compact rows - collector, the words
// "action row", the row id in mono cyan, the live value as a state chip, a remove x - then the
// quiet "+ Add target" BELOW the box (its own row, not inside the table look) that unfolds the
// installed collectors of this workspace in place, each expanding to its live rows (id, label,
// value, state). Picking a row or removing one stages the whole metrics list into the batch; the
// Confirm of the footer applies it. The floor of 1 and the cap of 10 are the spec schema's own
// numbers, the same ones the server takes; a collector may appear twice with two different
// actionRows, the same pair twice is refused.
function targetsBlock(d, ov, lock) {
  const defs = ov.defaults, dr = draftOf(d.pid);
  const eff = ov.overrides?.metrics ?? defs.metrics;
  const list = dr.metrics ?? eff;
  const box = h('div', 'pl-mg-box');
  const picked = new Set(list.map((t) => `${t.name}\0${t.actionRow}`));
  list.forEach((t, i) => {
    const spec = defs.metrics.some((m) => m.name === t.name && m.actionRow === t.actionRow); // an entry the spec does not name keeps the amber edit tint
    const staged = !eff.some((m) => m.name === t.name && m.actionRow === t.actionRow); // and so does a row the batch adds
    const x = h('button', 'pl-tgt-x', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', `Remove the metric target ${t.name} row ${t.actionRow} of pipeline ${d.pid}`);
    x.dataset.fk = `tgt:x:${i}`;
    if (list.length <= 1) { x.disabled = true; x.title = 'At least one metric target must stay.'; }
    else {
      x.disabled = lock;
      x.onclick = () => mgStageMetrics(d, ov, list.filter((_, j) => j !== i));
    }
    box.append(h('div', `pl-tgt-row${spec && !staged ? '' : ' chg'}`,
      Object.assign(h('span', 'pl-tgt-name', t.name), { title: t.name }),
      h('span', 'pl-tgt-ar', 'action row'),
      Object.assign(h('span', 'pl-tgt-id', t.actionRow), { title: t.actionRow }),
      tgtChip(t.name, t.actionRow),
      x));
  });
  const add = h('button', 'btn quiet', '+ Add target');
  add.type = 'button';
  add.setAttribute('aria-expanded', String(tgtAdd.has(d.pid)));
  add.setAttribute('aria-label', `Pick a metric target for pipeline ${d.pid}`);
  add.dataset.fk = 'tgt:add';
  if (list.length >= 10) { add.disabled = true; add.title = 'The cap is 10 metric entries.'; }
  else {
    add.disabled = lock;
    add.onclick = () => { tgtAdd.has(d.pid) ? tgtAdd.delete(d.pid) : tgtAdd.add(d.pid); render(); };
  }
  const out = h('div', 'pl-mg', h('div', 'pl-lbl', 'Metric targets'), box, h('div', 'pl-tgt-add', add));
  if (tgtAdd.has(d.pid)) {
    if (!collectors.at) out.append(h('div', 'pl-empty', 'Loading the collectors...'));
    else {
      const shown = collectors.list.filter((c) => c.live); // a collector this workspace does not show is not offered
      if (!shown.length) out.append(h('div', 'pl-empty', 'No collector is shown in this workspace.'));
      for (const c of shown) {
        const open = tgtOpen.has(`${d.pid}\u0000${c.name}`);
        const n = c.live.rows?.length ?? 0;
        const head = h('button', `pl-tgt-col${open ? ' open' : ''}`,
          h('span', 'pl-tgt-chev', open ? '\u25be' : '\u25b8'),
          Object.assign(h('span', 'pl-tgt-name', c.name), { title: c.name }),
          h('span', 'pl-tgt-ar', n ? `${n} row${n === 1 ? '' : 's'}` : 'no rows'),
          h('span', `chip ${c.live.state === 'ok' ? 'ok' : c.live.state === 'stale' ? 'warn' : 'crit'}`, c.live.state));
        head.type = 'button';
        head.setAttribute('aria-expanded', String(open));
        head.setAttribute('aria-label', `Show the rows of collector ${c.name}`);
        head.dataset.fk = `tgt:c:${c.name}`;
        head.onclick = () => { const k = `${d.pid}\u0000${c.name}`; tgtOpen.has(k) ? tgtOpen.delete(k) : tgtOpen.add(k); render(); };
        out.append(head);
        if (open) {
          if (!n) out.append(h('div', 'pl-tgt-norow', `The collector is ${c.live.state}: no rows to pick.`));
          else for (const r of c.live.rows) {
            const pick = h('button', 'pl-tgt-pickb', '+');
            pick.type = 'button';
            pick.setAttribute('aria-label', `Add the row ${r.id} of collector ${c.name} as a metric target of pipeline ${d.pid}`);
            pick.dataset.fk = `tgt:p:${c.name}:${r.id}`;
            if (picked.has(`${c.name}\0${r.id}`)) { pick.disabled = true; pick.title = 'This row is already a target.'; }
            else {
              pick.disabled = lock;
              pick.onclick = () => mgStageMetrics(d, ov, [...list.map((t) => ({ name: t.name, actionRow: t.actionRow })), { name: c.name, actionRow: r.id }]);
            }
            out.append(h('div', 'pl-tgt-pick',
              Object.assign(h('span', 'pl-tgt-id', r.id), { title: r.id }),
              Object.assign(h('span', 'pl-tgt-plabel', r.label ?? ''), { title: r.label ?? '' }),
              rowChip(c.live, r),
              pick));
          }
        }
      }
    }
  }
  return out;
}

// The who-decides line of an escalated item (C13): the arbiter case means read-only, no buttons.
const whoText = (d, i) => {
  const to = i.escTo ?? d.escalateTo;
  return to === 'user' ? 'Waiting for you' : to === 'both' ? 'Waiting for you or Jarvis (first answer wins)' : 'Waiting for Jarvis (arbiter)';
};

// The reusable tooltip of the two pipeline dialogs, the house .cf-tip pattern of the connections
// dialog: a painted card, no native title. It opens on hover and on keyboard focus, flips up when
// no room is below and slides left when it would cross the right edge of its dialog.
const tipOn = (btn, text) => {
  const tip = h('div', 'cf-tip', text);
  const show = () => {
    tip.classList.add('open');
    tip.classList.remove('up');
    tip.style.setProperty('--cf-tip-x', '0px');
    const b = btn.getBoundingClientRect(), r = tip.getBoundingClientRect();
    const edge = Math.min(btn.closest('dialog')?.getBoundingClientRect().right ?? Infinity, window.innerWidth) - 8;
    if (r.right > edge) tip.style.setProperty('--cf-tip-x', `${Math.ceil(edge - r.width - b.left)}px`);
    if (tip.getBoundingClientRect().bottom > window.innerHeight - 8) tip.classList.add('up');
  };
  const hide = () => tip.classList.remove('open', 'up');
  btn.addEventListener('pointerenter', show);
  btn.addEventListener('pointerleave', hide);
  btn.addEventListener('focus', show);
  btn.addEventListener('blur', hide);
  return h('div', 'ans-col', btn, tip);
};

// The five answers of an escalated item, one shared box for the dialog and the escalation dialog:
// five equal buttons in one row, each hint a hover tooltip (the keyboard focus opens it too). Move
// to a step and Mark done replace the row in place (same height, no jump); Move restores the five
// answers on Cancel or Escape.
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
    return tipOn(b, hint);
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

// The watched run of a running item, from the row the pipeline panel payload carries (the pipeline
// polls its watched ids itself); shared by the row builder and the row's change signature, so the
// two can never disagree.
const runOf = (i) => (i.state === 'running' && !i.cut && i.run ? i.run.row ?? null : null);

// The row of one item of the pipeline: the step column carries the waiting words, a retry appends
// its attempt, the time column counts from the watched run's start, or from the step's own start
// while an agent or script step runs (a queued row shows dashes: nothing runs yet).
function itemRow(i) {
  const run = runOf(i);
  const st = i.queued ? 'q' : i.state === 'running' ? 'run' : i.state === 'escalated' ? 'esc' : 'done';
  const step = `${i.step}${i.attempt > 1 ? ` (retry ${i.attempt}/${i.max})` : ''}`;
  const mine = !run && !i.cut && !i.queued && i.state === 'running' && i.startedAt && Date.parse(i.startedAt) ? i.startedAt : null;
  return tableRow(i, { state: st, step, time: run && Date.parse(run.startedAt) ? run.startedAt : mine, title: i.title ?? '-', err: run?.state === 'failed' && run.error ? run.error : '' });
}

// Everything an item row shows; a change signature for the keyed sync, so an unchanged row keeps
// its node (and a tick that moves nothing rebuilds no row at all).
const rowSig = (i) => JSON.stringify([i.state, i.queued, i.step, i.stepName, i.attempt, i.max, i.title, i.link, i.cut, i.run?.source, i.run?.ref, runOf(i)?.state, runOf(i)?.error, runOf(i)?.startedAt, i.startedAt]);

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

// The three top-level tabs of a running pipeline: RUNS | MANAGE | SPEC, in the app tab style. The
// choice persists per pid for the open session; a fresh open starts on RUNS.
function viewTabs(d) {
  const bar = h('div', 'pl-tabs pl-vtabs');
  const cur = plView.get(d.pid) ?? 'runs';
  for (const [id, label] of [['runs', 'RUNS'], ['manage', 'MANAGE'], ['spec', 'SPEC']]) {
    const b = h('button', `pl-vtab${cur === id ? ' active' : ''}`, label);
    b.type = 'button';
    b.dataset.fk = `vt:${id}`;
    b.setAttribute('aria-label', `Show the ${label} tab of pipeline ${d.pid}`);
    b.onclick = () => { if (cur === id) return; id === 'runs' ? plView.delete(d.pid) : plView.set(d.pid, id); render(); };
    bar.append(b);
  }
  return bar;
}

// ---- the SPEC view ----
// The autoscale config fields in row order, shared by the SPEC view's "overridden" markers and the
// MANAGE tab's badges (one list, so the two can never disagree).
export const AUTO_FIELDS = ['every', 'min', 'max', 'onShrink', 'onGrow', 'metrics'];
// The override diff: every field whose workspace entry differs from the spec value, mapped to the spec
// value it replaces. The payload fields (the overview entry's `defaults` and `overrides`) land with the
// server override work; until then an absent entry means no marker at all, the spec values stand alone.
export function autoOverrideDiff(spec, entry) {
  const out = new Map();
  if (!spec || !entry) return out;
  for (const k of AUTO_FIELDS) {
    if (!Object.hasOwn(entry, k)) continue;
    const same = k === 'metrics' ? JSON.stringify(spec[k] ?? []) === JSON.stringify(entry[k]) : spec[k] === entry[k];
    if (!same) out.set(k, spec[k]);
  }
  return out;
}
// The spec side of a metrics list, for a marker's text: one "name row actionRow" per entry.
const autoTxt = (v) => (Array.isArray(v) ? v.map((m) => `${m.name} row ${m.actionRow}`).join('; ') : String(v));
// One ellipsis line of the read-only view: the text clips inside its box, the full text sits in the title.
const eline = (cls, text) => Object.assign(h('span', cls, text), { title: text });

// The SPEC view, read-only: one block per flow step in the order the server walks from start (every on
// target followed, each step once), so any pipeline shape renders its whole graph - a branching step
// lists every target inside its own block, no eval-specific layout. Below the steps the pool_autoscale
// config view: the effective values with an "overridden" marker on every field the workspace entry
// changes, the same diff the MANAGE badges read. No inputs anywhere on this tab.
function specView(d, ov) {
  const box = h('div', 'pl-scroll pl-spec', h('div', 'pl-lbl', 'Steps'));
  const steps = h('div', 'pl-spec-steps');
  if (!d.flow?.length) steps.append(h('div', 'pl-empty', 'The spec has no steps.'));
  for (const s of d.flow ?? []) {
    const block = h('div', 'pl-spec-step', h('div', 'pl-spec-h', eline('pl-spec-n', s.name), h('span', 'pl-spec-k', s.kind)));
    for (const [k, t] of s.on ?? []) block.append(eline('pl-spec-t', `on ${k} -> ${t}`));
    if (s.onExhausted) block.append(eline('pl-spec-t', `exhausted -> ${s.onExhausted}`));
    if (s.checks?.length) block.append(eline('pl-spec-t', `checks: ${s.checks.join(', ')}`));
    steps.append(block);
  }
  box.append(steps);
  const spec = ov?.defaults ?? d.specAutoscale ?? null; // the overview entry's `defaults` is the override payload's spec side once the server work lands; the panel's own view stands in until then
  const entry = ov?.overrides ?? null; // the workspace entry: absent, the spec values stand alone and no marker shows
  if (!spec) return box; // a spec without pool_autoscale shows the steps only
  const diff = autoOverrideDiff(spec, entry);
  const eff = (k) => entry?.[k] ?? spec[k];
  const cfg = h('div', 'pl-spec-auto', h('div', 'pl-lbl', 'Pool autoscale'));
  const mark = (k, specText) => (diff.has(k) ? Object.assign(h('span', 'pl-spec-ov', `overridden (spec value ${specText})`), { title: `the spec value is ${specText}` }) : null);
  const row = (k, label, value, specText) => cfg.append(h('div', 'pl-spec-cfg', h('span', 'pl-spec-cl', label), eline('pl-spec-cv', value), mark(k, specText)));
  row('every', 'tick every', `${eff('every')} s`, `${spec.every} s`);
  row('min', 'min', String(eff('min')), String(spec.min));
  row('max', 'max', String(eff('max')), String(spec.max));
  row('onGrow', 'on grow', `+${eff('onGrow') ?? 1}`, `+${spec.onGrow ?? 1}`);
  row('onShrink', 'on shrink', eff('onShrink') != null ? `-${eff('onShrink')}` : 'to min', spec.onShrink != null ? `-${spec.onShrink}` : 'to min'); // onShrink/onGrow land with the scale-rule work: until then the base rule drops the pool to min on shrink and grows by 1; on shrink sits last, same order as MANAGE
  // the metric targets: the first value rides the label's own line (no empty label row), the rest
  // follow one per line under the value column; the "none" text is a defensive fallback for schema changes
  const ms = eff('metrics') ?? [];
  cfg.append(h('div', 'pl-spec-cfg', h('span', 'pl-spec-cl', 'metric targets'),
    eline('pl-spec-cv', ms.length ? `${ms[0].name} row ${ms[0].actionRow}` : 'none'), mark('metrics', autoTxt(spec.metrics))));
  for (const m of ms.slice(1)) cfg.append(h('div', 'pl-spec-m', eline('pl-spec-cv', `${m.name} row ${m.actionRow}`)));
  box.append(cfg);
  return box;
}

// ---- the in-place update ----
// One keyed section of the dialog: `k` is the stable key (data-k) of the section's node, `s` the
// signature of everything the node shows, `make` builds a fresh node, `patch` refreshes a kept node
// whose signature already covers it. sync() reconciles one container's element children against the
// expected list: same key and same signature means the node is left untouched (its scroll, an open
// select inside it and the focus on it all survive), a changed signature rebuilds the node, a new
// key is inserted at its place, a gone key is removed. render() replaces only what changed, so a
// tick that moves a time or a count never rebuilds the detail root and the scroll boxes keep their
// position without any carry code.
const sync = (parent, kids) => {
  const old = new Map([...parent.children].map((el) => [el.dataset.k, el]));
  let at = null;
  const kept = new Set();
  for (const kid of kids) {
    let el = old.get(kid.k) ?? null;
    let fresh = false;
    if (el && el.dataset.s !== kid.s) { const n = kid.make(); n.dataset.k = kid.k; n.dataset.s = kid.s; el.replaceWith(n); el = n; }
    else if (!el) { el = kid.make(); el.dataset.k = kid.k; el.dataset.s = kid.s; fresh = true; }
    else kid.patch?.(el);
    if (fresh || el.previousElementSibling !== at) parent.insertBefore(el, at ? at.nextElementSibling : parent.firstElementChild);
    at = el;
    kept.add(el);
  }
  for (const el of [...parent.children]) if (!kept.has(el)) el.remove();
};

// The children of the one scrollable item list: the sticky column header, then the four accordion
// sections - Running, Queued, Skipped, Done - each with its foldable header and its live count.
// Running holds the Add next control, Queued its head rows and "Show all"; Skipped and Done hold
// the finished rows (grouped from d.finished by state, never merged; the panel payload carries the
// full list, so no section truncates and no "older" line exists). A step filter narrows every
// section to the rows at that step (a queued item sits at no step yet, so the filter empties the
// queue). Rows are keyed by item id (data-item already carries it for the tests), a changed row
// swaps its node, an unchanged row keeps it.
function listKids(d, { end, filter, shown, esc }) {
  const kids = [{ k: 'thead', s: '', make: THEAD }];
  const secHead = (sec, title, count, ...side) => {
    const open = !isFolded(d.pid, sec);
    const fold = h('button', 'pl-fold', h('span', 'pl-caret', open ? '\u25be' : '\u25b8'), h('span', 'pl-sec-t', `${title} ${count}`));
    fold.type = 'button';
    fold.dataset.fk = `fold:${sec}`;
    fold.setAttribute('aria-expanded', String(open));
    fold.setAttribute('aria-label', `${open ? 'Fold' : 'Unfold'} the ${title} section of pipeline ${d.pid}`);
    fold.onclick = () => { toggleSec(d.pid, sec); render(); };
    return h('div', 'pl-sec', fold, ...side);
  };
  const folded = (sec) => isFolded(d.pid, sec);
  // Running
  kids.push({
    k: 'sec:run',
    s: JSON.stringify([folded('run'), shown.length, end, filter, d.queueIds?.length ?? 0, d.status, armedNext.has(d.pid), busy.has(d.pid)]),
    make: () => {
      const head = secHead('run', 'Running', shown.length);
      if (!end && !filter && d.queueIds?.length) {
        const paused = d.status === 'paused', lock = busy.has(d.pid);
        const onArmed = () => {
          if (paused && !armedNext.has(d.pid)) { armedNext.add(d.pid); armedNextAt.set(d.pid, Date.now()); setTimeout(() => { armedNext.delete(d.pid); render(); }, ARM_MS); render(); return; } // armed in place: a redraw would drop the focus
          if (Date.now() - (armedNextAt.get(d.pid) ?? 0) < ARM_GUARD_MS) return; // a double click right after arming is one intent
          armedNext.delete(d.pid); armedNextAt.delete(d.pid);
          void control(d, 'next', {}, 'add the next item from the queue', render);
        };
        const next = pnBtn('Add next from queue', onArmed, `Start the head item of the queue of pipeline ${d.pid}`);
        next.disabled = lock;
        if (paused && armedNext.has(d.pid)) { next.textContent = 'Confirm?'; next.classList.add('armed'); next.setAttribute('aria-label', `Confirm: start the head item of the queue of pipeline ${d.pid}`); next.title = 'Click again to start the head queue item'; }
        else next.title = paused ? 'Starts the head queue item while paused; the first click only arms it' : 'Start the head item of the queue';
        head.append(next);
      }
      return head;
    },
  });
  if (!folded('run')) {
    if (shown.length) for (const i of shown) kids.push({ k: `r:${i.id}`, s: rowSig(i), make: () => itemRow(i) });
    else if (!esc.length) kids.push({ k: 'empty:run', s: end ? 'e' : 'r', make: () => h('div', 'pl-empty', end ? 'No items.' : 'No items in progress.') });
  }
  // Queued
  const ids = end || filter ? [] : d.queueAll ?? []; // every waiting item with its title beside the id
  const qCount = filter ? 0 : d.queued;
  const qOpen = !folded('q');
  kids.push({
    k: 'sec:q',
    s: JSON.stringify([folded('q'), qCount, queueOpen.has(d.pid), ids.length > QUEUE_HEAD]),
    make: () => {
      const head = secHead('q', 'Queued', qCount, h('span', 'pl-qhint', 'the pool starts the next one when a slot frees'));
      if (qOpen && ids.length > QUEUE_HEAD) {
        const show = h('button', 'pl-showall', queueOpen.has(d.pid) ? 'Show less' : 'Show all');
        show.type = 'button';
        show.setAttribute('aria-label', queueOpen.has(d.pid) ? `Fold the queue of pipeline ${d.pid} back to its head` : `Show the whole queue of pipeline ${d.pid}`);
        show.onclick = () => { queueOpen.has(d.pid) ? queueOpen.delete(d.pid) : queueOpen.add(d.pid); render(); };
        head.append(show);
      }
      return head;
    },
  });
  if (qOpen) {
    const rows = queueOpen.has(d.pid) ? ids : ids.slice(0, QUEUE_HEAD);
    for (const i of rows) kids.push({ k: `q:${i.id}`, s: '', make: () => tableRow(i, { state: 'q', step: 'queued', title: i.title ?? '-' }) });
    const more = ids.length - rows.length;
    if (more > 0) kids.push({ k: 'more', s: String(more), make: () => h('div', 'pl-more', `and ${more} more`) });
    if (!ids.length && !qCount) kids.push({ k: 'empty:q', s: '', make: () => h('div', 'pl-empty', 'The queue is empty.') });
  }
  // Skipped and Done: the finished rows grouped by state (a skipped item is never merged into the
  // done ones or the queue); the header count is the server's live count, the rows come from the
  // full finished list the panel carries
  for (const [sec, state, empty] of [['skip', 'skipped', 'No skipped items.'], ['done', 'done', 'No done items.']]) {
    const rows = (d.finished ?? []).filter((i) => i.state === state && (!filter || stepOf(i) === filter));
    const count = filter ? rows.length : d[state] ?? 0;
    kids.push({
      k: `sec:${sec}`,
      s: JSON.stringify([folded(sec), count]),
      make: () => secHead(sec, sec === 'skip' ? 'Skipped' : 'Done', count),
    });
    if (folded(sec)) continue;
    for (const i of rows) kids.push({ k: `f:${i.id}`, s: rowSig(i), make: () => itemRow(i) });
    if (!rows.length) kids.push({ k: `empty:${sec}`, s: '', make: () => h('div', 'pl-empty', empty) });
  }
  return kids;
}

// The flush-right state action of the head band (the Q19 rework): one quiet button, vertically
// centered in the band. START is a selected spec's own action, Pause/Resume a running pipeline's;
// an ended pipeline shows none.
const stateBtn = (label, aria, fk, lock, on) => {
  const b = h('button', 'btn quiet pl-state', label);
  b.type = 'button';
  b.setAttribute('aria-label', aria);
  b.dataset.fk = fk;
  b.disabled = lock;
  b.onclick = on;
  return b;
};

// The whole right side of a running pipeline, as the keyed sections of the detail pane: the head
// (the title, the state chip and the flush-right state action), the pause note, the three top-level
// tabs, then the pane of the chosen tab - RUNS (the step tabs, the item list, the finished group),
// MANAGE (the pool line, the autoscale section of specs with pool_autoscale, the overrides footer)
// or SPEC (the flow steps, read-only). The panel data drives it; the overview row
// carries the pool limits.
function pipeKids(d) {
  const end = ended(d), paused = d.status === 'paused', lock = busy.has(d.pid);
  const ov = overview.pipelines.find((p) => p.pid === d.pid);
  const kids = [];
  // the head band: the title, the state chip, and the state action flush right - Pause on a running
  // pipeline, Resume on a paused one, nothing on an ended one (the chip keeps reporting the state)
  kids.push({
    k: 'head',
    s: JSON.stringify([d.status, lock]),
    make: () => {
      const head = h('div', 'pl-head', h('h4', '', d.pid), chip(end ? 'done' : paused ? 'paused' : 'running'));
      if (!end) {
        const verb = paused ? 'Resume' : 'Pause';
        head.append(stateBtn(verb, `${verb} pipeline ${d.pid}`, 'b:toggle', lock, () => control(d, verb.toLowerCase(), {}, verb.toLowerCase(), render)));
      }
      return head;
    },
  });
  if (d.note) kids.push({ k: 'note', s: d.note, make: () => Object.assign(h('div', 'pl-note', d.note), { title: d.note }) }); // the full pause reason, who or what paused it
  const view = plView.get(d.pid) ?? 'runs';
  kids.push({ k: 'vtabs', s: view, make: () => viewTabs(d) });
  if (view === 'manage') {
    if (!end) {
      const pend = poolPendingOf(d.pid);
      const drPool = draftOf(d.pid).pool ?? null; // the staged pool of the batch
      kids.push({
        k: 'pool',
        s: JSON.stringify([!d.autoscale || d.autoscale === 'suspended' || pend != null || drPool != null, pend, drPool, d.pool, d.poolMax, d.autoscale, d.inFlight > d.pool, ov?.poolMax, ov?.autoscale?.min, ov?.autoscale?.max, lock]),
        make: () => {
          const manual = !d.autoscale || d.autoscale === 'suspended' || poolPendingOf(d.pid) != null || draftOf(d.pid).pool != null;
          const pool = h('div', 'pl-pool',
            h('span', 'pl-pool-t', `Pool: ${manual ? 'manual' : 'auto'}`), // no count here: the stepper beside it is the one number carrier, in every mode
            poolStepper(d, lock, render, { label: false, draft: { value: draftOf(d.pid).pool ?? null, set: (n) => mgStage(d, ov, 'pool', n) } }));
          if (d.autoscale) { // a spec with a pool_autoscale section: the toggle is pressed while autoscale owns the pool
            const auto = h('button', 'btn quiet', 'Auto');
            auto.type = 'button';
            auto.setAttribute('aria-pressed', String(d.autoscale === 'active'));
            auto.setAttribute('aria-label', `Hand the pool of pipeline ${d.pid} back to autoscale`);
            auto.dataset.fk = 'b:auto';
            auto.disabled = lock;
            auto.onclick = async () => {
              { // handing the pool back gives up the manual value: a staged pool leaves the batch with it
                const dr = { ...draftOf(d.pid) };
                if (dr.pool !== undefined) { delete dr.pool; Object.keys(dr).length ? mgDraft.set(d.pid, dr) : mgDraft.delete(d.pid); }
              }
              busy.add(d.pid); render();
              const r = await wsPost(`/api/pipelines/${d.pid}/pool`, { ws: WS, auto: true }).catch((e) => ({ ok: false, status: 0, text: e.message }));
              busy.delete(d.pid); render();
              if (!r.ok) toast(`Could not hand the pool back to autoscale: ${r.status ? `${r.status} ` : ''}${r.text}`);
            };
            pool.append(auto);
          }
          if (ov) pool.append(h('span', 'pl-plim', ov.autoscale ? `Auto range ${ov.autoscale.min} to ${ov.autoscale.max}, max ${ov.poolMax}` : `Max ${ov.poolMax}`));
          return pool;
        },
      });
      if (ov?.defaults) { // a spec with a pool_autoscale section: the autoscale section, the metric targets picker, the overrides footer
        const mgSig = JSON.stringify([ov.defaults, ov.overrides ?? null, lock, d.poolMax, draftOf(d.pid)]);
        void fetchCollectors(); // the live rows of the target chips and of the picker ride the collectors list payload
        const tgtSig = JSON.stringify([ov.overrides?.metrics ?? ov.defaults.metrics, draftOf(d.pid).metrics ?? null, lock, tgtAdd.has(d.pid), [...tgtOpen].filter((k) => k.startsWith(`${d.pid}\u0000`)), collectorsDigest()]);
        kids.push({ k: 'auto', s: mgSig, make: () => manageBlock(d, ov, lock) });
        kids.push({ k: 'mgtgt', s: tgtSig, make: () => targetsBlock(d, ov, lock) });
        // the fact strip of a pool above the autoscale ceiling: one sentence, no buttons - what to
        // do about it stays with the user (the stepper, Auto, the next tick). The shown max counts,
        // so a staged ceiling moves the strip before Confirm and back
        const wMax = mgShown(d, ov).shown.max;
        if (d.pool > wMax) kids.push({ k: 'poolwarn', s: JSON.stringify([d.pool, wMax]), make: () => h('div', 'pl-mg-warn', `Pool ${d.pool} sits above autoscale max ${wMax}`) });
      }
      // the footer also rides a staged pool of a plain spec (no autoscale section anywhere else)
      if (ov?.defaults || draftOf(d.pid).pool !== undefined)
        kids.push({ k: 'mgfoot', s: JSON.stringify([ov?.defaults ?? null, ov?.overrides ?? null, lock, draftOf(d.pid)]), make: () => manageFoot(d, ov, lock) });
    } else kids.push({ k: 'mg-empty', s: '', make: () => h('div', 'pl-empty', 'The pipeline has ended. Start it again from the list.') });
    return kids;
  }
  if (view === 'spec') {
    kids.push({
      k: 'specview',
      // the live `at` counts stay out of the signature: the SPEC view shows the spec, a count change must not rebuild it and reset its scroll
      s: JSON.stringify([d.flow?.map((s) => [s.name, s.kind, s.on, s.onExhausted, s.checks]) ?? [], d.specAutoscale ?? null, ov?.defaults ?? null, ov?.overrides ?? null]),
      make: () => specView(d, ov),
    });
    return kids;
  }
  // RUNS: the steps as real tabs (Q42 B) and the one scrollable item list below them (Q40 A + Q41
  // A): the tab filter narrows every section of the list, "All" resets it (the tab itself is the
  // only filter control, the old note-and-clear row is gone).
  const runRows = d.items.filter((i) => i.state !== 'escalated');
  const esc = d.items.filter((i) => i.state === 'escalated');
  const filter = end ? '' : plTab.get(d.pid) ?? '';
  const shown = filter ? runRows.filter((i) => stepOf(i) === filter) : runRows;
  const counts = new Map(d.flow?.map((s) => [s.name, 0]));
  for (const i of runRows) counts.set(stepOf(i), (counts.get(stepOf(i)) ?? 0) + 1);
  const all = runRows.length + (end ? 0 : d.queued);
  if (d.flow?.length) {
    kids.push({
      k: 'steps',
      s: JSON.stringify([filter, all, d.flow.map((s) => [s.name, s.at]), [...counts.entries()]]),
      make: () => h('div', '', h('div', 'pl-lbl', 'Steps'), stepTabs(d, counts, all, filter, render)),
    });
  }
  if (esc.length) kids.push({
    k: 'needs',
    s: JSON.stringify(esc.map((i) => [i.id, i.title ?? '', i.reason ?? '', i.escTo ?? d.escalateTo])),
    make: () => h('div', '', h('div', 'pl-lbl', 'Needs you', chip('needs-you', String(esc.length))), h('div', 'esc-list', ...esc.map((i) => escItem(d, i, render)))), // needs-you is the state that maps to the warn look: 'warn' itself is not a chip state, the map would fall back to the neutral n
    // a control request in flight locks the answer buttons in place, also inside an open Move or Done replacement box: the section keeps its nodes (an open Move select or done-note input inside it must survive the redraw), and a second click cannot fire a second resolve
    patch: (el) => { for (const b of el.querySelectorAll('.ans .btn, .ans-move .btn')) b.disabled = lock; },
  });
  // the list owns the remaining height and scrolls on its own; the headers stick to its top. The
  // finished items live in it too now: the Skipped and the Done sections of the accordion.
  kids.push({
    k: 'list', s: '', // the scroll box itself is never replaced: its scroll position and a focus on it survive every update
    make: () => { const el = h('div', 'pl-scroll'); sync(el, listKids(d, { end, filter, shown, esc })); return el; },
    patch: (el) => sync(el, listKids(d, { end, filter, shown, esc })),
  });
  return kids;
}

// The base name of a path, for the one-line reason of an invalid spec: the file name only, never the absolute path.
const baseName = (p) => String(p ?? '').split('/').pop();
const shortError = (s) => (s.file && s.error ? s.error.split(s.file).join(baseName(s.file)) : s.error ?? '');

// The detail of one catalog spec, as keyed sections: the head band (title, the chip row and the
// flush-right START - disabled with its title on an invalid or disabled-everywhere spec), its
// description and the "Disabled everywhere" switch, which applies at once (the footer hint says so).
function specKids(s) {
  const kids = [{
    k: 'head',
    s: JSON.stringify([s.error ?? '', s.outdated ?? false, s.version ?? 0, s.globalEnabled === false, starting.has(s.name)]),
    make: () => {
      const head = h('div', 'pl-head', h('h4', '', s.name), ...(s.error ? [chip('invalid')] : s.outdated ? [chip('n', `v${s.version}`)] : []));
      const start = h('button', 'btn quiet pl-state', 'Start');
      start.type = 'button';
      start.dataset.fk = `start:${s.name}`;
      start.setAttribute('aria-label', `Start pipeline ${s.name}`);
      if (s.error) { start.disabled = true; start.title = 'Invalid spec'; }
      else if (s.globalEnabled === false) { start.disabled = true; start.title = 'Disabled everywhere. Turn it off to start this pipeline.'; }
      else start.onclick = () => void startSpec(s);
      if (starting.has(s.name)) start.disabled = true;
      head.append(start);
      return head;
    },
  }];
  if (s.error) kids.push({ k: 'err', s: s.error, make: () => Object.assign(h('div', 'pl-spec-err', shortError(s)), { title: s.error }) });
  if (s.description) kids.push({ k: 'desc', s: s.description, make: () => h('p', 'pl-desc', s.description) });
  kids.push({
    k: 'sw',
    s: String(s.globalEnabled === false),
    make: () => {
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
      return sw;
    },
  });
  return kids;
}

// One catalog row of the list (the Q19 rework): a plain md-row - name, chips, the one-line reason
// or description - with no Start button inside (the rail cards overlapped their own text; START is
// the head band action of the selected spec's detail). An invalid spec sorts after all valid ones;
// a spec disabled everywhere sits in the lower sublist, grey.
function catRow(s, redraw) {
  return mdRow({
    key: s.name,
    name: s.name,
    chips: s.error ? [chip('invalid')] : s.outdated ? [chip('n', `v${s.version}`)] : [],
    sub: s.description ?? '',
    failText: s.error ? shortError(s) : '',
    subTitle: s.error ? s.error : s.description ?? '',
    dis: s.globalEnabled === false,
    selected: sel === s.name && selIsSpec,
    onSelect: () => { sel = s.name; selIsSpec = true; redraw(); },
  });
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

// One catalog row as a keyed entry of the rail: everything the row shows is in the signature, so a
// catalog change rebuilds only the rows it touched.
const specRowKid = (s) => ({
  k: `s:${s.name}`,
  s: JSON.stringify([s.globalEnabled === false, !!s.error, s.error ?? '', s.description ?? '', s.outdated ?? false, s.version ?? 0, starting.has(s.name), sel === s.name && selIsSpec]),
  make: () => catRow(s, render),
});

// The left column: the running pipelines, then the catalog. Rows that run first, invalid specs after
// the valid ones, the "Disabled everywhere" sublist last (C10).
function railKids() {
  const kids = [{ k: 'cap:run', s: '', make: () => h('div', 'md-cap', 'Pipelines') }];
  const run = overview.pipelines.map((p) => ({
    k: `p:${p.pid}`,
    s: JSON.stringify([p.paused, p.escalated, sel === p.pid && !selIsSpec]),
    make: () => mdRow({
      key: p.pid, name: p.pid,
      chips: [chip(p.paused ? 'paused' : 'running'), ...(p.escalated.length ? [chip('needs-you', `${p.escalated.length} need you`)] : [])],
      selected: sel === p.pid && !selIsSpec,
      onSelect: () => { sel = p.pid; selIsSpec = false; render(); },
    }),
  }));
  if (run.length) kids.push(...run);
  else kids.push({ k: 'empty:run', s: '', make: () => h('div', 'pl-empty', 'No pipeline is running.') });
  kids.push({ k: 'cap:spec', s: '', make: () => h('div', 'md-cap', 'Start a pipeline') });
  const by = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
  const specs = [...overview.specs].sort(by);
  const off = specs.filter((s) => s.globalEnabled === false);
  const bad = specs.filter((s) => s.globalEnabled !== false && s.error); // an invalid spec sorts after all valid ones
  const ok = specs.filter((s) => s.globalEnabled !== false && !s.error);
  for (const s of [...ok, ...bad]) kids.push(specRowKid(s));
  if (off.length) kids.push({ k: 'cap:off', s: String(off.length), make: () => h('div', 'md-cap', 'Disabled everywhere', h('span', 'chip n', String(off.length))) });
  for (const s of off) kids.push(specRowKid(s));
  if (!specs.length) kids.push({ k: 'empty:spec', s: '', make: () => h('div', 'pl-empty', 'No specs in the catalog.') });
  if (overview.more) kids.push({ k: 'more', s: String(overview.more), make: () => h('div', 'pl-empty', `${overview.more} more not listed`) });
  return kids;
}

// The rail and the detail as the two keyed columns of the md wrapper: both keep their nodes across
// updates, their sections sync in place, so the rail's and the pane's scroll survive every tick.
const railKid = () => ({
  k: 'rail', s: '', // never replaced: the rail's scroll survives every update
  make: () => { const el = h('div', 'md-list'); sync(el, railKids()); return el; },
  patch: (el) => sync(el, railKids()),
});

// The detail pane: which view it holds decides its signature. A selection change (another pipeline,
// another spec, another step tab, another top-level tab) swaps the whole pane so the view starts at
// the top; while the selection holds, the pane keeps its node and its sections sync in place.
const detailSig = () => {
  const tab = !selIsSpec && sel ? plTab.get(sel) ?? '' : '';
  if (selIsSpec) return `s\u0000${sel}\u0000${overview.specs.some((x) => x.name === sel) ? 1 : 0}`;
  const d = sel ? dataOf(sel) : null;
  if (d) return `p\u0000${sel}\u0000${tab}\u0000${plView.get(sel) ?? ''}`;
  if (sel) return overview.pipelines.some((p) => p.pid === sel) ? `l\u0000${sel}` : `g\u0000${sel}`;
  return 'k';
};

const emptyKid = (text) => ({ k: 'empty', s: text, make: () => h('div', 'pl-empty', text) });

function detailKids() {
  if (selIsSpec) {
    const s = overview.specs.find((x) => x.name === sel);
    return s ? specKids(s) : [emptyKid('Pick a pipeline or a spec on the left.')];
  }
  const d = sel ? dataOf(sel) : null;
  if (d) return pipeKids(d);
  if (sel && overview.pipelines.some((p) => p.pid === sel)) return [emptyKid(`Loading ${sel}...`)]; // started from the list: the panel data is on its way
  if (sel) return [emptyKid(`${sel} has ended. Start it again from the list.`)];
  return [emptyKid('Pick a pipeline or a spec on the left.')];
}

const detailKid = () => ({
  k: 'detail',
  s: detailSig(),
  make: () => { const el = h('div', 'md-detail'); sync(el, detailKids()); return el; },
  patch: (el) => sync(el, detailKids()),
});

// While the dialog is open it also polls on its own: the panel events can go quiet (a pipeline that
// ends, a workspace without runners) and a stale catalog would never refresh otherwise.
let pollTimer = null;
function ensurePoll() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { if ($('pipelinesDlg').open) { overviewAt = 0; void fetchOverview().then(render); } }, OVERVIEW_EVERY_MS);
}

// Rebuilds the open dialog or patches it in place. The md wrapper and its two columns keep their
// nodes; every section below them syncs by key, so the frequent poll and panel ticks replace only
// what changed and the list's, the rail's and the pane's scroll survive without carry code. The
// focused control keeps the focus across a rebuild: a same-keyed replacement gets it back by
// data-fk. An input or select of the dialog is never replaced by a tick that does not touch it,
// so it keeps its edit and its open state without any focus guard.
function render() {
  const dlg = $('pipelinesDlg');
  if (!dlg.open) return;
  const fk = dlg.querySelector(':focus')?.dataset?.fk;
  const body = $('pipelinesBody');
  if (!body.firstElementChild) body.replaceChildren(h('div', 'md'));
  sync(body.firstElementChild, [railKid(), detailKid()]);
  tickDurAll(body); // one tier for every running row of the dialog's list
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
  if (pid) { sel = pid; selIsSpec = false; }
  else autoPick(); // the stale overview picks at once, the fresh one re-picks when it lands
  const dlg = $('pipelinesDlg');
  const name = wsNames.get(WS);
  $('plSub').textContent = name ? `Workspace ${name}` : '';
  $('pipelinesBody').replaceChildren(); // a fresh open rebuilds from scratch: every scroll starts at the top
  openDlg(dlg);
  ensurePoll();
  overviewAt = 0; // the auto-pick decides on the live catalog, never on the throttled cache
  void fetchOverview().then(() => { if (!pid && !(sel && overview.pipelines.some((p) => p.pid === sel))) autoPick(); render(); });
  render();
}

// Called from renderPanels: an open dialog follows the panel data. One update per tick: the panel
// data is already in, the catalog fetch rides the same update when its 2 s window is open.
export function pipelinesTick() {
  if (!$('pipelinesDlg').open) { armedNext.clear(); return; }
  void fetchOverview().then(render);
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
        if (++n < 15) return void setTimeout(step, 100); // the row is still shown: the update is on the way
      }
      document.querySelector(`${panel} .pn-tog`)?.focus(); // the row is gone: the section header
    };
    step();
  }, { once: true });
}

$('escClose').onclick = () => $('escalateDlg').close();

Object.assign(ui, { openPipelines, escalateItem });
