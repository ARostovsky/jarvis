import { postJson } from './api.js';
import { chip, rowOf, sec, switchRow, tabsRow, valOf } from './dlgkit.js';
import { atText, pickOf, REPEATS } from './crons-pick.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';
import { fmtFull, fmtStamp } from './util/time.js';

// The Crons tab of Workspace setup: a master-detail view over the workspace's own cron store, the same
// store the arbiter's cron tools write. The server is the single validating authority: nothing is
// marked before a Save attempt, then every refusal it returns (the store's own one-line reasons) shows
// verbatim in the row's red message line and keeps Save off. The Mode row's Simple side synthesizes
// the five schedules people actually write; everything else reads the Custom seat (or the raw
// 5-field expression of the Advanced side), and the expression language itself never lives here.

const MAX_CRONS = 12; // the same bound as the store's; the caption and the disabled foot button show it
const DRAFT = '__new__'; // never a cron id: the ids are cron-<hex>

// ---- the view's state ----
let cronsFor = null; // the workspace summary the view is bound to
let cronsHost = null; // the tab's host element inside #wsSetup
let cronsDirty = null; // the guardTabs footer redraw of the embedding dialog
let cronsList = []; // cronView entries, the store's own order (by next fire)
let cronsAgents = []; // the workspace's agent ids, for the Agent select
let cronsSel = null; // the selected cron id, or DRAFT while the New cron form is open
const cronsEdits = new Map(); // key (cron id or DRAFT) -> { cron?, prompt?, description?, agent?, recurring? }: the unsaved fields
const cronsInvalid = new Map(); // 'cron' | 'prompt' | 'description' | 'agent' -> the message line the row shows
const rawOpen = new Set(); // keys whose Mode row sits on its Advanced side; the Custom seat of the picker holds what the five patterns cannot write
const SCROLL_SEL = ['.md-list', '.md-detail']; // the panes' scrolls carry over a rebuild that shows the same thing
let drawnSel = null, drawnCrons = '', cronsSig = '';

const DRAFT_BASE = { cron: '*/5 * * * *', prompt: '', agent: 'arbiter', recurring: true }; // the arbiter is the default target, recurring the default mode
const baseOf = (key) => key === DRAFT ? DRAFT_BASE : cronsList.find((c) => c.id === key) ?? DRAFT_BASE;
const editOf = (key) => cronsEdits.get(key) ?? {};
const shownOf = (key, field) => editOf(key)[field] ?? baseOf(key)[field];

