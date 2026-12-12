import { anyHidden, autoFold, busyTree, clearHidden, hiddenByHand, idleShown, isFolded, override, saveHidden, saveOverride } from './fold.js';
import { layout } from './graph.js';
import { select } from './select.js';
import { agents, ARBITER, kidsOf, parentOf, selected } from './state.js';
// Actions on the fold state: each one lays the map out again.
// Idle time passes without events, so check now and then whether a group should go.
setInterval(() => { if (isFolded(ARBITER) && kidsOf(ARBITER).some((a) => !a.hidden && !busyTree(a) && a.agent.id !== selected && a.agent.id !== parentOf(selected))) layout(); }, 30000);
export function hideAgent(id, on) {
  if (on) hiddenByHand()[id] = Date.now(); else delete hiddenByHand()[id];
  saveHidden();
  layout();
  leaveHidden();
}
// After the user hides the agent whose chat is open, fall back to Jarvis's chat. Automatic folding never hides the selected agent.
const leaveHidden = () => { if (selected && agents.get(selected)?.hidden) select(ARBITER); };
export const toggleJarvis = () => (anyHidden() ? showAll() : hideIdle());
export function showAll() {
  clearHidden();
  override()[ARBITER] = false; // until the user hides idle agents again
  saveOverride();
  layout();
}
// Hides every group idle right now, the selected one too, and hands hiding back to auto.
export function hideIdle() {
  for (const a of idleShown()) hiddenByHand()[a.agent.id] = Date.now();
  saveHidden();
  delete override()[ARBITER];
  saveOverride();
  layout();
  leaveHidden();
}
export function toggleCollapse(id) {
  const o = override(), want = !isFolded(id);
  if (want === autoFold(id)) delete o[id]; else o[id] = want;
  saveOverride();
  layout();
  leaveHidden();
}
