import { $, el, loadJson, saveJson } from './util/dom.js';
import { ARBITER, agents, nameOf, selected, setSelected } from './state.js';
import { WS } from './tabs.js';
import { applyView, parentOf } from './views.js';
import { renderPanels } from './panels/body.js';
import { renderTitle, syncStop } from './nodes.js';
import { setUnlocked } from './voice.js';
import { showLog } from './log.js';

// Reticle and lineage for the selected node. Re-inserting #lock restarts its lock-on animation.
const lock = el('g', { id: 'lock' });
el('circle', { class: 'tk' }, lock);
el('circle', { class: 'br', pathLength: 100, 'stroke-dasharray': '14 11' }, lock);
export function markSelected(id) {
  document.querySelectorAll('.node.selected, .node.kin, .link.lit').forEach((n) => n.classList.remove('selected', 'kin', 'lit'));
  lock.remove();
  $('nodes').classList.toggle('focus', !!id && id !== ARBITER);
  const a = agents.get(id);
  if (!a) return;
  const [r1, r2] = id === ARBITER ? [118, 108] : [58, 53];
  lock.children[0].setAttribute('r', r1);
  lock.children[1].setAttribute('r', r2);
  a.g.prepend(lock);
  if (id === ARBITER) return;
  a.g.classList.add('selected');
  for (let p = a; p && p.agent.id !== ARBITER; p = agents.get(p.agent.parentId ?? ARBITER)) {
    p.link.classList.add('lit');
    if (p !== a) p.g.classList.add('kin');
  }
}

export const drafts = loadJson('jarvis.drafts'); // unsent #dinput text per `${workspace}/${agent}`
export const draftKey = () => WS && selected && `${WS}/${selected}`;
export function setDraft(text = $('dinput').value) { const k = draftKey(); if (!k) return; if (text) drafts[k] = text; else delete drafts[k]; saveJson('jarvis.drafts', drafts); }
export function dropDrafts(ws) { for (const k in drafts) if (k.startsWith(`${ws}/`)) delete drafts[k]; saveJson('jarvis.drafts', drafts); }

export function select(id) {
  setDraft();
  setSelected(id);
  $('dinput').value = drafts[draftKey()] ?? '';
  markSelected(id);
  renderTitle();
  $('pdelete').hidden = id === ARBITER;
  syncStop();
  applyView();
  renderPanels();
  $('viewMenu').classList.remove('open');
  showLog(id);
  $('panel').classList.add('open'); // first: a hidden panel has scrollHeight 0
  $('log').scrollTop = $('log').scrollHeight;
  document.body.classList.add('panel-open');
  $('dinput').oninput(); // after the panel is visible and sized: hidden, scrollHeight is 0
  // Every agent takes orders from its parent (Jarvis or a lead); a stray message from the user derails it, so typing needs a double-click first.
  const lead = id === ARBITER ? null : nameOf(parentOf(id)) ?? parentOf(id);
  setUnlocked(null); // select() locks again
  $('dinput').readOnly = !!lead;
  $('dinput').placeholder = lead ? `Works for ${lead} · double-click to write anyway` : `Message ${nameOf(id)}…  (Enter to send, Shift+Enter for new line)`;
  $('dinput').focus();
}