function setEdit(key, field, v) {
  const e = { ...cronsEdits.get(key) };
  if (v === undefined) delete e[field]; else e[field] = v;
  if (Object.keys(e).length) cronsEdits.set(key, e); else cronsEdits.delete(key);
  cronsDirty?.();
}
// The labels of the unsaved fields: the footer's change counter and the dirty close bar name them.
const FIELD_LABELS = { cron: 'Schedule', prompt: 'Prompt', description: 'Description', agent: 'Agent', recurring: 'One-shot' };
function cronsNames() {
  const out = [];
  for (const [key, e] of cronsEdits) for (const k of Object.keys(e)) out.push(key === DRAFT ? `New cron: ${FIELD_LABELS[k]}` : FIELD_LABELS[k]);
  return out;
}
function cronsModel() {
  return {
    count: () => cronsNames().length,
    valid: () => cronsInvalid.size === 0, // a row that holds a message line keeps SAVE off (dlgkit)
    names: () => cronsNames(),
    discard: () => { cronsEdits.clear(); cronsInvalid.clear(); rawOpen.clear(); if (cronsSel === DRAFT) cronsSel = cronsList[0]?.id ?? null; buildCrons(); },
    next: () => {
      const keys = [...cronsEdits.keys()];
      if (!keys.length || !cronsHost) return;
      const order = [...cronsHost.querySelectorAll('.md-row')].map((r) => r.dataset.name).filter((n) => keys.includes(n));
      if (!order.length) return;
      cronsSel = order[(order.indexOf(cronsSel) + 1) % order.length];
      buildCrons();
      cronsHost.querySelector(`.md-row[data-name="${CSS.escape(cronsSel)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    save: () => saveCrons(),
  };
}

// ---- the server round trips ----
async function loadCrons() {
  if (!cronsFor) return;
  try {
    const r = await fetch(`/api/crons?ws=${encodeURIComponent(cronsFor.id)}`);
    if (!r.ok) return;
    const j = await r.json();
    cronsList = Array.isArray(j.crons) ? j.crons : [];
    cronsAgents = Array.isArray(j.agents) ? j.agents : [];
  } catch { /* the next sync retries */ }
}
// A refused save maps the store's own reason to the row it belongs to; anything without a field prefix
// (the cap, a cron deleted elsewhere) is a toast, and the list reloads so the view tells the truth.
function refuse(text) {
  const msg = (text || '').trim();
  const at = msg.startsWith('cron:') ? 'cron' : msg.startsWith('prompt:') ? 'prompt' : msg.startsWith('description:') ? 'description' : msg.startsWith('agent:') ? 'agent' : null;
  if (at) { cronsInvalid.set(at, msg); buildCrons(); cronsDirty?.(); return true; }
  toast(`cron save failed: ${msg || 'unknown reason'}`);
  return false;
}
async function saveCrons() {
  for (const [key, e] of [...cronsEdits.entries()]) {
    const r = key === DRAFT
      ? await postJson('/api/crons', { ws: cronsFor.id, cron: shownOf(key, 'cron'), prompt: shownOf(key, 'prompt'), description: shownOf(key, 'description') || undefined, agent: shownOf(key, 'agent'), recurring: shownOf(key, 'recurring') }).catch((x) => x)
      : await postJson(`/api/crons/${encodeURIComponent(key)}`, { ws: cronsFor.id, ...e }, 'PATCH').catch((x) => x);
    if (r instanceof Error) { toast(`cron save failed: ${r.message}`); return false; }
    if (!r.ok) {
      if (refuse(await r.text())) return false;
      // a cron deleted elsewhere (another writer, the chat): drop its stale edit, show the list as it is
      await loadCrons();
      for (const k of [...cronsEdits.keys()]) if (k !== DRAFT && !cronsList.some((c) => c.id === k)) cronsEdits.delete(k);
      buildCrons();
      return false;
    }
    if (key === DRAFT) cronsSel = (await r.json()).id ?? null;
  }
  cronsEdits.clear();
  cronsInvalid.clear();
  await loadCrons();
  buildCrons();
  return true;
}
async function deleteCron(id) {
  const r = await fetch(`/api/crons/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'content-type': 'application/json', origin: location.origin }, body: JSON.stringify({ ws: cronsFor.id }) }).catch((e) => e);
  if (r instanceof Error) return toast(`cron delete failed: ${r.message}`);
  if (!r.ok) return toast(`cron delete failed: ${(await r.text()) || r.status}`);
  note('Cron deleted'); // the store also cancelled a still-queued tick
  cronsEdits.delete(id);
  cronsInvalid.clear();
  cronsSel = null;
  await loadCrons();
  buildCrons();
  cronsDirty?.();
}

// ---- the list pane ----
function cronRow(c) {
  const row = h('button', `md-row${c.id === cronsSel ? ' sel' : ''}${cronsEdits.has(c.id) ? ' chg' : ''}`);
  row.type = 'button';
  row.dataset.name = c.id;
  const meta = [c.agent, `next ${fmtStamp(c.nextRun)}`, ...(c.recurring ? [] : ['once'])].join(' - ');
  // the description is the row's sub-line when one exists, the prompt only otherwise; the prompt's full
  // text always rides the tooltip, the house hover pattern of every clipped row
  row.title = `${c.description ? `${c.description}\n` : ''}${c.prompt}\n${meta}`;
  row.append(
    h('span', 'md-top', h('span', 'md-name crn-mono', c.cron)),
    h('div', 'md-sub', c.description || c.prompt),
    h('div', 'md-meta', meta),
    h('span', 'md-side'),
  );
  row.onclick = () => { if (cronsSel !== c.id) { cronsSel = c.id; buildCrons(); } };
  return row;
}
// The pinned New cron foot button, the collectors' pinned-foot idiom: disabled at the cap with the
// store's own reason as its disabled tooltip; the server refuses a raced create with the same words.
function cronsFoot() {
  const foot = h('div', 'coll-foot');
  const b = h('button', 'coll-new', 'New cron');
  b.type = 'button';
  b.title = 'Opens an empty detail form';
  if (cronsList.length >= MAX_CRONS) { b.disabled = true; b.title = `this workspace holds at most ${MAX_CRONS} crons: delete one first`; }
  b.onclick = () => { cronsSel = DRAFT; buildCrons(); };
  foot.append(b);
  return foot;
}

