import { post } from './api.js';
import { draftKey, drafts, setDraft, setUnlocked } from './drafts.js';
import { anyHidden, handHidden, hideableIdle } from './fold.js';
import { hideIdle, revealGray, showAll, toggleGray, toggleJarvis } from './foldops.js';
import { menu } from './menu.js';
import { markSelected, select } from './select.js';
import { agents, ARBITER, connList, nameOf, selected, setSelected, WS } from './state.js';
import { connName, connOfAgent } from './squads.js';
import { askTwice, disarmAll, modelLabel } from './title.js';
import { $, arr, saveJson } from './util/dom.js';
import { stopAllWs } from './wsops.js';
import { choose } from './util/choose.js';
import { copyText } from './util/toast.js';
import { ui } from './ui.js';

let sending = false; // a second Enter while /send is in flight would send the text twice
$('direct').onsubmit = async (ev) => {
  ev.preventDefault();
  const text = $('dinput').value.trim();
  if ($('dinput').readOnly || sending) return;
  const id = selected, key = `${WS}/${id}`;
  if (text && id) {
    sending = true;
    try { if (!await post('/api/send', { id, text })) return; } finally { sending = false; }
    if (key !== draftKey()) { if (drafts[key]?.trim() === text) { delete drafts[key]; saveJson('jarvis.drafts', drafts); } return; } // moved on: the sent text must not come back as a draft
    if ($('dinput').value.trim() !== text) return; // the user kept typing: that text is theirs
  }
  $('dinput').value = '';
  $('dinput').oninput();
  setDraft('');
};
$('dinput').ondblclick = () => {
  const t = $('dinput');
  if (!t.readOnly) return;
  setUnlocked(`${WS}/${selected}`);
  t.readOnly = false;
  t.placeholder = 'Message the agent directly…  (Enter to send, Shift+Enter for new line)';
  // The native double-click word-select ran while the field was still read-only: drop it, or the stale
  // selection (over the form when the field is empty) swallows every keystroke until the next click clears it.
  document.getSelection().removeAllRanges();
  t.setSelectionRange(t.selectionStart, t.selectionStart);
};
$('dinput').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('direct').requestSubmit(); } };
$('dinput').oninput = () => { const t = $('dinput'); t.style.height = 'auto'; if (t.value) t.style.height = t.scrollHeight + 'px'; }; // empty: skip, a wrapped placeholder would inflate scrollHeight
$('pclose').onclick = () => { document.activeElement?.blur(); disarmAll(); $('panel').classList.remove('open'); document.body.classList.remove('panel-open'); setDraft(); setSelected(null); markSelected(null); };
// STOP, COMPACT, RESET and DELETE ask twice (title.js askTwice): the first click fills the slot with the
// state color (STOP and DELETE red, COMPACT and RESET amber), the second fires.
$('pstop').onclick = askTwice($('pstop'), 'red', () => selected && post('/api/stop', { id: selected }));
$('pcompact').onclick = askTwice($('pcompact'), 'amber', () => selected && post('/api/compact', { id: selected }));
$('preset').onclick = askTwice($('preset'), 'amber', () => selected === ARBITER && post('/api/reset', {}));
// canCommit comes from the server: only uncommitted changes can be committed; ignored files and plain workdirs can only be discarded.
export async function askDirty(id, text, canCommit) {
  const discard = { value: 'discard', label: 'DISCARD & DELETE', danger: true };
  const v = canCommit
    ? await choose('UNCOMMITTED CHANGES', text, "Commit changes to the agent's branch before deleting, or discard them? Files ignored by git cannot be committed and are deleted either way.",
      [{ value: 'commit', label: 'COMMIT & DELETE' }, discard])
    : agents.get(id)?.agent.repo
      ? await choose('FILES IGNORED BY GIT', text, 'Git does not keep these files, so they cannot be committed. Delete them with the agent?', [discard])
      : await choose('FILES OUTSIDE GIT', text, 'This workdir is not in git, so there is no branch to commit to. Delete its files?', [discard]);
  if (v) post('/api/delete', { id, dirty: v });
}
// Picks one value of `key` for an agent and sends it to /config; the current one is ticked. Model ids
// show in their own case (they are data the gateway expects as written), the effort words stay uppercased.
// A model entry may carry a display label: the button shows it, the raw id rides the button tooltip.
async function pickConfig(id, key, question, values, cur, upper) {
  const word = (x) => (upper ? x.toUpperCase() : x);
  const items = values.map((x) => {
    const v = x.value ?? x, l = x.label ?? v;
    return { value: v, label: v === cur ? `${word(l)} ✓` : word(l), title: x.title ?? '' };
  });
  const v = await choose(key.toUpperCase(), '', question, items, { confirm: false });
  if (v) post('/api/config', { id, [key]: v });
}
// The model list comes from the connection the agent actually runs on (connOfAgent, the shared
// resolution; no connection: the login's model catalog); the question names it.
export const pickModel = (id) => {
  const conn = connOfAgent(id, agents.get(id)?.agent);
  const values = (conn ? arr(conn.models) : arr(connList.login?.models)).map((m) => ({ value: m.id, label: m.label?.trim() || m.id, title: m.label ? m.id : '' }));
  pickConfig(id, 'model', `Model for ${nameOf(id)} on ${connName(conn)}. A running session switches right away.`, values, agents.get(id)?.agent.model, false);
};
export const pickEffort = (id) => pickConfig(id, 'effort', `Reasoning effort for ${nameOf(id)}. Higher is slower and pricier.`, ['low', 'medium', 'high'], agents.get(id)?.agent.effort ?? 'medium', true);
export function deleteAgentUi(id) {
  post('/api/delete', { id });
}
$('pdelete').onclick = askTwice($('pdelete'), 'red', () => selected && deleteAgentUi(selected));
$('core').onclick = (ev) => { if (!ev.target.closest('#coreBadge, #coreGray, #coreGrayMore')) select(ARBITER); };
$('coreBadge').onclick = () => toggleJarvis();
// The core's gray handle expands its own pool alone, three per click; the cyan badge keeps the fold state.
$('coreGray').onclick = () => toggleGray(ARBITER);
$('coreGrayMore').onclick = () => revealGray(ARBITER); // the arc-end remainder: the next three of the open pool
$('core').oncontextmenu = (ev) => {
  const ag = agents.get(ARBITER)?.agent;
  const vis = [ // the visibility block: each toggle only while it would do something
    ...(hideableIdle() ? [['Hide idle agents', hideIdle]] : []), // the cyan minus and the menu item are the same full-reach action
    ...(anyHidden() || handHidden() ? [['Show all agents', showAll]] : []), // offered while any hand entry lives, a gray one included: the action wipes them all
  ];
  return menu(ev, [
    // the arbiter's own id is the fixed role name shared by every workspace, so the workspace id is the id that identifies it; the pickers show the same current values the panel header does
    ['Copy hash id', () => copyText(WS), false, WS, '', false, WS],
    ['Effort', () => pickEffort(ARBITER), false, '', '', false, ag?.effort ?? 'medium', true],
    ['Model', () => pickModel(ARBITER), false, '', '', false, modelLabel(ag ?? { id: ARBITER }), true],
    ...(vis.length ? ['-', ...vis, '-'] : []),
    ['Stop all agents', () => stopAllWs(WS), true, '', '', true],
  ]);
};
$('core').onkeydown = (e) => { if (e.key === 'Enter') select(ARBITER); };
// The chat header is the selected agent's card: right-click copies its server id, the same item the graph node menus hold.
// The arbiter has no id of its own (the role name is fixed), so its workspace id is the id that identifies it.
$('panel').querySelector('header').oncontextmenu = (ev) => {
  if (!selected) return;
  const id = selected === ARBITER ? WS : selected;
  menu(ev, [['Copy hash id', () => copyText(id), false, id, id]]);
};
document.onkeydown = (e) => {
  if (e.key === 'Escape') { if (!document.querySelector('dialog[open]')) $('pclose').onclick(); } // an open dialog takes the Esc itself (the browser closes it); the chat behind it stays
  // With the panel closed, Enter or / brings back the arbiter chat.
  else if ((e.key === 'Enter' || e.key === '/') && WS && !selected && !e.target.closest('input, textarea, dialog') && !(e.key === 'Enter' && e.target.closest('button'))) { e.preventDefault(); select(ARBITER); }
};
Object.assign(ui, { askDirty });
