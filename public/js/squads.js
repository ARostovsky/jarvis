import { busyClick, patch, postJson } from './api.js';
import { ARBITER, connList, setSquadsStore, squadList, squadsStore, wsConn, wsNames, wsSquad, WS } from './state.js';
import { openDlg, rowOf, saveSync, sec, tabsRow } from './dlgkit.js';
import { $, arr, h } from './util/dom.js';
import { choose } from './util/choose.js';
import { note, toast } from './util/toast.js';
import { ui } from './ui.js';

// ---- squads: the store of /api/squads, the #via label, the squad picker of the status bar ----

export async function loadSquads() {
  try { setSquadsStore(await (await fetch('/api/squads', { cache: 'no-store' })).json()); } catch {}
  renderVia();
  if ($('squads').open) renderSquadList();
  if ($('connections').open) ui.renderConnections?.(); // the used-by lines of the connections list
}
// The squad of a workspace, by the id the server resolved for it.
export const squadOf = (wsId) => squadList().find((s) => s.id === wsSquad.get(wsId));
// The connection a squad's arbiter runs through: its record, or undefined for the Anthropic login.
export const arbiterConn = (s) => connList.connections.find((c) => c.id === s?.arbiter?.connection);
export const connName = (c) => c?.name ?? 'Anthropic login';
// '' (the Anthropic login) resolves to a pseudo-connection built from the login settings record, so
// the effort-map surfaces see the saved login map and the model labels work everywhere for free;
// without a login record it stays undefined and maps nothing (mirrors effortFor of
// src/agents/agents-roles.ts, which applies the login map the same way).
const connById = (id) => id === ''
  ? (connList.login ? { id: '', name: 'Anthropic login', effortMap: connList.login.effortMap, models: connList.login.models } : undefined)
  : arr(connList.connections).find((c) => c.id === id);
// The effort word the connection actually receives (Q26): its effortMap rewrites the word, a
// missing map or entry passes it through (mirrors effortFor of src/agents/agents-roles.ts).
export const mapEffort = (conn, word) => (word ? (conn?.effortMap?.[word] ?? word) : word);
// The connection an agent's model runs through, the same chain the server resolves (connectionOf in src/agents/agents.ts):
// the squad's arbiter connection for Jarvis; else the agent's own record (a role's, '' = the Anthropic login),
// else the workspace's own choice, else the squad arbiter's connection. One shared source of truth for the
// sidebar Model picker, the node labels and the tab title: no other file re-resolves it.
export const connOfAgent = (id, ag) => connList.connections.find((c) => c.id === (id === ARBITER ? squadOf(WS)?.arbiter?.connection : (ag?.connectionId ?? wsConn.get(WS) ?? squadOf(WS)?.arbiter?.connection)));
// The label of one model id on a connection: '' when the connection has no label for it.
export const rawLabel = (conn, id) => arr(conn?.models).find((m) => m.id === id)?.label?.trim() || '';
// The label a model id shows in the UI: the connection's display label, else the id itself (the default).
export const modelLabelOf = (conn, id) => rawLabel(conn, id) || id || '';
// The first id of the login catalog: the default model of the new-squad template's login role ('haiku'
// until a record exists and whatever the user put first after that).
const firstLoginModel = () => arr(connList.login?.models)[0]?.id ?? 'haiku';

// The ceiling override of the open workspace (ceilingOverrideUsd of its summary), kept current by the
// workspaces poll: while set, the via line names it in amber; no other tab surface marks it.
let viaOver = null; // the ceiling override of the open workspace, number while set
addEventListener('workspaces-poll', (ev) => {
  const cur = /** @type {CustomEvent} */ (ev).detail?.workspaces?.find((w) => w.id === WS);
  viaOver = cur?.ceilingOverrideUsd ?? null;
});
export function renderVia() {
  $('via').hidden = !WS;
  if (!WS) return void ($('via').textContent = '');
  const s = squadOf(WS);
  const base = `via ${s?.name ?? 'no squad'} (${connName(arbiterConn(s))})`;
  if (viaOver == null) return void ($('via').textContent = base);
  $('via').textContent = `${base} `;
  $('via').append(h('span', 'via-over', `ceiling $${viaOver} (override)`));
}
$('via').onclick = () => WS && squadPicker(WS);
$('via').onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('via').click(); } };

// The dim one-liner of a squad in the lists and pickers: ceiling, roles, logists.
export const squadSub = (s) =>
  `ceiling ${s?.costCeilingUsd ? `$${s.costCeilingUsd}` : 'off'}, ${arr(s?.roles).length} role${arr(s?.roles).length === 1 ? '' : 's'}, ${arr(s?.logists).length} logist${arr(s?.logists).length === 1 ? '' : 's'}`;

// ---- the squad picker of the status bar: the via label opens the same Squads dialog in pick mode ----
let pickWs = null; // the workspace whose squad is being picked; null = the Settings entry, the radio marks the default
let pickSel = null; // the picked squad id of the via entry

export function squadPicker(wsId) {
  pickWs = wsId;
  pickSel = wsSquad.get(wsId) ?? null;
  pendingDefault = storeDefault();
  renderSquadList();
  openDlg($('squads'));
}

// A guard-style confirm used by the dialogs that hold unsaved edits (the choice dialog has its own close X).
export const askUnsaved = () => choose('Unsaved changes:', '', 'The open form has edits that are not saved.', [
  { value: 'discard', label: 'DISCARD', danger: true },
  { value: 'keep', label: 'KEEP EDITING' },
]).then((v) => v === 'discard');

loadSquads();

// ---- the one Squads dialog, called from two places, and the squad edit dialog (plan 3.12) ----
// One list dialog for both entries: the Settings menu and the via label of the status bar. The rows
// are the same everywhere: the radio, the bold name, the dim summary line, EDIT and DUPLICATE, under
// ADD SQUAD. The radio meaning follows the entry point: the Settings entry marks the default squad
// (a moved mark, amber edge and NEW DEFAULT tag, applies on SAVE CHANGES), the via entry picks the
// squad of that workspace (the in-use squad wears the CURRENT tag, a changed pick applies on the
// danger CHANGE AND RESTART). EDIT opens the tabbed edit dialog (General / Roles / Logists / Skills
// / Tools); ADD SQUAD prefills it from the template.

// The list subtitle (the frame lives in index.html, the text here): the via entry carries the
// workspace line, the empty state the shorter "Teams of agents" (F10 panel 7), the list the long one.
const squadsSub = Object.assign(document.createElement('small'), { className: 'dlg-sub', textContent: 'Teams of agents and the connections they use' });
const squadsHead = $('squads').querySelector('.dlg-head');
squadsHead.insertBefore(squadsSub, squadsHead.querySelector('.dlg-x'));

// The canonical template of the auto-created squads file, without the long logist prompts.
const TEMPLATE = () => ({
  name: 'New squad', costCeilingUsd: 50,
  roles: [
    { id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: firstLoginModel(), effort: 'low', base: 'searcher' },
    { id: 'coder', description: 'Writes and edits code.', model: 'sonnet', effort: 'medium', base: 'coder' },
    { id: 'reviewer', description: 'Hard reasoning and code review.', model: 'opus', effort: 'high', base: 'reviewer' },
    { id: 'vision', description: 'Reads screenshots and other images.', model: 'sonnet', effort: 'high', base: 'vision' },
    { id: 'planner', description: 'Plans work and breaks work into steps.', model: 'opus', effort: 'high', base: 'planner' },
  ],
  logists: [
    { id: 'git-ops', description: 'Git operations for this workspace.', model: 'sonnet', effort: 'low', scope: 'workspace' },
    { id: 'browser', description: 'Drives a browser through the Playwright MCP server.', model: 'sonnet', effort: 'low', scope: 'server', tools: ['playwright'] },
  ],
});

// ---- the unified list dialog ----
let pendingDefault = null; // the moved radio mark of the Settings entry; applied by SAVE CHANGES, reverted by CANCEL

export async function openSquads() {
  pickWs = null;
  await loadSquads();
  pendingDefault = storeDefault();
  renderSquadList();
  openDlg($('squads'));
}
const storeDefault = () => squadsStore?.defaultSquadId ?? null;

