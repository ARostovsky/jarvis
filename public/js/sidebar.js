import { post } from './api.js';
import { draftKey, drafts, setDraft, setUnlocked } from './drafts.js';
import { anyHidden, idleShown } from './fold.js';
import { hideIdle, showAll, toggleJarvis } from './foldops.js';
import { menu } from './menu.js';
import { markSelected, select } from './select.js';
import { agents, ARBITER, connList, nameOf, selected, setSelected, WS, wsLive, wsNotes } from './state.js';
import { arbiterConn, connName, squadOf } from './squads.js';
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
$('dinput').ondblclick = () => { const t = $('dinput'); if (t.readOnly) { setUnlocked(`${WS}/${selected}`); t.readOnly = false; t.placeholder = 'Message the agent directly…  (Enter to send, Shift+Enter for new line)'; } };
$('dinput').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('direct').requestSubmit(); } };
$('dinput').oninput = () => { const t = $('dinput'); t.style.height = 'auto'; if (t.value) t.style.height = t.scrollHeight + 'px'; }; // empty: skip, a wrapped placeholder would inflate scrollHeight
$('pclose').onclick = () => { document.activeElement?.blur(); $('panel').classList.remove('open'); document.body.classList.remove('panel-open'); setDraft(); setSelected(null); markSelected(null); };
$('pstop').onclick = () => selected && post('/api/stop', { id: selected });
$('pcompact').onclick = () => selected && post('/api/compact', { id: selected });
$('preset').onclick = () => selected === ARBITER && confirm(wsNotes.has(WS)
  ? (wsLive.has(WS) ? 'Save state to notes, then reset the arbiter?' : 'The arbiter has no live session, so it cannot save to the notes first. Reset anyway?')
  : 'No notes folder. Only a short summary survives (agents, last message, pending messages). Decisions from the chat are lost. Use Compact to keep detail. Reset anyway?') && post('/api/reset', {});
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
  const v = await choose(key.toUpperCase(), '', question, items);
  if (v) post('/api/config', { id, [key]: v });
}
// The model list comes from the connection of the agent (login: haiku, sonnet, opus); the question names it.
export const pickModel = (id) => {
  const conn = id === ARBITER ? arbiterConn(squadOf(WS)) : connList.connections.find((c) => c.id === agents.get(id)?.agent.connectionId);
  const values = conn ? arr(conn.models).map((m) => ({ value: m.id, label: m.label?.trim() || m.id, title: m.label ? m.id : '' })) : ['haiku', 'sonnet', 'opus'];
  pickConfig(id, 'model', `Model for ${nameOf(id)} on ${connName(conn)}. A running session switches right away.`, values, agents.get(id)?.agent.model, false);
};
export const pickEffort = (id) => pickConfig(id, 'effort', `Reasoning effort for ${nameOf(id)}. Higher is slower and pricier.`, ['low', 'medium', 'high'], agents.get(id)?.agent.effort ?? 'medium', true);
export function deleteAgentUi(id) {
  if (confirm(`Delete ${id}? Its session stops and its workdir is removed. If it has uncommitted changes or files git does not keep, you will be asked what to do with them. The jarvis/<id> branch is kept.`)) post('/api/delete', { id });
}
$('pdelete').onclick = () => selected && deleteAgentUi(selected);
$('core').onclick = (ev) => { if (!ev.target.closest('#coreBadge')) select(ARBITER); };
$('coreBadge').onclick = () => toggleJarvis();
$('core').oncontextmenu = (ev) => menu(ev, [
  ['Open log', () => select(ARBITER)],
  ['Copy hash id', () => copyText(WS), false, WS, WS], // the arbiter's own id is the fixed role name shared by every workspace, so the workspace id is the id that identifies it
  ['Model…', () => pickModel(ARBITER)],
  ['Effort…', () => pickEffort(ARBITER)],
  ...(idleShown().length ? [['Hide idle agents', hideIdle]] : []),
  ...(anyHidden() ? [['Show all agents', showAll]] : []),
  ['Stop all agents', () => stopAllWs(WS)],
]);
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