// ---- the detail form ----
// One message line element: the server's own refusal verbatim, the only validation there is. The line
// shows only while a reason exists: never before a Save attempt, gone with the edit that fixes it.
const ruleLine = (field) => {
  const line = h('div', 'f-rule');
  const show = () => { const reason = cronsInvalid.get(field); line.textContent = reason ?? ''; line.classList.toggle('err', !!reason); };
  show();
  return { line, show };
};
const clearLine = (field) => { cronsInvalid.delete(field); };
// The Mode row: the fixed segmented control of the schedule block, the house tab pair (dlgkit's
// tabsRow). It never moves and works for the draft and the saved cron alike: switching to Advanced
// swaps only the rows below it for the raw 5-field input, switching back folds the picker in, and no
// row carries a mode link of its own. An expression the five patterns cannot write takes a third,
// disabled Custom seat between the two - never a Simple claim - and the disabled Custom seat of the
// Repeat select below, instead of holding the raw mode open.
function modeRow(key) {
  const custom = !rawOpen.has(key) && pickOf(shownOf(key, 'cron')) === null;
  const seg = tabsRow([
    { id: 'simple', label: 'Simple' },
    ...(custom ? [{ id: 'custom', label: 'Custom', disabled: true }] : []),
    { id: 'advanced', label: 'Advanced' },
  ], custom ? 'custom' : rawOpen.has(key) ? 'advanced' : 'simple', (id) => {
    const adv = id === 'advanced';
    if (adv === rawOpen.has(key)) return;
    if (adv) rawOpen.add(key);
    else { rawOpen.delete(key); cronsInvalid.delete('cron'); }
    buildCrons();
  });
  return rowOf('Mode', seg);
}
// The connstyle row with its message line in the row's second grid line, where the rule shows only
// while a reason exists (the secsField arrangement).
const ruleRow = (label, rule, ...fields) => h('div', 'se-row', h('span', 'se-l', label), h('div', 'se-f', ...fields), rule);
// The Schedule rows under the Mode row: the Repeat select and the At time input synthesize the
// expression, the Expression row shows it read-only in mono; the raw 5-field input replaces all
// three while the Mode row's Advanced side is on. An expression none of the five patterns wrote
// shows as the disabled Custom seat of the Repeat select: the picker never rewrites what it cannot
// write, picking one of the five does.
// `hooks` hears every schedule edit: the cron message line and the row's chg dot.
function scheduleRows(key, hooks) {
  if (rawOpen.has(key)) {
    const inp = Object.assign(document.createElement('input'), { type: 'text', value: String(shownOf(key, 'cron') ?? ''), className: 'inp-text crn-mono', spellcheck: false });
    inp.setAttribute('aria-label', 'Expression');
    inp.oninput = () => { const v = inp.value; setEdit(key, 'cron', v === baseOf(key).cron ? undefined : v); clearLine('cron'); hooks.showRule(); hooks.mark(v !== baseOf(key).cron); hooks.dirty(); };
    return [ruleRow('Expression', hooks.rule, inp)];
  }
  const pick = pickOf(shownOf(key, 'cron'));
  const repeat = document.createElement('select');
  repeat.className = 'se-w150';
  if (!pick) repeat.append(Object.assign(document.createElement('option'), { value: 'custom', textContent: 'Custom', disabled: true, selected: true })); // the seat of an expression the picker cannot write; selected by hand, the browser would skip a disabled first option
  for (const r of REPEATS) repeat.append(Object.assign(document.createElement('option'), { value: r.id, textContent: r.label, selected: r.id === pick?.id }));
  repeat.setAttribute('aria-label', 'Repeat');
  const at = Object.assign(document.createElement('input'), { type: 'time', className: 'se-w130', value: atText(pick?.hh ?? '9', pick?.mm ?? '0') });
  at.setAttribute('aria-label', 'At');
  const exprEl = h('span', 'se-v crn-mono', String(shownOf(key, 'cron')));
  // The whole At row goes when the pick has no time, never just the input: a lone "At" label would
  // dangle. The row's own display rules beat the hidden attribute's UA rule, so the [hidden] selector
  // in dlgkit.css is what actually hides it.
  const atRow = rowOf('At', at);
  const sync = () => {
    const r = REPEATS.find((x) => x.id === repeat.value);
    if (!r) { atRow.hidden = true; return; } // the Custom seat: the expression stays as it is until a pattern is picked
    atRow.hidden = !r.at;
    // Under Hourly the time's minute is the minute of each hour and its hour means nothing, the row's
    // own label says so in the house wording of the neighboring rows.
    atRow.firstChild.textContent = r.id === 'hourly' ? 'At, minute of each hour' : 'At';
    const m = /^(\d{1,2}):(\d{2})$/.exec(at.value ?? '') ?? [];
    const v = r.expr(String(Number(m[1] ?? '9')), String(Number(m[2] ?? '0'))); // bare numbers: the time input pads, the contract writes 0 9 * * *
    clearLine('cron'); // a picker edit retires any cron line: a synthesized expression always parses
    setEdit(key, 'cron', v === baseOf(key).cron ? undefined : v);
    exprEl.textContent = v;
    hooks.mark(v !== baseOf(key).cron);
    // A pick off the Custom seat re-words the Mode row (its Custom tab said the schedule was none of
    // the five): only a rebuild swaps it for the Simple seat, the in-place rows cannot.
    if (repeat.querySelector('option[value="custom"]')) buildCrons();
  };
  repeat.onchange = sync;
  at.onchange = sync;
  sync();
  return [rowOf('Repeat', repeat), atRow, ruleRow('Expression', hooks.rule, exprEl)];
}
function detailPane() {
  const d = h('div', 'md-detail');
  const key = cronsSel;
  if (key !== DRAFT && !cronsList.some((c) => c.id === key)) return d;
  const base = baseOf(key);
  const isNew = key === DRAFT;
  // the head band: the title and its chip, the small Delete flush right on a saved cron, the pipelines
  // dialog's state-action placement (.rd-title .btn in runners.css)
  const head = h('h4', 'rd-title', h('span', `rd-name${isNew ? '' : ' crn-mono'}`, isNew ? 'New cron' : String(shownOf(key, 'cron'))), isNew ? chip('draft') : chip('n', base.recurring ? 'recurring' : 'once'));
  if (!isNew) head.append(deleteBtn(d, key));
  d.append(head);

  // the rows carry data-field, so an input flips its own chg dot without a rebuild
  const mark = (field, chg) => { d.querySelector(`[data-field="${field}"]`)?.classList.toggle('chg', chg); };
  const rules = { cron: ruleLine('cron'), prompt: ruleLine('prompt'), description: ruleLine('description'), agent: ruleLine('agent') };

  // Prompt: the full text, always visible and editable in place.
  const prompt = Object.assign(document.createElement('textarea'), { rows: 5, value: String(shownOf(key, 'prompt') ?? '') });
  prompt.setAttribute('aria-label', 'Prompt');
  prompt.oninput = () => { const v = prompt.value; setEdit(key, 'prompt', v === base.prompt ? undefined : v); clearLine('prompt'); rules.prompt.show(); mark('prompt', editOf(key).prompt !== undefined); cronsDirty?.(); };

  // Description: the optional personal note the panel shows beside the prompt and this list in the prompt's
  // place; an emptied note saves as absent (the store treats empty as no description).
  const desc = Object.assign(document.createElement('input'), { type: 'text', value: String(shownOf(key, 'description') ?? ''), maxLength: 200, placeholder: 'a personal note, shown where the prompt is', className: 'inp-text' });
  desc.setAttribute('aria-label', 'Description');
  desc.oninput = () => { const v = desc.value; setEdit(key, 'description', v === (base.description ?? '') ? undefined : v); clearLine('description'); rules.description.show(); mark('description', editOf(key).description !== undefined); cronsDirty?.(); };

  // Agent: the workspace's agents, the arbiter default; a target the agent list lost stays selectable.
  const agentShown = String(shownOf(key, 'agent') ?? 'arbiter');
  const agent = document.createElement('select');
  agent.className = 'inp-num';
  for (const id of [...new Set([agentShown, ...cronsAgents])]) agent.append(Object.assign(document.createElement('option'), { value: id, textContent: id, selected: id === agentShown }));
  agent.setAttribute('aria-label', 'Agent');
  agent.onchange = () => { setEdit(key, 'agent', agent.value === base.agent ? undefined : agent.value); clearLine('agent'); rules.agent.show(); mark('agent', editOf(key).agent !== undefined); };

  // One-shot: on means recurring false, the cron deletes itself after its next match. Arming that on a
  // saved recurring cron is the same record-destroying act as Delete, only delayed to the next fire,
  // so it goes through the same amber confirm bar, never a silent toggle whose edit rides a later
  // Save; a draft arms straight away, nothing stored is destroyed yet.
  const armRecurring = (next) => { setEdit(key, 'recurring', next === !base.recurring ? undefined : !next); mark('recurring', editOf(key).recurring !== undefined); };
  const oneShot = switchRow({
    on: !shownOf(key, 'recurring'), label: 'One-shot',
    hintOn: 'Fires once at the next match, then deletes itself.',
    hintOff: 'Fires on every match, until deleted.',
    onChange: (next) => {
      if (!next || isNew || base.recurring !== true) {
        d.querySelector('.crn-del')?.remove(); // a second click takes the bar down, like Keep
        return void armRecurring(next);
      }
      if (d.querySelector('.crn-del')) return; // the confirm bar is already up
      const keep = h('button', 'btn', 'Keep recurring'), sure = h('button', 'btn warn', 'Arm one-shot');
      keep.type = sure.type = 'button';
      const bar = h('div', 'crn-del', h('div', 'warnbar', 'One-shot fires once at the next match, then this cron deletes itself. The prompt is lost with it.'), h('div', 'crn-del-acts', keep, sure));
      keep.onclick = () => { oneShot.querySelector('button.sw')?.setAttribute('aria-checked', 'false'); bar.remove(); };
      sure.onclick = () => { bar.remove(); armRecurring(true); };
      d.append(bar);
      sure.focus();
    },
  });
  oneShot.dataset.field = 'recurring';

  const descRow = ruleRow('Description', rules.description.line, desc);
  descRow.dataset.field = 'description';
  const promptRow = ruleRow('Prompt', rules.prompt.line, prompt);
  promptRow.dataset.field = 'prompt';
  const agentRow = ruleRow('Agent', rules.agent.line, agent);
  agentRow.dataset.field = 'agent';
  const rows = [
    modeRow(key),
    ...scheduleRows(key, { rule: rules.cron.line, showRule: rules.cron.show, mark: (chg) => mark('cron', chg), dirty: () => cronsDirty?.() }),
    descRow,
    promptRow,
    agentRow,
  ];
  d.append(sec('One-shot', 'off means recurring: the cron fires on every match, until deleted', false, oneShot));
  d.append(sec('Cron settings', 'Saved into crons.json of this workspace', false, ...rows));
  if (!isNew) {
    d.append(sec('Facts', '', false,
      valOf('Created', fmtStamp(base.createdAt), fmtFull(base.createdAt)),
      ...(base.lastFired !== undefined ? [valOf('Last fired', fmtStamp(base.lastFired), fmtFull(base.lastFired))] : []),
      valOf('Next run', fmtStamp(base.nextRun), fmtFull(base.nextRun)),
      valOf('Id', base.id),
    ));
  }
  return d;
}
// The small Delete in the head band, the pipelines dialog's Pause button pattern (btn quiet, flush
// right). One click turns the pane's foot into the amber confirm bar (Delete / Keep), the dirty-bar
// idiom; never a silent click, the prompt text is lost with the cron.
function deleteBtn(d, key) {
  const del = h('button', 'btn quiet', 'Delete');
  del.type = 'button';
  del.title = 'Delete this cron';
  del.onclick = () => {
    if (d.querySelector('.crn-del')) return; // the confirm bar is already up
    const keep = h('button', 'btn', 'Keep'), sure = h('button', 'btn warn', 'Delete');
    keep.type = sure.type = 'button';
    keep.onclick = () => d.querySelector('.crn-del')?.remove();
    sure.onclick = () => { void deleteCron(key); };
    d.append(h('div', 'crn-del', h('div', 'warnbar', 'Delete this cron? The prompt text is lost.'), h('div', 'crn-del-acts', keep, sure)));
    sure.focus();
  };
  return del;
}