function renderSquadList() {
  const pick = pickWs != null;
  // a picked squad deleted from its row dialog heals back to the workspace's current one, or APPLY
  // would patch a dead id (the old picker's stale-selection heal)
  if (pick && !squadList().some((s) => s.id === pickSel)) pickSel = wsSquad.get(pickWs) ?? null;
  const sel = pick ? pickSel : pendingDefault;
  const saved = pick ? (wsSquad.get(pickWs) ?? null) : storeDefault();
  const dirty = sel !== saved;
  const empty = !squadList().length;
  squadsSub.textContent = pick
    ? `Workspace ${wsNames.get(pickWs) ?? pickWs}. Now: ${squadOf(pickWs)?.name ?? 'no squad'}.`
    : (empty ? 'Teams of agents' : 'Teams of agents and the connections they use');
  $('squadListQ').hidden = !pick; // the question line of the via entry only
  const rows = [];
  if (!empty) rows.push(h('div', 'sq-head', 'Default')); // the column header over the radios; none under an empty list (F10)
  for (const s of [...squadList()].sort((a, b) => a.name.localeCompare(b.name))) { // alphabetical: the CURRENT tag rides its own row wherever it lands
    const row = h('div', `sq-row${pick ? ' pick' : ''}${pick && s.id === sel ? ' sel' : ''}${!pick && dirty && s.id === sel ? ' dirty' : ''}`);
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'sqDefault', checked: s.id === sel });
    radio.setAttribute('aria-label', pick ? `Squad of ${wsNames.get(pickWs) ?? pickWs}: ${s.name}` : `Default squad: ${s.name}`); // the pick radios differ by squad, a screen reader tells them apart
    radio.onchange = () => { if (pick) pickSel = s.id; else pendingDefault = s.id; renderSquadList(); };
    const name = h('div', 'sp-name', s.name);
    if (pick && s.id === saved) name.append(h('span', 'sp-tag', 'CURRENT')); // the tag of the squad the workspace uses now
    if (!pick && dirty && s.id === sel) name.append(h('span', 'sq-newdef', 'NEW DEFAULT'));
    const txt = h('div', 'sp-txt', name, h('div', 'sp-sub', pick ? `${squadSub(s)}, ${connName(arbiterConn(s))}` : squadSub(s)));
    if (pick) txt.onclick = () => { pickSel = s.id; renderSquadList(); }; // the row text picks too, like the old picker rows
    const edit = h('button', 'btn sm', 'EDIT');
    edit.type = 'button';
    edit.onclick = () => { openSquadEdit(s); renderSquadList(); };
    // DUPLICATE: a full copy of the squad (roles, logists, skills sets, prompts) as a new unsaved
    // draft - the id stays unset so the save creates a fresh squad, the name carries a suffix that
    // never collides with a live one. No confirm: nothing is written until the dialog's SAVE.
    const dup = h('button', 'btn sm', 'DUPLICATE');
    dup.type = 'button';
    dup.onclick = () => {
      let name = `${s.name} (copy)`, n = 1;
      while (squadList().some((x) => x.name === name)) name = `${s.name} (copy ${++n})`;
      openSquadEdit({ ...s, id: null, name });
      renderSquadList();
    };
    row.append(radio, txt, edit, dup);
    rows.push(row);
  }
  const add = h('button', 'sq-add', 'ADD SQUAD');
  add.type = 'button';
  add.disabled = $('squadEdit').open;
  add.title = add.disabled ? 'Save or cancel the open form first.' : '';
  add.onclick = () => { openSquadEdit(null); renderSquadList(); };
  const host = $('squadList');
  const kids = [...rows];
  if (empty) kids.push(h('p', 'cd-empty', 'No squads yet. ADD SQUAD creates one from the canonical template.'));
  kids.push(add);
  if (!empty && !pick) kids.push(h('p', 'sq-note', 'The default squad is preselected in new workspaces. The radio change applies on save.'));
  host.replaceChildren(...kids);
  // the via entry: only a changed pick restarts the sessions (mockup F9)
  $('squadWarn').hidden = !(pick && dirty);
  // the footer: the via entry keeps CANCEL and APPLY (the danger CHANGE AND RESTART under a changed
  // pick), the Settings entry shows the dirty hint plus CANCEL / SAVE CHANGES, CLOSE while clean
  $('squadDirtyHint').hidden = pick || !dirty;
  $('squadDirtyHint').textContent = dirty && !pick ? '1 change not saved' : '';
  $('squadCancel').hidden = pick ? false : !dirty;
  $('squadClose').hidden = pick || dirty;
  const save = $('squadSave');
  save.hidden = pick ? false : !dirty;
  save.textContent = pick ? (dirty ? 'CHANGE AND RESTART' : 'APPLY') : 'SAVE CHANGES';
  save.className = pick ? (dirty ? 'btn danger' : 'btn') : 'btn pri';
  save.disabled = !dirty;
}
$('squadCancel').onclick = () => { if (pickWs != null) return void $('squads').close(); pendingDefault = storeDefault(); renderSquadList(); };
$('squadClose').onclick = () => $('squads').close();
$('squadSave').onclick = () => busyClick($('squadSave'), async () => {
  if (pickWs != null) { // the via entry: the pick lands on the workspace and restarts its sessions
    const id = pickSel, cur = wsSquad.get(pickWs) ?? null;
    if (!id || id === cur) return;
    const r = await patch('/api/workspaces/squad', { ws: pickWs, squadId: id });
    if (!r) return;
    note(`Squad of ${wsNames.get(pickWs) ?? pickWs}: ${squadList().find((s) => s.id === id)?.name ?? id}. Agents restart with new sessions.`);
    $('squads').close();
    ui.refreshTabs();
    return;
  }
  const r = await postJson('/api/squads/default', { id: pendingDefault }).catch((e) => e);
  if (r instanceof Error || !r.ok) return toast(`squads/default failed: ${r instanceof Error ? r.message : (await r.text()) || r.status}`);
  await loadSquads();
  pendingDefault = storeDefault();
  renderSquadList();
  note('Default squad saved');
});
async function tryCloseSquads() {
  if (pickWs == null && pendingDefault !== storeDefault() && !await askUnsaved()) return;
  $('squads').close();
}
$('squads').addEventListener('cancel', (ev) => { ev.preventDefault(); tryCloseSquads(); });
$('squads').querySelector('.dlg-x').onclick = tryCloseSquads;

// ---- the edit dialog ----
let seId = null; // the squad being edited; null = a new one from the template
let seDraft = null;
let seCatalog = null; // the mcpServers catalog draft: [{ name, command, args }]
let seTab = 'general';
let seRoleOpen = null; // the role id whose form is expanded (one at a time)
let seSkillsOpen = new Set(); // the Skills tab group sources unfolded (empty = every group collapsed, the default)
let seLogistOpen = null; // the logist id whose form is expanded (one at a time)
let seRenderedTab = null; // the tab of the panel on screen; a same-tab re-render keeps its scroll
let seResult = null; // the live result line element of the edit dialog
let seErr = null; // the refused-save line inside the bottom button bar
let seDirty = false; // its SAVE follows the connstyle rule too: ghost+disabled until the first edit
const seDirtySet = (v) => { seDirty = v; saveSync($('squadEditSave'), v); };
let seName = 'New squad'; // the subtitle: the name of the squad being edited

// Drop from every logist draft's MCP list the names `keep` rejects (the Tools-tab delete cascade and
// the defensive sweep of a stale file); the field unsets when nothing survives, same meaning as empty.
const seSweepTools = (keep) => { for (const l of seDraft.logists) { const kept = arr(l.tools).filter(keep); if (kept.length) l.tools = kept; else delete l.tools; } };
// The names the body would persist as the catalog: a name without a command never lands in the file,
// so the sweep must not keep a logist reference to it either.
const seCatNames = () => new Set(seCatalog.filter((e) => e.name.trim() && e.command.trim()).map((e) => e.name.trim()));

// The reserved login is NOT in here: every picker passes it as the select's own empty option (emptyText
// 'Anthropic login', pinned first like the connections dialog pins its login row), so listing it as an
// entry too rendered it twice.
const connOptions = () => arr(connList.connections).map((c) => ({ value: c.id, label: c.name })).sort((x, y) => x.label.localeCompare(y.label));
const modelOptions = (connId) => {
  const c = connById(connId);
  // the options show the display label; the value stays the id the squad stores (an <option> title does not
  // render in Chromium, so the id is reached in the Connections dialog, not in the select); the login
  // branch lists the login record's model catalog (no connection: what a role may name)
  return arr(c?.models).map((m) => ({ value: m.id, label: modelLabelOf(c, m.id) })).sort((x, y) => x.label.localeCompare(y.label));
};
const select = (value, options, { label = '', allowEmpty = true, emptyText = 'none' } = {}) => {
  const sel = document.createElement('select');
  if (allowEmpty) sel.append(Object.assign(document.createElement('option'), { value: '', textContent: emptyText }));
  for (const o of options) sel.append(Object.assign(document.createElement('option'), { value: o.value ?? o, textContent: o.label ?? o }));
  sel.value = value;
  if (label) sel.setAttribute('aria-label', label);
  return sel;
};
const inText = (value, { label = '', ph = '', numeric = false } = {}) => {
  const i = Object.assign(document.createElement('input'), { value: value ?? '' });
  i.placeholder = ph;
  if (label) i.setAttribute('aria-label', label);
  if (numeric) i.inputMode = 'decimal';
  return i;
};
const area = (value, label, rows = 2) => {
  const t = Object.assign(document.createElement('textarea'), { value: value ?? '', rows });
  t.setAttribute('aria-label', label);
  return t;
};
// The built-in hint of each role base: the fallback system prompt of a role without its own. Keep in step
// with BASE_HINT in src/agents/agents-roles.ts; the UI prefills it and Reset restores it.
const BASE_HINT = {
  searcher: 'Your role kind is searcher: quick lookups and light checks, keep each task small.',
  coder: 'Your role kind is coder: you write and edit code.',
  vision: 'Your role kind is vision: you read screenshots and other images.',
  planner: 'Your role kind is planner: you plan and split work into steps, you do not do them yourself.',
  reviewer: 'Your role kind is reviewer: you read and judge work, you do not write the code yourself.',
};
const roleDefault = (r) => BASE_HINT[r?.base] ?? '';
// The System prompt section shared by the role and logist forms: a UI-font textarea with its char counter as a
// boxed badge inside its bottom right corner and a ghost "Reset to default" in the section header, shown only
// while the text differs from the default. save(text) keeps the draft field in step: a role text equal to its base default saves as unset.
const promptSection = (get, save, max, def) => {
  const ta = area(get(), 'System prompt', 6);
  ta.maxLength = max;
  const count = h('span', 'se-count');
  const reset = h('button', 'btn sm quiet', 'Reset to default');
  reset.type = 'button';
  const paint = () => {
    count.textContent = `${ta.value.length} / ${max}`;
    count.classList.toggle('warn', ta.value.length >= max * 0.9 && ta.value.length < max);
    count.classList.toggle('over', ta.value.length >= max);
    reset.hidden = ta.value === def();
  };
  const set = (text) => { ta.value = text; save(text); paint(); };
  reset.onclick = () => { set(def()); seDirtySet(true); };
  ta.oninput = () => { save(ta.value); paint(); seDirtySet(true); };
  paint();
  return { el: h('div', 'se-prompt', h('div', 'se-phead', h('span', 'se-lm', 'System prompt'), reset), ta, count), set };
};
// rowOf and sec come from dlgkit now: the Connections Settings section pattern is shared (Q24 B).
const hint = (t) => h('p', 'se-hint', t);
// The dim hint beside the "editing" word of an open role or logist card (Q4 A): edits persist only
// through the dialog's SAVE, the card button just folds the card back.
const seSaveHint = () => h('span', 'se-dim se-savehint', 'Edits save with SAVE');
// The compact Enabled switch of an open role or logist card (Q5 B): the house .sw knob after its
// dim word inside the head row, so the card keeps its height (the added-card reveal of F4 must still
// fit the panel). Checked means the member works; the click still writes the member's own disabled
// flag into the draft and the save persists it; the full explanation rides the title tooltip, the
// state shows again on the grey collapsed row's Disabled chip.
const disabledCtl = (m, title) => {
  const knob = h('button', 'sw', h('i', 'sw-knob'));
  knob.type = 'button';
  knob.setAttribute('role', 'switch');
  knob.setAttribute('aria-checked', String(!m.disabled));
  knob.setAttribute('aria-label', 'Enabled');
  const ctl = h('span', 'se-disctl', h('span', 'se-dim', 'Enabled'), knob);
  ctl.title = title;
  knob.onclick = () => {
    const next = knob.getAttribute('aria-checked') !== 'true';
    knob.setAttribute('aria-checked', String(next));
    if (next) delete m.disabled; else m.disabled = true;
    seDirtySet(true);
  };
  return ctl;
};
// A labeled field cell of the role and logist form grids (F4/F5)
const field = (name, ...fields) => h('div', 'se-rf', h('span', 'se-rl', name), ...fields);
// A Limits row (F3): the field and its chips stay on one line, the hint belongs to its own row and
// sits above the rule that closes it.
const limitRow = (label, box, chips, text) => h('div', 'se-lr', rowOf(label, box, chips), hint(text));

// The Effort select with the effort map built in (Q26 A+B): every option label carries the sent
// word ("medium -> 'high'", pass-throughs included), the permanent effect line under the select
// states it as a sentence, and a hover/focus popover shows the whole map with a link into the
// Connections dialog. `where` picks the popover side: 'above' on General (the panel holds the Squad
// and Arbiter rows above), 'below' in the role and logist forms, whose grids sit too close to the
// panel top for an upward popover.
/**
 * @param {string} connId
 * @param {string} value
 * @param {{ label?: string, allowEmpty?: boolean, emptyText?: string, where?: string }} [o]
 */
function effortSelect(connId, value, { label = '', allowEmpty = false, emptyText = 'default', where = 'below' } = {}) {
  const conn = connById(connId);
  const name = connName(conn);
  const sel = select(value, ['low', 'medium', 'high'].map((w) => ({ value: w, label: `${w} -> '${mapEffort(conn, w)}'` })), { label, allowEmpty, emptyText });
  sel.classList.add('se-effsel');
  const line = h('p', 'se-effline');
  const link = h('button', 'se-efflink', 'Connections');
  link.type = 'button';
  link.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep the select focused, or the blur would close the popover before the click lands
  link.onclick = () => ui.openConnections?.();
  const pop = h('div', `se-effpop ${where}`);
  const paint = () => {
    const w = sel.value || 'medium'; // an unset arbiter effort: the server sends medium
    line.replaceChildren(`${sel.value ? w : `default (${w})`} sends `, h('span', 'se-sent', `'${mapEffort(conn, w)}'`), ` to ${name}`);
    pop.replaceChildren(
      h('h4', '', `${name}, effort map`),
      ...['low', 'medium', 'high'].map((k) => h('div', `se-effrow${k === w ? ' cur' : ''}`, `${k} -> '${mapEffort(conn, k)}'`)),
      h('p', 'se-effnote', 'edited in the ', link, ' dialog'));
  };
  paint();
  const wrap = h('span', 'se-effwrap', sel, line, pop);
  const open = () => { paint(); pop.classList.add('open'); };
  const close = () => pop.classList.remove('open');
  sel.addEventListener('focus', open); // hover-only would leave keyboard users without the map
  wrap.addEventListener('focusout', (ev) => { if (!wrap.contains(ev.relatedTarget)) close(); });
  wrap.addEventListener('pointerenter', open);
  wrap.addEventListener('pointerleave', close);
  return { sel, wrap, paint };
}

export function openSquadEdit(squad) {
  seId = squad?.id ?? null;
  seName = squad?.name ?? 'New squad';
  const t = squad ?? TEMPLATE();
  seDraft = {
    name: t.name ?? '',
    ceiling: t.costCeilingUsd != null ? String(t.costCeilingUsd) : '',
    arbConn: t.arbiter?.connection ?? '',
    arbModel: t.arbiter?.model ?? '',
    arbEffort: t.arbiter?.effort ?? '',
    maxTurns: t.limits?.maxTurns != null ? String(t.limits.maxTurns) : '',
    maxBudget: t.limits?.maxBudgetUsd != null ? String(t.limits.maxBudgetUsd) : '',
    skills: arr(t.skills),
    skillsDisabled: arr(t.skillsDisabled),
    roles: arr(t.roles).map((r) => ({ ...r })),
    logists: arr(t.logists).map((l) => ({ ...l })),
  };
  seCatalog = Object.entries(squadsStore?.mcpServers ?? {}).map(([name, e]) => ({ name, command: e.command, args: arr(e.args).join(' ') }));
  seSweepTools((t) => seCatNames().has(t)); // the defensive sweep: a stale file may name a server the catalog dropped
  seTab = 'general';
  seRoleOpen = null;
  seSkillsOpen = new Set();
  seLogistOpen = null;
  seRenderedTab = null; // a fresh open never inherits the scroll of the last session's panel
  seDirtySet(false);
  $('squadEditSub').textContent = seName;
  renderSquadEdit();
  openDlg($('squadEdit'));
}
function renderSquadEdit() {
  sePopClose(false); // a redraw moves every anchor: no popover survives it
  seResult = $('squadEditResult');
  seResult.textContent = '';
  seResult.className = 'se-result';
  seErr = $('squadEditErr');
  seErr.textContent = '';
  seErr.title = '';
  seErr.hidden = true;
  const body = $('squadEditBody');
  // The panel element is new every time, so its scroll lives only here: a re-render of the same tab
  // (a Connection change in a form, a preset chip) restores it and the user stays at the row they acted
  // on; a tab switch or a fresh open starts at the top.
  const prev = body.querySelector('.se-panel');
  const scrollTop = prev && seRenderedTab === seTab ? prev.scrollTop : 0;
  seRenderedTab = seTab;
  const tabRow = tabsRow([{ id: 'general', label: 'General' }, { id: 'roles', label: 'Roles' }, { id: 'logists', label: 'Logists' }, { id: 'skills', label: 'Skills' }, { id: 'tools', label: 'Tools' }], seTab, (id) => { seTab = id; renderSquadEdit(); });
  body.replaceChildren(tabRow);
  const panel = h('div', 'se-panel dlg-scroll');
  if (seTab === 'general') body.append(drawGeneral(panel));
  else if (seTab === 'roles') body.append(drawRoles(panel));
  else if (seTab === 'skills') body.append(drawSkills(panel));
  else if (seTab === 'tools') body.append(drawTools(panel));
  else body.append(drawLogists(panel));
  panel.scrollTop = scrollTop; // after the append: a detached panel has no layout to scroll
  body.querySelector('.dtab.on')?.focus?.();
}