// ---- build ----
function sigOf() {
  return JSON.stringify([cronsFor?.id ?? null, cronsList, cronsAgents, cronsSel, [...cronsEdits.entries()], [...cronsInvalid], [...rawOpen]]);
}
function buildCrons() {
  if (!cronsHost || !cronsFor) return;
  if (cronsSel !== DRAFT && !cronsList.some((c) => c.id === cronsSel)) cronsSel = cronsList[0]?.id ?? null;
  const md = h('div', 'md',
    h('div', 'md-side',
      h('div', 'md-list', h('div', 'md-cap', `${cronsList.length} of ${MAX_CRONS}`), ...cronsList.map(cronRow)),
      cronsFoot()),
    detailPane());
  // a rebuild replaces the whole tree; the panes keep their scroll while the same thing is shown
  const keep = cronsSel === drawnSel && JSON.stringify(cronsList) === drawnCrons ? SCROLL_SEL.map((s) => cronsHost.querySelector(s)?.scrollTop ?? 0) : null;
  cronsHost.replaceChildren(md);
  if (keep) SCROLL_SEL.forEach((s, i) => { const e = cronsHost.querySelector(s); if (e) e.scrollTop = keep[i]; });
  drawnSel = cronsSel;
  drawnCrons = JSON.stringify(cronsList);
  cronsSig = sigOf();
  cronsDirty?.();
}
// Rebuild only when the data changed, and never while an input holds the focus (its edits live in the
// edits map; the next sync after the focus leaves rebuilds the view). Called from syncWsSetup.
export function renderCronsSetup() {
  if (!cronsHost || !cronsFor || !$('wsSetup').open) return;
  const ae = document.activeElement;
  if (ae && cronsHost.contains(ae) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ae.tagName)) return;
  if (sigOf() === cronsSig) return;
  buildCrons();
}