// After a re-render that opened a newly added form (ADD ROLE, ADD LOGIST, a template pick): the card
// gets the focus, and block: 'nearest' scrolls it into view only when it does not fit the panel.
const seFocusNewForm = () => {
  const f = $('squadEditBody').querySelector('.se-form');
  if (!f) return;
  f.scrollIntoView({ block: 'nearest' });
  f.querySelector('input')?.focus();
};

const seBody = () => {
  const n = (v) => { const x = Number(v); return String(v).trim() !== '' && Number.isFinite(x) ? x : undefined; };
  const mcpNames = seCatNames(); // the save-side sweep: a logist may still name a server the catalog draft drops
  const body = {
    name: seDraft.name,
    roles: seDraft.roles.filter((r) => r.id.trim()).map((r) => ({
      id: r.id.trim(), description: r.description, model: r.model,
      ...(r.label?.trim() ? { label: r.label } : {}), ...(r.connection ? { connection: r.connection } : {}),
      ...(r.effort ? { effort: r.effort } : {}), ...(r.base ? { base: r.base } : {}), ...(r.prompt?.trim() ? { prompt: r.prompt } : {}),
      ...(Array.isArray(r.skills) ? { skills: r.skills } : {}), ...(arr(r.tools).length ? { tools: r.tools } : {}),
      ...(r.disabled ? { disabled: true } : {}),
    })),
    ...(n(seDraft.ceiling) !== undefined ? { costCeilingUsd: n(seDraft.ceiling) } : {}),
    ...(seDraft.skills.length ? { skills: seDraft.skills } : {}),
    ...(seDraft.skillsDisabled.length ? { skillsDisabled: seDraft.skillsDisabled } : {}),
    ...(n(seDraft.maxTurns) !== undefined || n(seDraft.maxBudget) !== undefined ? { limits: { ...(n(seDraft.maxTurns) !== undefined ? { maxTurns: n(seDraft.maxTurns) } : {}), ...(n(seDraft.maxBudget) !== undefined ? { maxBudgetUsd: n(seDraft.maxBudget) } : {}) } } : {}),
    logists: seDraft.logists.filter((l) => l.id.trim()).map((l) => {
      const tools = arr(l.tools).filter((t) => mcpNames.has(t));
      return {
      id: l.id.trim(), description: l.description, model: l.model,
      ...(l.label?.trim() ? { label: l.label } : {}), ...(l.connection ? { connection: l.connection } : {}),
      ...(l.effort ? { effort: l.effort } : {}), ...(l.scope ? { scope: l.scope } : {}),
      mode: l.mode ?? 'default', ...(tools.length ? { tools } : {}), ...(arr(l.agentTools).length ? { agentTools: arr(l.agentTools) } : {}), ...(l.prompt?.trim() ? { prompt: l.prompt } : {}),
      ...(l.rules?.trim() ? { rules: l.rules } : {}), ...(l.disabled ? { disabled: true } : {}),
    };
    }),
    // The catalog is store-level and shared; it rides in the same body, and the create/update route
    // persists it onto the store (a body without the key leaves the catalog alone).
    mcpServers: Object.fromEntries(seCatalog.filter((e) => e.name.trim() && e.command.trim()).map((e) => [e.name.trim(), { command: e.command.trim(), ...(e.args.trim() ? { args: e.args.split(/\s+/) } : {}) }])),
  };
  return {
    ...body,
    ...((seDraft.arbConn || seDraft.arbModel || seDraft.arbEffort)
      ? { arbiter: { model: seDraft.arbModel, ...(seDraft.arbConn ? { connection: seDraft.arbConn } : {}), ...(seDraft.arbEffort ? { effort: seDraft.arbEffort } : {}) } }
      : {}),
  };
};

// A message renders as a card: plain lines as text, "- " lines as a real bullet list that scrolls on
// its own, so the fix sentence after a long name list never falls below the fold (mockup F10).
const seNodes = (text) => {
  const kids = [];
  let ul = null;
  for (const ln of text.split('\n')) {
    if (ln.startsWith('- ')) { (ul ??= h('ul', 'se-names')).append(h('li', '', ln.slice(2))); continue; }
    if (ul) { kids.push(ul); ul = null; }
    kids.push(h('div', '', ln));
  }
  if (ul) kids.push(ul);
  return kids;
};
const seSay = (text, cls = 'bad') => { if (seResult) { seResult.className = `se-result ${cls}`; seResult.replaceChildren(...seNodes(text)); } };
// A refused save lands as one short line inside the bottom button bar (the metrics-collector footer-note
// pattern), the full text in its title; a refused delete keeps the tall guard card above the bar (F10).
const seErrSay = (text) => { if (seErr) { seErr.textContent = text; seErr.title = text; seErr.hidden = false; } };
async function seCall(path, data, say = seSay) {
  const r = await postJson(path, data).catch((e) => e);
  if (r instanceof Error) return say(`${path.slice(1)} failed: ${r.message}`), null;
  const text = await r.text();
  if (!r.ok) { say(text || `failed (${r.status})`); return null; }
  return text ? JSON.parse(text) : {};
}

$('squadEditSave').onclick = () => busyClick($('squadEditSave'), async () => {
  const b = seBody();
  const s = await seCall(seId ? '/api/squads/update' : '/api/squads/create', seId ? { id: seId, ...b } : b, seErrSay);
  if (!s) return;
  seDirtySet(false);
  seId = s.id;
  $('squadEdit').close();
  await loadSquads();
  pendingDefault = storeDefault();
  if ($('squads').open) renderSquadList();
  note(`Squad saved: ${s.name}`);
});
$('squadEditCancel').onclick = async () => { if (seDirty && !await askUnsaved()) return; $('squadEdit').close(); };
// the confirm runs before the busy state: the button behind the modal keeps its label while
// the user deliberates, and busyClick guards only the actual delete POST once confirmed
$('squadEditDelete').onclick = async () => {
  if (!seId) return $('squadEdit').close();
  if (await choose('DELETE SQUAD', '', `Delete "${seName}"? Workspaces on it must switch first.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
  busyClick($('squadEditDelete'), async () => {
    if (await seCall('/api/squads/delete', { id: seId })) {
      seDirtySet(false);
      $('squadEdit').close();
      await loadSquads();
      pendingDefault = storeDefault();
      if ($('squads').open) renderSquadList();
      note('Squad deleted');
    }
  });
};
async function tryCloseSquadEdit() {
  if (seDirty && !await askUnsaved()) return;
  $('squadEdit').close();
}
$('squadEdit').addEventListener('cancel', (ev) => { ev.preventDefault(); tryCloseSquadEdit(); });
$('squadEdit').querySelector('.dlg-x').onclick = tryCloseSquadEdit;
// The list paints its ADD SQUAD disabled while the edit dialog is open, but the cancel paths close
// without re-rendering it (user report: the button never came back). One close listener covers every
// path - CANCEL, the X, Escape, save, delete - wherever the list is still open behind it.
$('squadEdit').addEventListener('close', () => { if ($('squads').open) renderSquadList(); });

// The General tab (F3): three groups (Squad, Arbiter, Limits), each with its title and caption at
// left and label-left field-right rows at right; no reset fields (they belong to the connection model).
// The markup is the shared sec builder of dlgkit (the Connections Settings pattern).
const group = (title, caption, ...kids) => sec(title, caption, false, ...kids);
// A numeric input with a unit tag at its left ("USD", "turns", "ms"); the width class sizes the box.
const unitBox = (input, unit, width) => {
  input.classList.add('se-mono'); // numbers are mono (F3)
  const box = h('span', `se-unit ${width}`, h('span', 'un', unit), input);
  return box;
};
// Preset chips of the canonical connstyle tier (.pchips/.pchip of dlgkit); the chip of the current
// value lights, a custom value lights none. `cur` is a getter: the field may have been typed in since
// the render, and a chip that already equals it is a no-op, not a dirtying edit.
const chipRow = (vals, cur, set) => h('span', 'pchips', ...vals.map(({ v, t }) => {
  const isCur = () => { const x = cur(); return x !== '' && Number(x) === v; };
  const c = h('button', `pchip${isCur() ? ' on' : ''}`, t);
  c.type = 'button';
  c.dataset.v = String(v);
  c.onclick = () => { if (isCur()) return; set(String(v)); seDirtySet(true); renderSquadEdit(); };
  return c;
}));
// A typed value lights its chip too, without a re-render: the panel rebuild would steal the focus
// from the input being typed in.
const litChips = (row, val) => { for (const c of row.querySelectorAll('.pchip')) c.classList.toggle('on', val !== '' && Number(val) === Number(c.dataset.v)); };

function drawGeneral(panel) {
  const name = inText(seDraft.name, { label: 'Squad name', ph: 'Default squad' });
  name.classList.add('se-w240');
  name.oninput = () => { seDraft.name = name.value; seDirtySet(true); };
  const ceil = inText(seDraft.ceiling, { label: 'Cost ceiling, USD', numeric: true });
  ceil.placeholder = '50';
  ceil.oninput = () => { seDraft.ceiling = ceil.value; seDirtySet(true); };
  const arbConn = select(seDraft.arbConn, connOptions(), { label: 'Arbiter connection', emptyText: 'Anthropic login' });
  arbConn.classList.add('se-w220');
  const arbModel = select(seDraft.arbModel, modelOptions(seDraft.arbConn), { label: 'Arbiter model', allowEmpty: false });
  arbModel.classList.add('se-w180');
  const arbEffort = effortSelect(seDraft.arbConn, seDraft.arbEffort, { label: 'Arbiter effort', allowEmpty: true, where: 'above' });
  arbConn.onchange = () => { seDraft.arbConn = arbConn.value; seDraft.arbModel = ''; seDirtySet(true); renderSquadEdit(); };
  arbModel.onchange = () => { seDraft.arbModel = arbModel.value; seDirtySet(true); };
  // The "Effective efforts" summary (Q26 C): one read-only row per arbiter, role and logist of the
  // draft, pass-throughs and no-map connections included, in three labeled sections (arbiter, roles,
  // logists) so roles and logists never interleave; each non-arbiter section lists its ids sorted,
  // like the Roles and Logists tabs. The whole block repaints on a re-render; the arbiter row also
  // follows the Effort select without one.
  const effSum = h('div', 'se-effsum', h('h4', '', 'Effective efforts'), h('p', 'se-effsum-c', 'What each effort word sends to its connection.'));
  const effGroup = (label) => effSum.append(h('div', 'se-effsum-g', label));
  const effRow = (who, connId, word) => {
    const conn = connById(connId);
    const row = h('div', 'se-effsum-r');
    const paint = () => {
      const w = word() || 'medium';
      row.replaceChildren(h('span', 'se-effsum-w', `${who}: `),
        h('span', 'se-effsum-m', `${w} sends '${mapEffort(conn, w)}' to ${connName(conn)}${conn?.effortMap ? '' : ' (no map: sent as-is)'}`));
    };
    paint();
    effSum.append(row);
    return paint;
  };
  effGroup('arbiter');
  const arbEffRow = effRow('arbiter', seDraft.arbConn, () => seDraft.arbEffort);
  if (seDraft.roles.length) effGroup('roles');
  for (const r of [...seDraft.roles].sort((a, b) => a.id.localeCompare(b.id))) effRow(r.id, r.connection ?? '', () => r.effort);
  if (seDraft.logists.length) effGroup('logists');
  for (const l of [...seDraft.logists].sort((a, b) => a.id.localeCompare(b.id))) effRow(l.id, l.connection ?? '', () => l.effort);
  arbEffort.sel.onchange = () => { seDraft.arbEffort = arbEffort.sel.value; seDirtySet(true); arbEffort.paint(); arbEffRow(); };
  const turns = inText(seDraft.maxTurns, { label: 'Max turns', numeric: true });
  turns.placeholder = '1000';
  const turnsChips = chipRow([100, 250, 500, 1000, 2000].map((v) => ({ v, t: String(v) })), () => seDraft.maxTurns, (v) => (seDraft.maxTurns = v));
  turns.oninput = () => { seDraft.maxTurns = turns.value; seDirtySet(true); litChips(turnsChips, turns.value); };
  const budget = inText(seDraft.maxBudget, { label: 'Max budget, USD', numeric: true });
  budget.placeholder = '50';
  const budgetChips = chipRow([5, 10, 25, 50, 100].map((v) => ({ v, t: String(v) })), () => seDraft.maxBudget, (v) => (seDraft.maxBudget = v));
  budget.oninput = () => { seDraft.maxBudget = budget.value; seDirtySet(true); litChips(budgetChips, budget.value); };
  panel.append(
    group('Squad', 'Name and spending cap.',
      rowOf('Name', name),
      rowOf('Cost ceiling', unitBox(ceil, 'USD', 'se-w130'), hint('Total a workspace may spend'))),
    group('Arbiter', 'Routes work for the whole squad.',
      rowOf('Connection', arbConn),
      rowOf('Model', arbModel),
      rowOf('Effort', arbEffort.wrap)),
    group('Limits', 'Caps per agent and saving.',
      limitRow('Max turns', unitBox(turns, 'turns', 'se-w150'), turnsChips, 'Stops an agent after this many conversation turns.'),
      limitRow('Max budget per agent', unitBox(budget, 'USD', 'se-w150'), budgetChips, 'Most one agent may spend in a run, in USD.')),
    effSum);
  return panel;
}

// The Roles tab (F4): the "Roles N roles" header with ADD ROLE in it, then summary rows (id, label,
// description, one comma-separated summary line) with EDIT on the right; EDIT expands the row in place
// into the role form, one form open at a time, no table header.
function drawRoles(panel) {
  const n = seDraft.roles.length;
  const add = h('button', 'btn sm', 'ADD ROLE');
  add.type = 'button';
  add.onclick = () => {
    seDirtySet(true);
    const r = { id: `role-${seDraft.roles.length + 1}`, description: '', model: modelOptions(seDraft.arbConn)[0]?.value ?? '', effort: 'medium' };
    seDraft.roles.push(r);
    seRoleOpen = r.id;
    renderSquadEdit();
    seFocusNewForm();
  };
  panel.append(h('div', 'se-lhead', h('h4', '', 'Roles'), h('small', 'se-lcount', `${n} role${n === 1 ? '' : 's'}`), add));
  // sorted by id for display only; the draft keeps insertion order, so the save writes what was stored
  for (const r of [...seDraft.roles].sort((a, b) => a.id.localeCompare(b.id))) {
    const open = seRoleOpen === r.id;
    const row = h('div', `se-item${open ? ' open' : ''}${!open && r.disabled ? ' dis' : ''}`);
    if (!open) {
      const editRole = () => { seRoleOpen = r.id; renderSquadEdit(); };
      const rConn = connById(r.connection ?? '');
      const eff = r.effort ?? 'medium';
      const sent = mapEffort(rConn, eff);
      // The sent word joins the meta line only where the map changes it (Q26 A, exception-driven
      // like the chips), in mono and brighter than the muted line.
      const rLab = modelLabelOf(rConn, r.model); // the display label; the id rides the tooltip when it differs
      const rDim = h('div', 'se-dim', `${connName(rConn)}, ${rLab}, effort ${eff}`,
        ...(sent !== eff ? [h('span', 'se-send', `, sends '${sent}'`)] : []),
        r.base ? `, base ${r.base}` : '');
      if (rLab !== r.model) rDim.title = r.model;
      const sum = h('div', 'se-sum',
        h('div', 'se-top', h('span', 'se-id', r.id), ...(r.label ? [h('span', 'se-lab', r.label)] : []), ...(r.disabled ? [h('span', 'se-dis', 'Disabled')] : []), h('span', 'se-dim', r.description)),
        rDim);
      sum.onclick = editRole; // the text block stays clickable as a convenience; EDIT is the visible way in
      const edit = h('button', 'btn sm', 'EDIT');
      edit.type = 'button';
      edit.onclick = editRole;
      row.append(sum, edit);
    } else {
      row.append(roleForm(r));
    }
    panel.append(row);
  }
  return panel;
}
// The open role form (F4): "id editing" with the SAVE hint and REMOVE ROLE and CLOSE at the top right, the compact grid
// Id / Label / Base, Connection / Model / Effort, then Description full width below.
function roleForm(r) {
  const box = h('div', 'se-form');
  const id = inText(r.id, { label: 'Role id' });
  id.classList.add('se-mono'); // ids are mono (F4)
  id.oninput = () => { seRoleOpen = r.id = id.value; seDirtySet(true); };
  const label = inText(r.label ?? '', { label: 'Role label' });
  label.placeholder = 'any name, any language';
  label.oninput = () => { r.label = label.value; seDirtySet(true); };
  const base = select(r.base ?? '', ['searcher', 'coder', 'vision', 'planner', 'reviewer'].sort(), { label: 'Base' });
  const promptDefault = () => roleDefault(r);
  const prompt = promptSection(() => r.prompt || roleDefault(r), (text) => { r.prompt = text === promptDefault() ? '' : text; }, 4000, promptDefault);
  base.onchange = () => { const unset = !r.prompt; r.base = base.value; seDirtySet(true); if (unset) prompt.set(promptDefault()); };
  const conn = select(r.connection ?? '', connOptions(), { label: 'Role connection', emptyText: 'Anthropic login' });
  const model = select(r.model, modelOptions(r.connection ?? ''), { label: 'Role model', allowEmpty: false });
  conn.onchange = () => { r.connection = conn.value; r.model = modelOptions(conn.value)[0]?.value ?? ''; seDirtySet(true); renderSquadEdit(); };
  model.onchange = () => { r.model = model.value; seDirtySet(true); };
  const effort = effortSelect(r.connection ?? '', r.effort ?? 'medium', { label: 'Role effort' });
  effort.sel.onchange = () => { r.effort = effort.sel.value; seDirtySet(true); effort.paint(); };
  // Skills dropdown (the logist MCP pattern): the role's own exception set picked from the squad's
  // effective list - an explicit skills array in the file, or every catalog skill when the file
  // leaves it out, minus the Skills tab's disabled set. r.skills undefined = the role follows that
  // list; any checkbox touch makes the set explicit, and the role set stays within the list.
  // Computed fresh at every render, so a Skills tab change shows here at once (user report: the
  // role form kept listing skills the squad had just switched off).
  // The repo's own house-keeping skills never offer here: identified by the catalog's source
  // metadata (the same jarvis-skills group the Skills tab folds read-only), not by name - they
  // instruct arbiter/logist-only MCP tools a role session never has. An explicit role skills
  // array that names one keeps applying server-side (skills.ts, the per-role exception); editing
  // the set here rebuilds it from the offered list only.
  const houseSkill = (n) => arr(squadsStore?.skillsCatalog).some((e) => e.source === 'jarvis-skills' && e.name === n);
  const baseSkills = () => (seDraft.skills.length ? seDraft.skills : arr(squadsStore?.skillsCatalog).map((e) => e.name)).filter((n) => !seDraft.skillsDisabled.includes(n) && !houseSkill(n)).sort(); // alphabetical, never catalog order (user order)
  const skillsBtn = h('button', 'se-toolbtn');
  skillsBtn.type = 'button';
  skillsBtn.setAttribute('aria-label', 'Skills');
  skillsBtn.setAttribute('aria-haspopup', 'true');
  const paintSkills = () => {
    skillsBtn.textContent = r.skills === undefined ? 'default' : `${arr(r.skills).length} skill${arr(r.skills).length === 1 ? '' : 's'}`;
  };
  skillsBtn.onclick = () => {
    if (sePop?.btn === skillsBtn) return sePopClose(true);
    sePopOpen(skillsBtn, (p) => {
      if (!baseSkills().length) p.append(h('p', 'se-pop-empty', 'No skills in the catalog.'));
      for (const name of baseSkills()) {
        const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: r.skills === undefined || arr(r.skills).includes(name) });
        cb.onchange = () => {
          const names = baseSkills().filter((x) => (x === name ? cb.checked : r.skills === undefined || arr(r.skills).includes(x)));
          r.skills = names;
          seDirtySet(true);
          paintSkills();
        };
        p.append(h('label', 'se-pop-item', h('span', 'se-pop-name', name), cb));
      }
    });
    skillsBtn.setAttribute('aria-expanded', 'true');
  };
  paintSkills();
  // Tools (the role's own allow-list of built-in session tools): free-form names, so a plain
  // comma-separated input (the logist form's Tools field is the same input; its MCP field is the
  // catalog picker). Empty means the full default set: the draft keeps no tools key, the save writes none.
  const tools = inText(arr(r.tools).join(', '), { label: 'Tools', ph: 'all tools' });
  tools.title = 'Built-in tool names, separated by commas. Empty means the full default set.';
  tools.oninput = () => {
    const names = tools.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (names.length) r.tools = names; else delete r.tools;
    seDirtySet(true);
  };
  const desc = area(r.description, 'Role description');
  desc.oninput = () => { r.description = desc.value; seDirtySet(true); };
  const remove = h('button', 'btn sm danger', 'REMOVE ROLE');
  remove.type = 'button';
  remove.onclick = () => { seDirtySet(true); seDraft.roles = seDraft.roles.filter((x) => x !== r); seRoleOpen = null; renderSquadEdit(); };
  const close = h('button', 'btn sm pri', 'CLOSE');
  close.type = 'button';
  close.onclick = () => { seRoleOpen = null; renderSquadEdit(); };
  box.append(
    h('div', 'se-rhead', h('span', 'se-id', r.id), h('span', 'se-dim', 'editing'), seSaveHint(),
      h('span', 'se-racts', disabledCtl(r, 'Turns the role off for the squad: spawn_agent refuses it and the spawn list omits it. The Squad tab of Workspace setup can force it on per workspace.'), remove, close)),
    h('div', 'se-rgrid',
      field('Id', id), field('Label', label), field('Base', base),
      field('Connection', conn), field('Model', model), field('Effort', effort.wrap),
      field('Skills', skillsBtn), field('Tools', tools)),
    field('Description', desc),
    prompt.el);
  return box;
}

// The popover of the squad edit dialog (the Tools dropdown, the template picker): one element at a
// time, a child of the #squadEdit dialog itself - a body child would render under the top-layer
// dialog. Escape (capture, so the dialog close never also fires) and an outside pointerdown close it.
let sePop = null; // { el, btn } of the popover that is open, or null
function sePopOpen(btn, fill) {
  sePopClose(false);
  const p = h('div', 'se-pop');
  p.setAttribute('role', 'dialog');
  fill(p);
  $('squadEdit').append(p);
  // clamp inside the dialog frame, not just the viewport: the dialog clips its children
  // (dlgkit overflow: hidden), and flip up when the button sits low in it
  const host = $('squadEdit').getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  if (btn.classList.contains('se-toolbtn')) { // a dropdown field's popup spans the field's own width, never a content-based one
    p.style.minWidth = '0';
    p.style.maxWidth = 'none';
    p.style.width = `${r.width}px`;
  }
  const w = p.offsetWidth, hgt = p.offsetHeight;
  const left = Math.max(Math.min(r.left, host.right - 8 - w), host.left + 8);
  let top = r.bottom + 6;
  if (top + hgt > host.bottom - 8) top = Math.max(r.top - 6 - hgt, host.top + 8);
  p.style.left = `${left}px`;
  p.style.top = `${top}px`;
  sePop = { el: p, btn };
  p.querySelector('input, button')?.focus();
}
function sePopClose(refocus) {
  if (!sePop) return;
  sePop.btn?.setAttribute('aria-expanded', 'false');
  if (refocus) sePop.btn?.focus();
  sePop.el.remove();
  sePop = null;
}
// preventDefault: without it the Escape also reaches the dialog's native cancel (the guard's unsaved
// ask); stopPropagation alone does not stop that default action
addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && sePop) { ev.preventDefault(); ev.stopPropagation(); sePopClose(true); } }, true);
addEventListener('pointerdown', (ev) => { if (sePop && !sePop.el.contains(ev.target) && !sePop.btn?.contains(ev.target)) sePopClose(false); }, true);

// The Logists tab (F5): the "Logists N logists" header with ADD FROM TEMPLATE and ADD LOGIST in it,
// then summary rows like the Roles tab (id, label, description over one comma-separated meta line) with
// EDIT on the right; EDIT expands the row in place into the logist form, one form open at a time.
const LOGIST_MODES = { default: 'Default', fresh: 'Fresh', alwaysOn: 'Always on' };
function drawLogists(panel) {
  const n = seDraft.logists.length;
  const add = h('button', 'btn sm', 'ADD LOGIST');
  add.type = 'button';
  add.onclick = () => {
    seDirtySet(true);
    const l = { id: `logist-${seDraft.logists.length + 1}`, description: '', model: modelOptions(seDraft.arbConn)[0]?.value ?? '', effort: 'medium', scope: 'workspace' };
    seDraft.logists.push(l);
    seLogistOpen = l.id;
    renderSquadEdit();
    seFocusNewForm();
  };
  // The built-in templates of the API payload (no hardcoded UI copy): picking one prefills a new
  // logist form with the entry's own fields, editable through the normal save flow.
  const addTpl = h('button', 'btn sm', 'ADD FROM TEMPLATE');
  addTpl.type = 'button';
  addTpl.setAttribute('aria-haspopup', 'true');
  addTpl.onclick = () => {
    if (sePop?.btn === addTpl) return sePopClose(true); // same toggle as the MCP dropdown
    sePopOpen(addTpl, (p) => {
      p.append(h('div', 'se-pop-head', 'LOGIST TEMPLATES')); // the picker says what it is (Q8-C)
      const templates = arr(squadsStore?.logistTemplates);
      if (!templates.length) p.append(h('p', 'se-pop-empty', 'No built-in templates.'));
      for (const t of templates) {
        const b = h('button', 'se-pop-tpl', h('span', 'se-pop-id', t.id), h('span', 'se-pop-desc', t.description ?? ''));
        b.type = 'button';
        b.onclick = () => {
          sePopClose(false);
          seDirtySet(true);
          const l = {
            id: t.id ?? `logist-${seDraft.logists.length + 1}`, label: t.label, description: t.description ?? '',
            ...(t.connection ? { connection: t.connection } : {}), model: t.model ?? modelOptions(t.connection ?? '')[0]?.value ?? '',
            effort: t.effort ?? 'medium', scope: t.scope ?? 'workspace', mode: t.mode ?? 'default',
            ...(arr(t.tools).length ? { tools: arr(t.tools) } : {}), prompt: t.prompt,
            ...(t.rules?.trim() ? { rules: t.rules } : {}),
          };
          seDraft.logists.push(l);
          seLogistOpen = l.id;
          renderSquadEdit();
          seFocusNewForm();
        };
        p.append(b);
      }
    });
    addTpl.setAttribute('aria-expanded', 'true'); // lit while open, like the Tools dropdown
  };
  panel.append(h('div', 'se-lhead', h('h4', '', 'Logists'), h('small', 'se-lcount', `${n} logist${n === 1 ? '' : 's'}`), h('small', 'se-lnote', 'Server catalog lives in the Tools tab'), addTpl, add));
  // sorted by id for display only; the draft keeps insertion order, so the save writes what was stored
  for (const l of [...seDraft.logists].sort((a, b) => a.id.localeCompare(b.id))) {
    const open = seLogistOpen === l.id;
    const row = h('div', `se-item${open ? ' open' : ''}${!open && l.disabled ? ' dis' : ''}`);
    if (!open) {
      const editLogist = () => { seLogistOpen = l.id; renderSquadEdit(); };
      const lConn = connById(l.connection ?? '');
      const eff = l.effort ?? 'medium';
      const sent = mapEffort(lConn, eff);
      const tools = arr(l.tools).length;
      const lLab = modelLabelOf(lConn, l.model); // the display label; the id rides the tooltip when it differs
      const lDim = h('div', 'se-dim', `${connName(lConn)}, ${lLab}, effort ${eff}`,
        ...(sent !== eff ? [h('span', 'se-send', `, sends '${sent}'`)] : []),
        `, scope ${l.scope ?? 'workspace'}`, `, ${LOGIST_MODES[l.mode ?? 'default'] ?? l.mode}`,
        `, ${tools} MCP server${tools === 1 ? '' : 's'}`);
      if (lLab !== l.model) lDim.title = l.model;
      const sum = h('div', 'se-sum',
        h('div', 'se-top', h('span', 'se-id', l.id), ...(l.label ? [h('span', 'se-lab', l.label)] : []), ...(l.disabled ? [h('span', 'se-dis', 'Disabled')] : []), h('span', 'se-dim', l.description)),
        lDim);
      sum.onclick = editLogist; // the text block stays clickable as a convenience; EDIT is the visible way in
      const edit = h('button', 'btn sm', 'EDIT');
      edit.type = 'button';
      edit.onclick = editLogist;
      row.append(sum, edit);
    } else {
      row.append(logistForm(l));
    }
    panel.append(row);
  }
  return panel;
}

// The Skills tab: the catalog grouped by source, every group COLLAPSED by default (the clean overview
// first). Every top-level plugin is one group with a master switch - one click turns the whole plugin
// on or off through the same central write as the single rows - the user skills folder is its own
// group, and the repo's jarvis-skills group is read-only: always on for the arbiter, never centrally
// switchable, the rows carry no switch. Each head folds and unfolds its own group only (the open set
// is per source), the head row button expands or collapses every group at once. Switches default to
// on (default-all, skills.ts): an off write lands in the squad's skillsDisabled set when the file
// carries no skills array, or removes the name from an explicit array; a role's own form names a
// skill back on. skillsCatalog of /api/squads feeds the rows.
function drawSkills(panel) {
  const cat = arr(squadsStore?.skillsCatalog);
  const base = () => (seDraft.skills.length ? seDraft.skills : cat.map((e) => e.name));
  const eff = () => base().filter((n) => !seDraft.skillsDisabled.includes(n));
  const sources = [...new Set(cat.map((e) => e.source))];
  const allBtn = h('button', 'btn sm', seSkillsOpen.size ? 'Collapse all' : 'Expand all');
  allBtn.type = 'button';
  allBtn.onclick = () => { seSkillsOpen = seSkillsOpen.size ? new Set() : new Set(sources); renderSquadEdit(); };
  panel.append(
    h('div', 'se-lhead', h('h4', '', 'Skills'), h('small', 'se-lcount', `${eff().length} on`), allBtn),
    hint('Skills default to all on. A switch off disables the skill for the squad; a role can name it back on in its own form. The arbiter always keeps its jarvis-skills.'),
    hint('Skills come from installed plugins and the skills folder of the Claude CLI config (~/.claude/skills by default). Add your own as a folder with a SKILL.md inside.'));
  if (!cat.length) {
    panel.append(h('p', 'cd-empty', 'No skills found. Skills come from the repo jarvis-skills plugin, the plugins of the "plugins" list in squads.json and the skills folder of the Claude CLI config.'));
    return panel;
  }
  const toggle = (name, on) => {
    if (seDraft.skills.length) {
      if (on ? !seDraft.skills.includes(name) : seDraft.skills.includes(name)) seDraft.skills = on ? [...seDraft.skills, name] : seDraft.skills.filter((x) => x !== name);
    } else if (on ? seDraft.skillsDisabled.includes(name) : !seDraft.skillsDisabled.includes(name)) {
      seDraft.skillsDisabled = on ? seDraft.skillsDisabled.filter((x) => x !== name) : [...seDraft.skillsDisabled, name];
    }
  };
  const knob = (label, on, flip) => {
    const knob = h('button', 'sw', h('i', 'sw-knob'));
    knob.type = 'button';
    knob.setAttribute('role', 'switch');
    knob.setAttribute('aria-label', label);
    knob.setAttribute('aria-checked', String(on()));
    knob.onclick = (e) => { e.stopPropagation(); flip(); seDirtySet(true); renderSquadEdit(); };
    return knob;
  };
  const labelOf = (source) => source === 'user skills' ? 'user skills' : source.split('@')[0];
  const groups = [];
  for (const e of cat) {
    let g = groups.find((x) => x.source === e.source);
    if (!g) groups.push((g = { source: e.source, entries: [] }));
    g.entries.push(e);
  }
  for (const g of groups) {
    const open = seSkillsOpen.has(g.source);
    const house = g.source === 'jarvis-skills';
    const names = g.entries.map((e) => e.name);
    const allOn = () => names.every((n) => eff().includes(n));
    const head = h('div', 'se-skill se-skill-grp',
      h('div', 'se-skill-txt', h('div', 'se-skill-name', `${labelOf(g.source)}${house ? ' (arbiter, always on)' : ''}`), h('div', 'se-dim', `${names.length} skill${names.length === 1 ? '' : 's'}${open ? '' : ', folded'}`)),
      // the master flip captures its target once: recomputing allOn per row would flip it after the
      // first toggle and the rest of the group would toggle back the other way
      house ? null : knob(`${labelOf(g.source)} skills`, allOn, () => { const on = !allOn(); names.forEach((n) => toggle(n, on)); }));
    head.onclick = () => { if (open) seSkillsOpen.delete(g.source); else seSkillsOpen.add(g.source); renderSquadEdit(); };
    panel.append(head);
    if (!open) continue;
    for (const e of g.entries) {
      // no description in the source: no dim line at all, never a placeholder
      const txt = h('div', 'se-skill-txt', h('div', 'se-skill-name', e.name));
      if (e.description) txt.append(h('div', 'se-dim', e.description));
      panel.append(h('div', 'se-skill', txt,
        house ? null : knob(`Skill ${e.name}`, () => eff().includes(e.name), () => toggle(e.name, !eff().includes(e.name)))));
    }
  }
  return panel;
}

// The Tools tab: the shared mcpServers catalog, unchanged (the save path still goes through squad update).
function drawTools(panel) {
  const addSrv = h('button', 'btn sm se-addsrv', 'ADD SERVER');
  addSrv.type = 'button';
  addSrv.onclick = () => { seDirtySet(true); seCatalog.push({ name: '', command: '', args: '' }); renderSquadEdit(); };
  panel.append(
    h('div', 'se-lhead', h('h4', '', 'MCP servers'), h('small', 'se-lnote', 'Shared by all squads. Logists pick from this list in their MCP field.')),
    h('div', 'se-cat-head', h('span', '', 'Name'), h('span', '', 'Command'), h('span', '', 'Args, separated by spaces'), h('span')));
  for (const e of seCatalog) {
    const rowEl = h('div', 'se-cat');
    const name = inText(e.name, { label: 'Server name' });
    name.classList.add('se-mono'); // catalog fields are mono (F5)
    name.oninput = () => { e.name = name.value; seDirtySet(true); };
    const cmd = inText(e.command, { label: 'Command' });
    cmd.classList.add('se-mono');
    cmd.oninput = () => { e.command = cmd.value; seDirtySet(true); };
    const args = inText(e.args, { label: 'Args, separated by spaces' });
    args.classList.add('se-mono');
    args.title = e.args; // a long value clips mid-glyph in the input (it cannot ellipsis), the title shows it whole
    args.oninput = () => { e.args = args.value; seDirtySet(true); args.title = args.value; };
    const rm = h('button', 'btn sm quiet', 'REMOVE');
    rm.type = 'button';
    // The delete cascades: the name leaves every logist draft's MCP list too, or the save would
    // refuse it ("names X which is not in the MCP server catalog").
    rm.onclick = () => {
      seDirtySet(true);
      const gone = e.name.trim();
      seCatalog = seCatalog.filter((x) => x !== e);
      if (gone) seSweepTools((t) => t !== gone);
      renderSquadEdit();
    };
    rowEl.append(name, cmd, args, rm);
    panel.append(rowEl);
  }
  panel.append(addSrv);
  return panel;
}
// The open logist form (F5): "id editing" with the SAVE hint and DUPLICATE AS ROLE, REMOVE LOGIST and CLOSE at the top right, the compact
// three-column grid Id / Label / Connection, Model / Effort / Scope, Mode / MCP, Tools, then the
// description full width and the prompt section under it.
function logistForm(l) {
  const box = h('div', 'se-form');
  const id = inText(l.id, { label: 'Logist id', ph: 'git-ops' });
  id.classList.add('se-mono'); // ids are mono (F5)
  id.oninput = () => { seLogistOpen = l.id = id.value; seDirtySet(true); };
  const label = inText(l.label ?? '', { label: 'Logist label', ph: 'Label' });
  label.oninput = () => { l.label = label.value; seDirtySet(true); };
  const conn = select(l.connection ?? '', connOptions(), { label: 'Logist connection', emptyText: 'Anthropic login' });
  const model = select(l.model, modelOptions(l.connection ?? ''), { label: 'Logist model', allowEmpty: false });
  conn.onchange = () => { l.connection = conn.value; l.model = modelOptions(conn.value)[0]?.value ?? ''; seDirtySet(true); renderSquadEdit(); };
  model.onchange = () => { l.model = model.value; seDirtySet(true); };
  const effort = effortSelect(l.connection ?? '', l.effort ?? 'medium', { label: 'Logist effort' });
  effort.sel.onchange = () => { l.effort = effort.sel.value; seDirtySet(true); effort.paint(); };
  const remove = h('button', 'btn sm danger', 'REMOVE LOGIST');
  remove.type = 'button';
  remove.onclick = () => { seDirtySet(true); seDraft.logists = seDraft.logists.filter((x) => x !== l); seLogistOpen = null; renderSquadEdit(); };
  // DUPLICATE AS ROLE (Q6 B): copies the fields a role shares with this logist into a new role of the
  // same draft, silently dropping scope, mode and the logist's MCP tools (the MCP servers are a logist
  // feature; the built-in agentTools list crosses over into the role's own tools field, the same
  // allow-list under its role name), and jumps to the new role's open form
  // on the Roles tab. No confirm: the draft edit is undoable until the save. A logist
  // prompt over the 4000 a role accepts (the logist cap is 8000) is refused up front with the footer
  // line: the copy would build a role card the save then refuses.
  const dup = h('button', 'btn sm', 'DUPLICATE AS ROLE');
  dup.type = 'button';
  dup.onclick = () => {
    if (l.prompt && l.prompt.length > 4000) return seErrSay(`the logist prompt is ${l.prompt.length} characters, a role accepts at most 4000: shorten it before the duplicate`);
    const taken = (nid) => seDraft.roles.some((x) => x.id === nid) || seDraft.logists.some((x) => x.id === nid);
    let nid = `${(l.id || 'logist').trim()}-role`, n = 1;
    while (taken(nid)) nid = `${(l.id || 'logist').trim()}-role-${++n}`;
    seDirtySet(true);
    seDraft.roles.push({
      id: nid, label: l.label, description: l.description, model: l.model,
      ...(l.connection ? { connection: l.connection } : {}), ...(l.effort ? { effort: l.effort } : {}),
      ...(arr(l.agentTools).length ? { tools: arr(l.agentTools) } : {}),
      ...(l.prompt?.trim() ? { prompt: l.prompt } : {}),
    });
    seRoleOpen = nid;
    seTab = 'roles';
    renderSquadEdit();
    seFocusNewForm();
  };
  const close = h('button', 'btn sm pri', 'CLOSE');
  close.type = 'button';
  close.onclick = () => { seLogistOpen = null; renderSquadEdit(); };
  box.append(
    h('div', 'se-rhead', h('span', 'se-id', l.id), h('span', 'se-dim', 'editing'), seSaveHint(),
      h('span', 'se-racts', disabledCtl(l, 'Turns the logist off for the squad: send_to_agent and stop_agent refuse it, and a live session runs until it stops on its own. The Squad tab of Workspace setup can force it on per workspace.'), dup, remove, close)));
  const scope = select(l.scope ?? 'workspace', ['workspace', 'server'], { label: 'Scope', allowEmpty: false });
  scope.onchange = () => { l.scope = scope.value; seDirtySet(true); };
  const mode = select(l.mode ?? 'default', [
    { value: 'default', label: 'Default' }, { value: 'fresh', label: 'Fresh' }, { value: 'alwaysOn', label: 'Always on' },
  ].sort((x, y) => x.label.localeCompare(y.label)), { label: 'Mode', allowEmpty: false });
  mode.onchange = () => { l.mode = mode.value; seDirtySet(true); };
  // MCP dropdown (F5, a grid cell beside Scope and Mode): a button with the checked count, the popover
  // one checkbox per catalog server. A toggle only repaints the summary, no redraw of the form. The
  // field is named MCP because it holds MCP server names only (Logist.tools, logistMcp).
  const checkedNames = () => seCatalog.map((e) => e.name).filter(Boolean).filter((t) => arr(l.tools).includes(t));
  const toolsBtn = h('button', 'se-toolbtn');
  toolsBtn.type = 'button';
  toolsBtn.setAttribute('aria-label', 'MCP');
  toolsBtn.setAttribute('aria-haspopup', 'true');
  const paintTools = () => {
    const n = checkedNames().length;
    toolsBtn.textContent = n ? `${n} server${n === 1 ? '' : 's'}` : 'none';
  };
  toolsBtn.onclick = () => {
    if (sePop?.btn === toolsBtn) return sePopClose(true);
    sePopOpen(toolsBtn, (p) => {
      const names = seCatalog.map((e) => e.name).filter(Boolean).sort(); // alphabetical, like the role form's Skills picker
      if (!names.length) p.append(h('p', 'se-pop-empty', 'The catalog is empty.'));
      for (const name of names) {
        const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: arr(l.tools).includes(name) });
        cb.onchange = () => { l.tools = cb.checked ? [...arr(l.tools), name] : arr(l.tools).filter((t) => t !== name); seDirtySet(true); paintTools(); };
        p.append(h('label', 'se-pop-item', h('span', 'se-pop-name', name), cb)); // the name in mono takes the row, the box sits at its right edge
      }
    });
    toolsBtn.setAttribute('aria-expanded', 'true');
  };
  paintTools();
  // Tools (the logist's own allow-list of built-in session tools, Logist.agentTools): the same
  // free-form comma-separated input as the role form's Tools field. Empty means the full default set.
  const agentTools = inText(arr(l.agentTools).join(', '), { label: 'Tools', ph: 'all tools' });
  agentTools.title = 'Built-in tool names, separated by commas. Empty means the full default set.';
  agentTools.oninput = () => {
    const names = agentTools.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (names.length) l.agentTools = names; else delete l.agentTools;
    seDirtySet(true);
  };
  const desc = area(l.description, 'Logist description');
  desc.oninput = () => { l.description = desc.value; seDirtySet(true); };
  // A logist has no built-in default prompt: an empty one means nothing is appended, so Reset clears the textarea.
  const prompt = promptSection(() => l.prompt ?? '', (text) => { l.prompt = text; }, 8000, () => '');
  box.append(
    h('div', 'se-rgrid',
      field('Id', id), field('Label', label),
      field('Connection', conn), field('Model', model), field('Effort', effort.wrap),
      field('Scope', scope), field('Mode', mode), field('MCP', toolsBtn), field('Tools', agentTools)),
    field('Description', desc),
    prompt.el);
  return box;
}