// ---- the embedding (wssetup.js) ----
let cronsTimer = 0; // the view's own resync while the dialog is open; refreshTabs cannot drive it (its sig early-return skips an unchanged workspaces list, and a cron changes nothing in it)
export function cronsView(host, { ws = null, onDirty = null } = {}) {
  cronsFor = ws;
  cronsHost = host;
  cronsDirty = onDirty;
  cronsSel = null;
  cronsEdits.clear();
  cronsInvalid.clear();
  rawOpen.clear();
  clearInterval(cronsTimer);
  cronsTimer = setInterval(() => { void loadCrons().then(renderCronsSetup); }, 3000);
  buildCrons(); // the empty pane first, the list fills below
  void loadCrons().then(() => { if (cronsSel === null) cronsSel = cronsList[0]?.id ?? null; buildCrons(); });
  return cronsModel();
}
// The dialog closing stops the resync; the guard has already settled the edits (the dirty bar blocks a
// dirty close), and the next open rebuilds from the server state as it is.
$('wsSetup').addEventListener('close', () => { clearInterval(cronsTimer); cronsTimer = 0; });
// refreshTabs re-reads the workspace summary: the view follows a rename, without a rebuild that would
// take the focus of an open input.
export function syncCronsView(w) {
  if (!cronsHost || cronsFor?.id !== w.id) return;
  cronsFor = w;
}
